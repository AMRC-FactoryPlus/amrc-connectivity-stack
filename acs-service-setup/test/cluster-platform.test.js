/*
 * ACS service setup
 * Tests for the edge cluster platform settings
 * Copyright 2026 University of Sheffield
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { UUIDs } from "@amrc-factoryplus/service-client";

import { DumpLoader } from "../lib/dumps.js";
import { remove_edge_sync_status_write } from "../lib/edge-sync-status.js";
import { Clusters } from "../lib/uuids.js";

const DUMPS = new URL("../dumps/", import.meta.url);

const loader = new DumpLoader({
    dumps: [fileURLToPath(DUMPS)],
    acs_config: {
        organisation: "ORG", namespace: "factory-plus", secure: "s",
        domain: "my.domain", k8sdomain: "cluster.local",
        directory: "https://directory.my.domain", realm: "MY.DOMAIN",
    },
    local: s => s, log: () => {},
});

function docs (service, file = "clusters.yaml") {
    const text = fs.readFileSync(new URL(file, DUMPS), "utf8");
    return loader.parse_yaml(text, file)
        .filter(d => d.service == service);
}

const merged = (list, key) => Object.assign({}, ...list.map(d => d[key] ?? {}));
const cm_grants = () => merged(docs(UUIDs.Service.Authentication)
    .map(d => ({ g: d.grants?.[Clusters.Requirement.ServiceAccount] })), "g");

describe("Edge cluster platform settings", () => {
    const cdb = docs(UUIDs.Service.ConfigDB);

    test("is an Application with a schema", () => {
        const apps = Object.assign({}, ...cdb.map(d => d.objects?.[UUIDs.Class.App] ?? {}));
        assert.equal(apps[Clusters.App.Platform]?.name, "Edge cluster platform settings");

        const schemas = Object.assign({}, ...cdb.map(d => d.configs?.[UUIDs.App.ConfigSchema] ?? {}));
        const schema = schemas[Clusters.App.Platform];
        assert.deepEqual(schema.properties.k3s.enum, ["follow", "off"]);
        assert.equal(schema.properties.k3s.default, "off");
    });

    test("the Cluster Manager can read it", () => {
        const grants = Object.assign({}, ...docs(UUIDs.Service.Authentication)
            .map(d => d.grants?.[Clusters.Requirement.ServiceAccount] ?? {}));
        assert.ok(Clusters.App.Platform in grants[UUIDs.Permission.ConfigDB.ReadConfig]);
    });

    test("uses the UUID the Cluster Manager reads", async () => {
        const { Edge } = await import("../../acs-cluster-manager/lib/uuids.js")
            .catch(() => ({}));
        if (Edge) assert.equal(Edge.App.Platform, Clusters.App.Platform);
    });

    test("has rings and a maintenance window", () => {
        const schemas = Object.assign({}, ...docs(UUIDs.Service.ConfigDB)
            .map(d => d.configs?.[UUIDs.App.ConfigSchema] ?? {}));
        const p = schemas[Clusters.App.Platform].properties;
        assert.equal(p.ring.type, "integer");
        assert.deepEqual(p.window.required, ["days", "start", "end"]);
        assert.match("22:30", new RegExp(p.window.properties.start.pattern));
        assert.doesNotMatch("24:00", new RegExp(p.window.properties.end.pattern));
    });

    test("the state app keeps off a string", () => {
        const schemas = Object.assign({}, ...docs(UUIDs.Service.ConfigDB)
            .map(d => d.configs?.[UUIDs.App.ConfigSchema] ?? {}));
        const states = schemas[Clusters.App.PlatformState]
            .properties.k3s.properties.state.enum;
        assert.ok(states.includes("off"));
        assert.ok(states.every(s => typeof s == "string"));
    });

    test("the Cluster Manager writes status, settings and state", () => {
        const w = cm_grants()[UUIDs.Permission.ConfigDB.WriteConfig];
        for (const app of ["EdgeStatus", "Platform", "PlatformState"])
            assert.ok(Clusters.App[app] in w, app);
    });

    test("Manage edge cluster platform is a Cluster Manager permission", () => {
        const objs = merged(docs(UUIDs.Service.ConfigDB), "objects");
        assert.equal(objs[Clusters.Perm.All][Clusters.Perm.ManagePlatform].name,
            "Manage edge cluster platform");
    });
});

describe("Edge-sync's cluster status", () => {
    test("edge-sync has no direct write to it in the dumps", () => {
        const text = fs.readFileSync(new URL("helm.yaml", DUMPS), "utf8");
        const auth = loader.parse_yaml(text, "helm.yaml")
            .filter(d => d.service == UUIDs.Service.Authentication);
        for (const d of auth)
            for (const perms of Object.values(d.grants ?? {}))
                assert.ok(!(Clusters.App.EdgeStatus in
                    (perms[UUIDs.Permission.ConfigDB.WriteConfig] ?? {})),
                    "a role may write EdgeStatus directly");
    });

    function fake_auth (grants) {
        const deleted = [];
        return {
            deleted,
            fplus: {
                debug: { bound: () => () => {} },
                Auth: {
                    find_grants: async q => [...grants]
                        .filter(([, g]) => Object.entries(q)
                            .every(([k, v]) => g[k] == v))
                        .map(([id]) => id),
                    delete_grant: async id => {
                        deleted.push(id);
                        grants.delete(id);
                    },
                },
            },
        };
    }

    test("the fixup removes the old grant and nothing else", async () => {
        const SYNC = "7d3a3c5e-1111-4a4a-8b8b-000000000001";
        const W = UUIDs.Permission.ConfigDB.WriteConfig;
        const R = UUIDs.Permission.ConfigDB.ReadConfig;
        const grants = new Map([
            ["old", { principal: SYNC, permission: W, target: Clusters.App.EdgeStatus }],
            ["read", { principal: SYNC, permission: R, target: Clusters.App.EdgeStatus }],
            ["other", { principal: "x", permission: W, target: Clusters.App.EdgeStatus }],
        ]);
        const { fplus, deleted } = fake_auth(grants);
        const local = { Role: { EdgeSync: SYNC } };

        await remove_edge_sync_status_write(fplus, local);
        assert.deepEqual(deleted, ["old"]);
        await remove_edge_sync_status_write(fplus, local);
        assert.deepEqual(deleted, ["old"], "safe to repeat");
    });
});

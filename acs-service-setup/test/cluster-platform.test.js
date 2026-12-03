/*
 * ACS service setup
 * Tests for the edge cluster platform settings
 * Copyright 2026 University of Sheffield
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

import Ajv from "ajv/dist/2020.js";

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

    const schema_of = app => Object.assign({}, ...cdb.map(d =>
        d.configs?.[UUIDs.App.ConfigSchema] ?? {}))[app];
    /* ConfigDB checks entries with Ajv's 2020-12 validator. */
    const validator = app => new Ajv({ strict: false, validateFormats: false })
        .compile(schema_of(app));

    test("is an Application with a schema", () => {
        const apps = Object.assign({}, ...cdb.map(d => d.objects?.[UUIDs.Class.App] ?? {}));
        assert.equal(apps[Clusters.App.Platform]?.name, "Edge cluster platform settings");
        const p = schema_of(Clusters.App.Platform).properties;
        assert.deepEqual(p.mode.enum, ["follow", "approve", "off"]);
        assert.equal(p.mode.default, "follow");
        assert.deepEqual(p.ring.enum, ["canary", "early", "main"]);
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

    test("takes the settings the Cluster Manager writes", () => {
        const valid = validator(Clusters.App.Platform);
        const ok = [
            {},
            { mode: "approve", ring: "canary", window: "any" },
            { window: { days: ["sat", "sun"], start: "22:30", end: "04:00",
                timezone: "Europe/London" } },
            { hold: { reason: "Line trial", by: "someone", at: "2026-12-02T10:00:00Z" } },
            { approved: { step: "flux-2.8.8", by: "someone", at: "2026-12-02T10:00:00Z" } },
            { resumed: { by: "someone", at: "2026-12-02T10:00:00Z" } },
        ];
        for (const v of ok) assert.ok(valid(v), JSON.stringify([v, valid.errors]));
        const bad = [
            { mode: "on" }, { ring: 0 }, { k3s: "follow" },
            { window: "never" },
            { window: { days: ["mon"], start: "24:00", end: "01:00" } },
            { hold: true }, { hold: { reason: "" } },
        ];
        for (const v of bad) assert.ok(!valid(v), JSON.stringify(v));
    });

    test("takes the state the Cluster Manager writes", () => {
        const valid = validator(Clusters.App.PlatformState);
        const state = { status: "stepping", pin: { k3s: "v1.35.10+k3s1", flux: "2.9.6" },
            current: { k3s: ["v1.34.13+k3s1"], flux: "2.9.6" },
            flux: { folder: "flux-system-v2.9.6" },
            step: { id: "k3s-v1.35.10+k3s1", kind: "k3s", from: "v1.34.13+k3s1",
                to: "v1.35.10+k3s1", phase: "pull", servers: ["gw"], agents: [],
                images: ["rancher/k3s-upgrade:v1.35.10-k3s1"],
                started: "2026-12-02T10:00:00Z", by: "follow" },
            path: [], history: [], since: "2026-12-02T10:00:00Z" };
        assert.ok(valid(state), JSON.stringify(valid.errors));
        assert.ok(valid({ status: "off", flux: { folder: null } }));
        assert.ok(!valid({ status: "pulling" }));
        const statuses = schema_of(Clusters.App.PlatformState).properties.status.enum;
        assert.ok(statuses.includes("off"));
        assert.ok(statuses.every(s => typeof s == "string"));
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

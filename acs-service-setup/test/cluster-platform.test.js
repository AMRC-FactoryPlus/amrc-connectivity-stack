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

function docs (service) {
    const text = fs.readFileSync(new URL("clusters.yaml", DUMPS), "utf8");
    return loader.parse_yaml(text, "clusters.yaml")
        .filter(d => d.service == service);
}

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
});

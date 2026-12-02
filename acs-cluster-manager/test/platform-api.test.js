/*
 * ACS Cluster Manager
 * Tests for edge cluster status writes and platform settings
 * Copyright 2026 University of Sheffield AMRC
 */

import assert           from "node:assert/strict";
import { describe, test } from "node:test";

import { ServiceError } from "@amrc-factoryplus/service-client";

import { PlatformAPI }  from "../lib/platform-api.js";
import { Edge }         from "../lib/uuids.js";

const debug = { bound: () => () => {} };

const C1 = "11111111-1111-4111-8111-111111111111";
const C2 = "22222222-2222-4222-8222-222222222222";
const SYNC1 = "aaaaaaaa-0000-4000-8000-000000000001";
const SYNC2 = "aaaaaaaa-0000-4000-8000-000000000002";
const ADMIN = "bbbbbbbb-0000-4000-8000-000000000001";

/* Two clusters, each with its own sync account, and an admin who may
 * manage the first cluster's platform only. */
function setup ({ grants = [[ADMIN, Edge.Perm.ManagePlatform, C1]] } = {}) {
    const names = new Map([[C1, "One"], [C2, "Two"]]);
    const accounts = new Map([
        ["op1sync/One@R", SYNC1], ["op1sync/Two@R", SYNC2]]);
    const config = new Map();
    const writes = [];

    const fplus = {
        debug,
        Auth: {
            resolve_principal: async p => p,
            resolve_identity: async (type, upn) => accounts.get(upn) ?? null,
            check_acl: async (who, perm, target) =>
                grants.some(([w, p, t]) => w == who && p == perm && t == target),
        },
        ConfigDB: {
            get_config: async (app, obj) => config.get(`${app}/${obj}`),
            put_config: async (app, obj, conf) => {
                if (conf.ring === -1)
                    throw new ServiceError(null, "invalid", 422);
                writes.push(["put", app, obj, conf]);
                config.set(`${app}/${obj}`, conf);
            },
            patch_config: async (app, obj, type, patch) => {
                const key = `${app}/${obj}`;
                if (!config.has(key))
                    throw new ServiceError(null, "not found", 404);
                writes.push(["patch", app, obj, patch]);
                config.set(key, { ...config.get(key), ...patch });
            },
        },
    };
    const clusters = {
        cluster_status: async uuid => names.has(uuid)
            ? { spec: { name: names.get(uuid) } } : {},
    };
    const api = new PlatformAPI({ fplus, clusters, realm: "R" });
    return { api, config, writes, accounts };
}

async function call (api, method, auth, cluster, body) {
    const res = {
        status (s) { this.code = s; return this; },
        json (b) { this.body = b; return this; },
        end () { return this; },
    };
    await api[method]({ auth, params: { cluster }, body }, res);
    return res;
}

describe("Edge cluster status", () => {
    test("a cluster's own sync account may write its status", async () => {
        const { api, config } = setup();
        const hosts = [{ hostname: "gw", k8s_version: "v1.34.13+k3s1" }];
        const res = await call(api, "edge_status", SYNC1, C1, { hosts });
        assert.equal(res.code, 204);
        assert.deepEqual(config.get(`${Edge.App.EdgeStatus}/${C1}`), { hosts });
    });

    test("another cluster's sync account may not", async () => {
        const { api, writes } = setup();
        const res = await call(api, "edge_status", SYNC2, C1,
            { kubeseal_cert: "not yours" });
        assert.equal(res.code, 403);
        assert.equal(writes.length, 0);
    });

    test("nor may anyone for a cluster we don't know", async () => {
        const { api } = setup();
        const res = await call(api, "edge_status", SYNC1,
            "33333333-3333-4333-8333-333333333333", { hosts: [] });
        assert.equal(res.code, 403);
    });

    test("only the status edge-sync reports may be written", async () => {
        const { api, writes } = setup();
        for (const body of [{ ready: true }, [], "x", null]) {
            const res = await call(api, "edge_status", SYNC1, C1, body);
            assert.equal(res.code, 422, JSON.stringify(body));
        }
        assert.equal(writes.length, 0);
    });

    test("patches an existing status", async () => {
        const { api, config } = setup();
        config.set(`${Edge.App.EdgeStatus}/${C1}`, { kubeseal_cert: "c" });
        await call(api, "edge_status", SYNC1, C1, { upgrade_controller: true });
        assert.deepEqual(config.get(`${Edge.App.EdgeStatus}/${C1}`),
            { kubeseal_cert: "c", upgrade_controller: true });
    });

    test("finds a sync account remade when the cluster was rebuilt", async () => {
        const { api, accounts } = setup();
        assert.equal((await call(api, "edge_status", SYNC1, C1, { hosts: [] })).code, 204);
        const NEW = "aaaaaaaa-0000-4000-8000-000000000009";
        accounts.set("op1sync/One@R", NEW);
        assert.equal((await call(api, "edge_status", NEW, C1, { hosts: [] })).code, 204);
        assert.equal((await call(api, "edge_status", SYNC1, C1, { hosts: [] })).code, 403);
    });
});

describe("Platform settings", () => {
    test("Manage edge cluster platform may change a cluster's settings", async () => {
        const { api, config } = setup();
        const settings = { k3s: "follow", ring: 1 };
        const res = await call(api, "put_platform", ADMIN, C1, settings);
        assert.equal(res.code, 204);
        assert.deepEqual(config.get(`${Edge.App.Platform}/${C1}`), settings);
    });

    test("but only on the clusters it is granted on", async () => {
        const { api, writes } = setup();
        const res = await call(api, "put_platform", ADMIN, C2, { k3s: "follow" });
        assert.equal(res.code, 403);
        assert.equal(writes.length, 0);
    });

    test("refuses unknown settings and ones ConfigDB rejects", async () => {
        const { api } = setup();
        assert.equal((await call(api, "put_platform", ADMIN, C1, { k8s: "x" })).code, 422);
        assert.equal((await call(api, "put_platform", ADMIN, C1, { ring: -1 })).code, 422);
    });

    test("shows settings, state and whether the client may change them", async () => {
        const { api, config } = setup({ grants: [
            [ADMIN, Edge.Perm.ManagePlatform, C1],
            [SYNC2, Edge.Perm.Clusters, C1],
        ] });
        config.set(`${Edge.App.Platform}/${C1}`, { k3s: "follow" });
        config.set(`${Edge.App.PlatformState}/${C1}`, { k3s: { state: "done" } });

        let res = await call(api, "get_platform", ADMIN, C1);
        assert.deepEqual(res.body, { settings: { k3s: "follow" },
            state: { k3s: { state: "done" } }, manage: true });

        res = await call(api, "get_platform", SYNC2, C1);
        assert.equal(res.body.manage, false);

        res = await call(api, "get_platform", SYNC1, C1);
        assert.equal(res.code, 403);
    });
});

describe("The estate view", () => {
    test("lists only the clusters the client may see", async () => {
        const { api } = setup({ grants: [
            [ADMIN, Edge.Perm.ManagePlatform, C1],
            [ADMIN, Edge.Perm.Clusters, C2],
        ] });
        api.k3s = { latest: {
            settings: new Map([[C1, { k3s: "follow" }]]),
            status: new Map([
                [C1, { upgrade_controller: true, kubeseal_cert: "secret",
                    hosts: [{ hostname: "gw", k8s_version: "v1.32.13+k3s1",
                        ready: true, os_version: "x" }] }],
                [C2, { hosts: [] }],
                ["33333333-3333-4333-8333-333333333333", { hosts: [] }],
            ]),
            states: new Map([[C1, { k3s: { state: "pulling" } }]]),
        } };
        const res = await call(api, "list_platform", ADMIN);
        assert.deepEqual(res.body.map(c => [c.uuid, c.manage]),
            [[C1, true], [C2, false]]);
        const [one] = res.body;
        assert.equal(one.state.k3s.state, "pulling");
        assert.equal(one.settings.k3s, "follow");
        assert.deepEqual(Object.keys(one.hosts[0]).sort(),
            ["control_plane", "hostname", "k8s_version", "ready"]);
        assert.equal(JSON.stringify(res.body).includes("secret"), false);
    });

    test("is empty before the first check", async () => {
        const { api } = setup();
        const res = await call(api, "list_platform", ADMIN);
        assert.deepEqual(res.body, []);
    });
});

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

    test("takes the Flux report, failing upgrades and the heartbeat", async () => {
        const { api } = setup();
        const res = await call(api, "edge_status", SYNC1, C1, {
            flux: { version: "2.7.5" }, upgrade: { failing: [] },
            reported: "2026-12-02T10:00:00Z" });
        assert.equal(res.code, 204);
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
        const settings = { mode: "approve", ring: "canary" };
        const res = await call(api, "put_platform", ADMIN, C1, settings);
        assert.equal(res.code, 204);
        assert.deepEqual(config.get(`${Edge.App.Platform}/${C1}`), settings);
    });

    test("but only on the clusters it is granted on", async () => {
        const { api, writes } = setup();
        for (const m of ["put_platform", "hold", "resume", "approve"]) {
            const res = await call(api, m, ADMIN, C2, { mode: "follow",
                reason: "r", step: "s" });
            assert.equal(res.code, 403, m);
        }
        assert.equal(writes.length, 0);
    });

    test("refuses unknown settings and ones ConfigDB rejects", async () => {
        const { api } = setup();
        assert.equal((await call(api, "put_platform", ADMIN, C1, { k8s: "x" })).code, 422);
        assert.equal((await call(api, "put_platform", ADMIN, C1, { hold: {} })).code, 422);
        assert.equal((await call(api, "put_platform", ADMIN, C1, { ring: -1 })).code, 422);
    });

    test("keeps a hold when the mode, ring or window change", async () => {
        const { api, config } = setup();
        const key = `${Edge.App.Platform}/${C1}`;
        config.set(key, { mode: "follow", ring: "early",
            hold: { reason: "r", by: "x", at: "t" } });
        await call(api, "put_platform", ADMIN, C1, { mode: "off" });
        assert.deepEqual(config.get(key), { mode: "off",
            hold: { reason: "r", by: "x", at: "t" } });
    });

    test("a hold needs a reason, and says who held it", async () => {
        const { api, config } = setup();
        const key = `${Edge.App.Platform}/${C1}`;
        config.set(key, { ring: "canary" });
        assert.equal((await call(api, "hold", ADMIN, C1, {})).code, 422);
        assert.equal((await call(api, "hold", ADMIN, C1, { reason: " " })).code, 422);
        assert.equal((await call(api, "hold", ADMIN, C1,
            { reason: " Line trial " })).code, 204);
        const { hold, ring } = config.get(key);
        assert.equal(ring, "canary");
        assert.equal(hold.reason, "Line trial");
        assert.equal(hold.by, ADMIN);
        assert.ok(Date.parse(hold.at));
    });

    test("resume clears the hold and says who resumed", async () => {
        const { api, config } = setup();
        const key = `${Edge.App.Platform}/${C1}`;
        config.set(key, { ring: "canary", hold: { reason: "r" } });
        assert.equal((await call(api, "resume", ADMIN, C1)).code, 204);
        const conf = config.get(key);
        assert.equal(conf.hold, undefined);
        assert.equal(conf.ring, "canary");
        assert.equal(conf.resumed.by, ADMIN);
    });

    test("approves only the step the cluster is waiting for", async () => {
        const { api, config } = setup();
        config.set(`${Edge.App.PlatformState}/${C1}`, {
            status: "waiting-approval",
            step: { id: "flux-2.8.8", phase: "waiting" } });
        assert.equal((await call(api, "approve", ADMIN, C1,
            { step: "k3s-v1.35.10+k3s1" })).code, 409);
        assert.equal((await call(api, "approve", ADMIN, C1, {})).code, 422);
        assert.equal((await call(api, "approve", ADMIN, C1,
            { step: "flux-2.8.8" })).code, 204);
        const { approved } = config.get(`${Edge.App.Platform}/${C1}`);
        assert.equal(approved.step, "flux-2.8.8");
        assert.equal(approved.by, ADMIN);
    });

    test("shows settings, state and whether the client may change them", async () => {
        const { api, config } = setup({ grants: [
            [ADMIN, Edge.Perm.ManagePlatform, C1],
            [SYNC2, Edge.Perm.Clusters, C1],
        ] });
        config.set(`${Edge.App.Platform}/${C1}`, { mode: "follow" });
        config.set(`${Edge.App.PlatformState}/${C1}`, { status: "on-pin" });

        let res = await call(api, "get_platform", ADMIN, C1);
        assert.deepEqual(res.body, { settings: { mode: "follow" },
            state: { status: "on-pin" }, manage: true });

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
        api.steps = {
            ladder: { pin: { k3s: "v1.35.10+k3s1", flux: "2.9.6" } },
            latest: {
                settings: new Map([[C1, { mode: "follow" }]]),
                status: new Map([
                    [C1, { upgrade_controller: true, kubeseal_cert: "secret",
                        flux: { version: "2.8.8", controllers: {} },
                        reported: "2026-12-02T10:00:00Z",
                        hosts: [{ hostname: "gw", k8s_version: "v1.32.13+k3s1",
                            ready: true, os_version: "x" }] }],
                    [C2, { hosts: [] }],
                    ["33333333-3333-4333-8333-333333333333", { hosts: [] }],
                ]),
                states: new Map([[C1, { status: "stepping" }]]),
            },
        };
        let seen;
        api.release = { running: "8.0.0", view: (ladder, all) => {
            seen = all.length;
            return { release: { running: "8.0.0" }, central: { warnings: [] } };
        } };
        const res = await call(api, "list_platform", ADMIN);
        assert.deepEqual(res.body.pin, { k3s: "v1.35.10+k3s1", flux: "2.9.6",
            release: "8.0.0" });
        assert.equal(res.body.release.running, "8.0.0");
        /* The readiness checks see every cluster, not only these. */
        assert.equal(seen, 3);

        const clusters = res.body.clusters;
        assert.deepEqual(clusters.map(c => [c.uuid, c.manage]),
            [[C1, true], [C2, false]]);
        const [one] = clusters;
        assert.equal(one.state.status, "stepping");
        assert.equal(one.settings.mode, "follow");
        assert.deepEqual(one.flux, { version: "2.8.8" });
        assert.equal(one.reported, "2026-12-02T10:00:00Z");
        assert.deepEqual(Object.keys(one.hosts[0]).sort(),
            ["control_plane", "hostname", "k8s_version", "ready"]);
        assert.equal(JSON.stringify(res.body).includes("secret"), false);
    });

    test("is empty before the first check", async () => {
        const { api } = setup();
        const res = await call(api, "list_platform", ADMIN);
        assert.deepEqual(res.body, { pin: null, release: null, central: null,
            clusters: [] });
    });
});

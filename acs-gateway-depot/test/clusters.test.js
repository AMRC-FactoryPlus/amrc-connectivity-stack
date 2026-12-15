/*
 * ACS Gateway Depot
 * Tests for enrolling edge clusters with the Cluster Manager.
 * Copyright 2026 University of Sheffield AMRC
 */

import assert       from "node:assert/strict";
import { test }     from "node:test";

import { Clusters }     from "../lib/clusters.js";
import { DepotError }   from "../lib/errors.js";

/* A Clusters whose Cluster Manager answers each call with the next
 * entry in replies: a status, or "down" for a failed connection. */
function clusters_with (replies) {
    const calls = [];
    const fplus = {
        ConfigDB:   {},
        debug:      { bound: () => () => {} },
        Fetch: {
            fetch: async (opts) => {
                calls.push(opts);
                const reply = replies.shift() ?? "down";
                if (reply == "down") throw new TypeError("fetch failed");
                return {
                    status: reply,
                    json:   async () => ({ token: "tok", bootstrap: "boot" }),
                };
            },
        },
    };
    return { clusters: new Clusters({ fplus }), calls };
}

test("enrolling tries again when the Cluster Manager cannot be reached", async () => {
    const { clusters, calls } = clusters_with(["down", "down", 404, 200]);
    const res = await clusters.enrol("uuid", 1000, 1);
    assert.deepEqual(res, { token: "tok", bootstrap: "boot" });
    assert.equal(calls.length, 4);
});

test("a Cluster Manager that stays unreachable is reported as unreachable", async () => {
    const { clusters } = clusters_with([]);
    await assert.rejects(clusters.enrol("uuid", 20, 1), e =>
        e instanceof DepotError && /could not reach the Cluster Manager/.test(e.message));
});

test("a cluster that never gets ready is reported as not ready in time", async () => {
    const { clusters } = clusters_with(Array(1000).fill(404));
    await assert.rejects(clusters.enrol("uuid", 20, 1), e =>
        e instanceof DepotError && /did not finish preparing/.test(e.message));
});

test("a refusal is not retried", async () => {
    const { clusters, calls } = clusters_with([500, 200]);
    await assert.rejects(clusters.enrol("uuid", 1000, 1), e =>
        e instanceof DepotError && /status 500/.test(e.message));
    assert.equal(calls.length, 1);
});

test("a cluster's hosts are the ones it reports and the ones deployments are pinned to", async () => {
    const configs = {
        "bdb13634-0b3d-4e38-a065-9d88c12ee78d/c1": { name: "Cell_7" },
        "747a62c9-1b66-4a2e-8dd9-0b70a91b6b75/c1": { hosts: [
            { hostname: "fpcgw-lead", ready: true, control_plane: true },
            { hostname: "fpcgw-w1", ready: false, control_plane: false },
        ] },
        "f2b9417a-ef7f-421f-b387-bb8183a48cdb/d1": { cluster: "c1", hostname: "fpcgw-w1" },
        "f2b9417a-ef7f-421f-b387-bb8183a48cdb/d2": { cluster: "c1", hostname: "fpcgw-gone" },
        "f2b9417a-ef7f-421f-b387-bb8183a48cdb/d3": { cluster: "c1" },
    };
    const searched = [];
    const fplus = {
        debug:      { bound: () => () => {} },
        ConfigDB:   {
            get_config: async (app, obj) => configs[`${app}/${obj}`],
            search:     async (opts) => {
                searched.push(opts);
                return ["d1", "d2", "d3"];
            },
        },
    };
    const clusters = new Clusters({ fplus });

    const got = await clusters.hosts_of("c1");
    assert.equal(got.name, "Cell_7");
    assert.deepEqual(got.hosts, [
        { hostname: "fpcgw-gone", reported: false, ready: false, control_plane: false, deployments: 1 },
        { hostname: "fpcgw-lead", reported: true, ready: true, control_plane: true, deployments: 0 },
        { hostname: "fpcgw-w1", reported: true, ready: false, control_plane: false, deployments: 1 },
    ]);
    assert.deepEqual(searched[0].query, { cluster: "c1" });
    assert.equal(await clusters.hosts_of("nope"), null);
});

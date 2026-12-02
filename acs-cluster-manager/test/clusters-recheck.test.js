/*
 * ACS Cluster Manager
 * Tests for reading cluster configs when change notifications stop
 * Copyright 2026 University of Sheffield AMRC
 */

import assert           from "node:assert/strict";
import { describe, test } from "node:test";

import Imm  from "immutable";
import rx   from "rxjs";

import { Clusters }     from "../lib/clusters.js";
import { Edge }         from "../lib/uuids.js";

const debug = { bound: () => () => {} };

/* A ConfigDB whose change notifications we drive by hand. `deaf`
 * stops them, as a notify connection can. */
function fake_cdb (configs) {
    const notify = new rx.Subject();
    return {
        configs, notify,
        search_app: app => {
            assert.equal(app, Edge.App.Cluster);
            return notify;
        },
        list_configs: async () => [...configs.keys()],
        get_config: async (app, uuid) => configs.get(uuid),
    };
}

function clusters_for (cdb) {
    return new Clusters({ fplus: { debug, ConfigDB: cdb }, recheck: 10 });
}

const next = (seq, n = 1) => rx.firstValueFrom(seq.pipe(rx.take(n), rx.toArray()));

describe("following cluster configs", () => {
    test("a cluster added while notifications have stopped is found", async () => {
        const configs = new Map([["c1", { name: "One" }]]);
        const cdb = fake_cdb(configs);
        const seq = clusters_for(cdb)._init_clusters(cdb);

        const first = next(seq);
        cdb.notify.next(Imm.Map([["c1", { name: "One" }]]));
        assert.deepEqual([...(await first)[0].keys()], ["c1"]);

        /* No notification for this one. */
        const later = next(seq);
        configs.set("c2", { name: "Two" });
        assert.deepEqual([...(await later)[0].keys()].sort(), ["c1", "c2"]);
    });

    test("a deleted cluster is noticed without a notification", async () => {
        const configs = new Map([["c1", { name: "One" }], ["c2", { name: "Two" }]]);
        const cdb = fake_cdb(configs);
        const seq = clusters_for(cdb)._init_clusters(cdb);

        const first = next(seq);
        cdb.notify.next(Imm.Map(configs));
        await first;

        const later = next(seq);
        configs.delete("c2");
        assert.deepEqual([...(await later)[0].keys()], ["c1"]);
    });

    test("a recheck that finds nothing new emits nothing", async () => {
        const configs = new Map([["c1", { name: "One" }]]);
        const cdb = fake_cdb(configs);
        const seen = [];
        const sub = clusters_for(cdb)._init_clusters(cdb)
            .subscribe(m => seen.push(m));
        cdb.notify.next(Imm.Map(configs));
        await new Promise(r => setTimeout(r, 60));
        sub.unsubscribe();
        assert.equal(seen.length, 1);
    });
});

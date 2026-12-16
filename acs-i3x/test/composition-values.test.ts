/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * Cached values of compositions. With maxDepth 0 a composition's cached
 * value is every UNS value in its whole subtree. A device can have
 * tens of thousands of metrics, so they are read with one ordered query
 * and streamed to the client, never built in memory. (A level of the
 * ISA-95 hierarchy is not a composition: in i3X a value read never
 * follows HasChildren.)
 * Other depths stop the walk where the InfluxDB read stops. These tests check the order and
 * the bytes against the recursive walk the cache used to do, and that
 * a slow client holds the read back.
 */

import { jest } from "@jest/globals";
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";

import { APIv1 } from "../lib/api-v1.js";
import { ObjectTree } from "../lib/object-tree.js";
import { TestObjectTree } from "./helpers/isa95.js";
import { ValueCache } from "../lib/value-cache.js";
import { I3xStore } from "../lib/store.js";
import { History } from "../lib/history.js";
import { RelType } from "../lib/constants.js";
// @ts-ignore - plain ESM benchmark fixture
import { pipelineSnapshot, deviceUuid } from "../bench/dataset.mjs";
import { allowAll } from "./helpers/allow-all.js";

/* `wide` gives every device that many extra metrics of its own, for a
 * composition with tens of thousands of components. */
function stack(devices: number, store = new I3xStore(), wide = 0) {
    const tree = new TestObjectTree({ namespaceName: "NS", namespaceUri: "urn:ns", store });
    tree.refreshFromSnapshot(pipelineSnapshot(devices, wide));
    tree.setReady();
    const valueCache = new ValueCache({ objectTree: tree, store, staleThreshold: 60_000 });
    return { store, tree, valueCache };
}

/* A value for every leaf, filed under its parent, in a scrambled
 * first-seen order; some came from InfluxDB. Every leaf has a value, so
 * every composition is complete and uses all of them. */
function fill(s: ReturnType<typeof stack>, pad = 0) {
    s.store.prepare(`
        insert into last_value (element_id, anchor, device_uuid, value_json, timestamp, quality, source)
        select o.element_id, o.parent_id, m.top_level,
            json_quote(printf('%d%s', o.seq, substr(hex(zeroblob(?)), 1, ?))),
            printf('2026-10-05T12:%02d:%02dZ', o.seq % 60, (o.seq * 7) % 60), 'Good',
            case when o.seq % 11 = 0 then 'influx' else 'uns' end
        from object o join metric_meta m on m.element_id = o.element_id
        order by (o.seq * 7919) % 1009, o.seq
    `).run(pad, pad);
}

/* What the cache returns: the recursive walk over the tree, over every
 * stored value (the compositions are complete). */
/* The first device: the composition these tests read. */
const DEVICE: string = deviceUuid(0);

function oldValue(s: ReturnType<typeof stack>, id: string) {
    const components = (s.valueCache as any).collectChildValues(id, 0, 1, true) as Record<string, any> | null;
    if (!components) return null;
    const ts = Object.values(components).reduce(
        (best: string, c: any) => (c.timestamp > best ? c.timestamp : best), "");
    return { elementId: id, isComposition: true, value: null, quality: "GoodNoData", timestamp: ts, components };
}

function app(s: ReturnType<typeof stack>, maxDepthCap = 0) {
    const api = new APIv1({ access: allowAll,
        maxDepthCap,
        objectTree: s.tree, valueCache: s.valueCache,
        history: {
            getValues: async () => new Map(),
            getCompositionValue: async () => null,
            getCurrentValue: async () => null,
        } as any,
        subscriptions: {} as any,
    });
    const a = express();
    a.use(express.json());
    a.use((req, _res, next) => { (req as any).auth = "p@R"; next(); });
    a.use("/v1", api.routes);
    return a;
}

describe("composition values from the cache", () => {
    it("are exactly the old recursive walk, for every composition", () => {
        const s = stack(40);
        fill(s);
        const compositions = s.tree.getObjects().filter(o => o.isComposition);
        expect(compositions.length).toBeGreaterThan(150);
        /* A level organises devices; it is not a composition of them. */
        const level = s.tree.getObjects({ root: true })[0];
        expect(level.isComposition).toBe(false);
        expect(s.valueCache.getValue(level.elementId)).toBeNull();
        let checked = 0;
        for (const o of compositions) {
            const want = oldValue(s, o.elementId);
            const got = s.valueCache.getValue(o.elementId);
            expect(JSON.stringify(got)).toBe(JSON.stringify(want));
            if (want) checked++;
        }
        expect(checked).toBeGreaterThan(100);
        // Leaves are unchanged, InfluxDB rows included.
        const leaf = s.tree.getObjects().find(o => !o.isComposition && o.typeElementId !== "isa95-level")!;
        expect(s.valueCache.getValue(leaf.elementId)!.isComposition).toBe(false);
    });

    it("are sent byte for byte as built in memory, by the value route", async () => {
        const s = stack(40);
        fill(s);
        const a = app(s);
        const root = DEVICE;
        const device: string = deviceUuid(1);
        const leaf = s.tree.getObjects().find(o => !o.isComposition && o.typeElementId !== "isa95-level")!.elementId;

        const one = await request(a).post("/v1/objects/value").send({ elementIds: [root], maxDepth: 0 });
        expect(one.text).toBe(JSON.stringify({ success: true,
            results: [{ success: true, elementId: root, result: oldValue(s, root) }] }));
        expect(one.headers["content-type"]).toBe("application/json; charset=utf-8");

        const ids = [root, leaf, "no-such-id", device, root];
        const many = await request(a).post("/v1/objects/value").send({ elementIds: ids, maxDepth: 0 });
        const results = ids.map(id => {
            const v = id === leaf ? s.valueCache.getValue(leaf) : id === "no-such-id" ? null : oldValue(s, id);
            return v
                ? { success: true, elementId: id, result: v }
                : { success: false, elementId: id, responseDetail: { title: "Not Found", status: 404, detail: `Element not found: ${id}` } };
        });
        expect(many.text).toBe(JSON.stringify({ success: false, results }));
    });

    it("are read as they are sent: a slow client holds the read back", async () => {
        const dir = mkdtempSync(join(tmpdir(), "i3x-comp-"));
        const store = new I3xStore({ path: join(dir, "i3x.db") });
        const server = http.createServer();
        try {
            const s = stack(2, store, 20_000);
            fill(s, 200);
            const root = DEVICE;
            const want = JSON.stringify({ success: true,
                results: [{ success: true, elementId: root, result: oldValue(s, root) }] });
            const total = Object.keys(oldValue(s, root)!.components).length;

            /* Count the component rows each snapshot reader reads. The
             * first reader is the pass that works out the head; the
             * second feeds the body. */
            const reads: number[] = [];
            const open = store.openReader.bind(store);
            store.openReader = () => {
                const r: any = open();
                const n = reads.push(0) - 1;
                const prep = r.prepare.bind(r);
                r.prepare = (sql: string) => {
                    const st = prep(sql);
                    if (!sql.includes("from last_value")) return st;
                    const all = st.all.bind(st);
                    st.all = (...args: any[]) => { const rows = all(...args); reads[n] += rows.length; return rows; };
                    return st;
                };
                return r;
            };
            const getValue = jest.spyOn(s.valueCache, "getValue");

            server.on("request", app(s)).listen(0);
            await new Promise(r => server.once("listening", r));
            const port = (server.address() as AddressInfo).port;
            const res = await new Promise<http.IncomingMessage>(r =>
                http.request({ port, method: "POST", path: "/v1/objects/value",
                    headers: { "Content-Type": "application/json" } }, r)
                    .end(JSON.stringify({ elementIds: [root], maxDepth: 0 })));
            res.pause();
            await new Promise(r => setTimeout(r, 300));
            expect(reads).toHaveLength(2);
            expect(reads[0]).toBe(total);
            expect(reads[1]).toBeGreaterThan(0);
            expect(reads[1]).toBeLessThan(total);

            const chunks: Buffer[] = [];
            res.on("data", c => chunks.push(c));
            res.resume();
            await new Promise(r => res.on("end", r));
            expect(reads[1]).toBe(total);
            expect(Buffer.concat(chunks).toString()).toBe(want);
            // The route never built the whole value.
            expect(getValue).not.toHaveBeenCalled();
        } finally {
            server.close();
            store.close();
            rmSync(dir, { recursive: true, force: true });
        }
    }, 60_000);
});

describe("composition values to a depth", () => {
    /* The leaves InfluxDB would read to this depth: the cache must
     * answer for the same ones. */
    const leaves = (s: ReturnType<typeof stack>, id: string, depth: number) =>
        s.tree.getDescendantLeafIds(id, depth).sort();

    it("stop where the InfluxDB read stops", async () => {
        const s = stack(40);
        fill(s);
        const a = app(s);
        const root = DEVICE;
        const all = leaves(s, root, 0).length;
        let last = 0;
        for (const depth of [1, 2, 3, 4, 0]) {
            const r = await request(a).post("/v1/objects/value")
                .send({ elementIds: [root], maxDepth: depth });
            const got = Object.keys(r.body.results[0].result?.components ?? {}).sort();
            expect(got).toEqual(leaves(s, root, depth));
            expect(got.length).toBeGreaterThanOrEqual(last);
            last = got.length;
        }
        expect(last).toBe(all);
    });

    it("default to the direct leaves", async () => {
        const s = stack(40);
        fill(s);
        const a = app(s);
        /* A composition with leaves of its own and compositions below. */
        const id = s.tree.getObjects().find(o => o.isComposition
            && leaves(s, o.elementId, 1).length > 0
            && leaves(s, o.elementId, 0).length > leaves(s, o.elementId, 1).length)!.elementId;
        const many = await request(a).post("/v1/objects/value").send({ elementIds: [id] });
        expect(Object.keys(many.body.results[0].result.components).sort()).toEqual(leaves(s, id, 1));
        const one = await request(a).post("/v1/objects/value").send({ elementIds: [id], maxDepth: 1 });
        expect(one.body.results[0].result).toEqual(many.body.results[0].result);
    });

    it("refuse a body maxDepth that is not a non-negative integer", async () => {
        const s = stack(4);
        fill(s);
        const root = DEVICE;
        for (const bad of [-1, 1.5, "1", "", "deep", "0x10", true, [1], {}]) {
            const r = await request(app(s)).post("/v1/objects/value")
                .send({ elementIds: [root], maxDepth: bad });
            expect(r.status).toBe(400);
        }
    });

    it("are clamped with a 206 when the whole subtree is asked for past a cap", async () => {
        const s = stack(40);
        fill(s);
        const a = app(s, 2);
        /* Leaves within the cap and more below it. */
        const id = s.tree.getObjects().find(o => o.isComposition
            && leaves(s, o.elementId, 2).length > 0
            && leaves(s, o.elementId, 0).length > leaves(s, o.elementId, 2).length)!.elementId;
        const many = await request(a).post("/v1/objects/value").send({ elementIds: [id], maxDepth: 0 });
        expect(many.status).toBe(206);
        expect(Object.keys(many.body.results[0].result.components).sort()).toEqual(leaves(s, id, 2));
        expect(many.body.responseDetail.status).toBe(206);
        const within = await request(a).post("/v1/objects/value").send({ elementIds: [id], maxDepth: 2 });
        expect(within.status).toBe(200);
        expect(within.body).not.toHaveProperty("responseDetail");
    });
});

/* These measure how long the event loop stalls, which depends on the
 * machine: a shared CI runner can fail them on any run. Run them on a
 * known machine with I3X_TIMING_TESTS=1. */
const timing = process.env.I3X_TIMING_TESTS ? it : it.skip;

describe("long reads and the event loop", () => {
    /* The longest gap between turns of the event loop while `work`
     * runs, from a timer that should fire every 2 ms. */
    async function longestStall(work: () => Promise<unknown>): Promise<number> {
        let last = performance.now(), worst = 0;
        const t = setInterval(() => {
            const now = performance.now();
            worst = Math.max(worst, now - last);
            last = now;
        }, 2);
        try {
            await work();
        } finally {
            clearInterval(t);
        }
        // Work that never let the timer fire is one long stall.
        return Math.max(worst, performance.now() - last);
    }

    timing("a large composition value and a full GET /objects never stall it for long", async () => {
        const dir = mkdtempSync(join(tmpdir(), "i3x-stall-"));
        const store = new I3xStore({ path: join(dir, "i3x.db") });
        try {
            const s = stack(2, store, 60_000);
            fill(s, 40);
            // Commit the setup now, so the reads below do not pay for it.
            store.commit();
            const a = app(s);
            const root = DEVICE;
            const total = Object.keys(oldValue(s, root)!.components).length;
            expect(total).toBeGreaterThan(50_000);

            /* A raw client that only collects bytes: parsing a large
             * body in this process would stall the loop itself. */
            const server = http.createServer(a).listen(0);
            await new Promise(r => server.once("listening", r));
            const port = (server.address() as AddressInfo).port;
            const call = (path: string, body?: object) => new Promise<Buffer[]>((resolve, reject) => {
                http.request({ port, path, method: body ? "POST" : "GET",
                    headers: { "Content-Type": "application/json" } }, res => {
                    const chunks: Buffer[] = [];
                    res.on("data", c => chunks.push(c));
                    res.on("end", () => resolve(chunks));
                }).on("error", reject).end(body ? JSON.stringify(body) : undefined);
            });
            let chunks: Buffer[] = [];
            let valueStall = 0, objectsStall = 0, relatedStall = 0;
            try {
                valueStall = await longestStall(async () => {
                    chunks = await call("/v1/objects/value", { elementIds: [root], maxDepth: 0 });
                });
                objectsStall = await longestStall(() => call("/v1/objects"));
                relatedStall = await longestStall(() => call("/v1/objects/related", { elementIds: [root] }));
            } finally {
                server.close();
            }
            expect(Buffer.concat(chunks).toString()).toBe(JSON.stringify({ success: true,
                results: [{ success: true, elementId: root, result: oldValue(s, root) }] }));
            console.log(`longest stall at 120,000 components: composition value ${valueStall.toFixed(0)} ms, `
                + `GET /objects ${objectsStall.toFixed(0)} ms, related ${relatedStall.toFixed(0)} ms`);
            // Each step is a few small queries and pauses every 20 ms;
            // allow for a slow, busy test machine.
            expect(valueStall).toBeLessThan(150);
            expect(objectsStall).toBeLessThan(150);
            expect(relatedStall).toBeLessThan(150);
        } finally {
            store.close();
            rmSync(dir, { recursive: true, force: true });
        }
    }, 120_000);
});

describe("paged tree reads", () => {
    it("iterateDescendantLeafIds and iterateRelated give exactly the old lists", () => {
        const s = stack(60);
        const leaf = s.tree.getObjects().find(o => !o.isComposition && o.typeElementId !== "isa95-level" && o.parentId !== "/")!;
        for (const o of s.tree.getObjects().filter(o => o.isComposition)) {
            for (const depth of [0, 1, 2, 3])
                expect([...s.tree.iterateDescendantLeafIds(o.elementId, depth)].filter(x => x !== null))
                    .toEqual(s.tree.getDescendantLeafIds(o.elementId, depth));
            for (const rt of [undefined, RelType.HasParent, RelType.HasChildren])
                expect([...s.tree.iterateRelated(o.elementId, rt, 7)]).toEqual(s.tree.getRelated(o.elementId, rt));
        }
        expect([...s.tree.iterateRelated(leaf.elementId)]).toEqual(s.tree.getRelated(leaf.elementId));
        expect([...s.tree.iterateRelated("no-such-id")]).toEqual([]);
    });

    timing("expanding a whole fleet to leaves for InfluxDB does not stall the event loop", async () => {
        const s = stack(2, undefined, 60_000);
        s.store.commit();
        const history = new History({ influxUrl: "http://influx.invalid", influxToken: "", influxOrg: "o",
            influxBucket: "b", objectTree: s.tree, valueCache: s.valueCache });
        let leaves = 0;
        (history as any).queryApi = { collectRows: async () => [] };
        const getMetricMeta = s.tree.getMetricMeta.bind(s.tree);
        jest.spyOn(s.tree, "getMetricMeta").mockImplementation((id: string) => { leaves++; return getMetricMeta(id); });
        const root = DEVICE;

        let last = performance.now(), worst = 0;
        const t = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; }, 2);
        let got: any;
        try {
            got = await history.getValues([root], 0);
        } finally {
            clearInterval(t);
        }
        worst = Math.max(worst, performance.now() - last);
        console.log(`expanding ${leaves} leaves: longest stall ${worst.toFixed(0)} ms`);
        expect(leaves).toBeGreaterThan(50_000);
        expect(got.get(root)).toBeNull();
        expect(worst).toBeLessThan(150);
    }, 120_000);
});


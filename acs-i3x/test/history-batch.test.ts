/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * History reads for many elements and many readers: a request plans
 * its elements with one count per chunk of ids, falling back to one
 * count per id when a chunk's count fails; a client can read on past
 * the values limit without losing values that share a timestamp; and
 * identical requests running at the same time share their InfluxDB
 * work, only between callers with the same grants, without one slow
 * or departed client holding up the others.
 */

import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { RequestTimedOutError } from "@influxdata/influxdb-client";

import { History } from "../lib/history.js";
import { APIv1 } from "../lib/api-v1.js";
import type { Grants } from "../lib/access.js";
import type { ObjectTree } from "../lib/object-tree.js";
import type { I3xVqt } from "../lib/types/i3x.js";
import { batchLeaves, countQueryApi, csvTransport } from "./helpers/influx-csv.js";

const T0 = Date.parse("2026-11-01T00:00:00Z");
const START = "2026-11-01T00:00:00Z";
const END = "2026-11-02T00:00:00Z";

/* Leaves m0 to m99, each its own measurement, and "pair", a leaf
 * whose values are in two series. */
const IDS = Array.from({ length: 100 }, (_, i) => `m${i}`);

function tree(): ObjectTree {
    const known = (id: string) => IDS.includes(id) || id === "pair";
    return {
        isReady: () => true,
        getObject: (id: string) => known(id)
            ? { elementId: id, isComposition: false, parentId: null } : undefined,
        getMetricMeta: (id: string) => known(id) ? {
            topLevelInstanceUuid: "dev", metricPath: "", metricName: id.toUpperCase(),
            sparkplugType: "Double", typeSuffix: "d",
        } : undefined,
        unsDeviceSegment: () => "dev",
    } as unknown as ObjectTree;
}

type Row = { _value: unknown; _time: string };

/* `n` rows a second apart, numbered from `from`. */
function rows(n: number, from = 0): Row[] {
    return Array.from({ length: n }, (_, i) => ({
        _value: from + i,
        _time: new Date(T0 + (from + i) * 1000).toISOString(),
    }));
}
const vqts = (r: Row[]): I3xVqt[] =>
    r.map(x => ({ value: x._value, quality: "Good", timestamp: x._time }));

/* An RFC 3339 UTC time as nanoseconds, to compare at full precision. */
function ns(time: string): bigint {
    const m = /^(.*T\d\d:\d\d:\d\d)(?:\.(\d+))?Z$/.exec(time)!;
    return BigInt(Date.parse(m[1] + "Z")) * 1_000_000n + BigInt((m[2] ?? "").padEnd(9, "0").slice(0, 9));
}

/* The rows of `all` within the query's range: start included, stop not. */
function inRange(q: string, all: Row[]): Row[] {
    const m = /range\(start: ([^,]+), stop: ([^)]+)\)/.exec(q)!;
    const [a, b] = [ns(m[1]), ns(m[2])];
    return all.filter(r => ns(r._time) >= a && ns(r._time) < b);
}

const elementOf = (q: string) => /_measurement"\] == "(\w+):d"/.exec(q)?.[1].toLowerCase();

/** A gate tests open when they choose, to hold queries in flight. */
function gate() {
    let open!: () => void;
    const p = new Promise<void>(r => { open = r; });
    return { wait: () => p, open };
}

interface Fake {
    /** Each element's rows; the default is 5 rows numbered by index. */
    rows?: (id: string, q: string) => Row[];
    /** The series a count query sees, as for countQueryApi. */
    series?: (q: string) => Array<Record<string, unknown>> | undefined;
    /** Called with each count query before it is answered. */
    onCount?: (q: string) => Promise<void> | void;
    /** Called with each read query before it is answered. */
    onRead?: (q: string) => Promise<void> | void;
    historyMaxValues?: number;
    historyPlanChunk?: number;
    influxConcurrency?: number;
}

function makeHistory(f: Fake = {}) {
    const data = (q: string) => {
        const id = elementOf(q);
        if (!id) return [];
        return inRange(q, f.rows ? f.rows(id, q) : rows(5, IDS.indexOf(id) * 100));
    };
    const history = new History({
        influxUrl: "http://influx.invalid", influxToken: "", influxOrg: "o", influxBucket: "b",
        objectTree: tree(), historyMaxValues: f.historyMaxValues ?? 10_000,
        historyPlanChunk: f.historyPlanChunk, influxConcurrency: f.influxConcurrency,
    });
    const reads: string[] = [];
    (history as any).streamTransport = csvTransport(async q => {
        reads.push(q);
        await f.onRead?.(q);
        return data(q);
    }, { chunkSize: 4096 });
    const counts: string[] = [];
    const api = countQueryApi(data, f.series);
    (history as any).queryApi = {
        collectRows: async (q: string) => {
            counts.push(q);
            await f.onCount?.(q);
            return api.collectRows(q);
        },
    };
    return { history, reads, counts };
}

/* Each caller's grants by the principal in the x-user header. */
const GRANTS: Record<string, Grants> = {
    "ann@R": { all: false, targets: new Set(["dev", "cell-1"]) },
    "bob@R": { all: false, targets: new Set(["dev", "cell-1"]) },
    "cat@R": { all: false, targets: new Set(["dev"]) },
    "root@R": { all: true, targets: new Set() },
};
const access = {
    grants: async (p: unknown) => GRANTS[String(p)] ?? GRANTS["ann@R"],
    visible: () => undefined,
};

function app(history: History, historyBufferValues?: number) {
    const a = express();
    a.use(express.json());
    a.use((req, _res, next) => { (req as any).auth = req.get("x-user") ?? "ann@R"; next(); });
    const api = new APIv1({ objectTree: tree(), access, history, historyBufferValues,
        valueCache: {} as any, subscriptions: {} as any });
    a.use("/v1", api.infoRoute);
    a.use("/v1", api.routes);
    return { app: a, inflight: (api as any).historyInFlight };
}

const SEMAPHORE = (h: History) => (h as any).semaphore;

/* Poll, without sitting on time, until `done` or the bound runs out. */
async function until(done: () => boolean, tries = 500): Promise<void> {
    for (let i = 0; i < tries && !done(); i++) await new Promise(r => setTimeout(r, 2));
}

const post = (a: express.Express, body: object, user = "ann@R") =>
    request(a).post("/v1/objects/history").set("x-user", user).send(body).then(r => r);

describe("History.planHistoryBatch", () => {
    it("plans many leaves with one count, each from its own rows", async () => {
        const { history, counts } = makeHistory({
            rows: (id) => rows(id === "m1" ? 30 : 5),
            series: q => elementOf(q) === "pair"
                ? [{ _value: 3, unit: "degC" }, { _value: 4 }]
                : undefined,
            historyMaxValues: 20,
        });
        const plans = await history.planHistoryBatch(["m0", "m1", "m2", "pair", "nope"], START, END);
        expect(counts).toHaveLength(1);
        expect(batchLeaves(counts[0])).toHaveLength(4);
        expect(plans.get("m0")).toEqual({ count: 5, truncated: false, series: [{}] });
        expect(plans.get("m1")).toEqual({ count: 30, truncated: true, series: [{}] });
        expect(plans.get("pair")).toEqual({ count: 7, truncated: false,
            series: [{ unit: "degC" }, { unit: "" }] });
        expect(plans.get("nope")).toBeNull();
        /* The same plans the one-leaf count makes. */
        for (const id of ["m0", "m1", "pair"])
            expect(plans.get(id)).toEqual(await history.planHistory(id, START, END));
    });

    it("filters each leaf on its measurement, device and path, with quoting", async () => {
        const { history, counts } = makeHistory();
        const meta = (history as any).objectTree.getMetricMeta;
        (history as any).objectTree.getMetricMeta = (id: string) =>
            id === "m0" ? { ...meta(id), metricName: `a"b` } : meta(id);
        await history.planHistoryBatch(["m0", "m1"], START, END);
        expect(counts[0].split("\n")).toEqual([
            `from(bucket: "b")`,
            `  |> range(start: ${START}, stop: ${END})`,
            `  |> filter(fn: (r) => (r["_measurement"] == "a\\"b:d" and r["topLevelInstance"] == "dev"`
                + ` and r["path"] == "dev") or (r["_measurement"] == "M1:d"`
                + ` and r["topLevelInstance"] == "dev" and r["path"] == "dev"))`,
            `  |> filter(fn: (r) => r["_field"] == "value")`,
            `  |> count()`,
        ]);
    });
});

describe("Planning a history request in chunks", () => {
    it("plans 100 ids with 5 counts, at most 2 at a time", async () => {
        let running = 0, most = 0;
        const { history, counts, reads } = makeHistory({
            onCount: async () => {
                most = Math.max(most, ++running);
                for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
                running--;
            },
        });
        const res = await post(app(history).app, { elementIds: IDS, startTime: START, endTime: END });
        expect(res.status).toBe(200);
        expect(counts).toHaveLength(5);
        for (const q of counts) expect(batchLeaves(q)).toHaveLength(20);
        expect(most).toBe(2);
        expect(reads).toHaveLength(100);
        expect(res.body.results.map((r: any) => r.result.values)).toEqual(
            IDS.map((_, i) => vqts(rows(5, i * 100))));
    });

    it("plans each id of a chunk on its own when the chunk's count fails", async () => {
        const { history, counts } = makeHistory({
            onCount: q => {
                if (batchLeaves(q)) throw new Error("InfluxDB: out of memory");
                if (elementOf(q) === "m3") throw new Error("InfluxDB: m3 is broken");
            },
            historyPlanChunk: 5,
        });
        const ids = IDS.slice(0, 10);
        const res = await post(app(history).app, { elementIds: ids, startTime: START, endTime: END });
        expect(res.status).toBe(200);
        /* Two failed chunk counts, then one count per id. */
        expect(counts.filter(q => batchLeaves(q))).toHaveLength(2);
        expect(counts.filter(q => !batchLeaves(q))).toHaveLength(10);
        expect(res.body.success).toBe(false);
        res.body.results.forEach((r: any, i: number) => {
            if (i === 3) {
                expect(r).toMatchObject({ success: false, elementId: "m3",
                    responseDetail: { status: 500, detail: "InfluxDB: m3 is broken" } });
            } else {
                expect(r).toEqual({ success: true, elementId: ids[i],
                    result: { isComposition: false, values: vqts(rows(5, i * 100)) } });
            }
        });
    });

    it("plans each id on its own when a chunk's count times out", async () => {
        let timeouts = 0;
        const { history, counts } = makeHistory({
            onCount: q => {
                if (batchLeaves(q) && batchLeaves(q)!.some(l => l.measurement === "M4:d")) {
                    timeouts++;
                    throw new RequestTimedOutError();
                }
            },
            historyPlanChunk: 4,
        });
        const ids = IDS.slice(0, 8);
        const res = await post(app(history).app, { elementIds: ids, startTime: START, endTime: END });
        expect(res.status).toBe(200);
        expect(timeouts).toBe(1);
        /* The first chunk in one count; the second, timed out, per id. */
        expect(counts).toHaveLength(1 + 1 + 4);
        expect(res.body.results.map((r: any) => r.result.values)).toEqual(
            ids.map((_, i) => vqts(rows(5, i * 100))));
    });

    it("still refuses the request whole when the queue is full", async () => {
        const { history, counts } = makeHistory({ influxConcurrency: 1 });
        (history as any).semaphore = new (SEMAPHORE(history).constructor)(1, { maxWaiting: 0 });
        const release = await SEMAPHORE(history).acquire();
        const res = await post(app(history).app, { elementIds: IDS.slice(0, 30), startTime: START, endTime: END });
        expect(res.status).toBe(503);
        expect(res.headers["retry-after"]).toBe("5");
        expect(counts).toHaveLength(0);
        release();
    });
});

describe("Reading on past the values limit", () => {
    /*
     * "pair" has two series, as a leaf does after its unit changed. 25
     * values of series A fall within one millisecond, a nanosecond
     * apart, and series B has a value at the same instant as every
     * fifth of them. The limit is 10 values a read.
     */
    const at = (i: number) => `2026-11-01T00:00:01.000000${String(100 + i).padStart(3, "0")}Z`;
    const A: Row[] = Array.from({ length: 25 }, (_, i) => ({ _value: `a${i}`, _time: at(i) }));
    const B: Row[] = Array.from({ length: 5 }, (_, i) => ({ _value: `b${i}`, _time: at(i * 5) }));
    const fake: Fake = {
        rows: (id, q) => id !== "pair" ? [] : q.includes(`r["unit"] == "B"`) ? B : A,
        series: q => elementOf(q) === "pair"
            ? [{ _value: inRange(q, A).length, unit: "A" }, { _value: inRange(q, B).length, unit: "B" }]
                .filter(s => s._value > 0)
            : undefined,
        historyMaxValues: 10,
    };

    async function readAll(a: express.Express, next: (last: I3xVqt[], seen: number) => string) {
        const got: I3xVqt[] = [];
        let start = START;
        let seen = 0;
        for (let pages = 0; pages < 20; pages++) {
            const res = await post(a, { elementIds: ["pair"], startTime: start, endTime: END });
            let values: I3xVqt[] = res.body.results[0].result.values;
            /* Leave out the values already received at the start. */
            if (start !== START) values = values.slice(seen);
            got.push(...values);
            if (res.status !== 206) return got;
            const last = got.at(-1)!.timestamp;
            seen = got.filter(v => v.timestamp === last).length;
            start = next(got, seen);
        }
        throw new Error("Did not finish");
    }

    it("gets every value once, reading on from the last timestamp inclusive", async () => {
        const { history } = makeHistory(fake);
        const { app: a } = app(history);
        const got = await readAll(a, g => g.at(-1)!.timestamp);
        expect(got.map(v => v.value).sort()).toEqual([...A, ...B].map(r => r._value).sort());
        expect(new Set(got.map(v => v.value)).size).toBe(30);
        /* In time order, series A before B at a shared instant. */
        const order = got.map(v => ns(v.timestamp));
        for (let i = 1; i < order.length; i++) expect(order[i] >= order[i - 1]).toBe(true);
    });

    it("loses values when a client reads on from a millisecond after the last value", async () => {
        const { history } = makeHistory(fake);
        const { app: a } = app(history);
        const got = await readAll(a, g => new Date(Date.parse(g.at(-1)!.timestamp) + 1).toISOString());
        expect(got.length).toBe(10);
    });

    it("tells the client to read on from the last timestamp, inclusive", async () => {
        const { history } = makeHistory(fake);
        const res = await post(app(history).app, { elementIds: ["pair"], startTime: START, endTime: END });
        expect(res.status).toBe(206);
        expect(res.body.responseDetail.detail).toContain(
            "asking again from the last timestamp it returned, which that read includes, "
            + "and leaving out the values already received at that timestamp");
    });
});

describe("Identical history requests at the same time", () => {
    const body = { elementIds: ["m0", "m1", "m2"], startTime: START, endTime: END };
    const want = [0, 1, 2].map(i => vqts(rows(5, i * 100)));

    it("share one count and one read per element", async () => {
        const counting = gate();
        const { history, counts, reads } = makeHistory({ onCount: counting.wait });
        const { app: a, inflight } = app(history);
        const all = Array.from({ length: 8 }, () => post(a, body));
        await until(() => counts.length === 1 && inflight.planning === 1);
        for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
        counting.open();
        const res = await Promise.all(all);
        for (const r of res) {
            expect(r.status).toBe(200);
            expect(r.body.results.map((x: any) => x.result.values)).toEqual(want);
        }
        expect(counts).toHaveLength(1);
        expect(reads).toHaveLength(3);
        expect(inflight.planning).toBe(0);
        expect(inflight.reading).toBe(0);
        expect(SEMAPHORE(history).running).toBe(0);
    });

    it("share between callers with the same grants only", async () => {
        const counting = gate();
        const { history, counts } = makeHistory({ onCount: counting.wait });
        const { app: a, inflight } = app(history);
        const users = ["ann@R", "bob@R", "cat@R", "root@R"];
        const all = users.map(u => post(a, body, u));
        /* ann and bob hold the same grants; cat and root differ. */
        await until(() => inflight.planning === 3);
        for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
        expect(inflight.planning).toBe(3);
        counting.open();
        for (const r of await Promise.all(all))
            expect(r.body.results.map((x: any) => x.result.values)).toEqual(want);
        expect(counts).toHaveLength(3);
    });

    it("do not share once the first has finished", async () => {
        const { history, counts, reads } = makeHistory();
        const { app: a } = app(history);
        await post(a, body);
        await post(a, body);
        expect(counts).toHaveLength(2);
        expect(reads).toHaveLength(6);
    });

    it("finish for every client when one goes away, and free every slot", async () => {
        const reading = gate();
        const { history, reads } = makeHistory({ onRead: reading.wait });
        const { app: a, inflight } = app(history);
        const server = http.createServer(a).listen(0);
        await new Promise(r => server.once("listening", r));
        const port = (server.address() as AddressInfo).port;

        const clients = Array.from({ length: 3 }, () => {
            const req = http.request({ port, method: "POST", path: "/v1/objects/history",
                headers: { "content-type": "application/json", "accept-encoding": "identity",
                    "x-user": "ann@R" } });
            req.on("error", () => {});
            req.end(JSON.stringify(body));
            const done = new Promise<{ status: number; text: string } | null>(resolve => {
                req.once("response", res => {
                    const chunks: Buffer[] = [];
                    res.on("data", c => chunks.push(c));
                    res.on("end", () => resolve({ status: res.statusCode!, text: Buffer.concat(chunks).toString() }));
                    res.on("error", () => resolve(null));
                    res.on("aborted", () => resolve(null));
                });
                req.once("close", () => setImmediate(() => resolve(null)));
            });
            return { req, done };
        });

        /* Every client waits on the same read of m0. */
        await until(() => reads.length >= 1 && inflight.reading >= 1);
        for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
        clients[0].req.destroy();
        await until(() => clients[0].req.destroyed);
        for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
        reading.open();

        const [gone, ...rest] = await Promise.all(clients.map(c => c.done));
        expect(gone).toBeNull();
        for (const r of rest) {
            expect(r!.status).toBe(200);
            expect(JSON.parse(r!.text).results.map((x: any) => x.result.values)).toEqual(want);
        }
        expect(reads).toHaveLength(3);
        await until(() => SEMAPHORE(history).running === 0 && inflight.reading === 0);
        expect(SEMAPHORE(history).running).toBe(0);
        expect(inflight.reading).toBe(0);
        server.close();
    });

    it("close the read when every client has gone", async () => {
        const reading = gate();
        let closed = 0;
        const { history, reads } = makeHistory({ onRead: reading.wait });
        const transport = (history as any).streamTransport;
        (history as any).streamTransport = {
            async *iterate(path: string, b: string, o: { signal: AbortSignal }) {
                o.signal.addEventListener("abort", () => { closed++; });
                yield* transport.iterate(path, b, o);
            },
        };
        const { inflight } = app(history);
        const open = () => inflight.read("k", (s: AbortSignal) =>
            history.streamHistory("m0", START, END, { signal: s }));
        const one = open();
        const two = open();
        /* The read has reached InfluxDB, and waits there. */
        await until(() => reads.length === 1);
        await one.close();
        expect(inflight.reading).toBe(1);
        expect(closed).toBe(0);
        const closing = two.close();
        /* Closed at once, before InfluxDB has answered. */
        expect(closed).toBe(1);
        reading.open();
        await closing;
        expect(inflight.reading).toBe(0);
        expect(SEMAPHORE(history).running).toBe(0);
    });

    it("let a slow client hold no slot while others read the same elements", async () => {
        const { history, reads } = makeHistory({ rows: id => rows(5000, IDS.indexOf(id) * 10_000) });
        const { app: a } = app(history);
        const server = http.createServer(a).listen(0);
        await new Promise(r => server.once("listening", r));
        const port = (server.address() as AddressInfo).port;
        const req = http.request({ port, method: "POST", path: "/v1/objects/history",
            headers: { "content-type": "application/json", "accept-encoding": "identity", "x-user": "ann@R" } });
        req.end(JSON.stringify(body));
        const res = await new Promise<http.IncomingMessage>(r => req.once("response", r));
        await new Promise(r => res.once("data", r));
        res.pause();

        const fast = await post(a, body);
        expect(fast.status).toBe(200);
        expect(fast.body.results.map((x: any) => x.result.values.length)).toEqual([5000, 5000, 5000]);
        await until(() => SEMAPHORE(history).running === 0);
        expect(SEMAPHORE(history).running).toBe(0);
        expect(reads.length).toBeLessThanOrEqual(6);
        res.resume();
        await new Promise(r => res.once("end", r));
        server.close();
    });
});

/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * i3X has a few InfluxDB query slots for the whole process (4 by
 * default). These tests check that history requests share them
 * fairly under load: a client that reads its response slowly holds
 * none, a request for many ids takes at most two places in the queue,
 * and a request that arrives when the queue is full is refused at once
 * with HTTP 503, a Retry-After header and the i3X error envelope.
 */

import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";

import { History } from "../lib/history.js";
import { routes } from "../lib/routes.js";
import type { ObjectTree } from "../lib/object-tree.js";
import type { I3xVqt } from "../lib/types/i3x.js";
import { countQueryApi, csvTransport } from "./helpers/influx-csv.js";

const T0 = Date.parse("2026-11-01T00:00:00Z");
const START = "2026-11-01T00:00:00Z";
const END = "2026-11-02T00:00:00Z";

/* Leaves m0 to m9, each its own measurement. */
const IDS = Array.from({ length: 10 }, (_, i) => `m${i}`);

function tree(): ObjectTree {
    return {
        isReady: () => true,
        getObject: (id: string) => IDS.includes(id)
            ? { elementId: id, isComposition: false, parentId: null } : undefined,
        getMetricMeta: (id: string) => IDS.includes(id) ? {
            topLevelInstanceUuid: "dev", metricPath: "", metricName: id.toUpperCase(),
            sparkplugType: "Double", typeSuffix: "d",
        } : undefined,
        unsDeviceSegment: () => "dev",
    } as unknown as ObjectTree;
}

const access = { grants: async () => ({}), visible: () => undefined };

function rows(n: number, from = 0): Array<{ _value: number; _time: string }> {
    return Array.from({ length: n }, (_, i) => ({
        _value: from + i,
        _time: new Date(T0 + (from + i) * 1000).toISOString(),
    }));
}
const vqts = (r: ReturnType<typeof rows>): I3xVqt[] =>
    r.map(x => ({ value: x._value, quality: "Good", timestamp: x._time }));

/** Every element holds `n` values, numbered by its index. */
function makeHistory(n: number, opts: { influxConcurrency?: number; historyQueueMax?: number; historyPlanChunk?: number } = {}) {
    const data = (q: string) => {
        const m = /_measurement"\] == "M(\d+):d"/.exec(q);
        return m ? rows(n, Number(m[1]) * 1_000_000) : [];
    };
    const history = new History({
        influxUrl: "http://influx.invalid", influxToken: "", influxOrg: "o", influxBucket: "b",
        objectTree: tree(), historyMaxValues: 10_000, ...opts,
    });
    const reads: string[] = [];
    const transport = csvTransport(q => { reads.push(q); return data(q); }, { chunkSize: 16 * 1024 });
    (history as any).streamTransport = transport;
    const counts: string[] = [];
    const countApi = countQueryApi(data);
    (history as any).queryApi = {
        collectRows: (q: string) => { counts.push(q); return countApi.collectRows(q); },
    };
    return { history, reads, counts };
}

function app(history: History, historyBufferValues?: number) {
    const a = express();
    a.use(express.json());
    a.use((req, _res, next) => { (req as any).auth = "test@REALM"; next(); });
    routes({ objectTree: tree(), access, history, historyBufferValues,
        valueCache: {} as any, subscriptions: {} as any })(a);
    return a;
}

const SEMAPHORE = (h: History) => (h as any).semaphore;

/* Poll, without sitting on time, until `done` or the bound runs out. */
async function until(done: () => boolean, tries = 500): Promise<void> {
    for (let i = 0; i < tries && !done(); i++) await new Promise(r => setTimeout(r, 5));
}

/**
 * Start a history request for `ids` against a real server, read its
 * first bytes, then stop reading, as a slow client does. Returns the
 * response and a way to read the rest.
 */
async function slowClient(a: express.Express, ids: string[]) {
    const server = http.createServer(a).listen(0);
    await new Promise(r => server.once("listening", r));
    const port = (server.address() as AddressInfo).port;
    const req = http.request({ port, method: "POST", path: "/v1/objects/history",
        headers: { "content-type": "application/json", "accept-encoding": "identity" } });
    req.end(JSON.stringify({ elementIds: ids, startTime: START, endTime: END }));
    const res = await new Promise<http.IncomingMessage>(r => req.once("response", r));
    const chunks: Buffer[] = [];
    let ended = false;
    res.on("end", () => { ended = true; });
    await new Promise(r => res.once("data", c => { chunks.push(c); r(null); }));
    res.pause();
    return {
        res,
        ended: () => ended,
        async rest(): Promise<any> {
            res.on("data", c => chunks.push(c));
            res.resume();
            await until(() => ended, 2000);
            server.close();
            return JSON.parse(Buffer.concat(chunks).toString("utf8"));
        },
    };
}

describe("History requests and the InfluxDB query slots", () => {
    it("a client that stops reading holds no slot while elements fit in memory", async () => {
        const { history } = makeHistory(10_000);
        const client = await slowClient(app(history), IDS.slice(0, 8));
        expect(client.res.statusCode).toBe(200);

        /* Every read that has started has finished, although the
         * client has taken only the first bytes. */
        await until(() => SEMAPHORE(history).running === 0);
        expect(SEMAPHORE(history).running).toBe(0);
        expect(client.ended()).toBe(false);

        const body = await client.rest();
        expect(body.success).toBe(true);
        expect(body.results.map((r: any) => r.elementId)).toEqual(IDS.slice(0, 8));
        body.results.forEach((r: any, i: number) =>
            expect(r.result.values).toEqual(vqts(rows(10_000, i * 1_000_000))));
        expect(SEMAPHORE(history).running).toBe(0);
    });

    it("an element larger than the buffer streams at the client's pace, holding one slot", async () => {
        const { history, reads } = makeHistory(10_000);
        /* The most reads that ever held a slot at once. How far the
         * paused client gets depends on the socket buffers, so the
         * test counts slots held together, not reads started. */
        const sem = SEMAPHORE(history);
        let peak = 0;
        const acquire = sem.acquire.bind(sem);
        sem.acquire = async (...args: any[]) => {
            const release = await acquire(...args);
            peak = Math.max(peak, sem.running);
            return release;
        };
        const client = await slowClient(app(history, 1000), IDS.slice(0, 4));
        await until(() => sem.running === 1);
        expect(sem.running).toBe(1);
        /* No later element was read ahead while an earlier one held
         * its slot. */
        expect(reads.length).toBeLessThan(4);

        const body = await client.rest();
        body.results.forEach((r: any, i: number) =>
            expect(r.result.values).toEqual(vqts(rows(10_000, i * 1_000_000))));
        expect(reads).toHaveLength(4);
        expect(peak).toBe(1);
        expect(SEMAPHORE(history).running).toBe(0);
    });

    it("a request for many ids takes at most two places in the queue", async () => {
        /* Two ids a count, so the ten ids need five counts. */
        const { history, counts } = makeHistory(5, { influxConcurrency: 1, historyPlanChunk: 2 });
        const release = await SEMAPHORE(history).acquire();
        const pending = request(app(history)).post("/v1/objects/history")
            .send({ elementIds: IDS, startTime: START, endTime: END }).then(r => r);
        await until(() => SEMAPHORE(history).waiting === 2);
        for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
        expect(SEMAPHORE(history).waiting).toBe(2);
        expect(counts).toHaveLength(0);

        release();
        const res = await pending;
        expect(res.status).toBe(200);
        expect(res.body.results.map((r: any) => r.result.values.length)).toEqual(IDS.map(() => 5));
        expect(counts).toHaveLength(5);
    });

    it("refuses a request with 503, Retry-After and the i3X error envelope when the queue is full", async () => {
        const { history, counts, reads } = makeHistory(5, { influxConcurrency: 1, historyQueueMax: 1 });
        const release = await SEMAPHORE(history).acquire();
        /* Background work, such as the value catch-up, fills the queue. */
        const background = SEMAPHORE(history).acquire();

        const res = await request(app(history)).post("/v1/objects/history")
            .send({ elementIds: ["m0", "m1"], startTime: START, endTime: END });
        expect(res.status).toBe(503);
        expect(res.headers["retry-after"]).toBe("5");
        expect(res.body).toEqual({
            success: false,
            responseDetail: {
                title: "Service Unavailable",
                status: 503,
                detail: "The server is busy reading history for other requests. Try again later.",
            },
        });
        expect(counts).toHaveLength(0);
        expect(reads).toHaveLength(0);

        release();
        (await background)();
        const ok = await request(app(history)).post("/v1/objects/history")
            .send({ elementIds: ["m0", "m1"], startTime: START, endTime: END });
        expect(ok.status).toBe(200);
        expect(ok.body.results.map((r: any) => r.result.values)).toEqual([
            vqts(rows(5)), vqts(rows(5, 1_000_000)),
        ]);
        expect(SEMAPHORE(history).running).toBe(0);
        expect(SEMAPHORE(history).waiting).toBe(0);
    });
});

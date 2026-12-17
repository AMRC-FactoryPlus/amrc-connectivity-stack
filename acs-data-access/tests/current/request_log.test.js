/*
 * ACS Data Access Service
 * Tests for the request log line, Server-Timing and compression.
 * Copyright 2026 University of Sheffield
 *
 * These run the real middleware and the series route in an Express app
 * on a local port, with fakes for Auth, the ConfigDB and InfluxDB.
 * Time comes from a clock the tests move by hand.
 */

import http from "node:http";
import util from "node:util";
import zlib from "node:zlib";

import express from "express";
import * as rx from "rxjs";
import { afterEach, describe, expect, test, vi } from "vitest";

import { APIv1 } from "../../lib/api-v1.js";
import { DataFlow } from "../../lib/dataflow.js";
import { json_compression, env_flag } from "../../lib/compress.js";
import {
    ObservedSeriesReader, RequestStats, request_log, observe_queries,
} from "../../lib/request-log.js";
import { annotated_csv, send_csv } from "../support/annotated-csv.js";

const D1 = "11111111-1111-1111-1111-111111111111";
const D2 = "22222222-2222-2222-2222-222222222222";
const ROOT = "root@EXAMPLE.ORG";

const series_body = {
    devices: [D1],
    from: "2026-10-08T00:00:00.000Z",
    to: "2026-10-09T00:00:00.000Z",
    every: "1h",
    count: true,
    mean: [{ device: D1, metric: "A/B" }],
};

const count_rows = [
    { topLevelInstance: D1, _time: "2026-10-08T00:00:00Z", _value: "7" },
    { topLevelInstance: D1, _time: "2026-10-08T01:00:00Z", _value: "5" },
];
const mean_rows = [
    { result: "sum", topLevelInstance: D1, path: "A", _measurement: "B:d", _time: "2026-10-08T00:00:00Z", _value: "17" },
    { result: "n", topLevelInstance: D1, path: "A", _measurement: "B:d", _time: "2026-10-08T00:00:00Z", _value: "2" },
    { result: "unit", topLevelInstance: D1, path: "A", _measurement: "B:d", _time: "2026-10-08T00:00:01Z", unit: "kW" },
];

/* A debug that keeps every line by tag. */
function capture_debug() {
    const lines = [];
    return {
        lines,
        of: tag => lines.filter(l => l.tag == tag).map(l => l.text),
        bound: tag => (...args) => lines.push({ tag, text: util.format(...args) }),
    };
}

/* A clock the tests move by hand. */
function clock() {
    const c = { t: 0 };
    c.now = () => c.t;
    return c;
}

/* An InfluxDB query API whose queries finish only when the test says.
 * `pending` holds the queries that have started. */
function held_query_api() {
    const pending = [];
    return {
        pending,
        queryRows(query, consumer) {
            const kind = query.includes("yield(name") ? "mean" : "count";
            pending.push({
                kind,
                finish: () => {
                    for (const r of kind == "mean" ? mean_rows : count_rows)
                        consumer.next(r, { toObject: v => v });
                    consumer.complete();
                },
            });
        },
    };
}

/* The same, handing over InfluxDB's bytes rather than rows, as the
 * real query API does for counts and means. */
function held_raw_query_api() {
    const pending = [];
    return {
        pending,
        queryRows() { throw new Error("counts and means read raw bytes"); },
        queryRaw(query, consumer) {
            const kind = query.includes("yield(name") ? "mean" : "count";
            pending.push({
                kind,
                finish: () => send_csv(annotated_csv(kind == "mean" ? mean_rows : count_rows), consumer),
            });
        },
    };
}

/* An InfluxDB query API that answers at once. */
function instant_query_api() {
    return {
        queryRows(query, consumer) {
            const rows = query.includes("yield(name") ? mean_rows : count_rows;
            setImmediate(() => {
                for (const r of rows) consumer.next(r, { toObject: v => v });
                consumer.complete();
            });
        },
    };
}

/* The series route behind the request log and compression, on a local
 * port. Every caller is root. */
async function serve({ query_api, now = clock().now, concurrency = 4, compress = true, extra } = {}) {
    const debug = capture_debug();
    const flow = Object.create(DataFlow.prototype);
    flow.datasets = rx.of(new Map());

    const api = new APIv1({
        data: flow,
        debug,
        auth: {
            fetch_acl: async () => () => true,
            check_acl: async () => true,
        },
        cdb: { get_config: async () => undefined },
    });
    api.seriesReader = new ObservedSeriesReader({
        debug, influx_bucket: "default", query_api, concurrency, now,
    });

    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.auth = ROOT; next(); });
    app.use(request_log({ debug, now }));
    app.use(json_compression({ enabled: compress }));
    extra?.(app);
    app.use("/v1", api.routes);

    const server = http.createServer(app);
    await new Promise(r => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    return { debug, port: server.address().port };
}

const servers = [];
afterEach(async () => {
    await Promise.all(servers.splice(0).map(s => new Promise(r => {
        s.closeAllConnections();
        s.close(r);
    })));
});

/* Sends a request and returns the status, headers and the raw body
 * bytes, without decompressing them. */
function send(port, { method = "POST", path = "/v1/series", body, encoding } = {}) {
    return new Promise((resolve, reject) => {
        const data = body ? JSON.stringify(body) : null;
        const req = http.request({
            host: "127.0.0.1", port, method, path,
            headers: {
                ...(data ? { "Content-Type": "application/json" } : {}),
                ...(encoding ? { "Accept-Encoding": encoding } : {}),
            },
        }, res => {
            const chunks = [];
            res.on("data", c => chunks.push(c));
            res.on("end", () => resolve({
                status: res.statusCode,
                headers: res.headers,
                raw: Buffer.concat(chunks),
            }));
        });
        req.on("error", reject);
        if (data) req.write(data);
        req.end();
    });
}

function decode(res) {
    const enc = res.headers["content-encoding"];
    const buf = enc == "gzip" ? zlib.gunzipSync(res.raw)
        : enc == "br" ? zlib.brotliDecompressSync(res.raw)
        : res.raw;
    return JSON.parse(buf.toString());
}

/* The log line is written when the response closes, which may be just
 * after the client has the whole body. */
async function log_lines(debug, tag, n = 1) {
    await vi.waitFor(() => expect(debug.of(tag).length).toBeGreaterThanOrEqual(n));
    return debug.of(tag);
}


describe("request stats", () => {
    test("InfluxDB time is the time any query ran, not the sum", () => {
        const s = new RequestStats(0);
        s.spans.push([0, 100], [50, 150], [300, 400]);
        expect(s.influx_ms(1000)).toBe(250);
    });

    test("a query still running counts up to now", () => {
        const s = new RequestStats(0);
        s.spans.push([100, null]);
        expect(s.influx_ms(160)).toBe(60);
    });

    test("the queue time is the longest wait of any query", () => {
        const s = new RequestStats(0);
        s.query_started(0, 10);
        s.query_started(0, 300);
        s.query_started(250, 260);
        expect(s.queries).toBe(3);
        expect(s.queue_ms).toBe(300);
    });

    test("a series answer gives its source, the points returned and the raw points read", () => {
        const s = new RequestStats(0);
        s.summarise({
            source: "raw",
            devices: { [D1]: { count: [[0, 60], [60000, 59]] }, [D2]: { count: [[0, 1]] } },
            metrics: [{ points: [[0, 1.5, 60], [60000, 2.5, 59]] }, { points: [] }],
        });
        expect(s.series).toEqual({ source: "raw", points: 5, raw: 60 + 59 + 1 + 60 + 59 });
    });

    test("counts from the coverage summary are not raw points read", () => {
        const s = new RequestStats(0);
        s.summarise({
            source: "coverage",
            devices: { [D1]: { count: [[0, 3600]] } },
            metrics: [{ points: [[0, 1.5, 60]] }],
        });
        expect(s.series).toEqual({ source: "coverage", points: 2, raw: 60 });
    });

    test("other bodies are not series answers", () => {
        const s = new RequestStats(0);
        s.summarise([{ uuid: D1 }]);
        s.summarise({ error: "invalid_request" });
        s.summarise(null);
        expect(s.series).toBeNull();
    });

    test("Server-Timing names the queue and InfluxDB only when there were queries", () => {
        const s = new RequestStats(0);
        expect(s.server_timing(12.4)).toBe("total;dur=12");
        s.query_started(0, 30)[1] = 80;
        expect(s.server_timing(100)).toBe("queue;dur=30, influx;dur=50, total;dur=100");
    });

    test("a query outside any request is passed straight through", () => {
        const seen = [];
        const api = observe_queries({ queryRows: (q, c) => seen.push([q, c]) });
        const consumer = { next() {}, complete() {} };
        api.queryRows("q", consumer);
        expect(seen).toEqual([["q", consumer]]);
    });
});

describe("request log line", () => {
    test("a series request logs its time, queue wait, queries, rows, points and bytes", async () => {
        const c = clock();
        const query_api = held_query_api();
        /* One query at a time, so the second query waits for the first. */
        const { debug, port } = await serve({ query_api, now: c.now, concurrency: 1 });

        const pending = send(port, { body: series_body });
        await vi.waitFor(() => expect(query_api.pending.length).toBe(1));
        c.t = 100;
        query_api.pending[0].finish();
        await vi.waitFor(() => expect(query_api.pending.length).toBe(2));
        c.t = 250;
        query_api.pending[1].finish();
        const res = await pending;

        expect(res.status).toBe(200);
        expect(res.headers["server-timing"]).toBe("queue;dur=100, influx;dur=250, total;dur=250");

        const [line] = await log_lines(debug, "request");
        expect(line).toBe("POST /v1/series 200 250ms source=raw points=3 raw=14 "
            + `queries=2 rows=5 queue=100ms influx=250ms bytes=${res.raw.length}`);
    });

    test("a series request read as raw bytes logs the same line", async () => {
        const c = clock();
        const query_api = held_raw_query_api();
        const { debug, port } = await serve({ query_api, now: c.now, concurrency: 1 });

        const pending = send(port, { body: series_body });
        await vi.waitFor(() => expect(query_api.pending.length).toBe(1));
        c.t = 100;
        query_api.pending[0].finish();
        await vi.waitFor(() => expect(query_api.pending.length).toBe(2));
        c.t = 250;
        query_api.pending[1].finish();
        const res = await pending;

        expect(res.status).toBe(200);
        expect(res.headers["server-timing"]).toBe("queue;dur=100, influx;dur=250, total;dur=250");
        const [line] = await log_lines(debug, "request");
        expect(line).toBe("POST /v1/series 200 250ms source=raw points=3 raw=14 "
            + `queries=2 rows=5 queue=100ms influx=250ms bytes=${res.raw.length}`);
    });

    test("the caller's principal is on its own debug tag", async () => {
        const { debug, port } = await serve({ query_api: instant_query_api() });
        await send(port, { body: series_body });
        const [line] = await log_lines(debug, "caller");
        expect(line).toBe(`POST /v1/series by ${ROOT}`);
        expect(debug.of("request").join("\n")).not.toContain(ROOT);
    });

    test("a refused series request still logs a line", async () => {
        const { debug, port } = await serve({ query_api: instant_query_api() });
        const res = await send(port, { body: { devices: [D1] } });
        expect(res.status).toBe(422);
        const [line] = await log_lines(debug, "request");
        expect(line).toMatch(/^POST \/v1\/series 422 \d+ms bytes=\d+$/);
    });

    test("other routes log their time and bytes, without the query string", async () => {
        const { debug, port } = await serve({
            query_api: instant_query_api(),
            extra: app => app.get("/v1/other", (req, res) => res.json({ ok: true })),
        });
        const res = await send(port, { method: "GET", path: "/v1/other?include=name" });
        expect(res.status).toBe(200);
        expect(res.headers["server-timing"]).toMatch(/^total;dur=\d+$/);
        const [line] = await log_lines(debug, "request");
        expect(line).toBe(`GET /v1/other 200 0ms bytes=${res.raw.length}`);
    });

    test("a client that goes away is logged as closed", async () => {
        const query_api = held_query_api();
        const { debug, port } = await serve({ query_api });
        const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/v1/series",
            headers: { "Content-Type": "application/json" } });
        req.on("error", () => {});
        req.end(JSON.stringify(series_body));
        await vi.waitFor(() => expect(query_api.pending.length).toBe(2));
        req.destroy();
        const [line] = await log_lines(debug, "request");
        expect(line).toMatch(/^POST \/v1\/series closed \d+ms queries=2 rows=0 /);
    });
});

/* A one-day answer at one minute: 50 means across 5 devices, as the
 * Data Explorer asks for, with counts for each device. Values are a
 * random walk at full double precision, as InfluxDB's means are. */
function one_day_answer() {
    let seed = 42;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const devices = Array.from({ length: 5 }, (_, i) => `${i + 1}`.repeat(8)
        + "-1111-1111-1111-111111111111");
    const start = Date.parse("2026-10-07T23:00:00.000Z");
    const buckets = 1500;
    const times = Array.from({ length: buckets }, (_, i) => start + i * 60000);

    const metrics = Array.from({ length: 50 }, (_, i) => {
        let v = random() * 100;
        const n = i < 5 ? 600 : 60;
        return {
            device: devices[i % 5],
            metric: `Folder_${i % 7}/Metric_${i}`,
            type: "d",
            unit: "kW",
            points: times.map(t => {
                v += (random() - 0.5) * 2;
                return [t, v, n];
            }),
        };
    });
    return {
        from: new Date(start).toISOString(),
        to: "2026-10-09T00:00:00.000Z",
        every: "1m",
        asOf: "2026-10-09T08:00:00.000Z",
        source: "mixed",
        devices: Object.fromEntries(devices.map(d =>
            [d, { count: times.map(t => [t, 3300 + Math.floor(random() * 30)]) }])),
        metrics,
        denied: [],
    };
}

describe("compression", () => {
    const answer = one_day_answer();
    const with_answer = app => app.get("/v1/day", (req, res) => res.json(answer));

    test("a one-day one-minute answer shrinks several times over", async () => {
        const { debug, port } = await serve({ query_api: instant_query_api(), extra: with_answer });
        const plain = await send(port, { method: "GET", path: "/v1/day" });
        const gzip = await send(port, { method: "GET", path: "/v1/day", encoding: "gzip" });
        const br = await send(port, { method: "GET", path: "/v1/day", encoding: "gzip, deflate, br" });

        expect(plain.headers["content-encoding"]).toBeUndefined();
        expect(gzip.headers["content-encoding"]).toBe("gzip");
        expect(br.headers["content-encoding"]).toBe("br");
        expect(gzip.headers.vary).toMatch(/Accept-Encoding/i);
        for (const r of [plain, gzip, br])
            expect(decode(r)).toEqual(answer);

        const size = plain.raw.length;
        console.info("One-day 1m answer: %d bytes plain, %d gzip (%s%%), %d br (%s%%)",
            size, gzip.raw.length, (100 * gzip.raw.length / size).toFixed(1),
            br.raw.length, (100 * br.raw.length / size).toFixed(1));
        expect(size).toBeGreaterThan(2_000_000);
        expect(gzip.raw.length).toBeLessThan(size / 2.5);
        expect(br.raw.length).toBeLessThan(size / 2.5);

        /* The log line has the bytes sent and the size before compression. */
        const lines = await log_lines(debug, "request", 3);
        const head = "GET /v1/day 200 0ms source=mixed points=82500 raw=8550000";
        expect(lines[0]).toBe(`${head} bytes=${size}`);
        expect(lines[1]).toBe(`${head} bytes=${gzip.raw.length} gzip=${size}`);
        expect(lines[2]).toBe(`${head} bytes=${br.raw.length} br=${size}`);
    });

    test("the series route answers compressed", async () => {
        const { port } = await serve({ query_api: instant_query_api() });
        const plain = await send(port, { body: series_body });
        const gzip = await send(port, { body: series_body, encoding: "gzip" });
        /* Below the 1 kB threshold an answer is not worth compressing. */
        expect(plain.raw.length).toBeLessThan(1024);
        expect(gzip.headers["content-encoding"]).toBeUndefined();
        const { asOf, ...body } = decode(gzip);
        expect(body.devices[D1].count).toEqual([[Date.parse("2026-10-08T00:00:00Z"), 7],
            [Date.parse("2026-10-08T01:00:00Z"), 5]]);
    });

    test("a CSV answer is left uncompressed", async () => {
        const csv = "time,value\n" + "2026-10-08T00:00:00Z,1.5\n".repeat(1000);
        const { port } = await serve({
            query_api: instant_query_api(),
            extra: app => app.get("/v1/csv", (req, res) => res.type("text/csv").send(csv)),
        });
        const res = await send(port, { method: "GET", path: "/v1/csv", encoding: "gzip, br" });
        expect(res.headers["content-encoding"]).toBeUndefined();
        expect(res.raw.toString()).toBe(csv);
    });

    test("turned off, nothing is compressed", async () => {
        const { port } = await serve({ query_api: instant_query_api(), extra: with_answer,
            compress: false });
        const res = await send(port, { method: "GET", path: "/v1/day", encoding: "gzip, br" });
        expect(res.headers["content-encoding"]).toBeUndefined();
        expect(decode(res)).toEqual(answer);
    });

    test("the setting reads on and off words, and unset is the default", () => {
        expect(env_flag(undefined, true)).toBe(true);
        expect(env_flag("", true)).toBe(true);
        for (const off of ["false", "0", "no", "off", " FALSE "])
            expect(env_flag(off, true)).toBe(false);
        for (const on of ["true", "1", "yes"])
            expect(env_flag(on, false)).toBe(true);
    });
});

/*
 * ACS Data Access Service
 * Tests for the series worker pool: large answers are decoded and
 * shaped on worker threads, small ones inline, with the same result.
 * Copyright 2026 University of Sheffield
 *
 * Worker threads run on real time, so these tests wait for them by
 * polling until done, with a time limit only to end a failed test.
 * Nothing waits for a fixed time.
 */

import { afterEach, describe, expect, test, vi } from "vitest";

import { SeriesReader, SeriesQueryError } from "../../lib/series-reader.js";
import { raw_rows, run_job, job_bytes, parse_rows } from "../../lib/series-decode.js";
import { WorkerPool, WORKER_DEFAULTS, default_workers, worker_count } from "../../lib/worker-pool.js";
import { annotated_csv } from "../support/annotated-csv.js";
import { FluxModel } from "../support/flux-model.js";

const D1 = "11111111-1111-1111-1111-111111111111";
const D2 = "22222222-2222-2222-2222-222222222222";
const MINUTE = 60 * 1000;
const T0 = Date.parse("2026-10-08T00:00:00Z");
const iso = t => new Date(t).toISOString();
const debug = { bound: () => () => {} };
const GATE_WORKER = new URL("../support/gate-worker.js", import.meta.url);

/* Polls until `fn` is true. The limit only ends a test that fails. */
async function until (fn, limit_ms = 10000) {
    const end = Date.now() + limit_ms;
    while (!fn()) {
        if (Date.now() > end) throw new Error("Timed out waiting");
        await new Promise(r => setImmediate(r));
    }
}

const raw_of = rows => raw_rows([Buffer.from(annotated_csv(rows))]);

/* What InfluxDB sends when it gives up on a query after sending 200. */
const error_csv = message => [
    "#datatype,string,string", "#group,true,true", "#default,,",
    ",error,reference", `,${message},`, "", ""].join("\r\n");

const metric = (device, path, name, type = null) =>
    ({ device, metric: path ? `${path}/${name}` : name, path, name, type });
const metrics = [metric(D1, "Line/A", "Temp"), metric(D1, "", "On", "b"),
    metric(D2, "Line/A", "Temp"), metric(D2, "", "Name", "s")];

/* The rows of a means query: sum, n and unit per metric and minute,
 * values that are not round numbers. */
function mean_rows (minutes) {
    const rows = [];
    for (const [device, path, m, type] of [[D1, "Line/A", "Temp", "d"], [D1, "", "On", "b"], [D2, "Line/A", "Temp", "i"]]) {
        const r = { topLevelInstance: device, ...(path ? { path } : {}), _measurement: `${m}:${type}` };
        const suffix = type == "b" ? "_b" : "";
        for (let i = 0; i < minutes; i++) {
            rows.push({ ...r, result: `sum${suffix}`, _time: iso(T0 + i * MINUTE), _value: i * 1.37 + 0.1 });
            rows.push({ ...r, result: `n${suffix}`, _time: iso(T0 + i * MINUTE), _value: 60 + (i % 3) });
        }
        rows.push({ ...r, result: `unit${suffix}`, _time: iso(T0 + (minutes - 1) * MINUTE + 999), unit: "kW" });
    }
    return rows;
}

function count_rows (minutes) {
    const rows = [];
    for (const d of [D1, D2])
        for (let i = 0; i < minutes; i++)
            rows.push({ topLevelInstance: d, _time: iso(T0 + i * MINUTE), _value: 100 + i });
    return rows;
}

const pools = [];
const pool_of = opts => {
    const p = new WorkerPool(opts);
    pools.push(p);
    return p;
};
afterEach(async () => {
    await Promise.all(pools.splice(0).map(p => p.stop()));
    vi.unstubAllEnvs();
});


describe("decoding", () => {
    test("raw bytes decode to the rows the client's parser gives", () => {
        const rows = count_rows(3);
        const { rows: out } = parse_rows(raw_of(rows));
        expect(out.map(r => [r.topLevelInstance, r._time, r._value]))
            .toEqual(rows.map(r => [r.topLevelInstance, r._time, r._value]));
    });

    test("an error table is reported, not read as rows", () => {
        const part = raw_rows([Buffer.from(error_csv("deadline exceeded"))]);
        expect(run_job({ kind: "counts", parts: [part], every: "1m" }))
            .toEqual({ error: "deadline exceeded" });
    });

    test("a job's size is the raw bytes it reads", () => {
        const part = raw_of(count_rows(10));
        expect(job_bytes({ parts: [part, part] })).toBe(2 * part.length);
        expect(job_bytes({ parts: [{ rows: count_rows(10) }] })).toBe(0);
    });
});


describe("the pool size", () => {
    test("defaults to a worker per CPU after the first, between 1 and 2", () => {
        expect(default_workers(1)).toBe(1);
        expect(default_workers(2)).toBe(1);
        expect(default_workers(3)).toBe(2);
        expect(default_workers(16)).toBe(2);
    });

    test("comes from SERIES_WORKERS, where 0 means inline", () => {
        vi.stubEnv("SERIES_WORKERS", "3");
        expect(new WorkerPool({ size: process.env.SERIES_WORKERS }).size).toBe(3);
        vi.stubEnv("SERIES_WORKERS", "0");
        expect(new WorkerPool({ size: process.env.SERIES_WORKERS }).size).toBe(0);
        vi.stubEnv("SERIES_WORKERS", "");
        expect(new WorkerPool({ size: process.env.SERIES_WORKERS }).size).toBe(default_workers());
        expect(worker_count("two")).toBe(default_workers());
        expect(worker_count("-1")).toBe(default_workers());
    });

    test("never starts more workers than its size", async () => {
        const pool = pool_of({ size: 2, min_bytes: 0, script: GATE_WORKER });
        const gates = [0, 1, 2].map(() => new Int32Array(new SharedArrayBuffer(8)));
        const jobs = gates.map(g => pool.run({ kind: "gate", gate: g.buffer, parts: [raw_of(count_rows(1))] }));
        await until(() => Atomics.load(gates[0], 1) && Atomics.load(gates[1], 1));
        expect(pool.workers.size).toBe(2);
        expect(pool.running).toBe(2);
        expect(pool.waiting).toBe(1);
        gates.forEach(g => Atomics.store(g, 0, 1));
        expect(await Promise.all(jobs)).toEqual(gates.map(() => ({ id: expect.any(Number), value: "opened", rows: 0 })));
        expect(pool.workers.size).toBe(2);
    });
});


describe("jobs", () => {
    test("a worker gives the same result as inline", async () => {
        const pool = pool_of({ size: 2, min_bytes: 0 });
        const means = { kind: "means", parts: [raw_of(mean_rows(500))], metrics, every: "5m", store: "sparkplug" };
        const counts = { kind: "counts", parts: [raw_of(count_rows(300)), raw_of(count_rows(7))], every: "1m" };
        const partial = { ...means, partial: true };

        for (const job of [means, counts, partial]) {
            const out = await pool.run(job);
            const inline = run_job(job);
            expect(out.value).toEqual(inline.value);
            expect(out.rows).toBe(inline.rows);
        }
        expect(pool.stats.worker).toBe(3);
        expect(pool.stats.inline).toBe(0);
        /* Counts come back as a Map, as shape_counts makes them. */
        expect((await pool.run(counts)).value).toBeInstanceOf(Map);
    });

    test("a job below the size threshold runs inline", async () => {
        const pool = pool_of({ size: 2 });
        expect(pool.min_bytes).toBe(WORKER_DEFAULTS.min_bytes);
        const small = { kind: "counts", parts: [raw_of(count_rows(5))], every: "1m" };
        expect(job_bytes(small)).toBeLessThan(pool.min_bytes);
        const out = await pool.run(small);
        expect(out.value).toEqual(run_job(small).value);
        expect(pool.stats).toMatchObject({ inline: 1, worker: 0 });
        expect(pool.workers.size).toBe(0);

        const big = { kind: "counts", parts: [raw_of(count_rows(3000))], every: "1m" };
        expect(job_bytes(big)).toBeGreaterThanOrEqual(pool.min_bytes);
        await pool.run(big);
        expect(pool.stats).toMatchObject({ inline: 1, worker: 1 });
        expect(pool.workers.size).toBe(1);
    });

    test("a pool of size 0 runs everything inline", async () => {
        const pool = pool_of({ size: 0, min_bytes: 0 });
        await pool.run({ kind: "counts", parts: [raw_of(count_rows(3000))], every: "1m" });
        expect(pool.stats).toMatchObject({ inline: 1, worker: 0 });
        expect(pool.workers.size).toBe(0);
    });
});


describe("aborts", () => {
    test("an aborted running job stops its worker, and the next job gets a new one", async () => {
        const pool = pool_of({ size: 1, min_bytes: 0, script: GATE_WORKER });
        const gate = new Int32Array(new SharedArrayBuffer(8));
        const ctl = new AbortController();
        const job = pool.run({ kind: "gate", gate: gate.buffer, parts: [raw_of(count_rows(1))] }, ctl.signal);
        const next = pool.run({ kind: "counts", parts: [raw_of(count_rows(2))], every: "1m" });
        await until(() => Atomics.load(gate, 1) == 1);
        const [first] = pool.workers;
        expect(pool.running).toBe(1);
        expect(pool.waiting).toBe(1);

        ctl.abort(new Error("client closed"));
        await expect(job).rejects.toThrow("client closed");
        /* The gate never opens: only stopping the worker freed it. */
        expect(Atomics.load(gate, 0)).toBe(0);
        const out = await next;
        expect(out.value).toEqual(run_job({ kind: "counts", parts: [raw_of(count_rows(2))], every: "1m" }).value);
        expect(pool.workers.has(first)).toBe(false);
        expect(pool.workers.size).toBe(1);
        expect(pool.running).toBe(0);
        expect(pool.stats.aborted).toBe(1);
    });

    test("an aborted waiting job leaves the queue without running", async () => {
        const pool = pool_of({ size: 1, min_bytes: 0, script: GATE_WORKER });
        const gate = new Int32Array(new SharedArrayBuffer(8));
        const second = new Int32Array(new SharedArrayBuffer(8));
        const first = pool.run({ kind: "gate", gate: gate.buffer, parts: [raw_of(count_rows(1))] });
        const ctl = new AbortController();
        const waiting = pool.run({ kind: "gate", gate: second.buffer, parts: [raw_of(count_rows(1))] }, ctl.signal);
        await until(() => Atomics.load(gate, 1) == 1);
        expect(pool.waiting).toBe(1);

        ctl.abort(new Error("gone"));
        await expect(waiting).rejects.toThrow("gone");
        expect(pool.waiting).toBe(0);
        Atomics.store(gate, 0, 1);
        await first;
        /* It never reached a worker. */
        expect(Atomics.load(second, 1)).toBe(0);
    });

    test("a job aborted before it starts never runs", async () => {
        const pool = pool_of({ size: 1, min_bytes: 0 });
        const ctl = new AbortController();
        ctl.abort(new Error("early"));
        await expect(pool.run({ kind: "counts", parts: [], every: "1m" }, ctl.signal)).rejects.toThrow("early");
        expect(pool.stats).toMatchObject({ inline: 0, worker: 0 });
    });

    test("a worker that dies fails its job, and a new worker takes its place", async () => {
        const pool = pool_of({ size: 1, min_bytes: 0, script: GATE_WORKER });
        await expect(pool.run({ kind: "crash", parts: [raw_of(count_rows(1))] })).rejects.toThrow(/code 3/);
        const job = { kind: "counts", parts: [raw_of(count_rows(4))], every: "1m" };
        expect((await pool.run(job)).value).toEqual(run_job(job).value);
        expect(pool.stats.failed).toBe(1);
    });
});


describe("the series reader on the raw path", () => {
    /* One day of minute data on two devices, read live. */
    const model = new FluxModel();
    for (let t = T0; t < T0 + 26 * 60 * MINUTE; t += 20 * 1000) {
        const i = (t - T0) / 20000;
        model.write("default", "Temp:d", "value", { topLevelInstance: D1, path: "Line/A", unit: "C" }, t, 20 + Math.sin(i / 50) * 3.3);
        model.write("default", "On:b", "value", { topLevelInstance: D1 }, t, i % 3 == 0);
        model.write("default", "Temp:i", "value", { topLevelInstance: D2, path: "Line/A", unit: "K" }, t, 290 + (i % 7));
    }
    const as_of = T0 + 26 * 60 * MINUTE;
    const req = { from: T0, to: as_of, every: "1m", count: true, mean: metrics, last: null, prior: false, datasets: [] };
    const windows = new Map([[D1, [[T0, as_of]]], [D2, [[T0 + 30 * MINUTE, as_of]]]]);
    const reader = (query_api, pool) => new SeriesReader({ debug, buckets: { sparkplug: "default" }, query_api, pool });
    const run = r => r.run(req, windows, as_of, new AbortController().signal, null);

    test("answers on worker threads equal answers decoded from rows", async () => {
        const pool = pool_of({ size: 2, min_bytes: 0 });
        const rows = await run(reader(model.query_api(), WorkerPool.inline()));
        const raw = await run(reader(model.query_api({ raw: true }), pool));
        expect(raw).toEqual(rows);
        expect(raw.metrics[0].points.length).toBe(26 * 60);
        expect(raw.metrics[0].unit).toBe("C");
        expect([...raw.counts.keys()].sort()).toEqual([D1, D2]);
        expect(pool.stats.worker).toBe(2);
    });

    test("an error table from InfluxDB fails the request", async () => {
        const api = { queryRaw: (q, consumer) => setImmediate(() => {
            consumer.next(Buffer.from(error_csv("query cancelled")));
            consumer.complete();
        }) };
        const err = await run(reader(api, pool_of({ size: 1, min_bytes: 0 }))).catch(e => e);
        expect(err).toBeInstanceOf(SeriesQueryError);
        expect(err.timeout).toBe(true);
    });
});

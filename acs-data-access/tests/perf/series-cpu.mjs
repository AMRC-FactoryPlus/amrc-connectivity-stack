/*
 * ACS Data Access Service
 * Benchmark: how long a large series answer blocks the event loop
 * Copyright 2026 University of Sheffield
 */

/* A script to run by hand. `npm test` does not run it.
 *
 * It builds the InfluxDB answer of a one-day, 1-minute chart of 50
 * metrics on 5 devices (the sum, n and unit yields of the means, and
 * the counts), as annotated CSV, and runs it through what Data Access
 * does with it, in stages:
 *
 *   parse   InfluxDB's CSV into row objects, 64 KB at a time with a
 *           turn of the event loop between, as it arrives
 *   shape   shape_means and shape_counts
 *   json    JSON.stringify of the answer
 *   gzip    the compression middleware's gzip stream
 *
 * For each stage it prints the CPU time on the main thread and the
 * longest the event loop was blocked (perf_hooks
 * monitorEventLoopDelay). It then runs whole answers, one and then
 * several at once, the old way (rows decoded and shaped on the main
 * thread) and through the WorkerPool, and prints the longest block,
 * the main thread's busy time and the wall time. Last, it times the
 * join of the answer's closed chunks from the chunk cache, which is
 * all a refresh of a live view does for its closed hours.
 *
 *   node tests/perf/series-cpu.mjs [--buckets 1750] [--metrics 50]
 *     [--devices 5] [--workers N] [--at-once 1,4,8]
 *
 * It needs Node 20 or later. */

import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { setTimeout as sleep, setImmediate as tick } from "node:timers/promises";
import { parseArgs } from "node:util";
import zlib from "node:zlib";

import { chunksToLines, linesToTables } from "@influxdata/influxdb-client";

import { collect_means, finish_means, shape_counts, shape_means } from "../../lib/series.js";
import { chunk_plan, join_counts, join_means, split_counts, split_means } from "../../lib/chunks.js";
import { raw_rows } from "../../lib/series-decode.js";
import { WorkerPool, default_workers } from "../../lib/worker-pool.js";

const { values: args } = parseArgs({ options: {
    buckets: { type: "string", default: "1750" },
    metrics: { type: "string", default: "50" },
    devices: { type: "string", default: "5" },
    workers: { type: "string" },
    "at-once": { type: "string", default: "1,4,8" },
} });

const BUCKETS = Number(args.buckets);
const METRICS = Number(args.metrics);
const DEVICES = Number(args.devices);
const STEP = 60 * 1000;
const T0 = Date.UTC(2026, 11, 16);
const CHUNK = 64 * 1024;

const dev = i => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const metrics = Array.from({ length: METRICS }, (_, i) => ({
    device: dev(i % DEVICES), metric: `Folder/Sub/M${i}`,
    path: "Folder/Sub", name: `M${i}`, type: "d",
}));
const iso = b => new Date(T0 + b * STEP).toISOString();

/* The means query's answer: a table per metric per yield. */
function means_csv () {
    const out = [];
    const table = (y, type, cols, row) => {
        out.push(`#datatype,string,long,string,string,string,dateTime:RFC3339,${type}`);
        out.push("#group,false,false,true,true,true,false,false");
        out.push(`#default,${y},,,,,,`);
        out.push(`,result,table,topLevelInstance,path,_measurement,_time,${cols}`);
        metrics.forEach((m, t) => row(m, t));
        out.push("");
    };
    table("sum", "double", "_value", (m, t) => {
        for (let b = 0; b < BUCKETS; b++)
            out.push(`,,${t},${m.device},${m.path},${m.name}:d,${iso(b)},${(b * 1.2345 + t).toFixed(6)}`);
    });
    table("n", "long", "_value", (m, t) => {
        for (let b = 0; b < BUCKETS; b++)
            out.push(`,,${t},${m.device},${m.path},${m.name}:d,${iso(b)},60`);
    });
    table("unit", "string", "unit", (m, t) =>
        out.push(`,,${t},${m.device},${m.path},${m.name}:d,${iso(BUCKETS - 1)},kW`));
    return Buffer.from(out.join("\r\n") + "\r\n");
}

function counts_csv () {
    const out = ["#datatype,string,long,string,dateTime:RFC3339,long",
        "#group,false,false,false,false,false", "#default,_result,,,,",
        ",result,table,topLevelInstance,_time,_value"];
    for (let d = 0; d < DEVICES; d++)
        for (let b = 0; b < BUCKETS; b++)
            out.push(`,,0,${dev(d)},${iso(b)},${600 * METRICS / DEVICES}`);
    return Buffer.from(out.join("\r\n") + "\r\n\r\n");
}

const MEANS = means_csv();
const COUNTS = counts_csv();

/* The bytes as they arrive: 64 KB at a time, a turn of the event loop
 * between, each chunk handed to `next`. */
async function arrive (buf, next) {
    for (let i = 0; i < buf.length; i += CHUNK) {
        next(buf.subarray(i, i + CHUNK));
        await tick();
    }
}

/* The old way: decode each chunk into rows as it arrives. */
async function rows_of (buf) {
    const rows = [];
    const sink = chunksToLines(linesToTables({
        next: (values, meta) => rows.push(meta.toObject(values)),
        error: err => { throw err; },
        complete: () => {},
    }));
    await arrive(buf, c => sink.next(c));
    sink.complete();
    return rows;
}

/* The new way: keep the chunks, then one copy into shared memory. */
async function raw_of (buf) {
    const chunks = [];
    await arrive(buf, c => chunks.push(Buffer.from(c)));
    return raw_rows(chunks);
}

function body_of (means, counts) {
    const devices = {};
    for (const [d, c] of counts) devices[d] = { count: c };
    return JSON.stringify({ from: iso(0), to: iso(BUCKETS), every: "1m", devices, metrics: means });
}

function gzip (body) {
    return new Promise((resolve, reject) => {
        const z = zlib.createGzip();
        let n = 0;
        z.on("data", c => { n += c.length; });
        z.on("end", () => resolve(n));
        z.on("error", reject);
        z.end(body);
    });
}

/* Runs `fn` and reports the main thread's CPU time (event loop
 * utilisation's active time) and the longest event-loop block. */
async function measure (fn) {
    await sleep(20);
    const h = monitorEventLoopDelay({ resolution: 1 });
    h.enable();
    /* Let the histogram's timer start before the work. */
    await sleep(5);
    const elu = performance.eventLoopUtilization();
    const t0 = performance.now();
    const value = await fn();
    const wall = performance.now() - t0;
    /* A sample after the last block, so it is counted. */
    await sleep(5);
    const busy = performance.eventLoopUtilization(elu).active;
    h.disable();
    return { value, wall, busy, block: h.max / 1e6 };
}

const f = n => n.toFixed(1).padStart(7);

async function stages () {
    const parse = await measure(async () => [await rows_of(MEANS), await rows_of(COUNTS)]);
    const [mrows, crows] = parse.value;
    const shape = await measure(() => [shape_means(mrows, metrics, "1m"), shape_counts(crows, "1m")]);
    const [means, counts] = shape.value;
    const json = await measure(() => body_of(means, counts));
    const body = json.value;
    const gz = await measure(() => gzip(body));
    const keep = await measure(async () => [await raw_of(MEANS), await raw_of(COUNTS)]);
    /* The closed hours of the answer, as the chunk cache holds them. */
    const slices = chunk_plan({ from: T0, to: T0 + BUCKETS * STEP, every: "1m",
        final_to: T0 + BUCKETS * STEP });
    const mparts = split_means(collect_means(mrows, metrics, "1m"), slices);
    const cparts = split_counts(counts, slices);
    const join = await measure(() => [finish_means(join_means(mparts, metrics), metrics),
        join_counts(cparts)]);

    console.log(`Answer: ${METRICS} metrics x ${BUCKETS} buckets, ${DEVICES} devices: `
        + `${mrows.length + crows.length} rows, ${((MEANS.length + COUNTS.length) / 1e6).toFixed(1)} MB CSV, `
        + `${(body.length / 1e6).toFixed(2)} MB JSON, ${(gz.value / 1e6).toFixed(2)} MB gzip`);
    console.log("\nStage                         main CPU ms  longest block ms");
    for (const [name, m] of [
        ["parse CSV to rows (64 KB)", parse], ["shape means + counts", shape],
        ["JSON.stringify", json], ["gzip stream", gz], ["keep raw bytes (new)", keep],
        [`join ${slices.length} cached chunks (new)`, join],
    ]) console.log(`${name.padEnd(30)}${f(m.busy)}      ${f(m.block)}`);
}

/* One whole answer, from the first byte to the gzipped body. */
async function answer_old () {
    const [mrows, crows] = await Promise.all([rows_of(MEANS), rows_of(COUNTS)]);
    const body = body_of(shape_means(mrows, metrics, "1m"), shape_counts(crows, "1m"));
    return gzip(body);
}

async function answer_new (pool) {
    const [mraw, craw] = await Promise.all([raw_of(MEANS), raw_of(COUNTS)]);
    const [m, c] = await Promise.all([
        pool.run({ kind: "means", parts: [mraw], metrics, every: "1m", store: "sparkplug" }),
        pool.run({ kind: "counts", parts: [craw], every: "1m" }),
    ]);
    return gzip(body_of(m.value, c.value));
}

async function whole (label, n, fn) {
    const runs = [];
    for (let i = 0; i < 3; i++)
        runs.push(await measure(() => Promise.all(Array.from({ length: n }, fn))));
    runs.sort((a, b) => a.block - b.block);
    const m = runs[1];
    console.log(`${label.padEnd(30)}${String(n).padStart(4)}  ${f(m.block)}  ${f(m.busy)}  ${f(m.wall)}`);
}

const size = args.workers != null ? Number(args.workers) : default_workers();
const pool = new WorkerPool({ size });

/* Warm up the JIT and start the workers. */
for (let i = 0; i < 3; i++) {
    await answer_old();
    await answer_new(pool);
}

await stages();

console.log(`\nWhole answers (median of 3), ${size} worker(s)`);
console.log("Path                          at once  block ms  main CPU ms  wall ms");
for (const n of args["at-once"].split(",").map(Number)) {
    await whole("old: decode + shape on main", n, answer_old);
    await whole("new: worker pool", n, () => answer_new(pool));
}

await pool.stop();

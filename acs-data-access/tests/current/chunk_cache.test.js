/*
 * ACS Data Access Service
 * Tests for the closed-chunk cache: a chart that reaches now reads its
 * closed hours once, and after that only the open tail.
 * Copyright 2026 University of Sheffield
 *
 * Data goes into an in-memory model of InfluxDB (see
 * tests/support/flux-model.js), which runs the Flux the reader sends,
 * so every answer can be checked against the same request read with no
 * cache at all. The cache's clock is vitest's fake Date, moved by hand.
 */

import * as rx from "rxjs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { SeriesReader } from "../../lib/series-reader.js";
import { SharedAnswers, SHARED_DEFAULTS } from "../../lib/shared-answers.js";
import {
    chunk_ms, chunk_plan, join_counts, join_means, split_counts, split_means,
} from "../../lib/chunks.js";
import { collect_means } from "../../lib/series.js";
import { RequestStats } from "../../lib/request-log.js";
import { WorkerPool } from "../../lib/worker-pool.js";
import { FluxModel } from "../support/flux-model.js";

const D1 = "11111111-1111-1111-1111-111111111111";
const D2 = "22222222-2222-2222-2222-222222222222";
const DS = "44444444-4444-4444-4444-444444444444";
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T = s => Date.parse(s);
const debug = { bound: () => () => {} };
const SETTLE = SHARED_DEFAULTS.settle_ms;

const RAW = "default";
const ROLLUP = "acs_rollup";

/* The live day view: from midnight to 02:05 the next day. Its closed
 * hours end at 01:00, the last whole hour 10 minutes before now. */
const FROM = T("2026-10-08T00:00:00Z");
const NOW = T("2026-10-09T02:05:30Z");

const metric = (device, path, name, type = null) =>
    ({ device, metric: path ? `${path}/${name}` : name, path, name, type });
const MEAN = [
    metric(D1, "Line/A", "Temp"),
    metric(D1, "", "On", "b"),
    metric(D2, "Line/A", "Temp"),
    metric(D1, "", "Stopped"),
];

/* Two days of data at 20 s, values that are not round numbers. D1's
 * Temp changes its unit tag at 01:00 on the second day. `Stopped`
 * stops at 06:00 on the first day. */
function fill (model) {
    for (let t = FROM - 2 * HOUR; t < NOW + 2 * HOUR; t += 20 * SECOND) {
        const i = (t - FROM) / (20 * SECOND);
        const unit = t < T("2026-10-09T01:00:00Z") ? "C" : "F";
        model.write(RAW, "Temp:d", "value", { topLevelInstance: D1, path: "Line/A", unit }, t, 20 + Math.sin(i / 50) * 3.3 + i * 1e-5);
        model.write(RAW, "On:b", "value", { topLevelInstance: D1 }, t, i % 3 == 0);
        model.write(RAW, "Temp:i", "value", { topLevelInstance: D2, path: "Line/A", unit: "K" }, t, 290 + (i % 7));
        if (t < T("2026-10-08T06:00:00Z"))
            model.write(RAW, "Stopped:d", "value", { topLevelInstance: D1, unit: "bar" }, t, 1 / (i + 3));
    }
}

/* The model's query API, recording the range of every query. */
function recorded (model, opts = { raw: true }) {
    const api = model.query_api(opts);
    const seen = [];
    const starts = q => [...String(q).matchAll(/range\(start: ([^,]+), stop: ([^)]+)\)/g)]
        .map(m => [T(m[1]), T(m[2])]);
    const wrap = name => (query, ...rest) => {
        seen.push({ text: String(query), ranges: starts(query) });
        return api[name](query, ...rest);
    };
    return {
        seen,
        /* The earliest time any query since `n` reads. */
        earliest: (n = 0) => Math.min(...seen.slice(n).flatMap(s => s.ranges.map(r => r[0]))),
        api: { queryRows: wrap("queryRows"), ...(api.queryRaw ? { queryRaw: wrap("queryRaw") } : {}) },
    };
}

const model = new FluxModel();
fill(model);

function make (opts = {}) {
    const rec = recorded(model, opts.api);
    const shared = opts.shared ?? new SharedAnswers({ cache: false });
    const reader = new SeriesReader({
        debug, buckets: { sparkplug: RAW }, query_api: rec.api, shared,
        pool: opts.pool ?? WorkerPool.inline(),
        rollups: opts.rstate ? { sparkplug: { bucket: ROLLUP, read_state: () => opts.rstate } } : {},
    });
    return { rec, shared, reader };
}

/* The same request read with no sharing or cache at all. */
const plain = make({ shared: SharedAnswers.off() });

const request = (as_of, extra = {}) => ({
    from: FROM, to: as_of, every: "1m", count: true, mean: MEAN, last: null, prior: false,
    datasets: [DS], ...extra,
});
const all_of = (as_of, from = FROM) => new Map([[D1, [[from, as_of]]], [D2, [[from, as_of]]]]);
const read = (r, as_of, req = request(as_of), windows = all_of(as_of, req.from)) =>
    r.reader.run(req, windows, as_of, new AbortController().signal, null);

/* Reads with the cache and without, and checks they agree. */
async function both (r, as_of, req, windows) {
    const cached = await read(r, as_of, req, windows);
    const uncached = await read(plain, as_of, req, windows);
    expect(cached).toEqual(uncached);
    return cached;
}

/* The end of the closed chunks for a request at `as_of`. */
const closed_end = as_of => Math.floor((as_of - SETTLE) / HOUR) * HOUR;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
});
afterEach(() => {
    vi.useRealTimers();
});


describe("chunk plans", () => {
    test("a live minute view is closed hours, then the open tail", () => {
        const slices = chunk_plan({ from: FROM, to: NOW, every: "1m", final_to: NOW - SETTLE });
        expect(slices.length).toBe(25 + 1);
        expect(slices[0]).toEqual({ a: FROM, b: FROM + HOUR, closed: true });
        expect(slices[24]).toEqual({ a: FROM + 24 * HOUR, b: FROM + 25 * HOUR, closed: true });
        expect(slices[25]).toEqual({ a: FROM + 25 * HOUR, b: NOW, closed: false });
    });

    test("the first chunk starts where the request does", () => {
        const from = FROM + 20 * MINUTE;
        const slices = chunk_plan({ from, to: NOW, every: "5m", final_to: NOW - SETTLE });
        expect(slices[0]).toEqual({ a: from, b: FROM + HOUR, closed: true });
    });

    test("chunks fall on bucket edges", () => {
        expect(chunk_ms("10s")).toBe(HOUR);
        expect(chunk_ms("15m")).toBe(HOUR);
        expect(chunk_ms("1h")).toBe(HOUR);
        expect(chunk_ms("6h")).toBe(6 * HOUR);
        /* Calendar steps follow the site's time zone: not split. */
        expect(chunk_ms("1d")).toBe(null);
        expect(chunk_plan({ from: FROM, to: NOW, every: "1w", final_to: NOW })).toBe(null);
    });

    test("nothing is closed in a view younger than the settle time", () => {
        expect(chunk_plan({ from: NOW - 5 * MINUTE, to: NOW, every: "10s", final_to: NOW - SETTLE }))
            .toBe(null);
    });

    test("a closed request is served whole by the answer cache, not in chunks", () => {
        const { reader, shared } = make({ shared: new SharedAnswers() });
        const req = request(NOW - DAY, { to: NOW - DAY });
        expect(reader.chunk_slices(req, NOW, { cacheable: shared.closed(req, NOW) }, null)).toBe(null);
        const live = request(NOW);
        expect(reader.chunk_slices(live, NOW, { cacheable: shared.closed(live, NOW) }, null)).not.toBe(null);
        /* With chunks off, nothing is split. */
        const off = make({ shared: new SharedAnswers({ chunks: false }) });
        expect(off.reader.chunk_slices(live, NOW, { cacheable: false }, null)).toBe(null);
    });

    test("no chunk ends after the settle time or the end of the rollups", () => {
        const { reader } = make();
        const share = { cacheable: false };
        let slices = reader.chunk_slices(request(NOW), NOW, share, null);
        let closed = slices.filter(s => s.closed);
        expect(closed.at(-1).b).toBe(closed_end(NOW));
        expect(closed.at(-1).b).toBeLessThanOrEqual(NOW - SETTLE);

        /* The rollups end before the settle time: chunks end there. */
        const rstate = { covered_from: -Infinity, rolled_to: T("2026-10-09T00:40:00Z") };
        slices = reader.chunk_slices(request(NOW), NOW, share, rstate);
        closed = slices.filter(s => s.closed);
        expect(closed.at(-1).b).toBe(T("2026-10-09T00:00:00Z"));
        expect(slices.at(-1)).toEqual({ a: T("2026-10-09T00:00:00Z"), b: NOW, closed: false });

        /* Raw-only steps do not wait for the rollups. */
        slices = reader.chunk_slices(request(NOW, { every: "10s", from: NOW - 3 * HOUR }), NOW, share, rstate);
        expect(slices.filter(s => s.closed).at(-1).b).toBe(closed_end(NOW));
    });
});


describe("splitting and joining", () => {
    const slices = [{ a: FROM, b: FROM + HOUR }, { a: FROM + HOUR, b: FROM + 2 * HOUR }, { a: FROM + 2 * HOUR, b: NOW }];

    test("counts split at the slice edges join back the same", () => {
        const counts = new Map([
            [D1, [[FROM, 3], [FROM + 30 * MINUTE, 4], [FROM + HOUR, 5], [FROM + 3 * HOUR, 6]]],
            [D2, [[FROM + 2 * HOUR + MINUTE, 7]]],
        ]);
        const parts = split_counts(counts, slices);
        expect(parts.map(p => p.size)).toEqual([1, 1, 2]);
        expect(join_counts(parts)).toEqual(counts);
    });

    test("means split at the slice edges join back the same", () => {
        const means = [
            { points: [[FROM, 1.5, 3], [FROM + HOUR, 2.25, 4], [FROM + 2 * HOUR, 0.1, 1]],
                unit: { t: FROM + 2 * HOUR + 5, unit: "kW", type: "d" } },
            null,
            { points: [[FROM, 7, 1]], unit: { t: FROM + 10, unit: null, type: "i" } },
        ];
        const metrics = [MEAN[0], MEAN[1], MEAN[2]];
        expect(join_means(split_means(means, slices), metrics)).toEqual(means);
    });

    test("a slice whose newest unit was in a later slice cannot stand alone", () => {
        const means = [{ points: [[FROM, 1, 1], [FROM + HOUR, 2, 1]],
            unit: { t: FROM + HOUR + 1, unit: "kW", type: "d" } }];
        const [first, second] = split_means(means, slices);
        expect(first[0].known).toBe(false);
        expect(second[0].known).toBe(true);
        /* With the later slice, the unit is known. */
        expect(join_means([first, second, []], [MEAN[0]])[0].unit.unit).toBe("kW");
        /* Without it, the joined answer would guess: it says so instead. */
        expect(join_means([first, [null], [null]], [MEAN[0]])).toBe(null);
    });

    test("the split of a real answer joins back to it", async () => {
        const rows = model.run(plain.reader.mean_queries(
            [{ devices: [D1, D2], windows: [[FROM, NOW]], metrics: MEAN }], "1m", "sparkplug", 100, null)[0])
            .map(r => ({ ...r, _time: new Date(r._time).toISOString() }));
        const means = collect_means(rows, MEAN, "1m", "sparkplug");
        const all = chunk_plan({ from: FROM, to: NOW, every: "1m", final_to: NOW - SETTLE });
        expect(join_means(split_means(means, all), MEAN)).toEqual(means);
    });
});


describe("a live view", () => {
    test("reads the whole range once, then only the open tail", async () => {
        const r = make({ shared: new SharedAnswers({ cache: false, chunk_ttl_ms: HOUR }) });
        const first = await both(r, NOW);
        expect(r.rec.earliest()).toBe(FROM);
        /* One count query and one means query, as without the cache. */
        expect(r.rec.seen.length).toBe(2);
        expect(r.shared.chunks.size).toBe(2 * 25);
        expect(first.metrics[0].unit).toBe("F");
        expect(first.metrics[3].unit).toBe("bar");

        /* A refresh a minute later reads from the end of the closed
         * hours, and nothing before. */
        vi.setSystemTime(NOW + MINUTE);
        let n = r.rec.seen.length;
        await both(r, NOW + MINUTE);
        expect(r.rec.seen.length - n).toBe(2);
        expect(r.rec.earliest(n)).toBe(closed_end(NOW));

        /* 50 minutes later, once the next hour has closed: that hour and
         * the tail, still one read each for the counts and the means. */
        vi.setSystemTime(NOW + 50 * MINUTE);
        n = r.rec.seen.length;
        await both(r, NOW + 50 * MINUTE);
        expect(r.rec.seen.length - n).toBe(2);
        expect(r.rec.earliest(n)).toBe(closed_end(NOW + MINUTE));
        expect(r.shared.chunks.size).toBe(2 * 26);
    });

    test("by default, closed hours are read again after 5 minutes", async () => {
        const r = make();
        await both(r, NOW);
        vi.setSystemTime(NOW + 4 * MINUTE);
        let n = r.rec.seen.length;
        await both(r, NOW + 4 * MINUTE);
        expect(r.rec.earliest(n)).toBe(closed_end(NOW));

        vi.setSystemTime(NOW + 6 * MINUTE);
        n = r.rec.seen.length;
        await both(r, NOW + 6 * MINUTE);
        expect(r.rec.earliest(n)).toBe(FROM);
    });

    test("a refresh picks up data that arrives in the open tail", async () => {
        const local = new FluxModel();
        fill(local);
        const rec = recorded(local);
        const reader = new SeriesReader({ debug, buckets: { sparkplug: RAW }, query_api: rec.api,
            shared: new SharedAnswers({ cache: false }) });
        const req = request(NOW, { mean: [MEAN[0]] });
        const before = await reader.run(req, all_of(NOW), NOW, new AbortController().signal, null);

        /* A point after the end of the closed hours, in the settle time. */
        const late = closed_end(NOW) + 7 * MINUTE + 3 * SECOND;
        local.write(RAW, "Temp:d", "value", { topLevelInstance: D1, path: "Line/A", unit: "F" }, late, 1000);
        const after = await reader.run(req, all_of(NOW), NOW, new AbortController().signal, null);
        const at = s => s.metrics[0].points.find(p => p[0] == closed_end(NOW) + 7 * MINUTE);
        expect(at(after)[2]).toBe(at(before)[2] + 1);
    });

    test("a different window of the same data reuses the closed chunks", async () => {
        const r = make();
        await both(r, NOW);
        /* The last 6 hours: its first chunks are the ones read above. */
        const from = FROM + 20 * HOUR;
        const n = r.rec.seen.length;
        await both(r, NOW, request(NOW, { from }), all_of(NOW, from));
        expect(r.rec.earliest(n)).toBe(closed_end(NOW));
    });

    test("is the same on worker threads", async () => {
        const pool = new WorkerPool({ size: 1, min_bytes: 0 });
        try {
            const r = make({ pool });
            await both(r, NOW);
            vi.setSystemTime(NOW + HOUR);
            await both(r, NOW + HOUR);
            expect(pool.stats.worker).toBeGreaterThanOrEqual(4);
        }
        finally {
            await pool.stop();
        }
    });

    test("is the same from rows, when the query API cannot give bytes", async () => {
        const r = make({ api: {} });
        await both(r, NOW);
        const n = r.rec.seen.length;
        await both(r, NOW + MINUTE);
        expect(r.rec.earliest(n)).toBe(closed_end(NOW));
    });
});


describe("sharing", () => {
    test("users whose permissions give the same query share closed chunks", async () => {
        /* One cache, two users with the same grants: the same windows. */
        const r = make();
        await both(r, NOW);
        const n = r.rec.seen.length;
        await both(r, NOW + 2 * SECOND);
        expect(r.rec.earliest(n)).toBe(closed_end(NOW));
    });

    test("never across different grants", async () => {
        const r = make();
        await both(r, NOW);

        /* A user whose dataset window for D1 starts at 05:30: every
         * chunk after it reads differently, so none is shared. */
        let n = r.rec.seen.length;
        const narrow = new Map([[D1, [[FROM + 5.5 * HOUR, NOW]]], [D2, [[FROM, NOW]]]]);
        await both(r, NOW, request(NOW), narrow);
        expect(r.rec.earliest(n)).toBe(FROM);

        /* A user who may see D1 only: the counts read other devices,
         * so they are not shared. The means of D1 are the same query
         * whoever asks, so they are. */
        n = r.rec.seen.length;
        const d1 = new Map([[D1, [[FROM, NOW]]]]);
        await both(r, NOW, request(NOW, { mean: [MEAN[0]] }), d1);
        const counts = r.rec.seen.slice(n).filter(s => !s.text.includes("yield("));
        expect(Math.min(...counts.flatMap(s => s.ranges.map(x => x[0])))).toBe(FROM);
    });

    test("different metrics do not share means", async () => {
        const r = make();
        await both(r, NOW);
        const n = r.rec.seen.length;
        await both(r, NOW, request(NOW, { mean: [MEAN[2], MEAN[0]] }));
        const means = r.rec.seen.slice(n).filter(s => s.text.includes("yield("));
        expect(Math.min(...means.flatMap(s => s.ranges.map(x => x[0])))).toBe(FROM);
    });
});


describe("cache limits", () => {
    test("a dataset change drops its chunks", async () => {
        const shared = new SharedAnswers({ cache: false });
        const changes = new rx.Subject();
        shared.follow(changes);
        const r = make({ shared });
        await both(r, NOW);
        expect(shared.chunks.size).toBeGreaterThan(0);

        changes.next({ changed: new Set(["another dataset"]) });
        expect(shared.chunks.size).toBe(50);
        changes.next({ changed: new Set([DS]) });
        expect(shared.chunks.size).toBe(0);

        const n = r.rec.seen.length;
        await both(r, NOW);
        expect(r.rec.earliest(n)).toBe(FROM);

        /* Any change at all drops everything. */
        changes.next({ changed: null });
        expect(shared.chunks.size).toBe(0);
        shared.stop();
    });

    test("closed chunks expire", async () => {
        const r = make({ shared: new SharedAnswers({ cache: false, chunk_ttl_ms: 30 * MINUTE }) });
        await both(r, NOW);
        vi.setSystemTime(NOW + 31 * MINUTE);
        const n = r.rec.seen.length;
        await both(r, NOW + 31 * MINUTE);
        expect(r.rec.earliest(n)).toBe(FROM);
    });

    test("the cache stays within its memory budget", async () => {
        /* Half of what one view's chunks take. */
        const full = make();
        await both(full, NOW);
        const max = Math.floor(full.shared.chunks.bytes / 2);
        const shared = new SharedAnswers({ cache: false, chunk_max_bytes: max });
        const r = make({ shared });
        await both(r, NOW);
        expect(shared.chunks.bytes).toBeLessThanOrEqual(max);
        expect(shared.chunks.stats.evicted).toBeGreaterThan(0);
        /* Evicted chunks are read again, and the answer is the same. */
        await both(r, NOW + MINUTE);
    });

    test("an evicted chunk in the middle is read on its own", async () => {
        const r = make();
        await both(r, NOW);
        /* Drop the chunks of 10:00 to 11:00 on the first day. */
        const keys = [...r.shared.chunks.entries.keys()];
        const order = keys.filter((k, i) => i % 25 == 10);
        for (const k of order) r.shared.chunks.entries.delete(k);
        const n = r.rec.seen.length;
        await both(r, NOW + MINUTE);
        /* That hour, and the tail: two reads each for counts and means. */
        expect(r.rec.seen.length - n).toBe(4);
    });
});


describe("the request log", () => {
    test("shows how many closed chunks came from the cache", () => {
        const stats = new RequestStats(0);
        stats.chunks = { hit: 25, closed: 26 };
        expect(stats.fields(null, 0)).toContain("chunks=25/26");
        expect(new RequestStats(0).fields(null, 0)).not.toContain("chunks=");
    });
});

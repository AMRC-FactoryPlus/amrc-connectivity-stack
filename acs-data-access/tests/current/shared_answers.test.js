/*
 * ACS Data Access Service
 * Tests for shared answers: identical series queries in flight run
 * once, and closed-range answers are cached.
 * Copyright 2026 University of Sheffield
 *
 * These run the real series route and SeriesReader against fakes for
 * Auth, the ConfigDB dataset map and InfluxDB. Time is fake: the tests
 * move vitest's fake clock, or a clock of their own, by hand.
 */

import http from "node:http";
import util from "node:util";

import express from "express";
import * as rx from "rxjs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { APIv1 } from "../../lib/api-v1.js";
import { DataFlow } from "../../lib/dataflow.js";
import { DataAccess as Constants } from "../../lib/constants.js";
import { SeriesReader } from "../../lib/series-reader.js";
import { ObservedSeriesReader, request_log } from "../../lib/request-log.js";
import {
    AnswerCache, InFlight, SharedAnswers, SHARED_DEFAULTS, size_of, work_key,
} from "../../lib/shared-answers.js";

const D1 = "11111111-1111-1111-1111-111111111111";
const D2 = "22222222-2222-2222-2222-222222222222";
const D3 = "33333333-3333-3333-3333-333333333333";
const DS = "44444444-4444-4444-4444-444444444444";
const DS2 = "55555555-5555-5555-5555-555555555555";
const ROOT = "root@EXAMPLE.ORG";
const ALICE = "alice@EXAMPLE.ORG";
const BOB = "bob@EXAMPLE.ORG";

const MINUTE = 60 * 1000;
/* "Now" for every test: the day after the data. */
const NOW = Date.parse("2026-10-09T08:00:00.000Z");

const debug = { bound: () => () => {} };

/* A closed one-day request. */
const day = {
    from: "2026-10-08T00:00:00.000Z",
    to: "2026-10-09T00:00:00.000Z",
    every: "1h",
    count: true,
};
const mean_ab = [{ device: D1, metric: "A/B" }];

/* Rows for a query: two count buckets for each device it names, and a
 * mean and a prior value of A/B for D1 if it names D1. */
function rows_for(text) {
    const devices = [D1, D2, D3].filter(d => text.includes(`"${d}"`));
    if (text.includes("|> last()") && !text.includes("yield(name"))
        return devices.includes(D1) ? [{ topLevelInstance: D1, path: "A",
            _measurement: "B:d", _time: "2026-10-07T23:00:00Z", _value: "3" }] : [];
    if (text.includes("yield(name")) {
        if (!devices.includes(D1)) return [];
        const r = { topLevelInstance: D1, path: "A", _measurement: "B:d", _time: "2026-10-08T00:00:00Z" };
        return [
            { ...r, result: "sum", _value: "17" },
            { ...r, result: "n", _value: "2" },
            { ...r, result: "unit", _time: "2026-10-08T00:00:01Z", unit: "kW" },
        ];
    }
    return devices.flatMap(d => [
        { topLevelInstance: d, _time: "2026-10-08T00:00:00Z", _value: "7" },
        { topLevelInstance: d, _time: "2026-10-08T01:00:00Z", _value: "5" },
    ]);
}

/* A fake InfluxDB. Each query takes `cost_ms` of (fake) time, or with
 * `held` waits until the test finishes it. `seen` is every query it
 * ran, `cancelled` the queries whose request was closed. */
function fake_influx({ cost_ms = 0, held = false } = {}) {
    const influx = { seen: [], pending: [], cancelled: 0, running: 0, max_running: 0 };
    influx.queryRows = (query, consumer, signal) => {
        const text = String(query);
        influx.seen.push(text);
        influx.running++;
        influx.max_running = Math.max(influx.max_running, influx.running);
        let timer = null, over = false;
        const finish = () => {
            if (over) return;
            over = true;
            influx.running--;
            for (const r of rows_for(text)) consumer.next(r, { toObject: v => v });
            consumer.complete();
        };
        signal?.addEventListener("abort", () => {
            if (over) return;
            over = true;
            influx.running--;
            influx.cancelled++;
            clearTimeout(timer);
        });
        if (held) influx.pending.push({ text, finish });
        else timer = setTimeout(finish, cost_ms);
    };
    influx.finish_all = () => influx.pending.splice(0).forEach(p => p.finish());
    return influx;
}

/* The series route with a SeriesReader and the given sharing.
 * grants: principal => devices with UseDevice. read: principal =>
 * datasets with ReadDataset. ROOT may do anything. */
function make_api({ grants = {}, read = {}, datasets = {}, influx = fake_influx(),
        shared = new SharedAnswers({ now: () => Date.now() }), concurrency = 4,
        Reader = SeriesReader, reader_opts = {},
        cdb = { get_config: async () => undefined } } = {}) {
    const flow = Object.create(DataFlow.prototype);
    const map = new rx.BehaviorSubject(new Map(Object.entries(datasets)));
    flow.datasets = map;

    const api = new APIv1({
        data: flow,
        debug,
        auth: {
            fetch_acl: async principal => (perm, target) => principal == ROOT
                || (perm == Constants.Perm.UseDevice && (grants[principal] ?? []).includes(target)),
            check_acl: async (principal, perm, target) => principal == ROOT
                || (perm == Constants.Perm.ReadDataset && (read[principal] ?? []).includes(target)),
        },
        cdb,
    });
    api.seriesReader = new Reader({
        debug, influx_bucket: "default", query_api: influx, concurrency, shared,
        ...reader_opts,
    });
    return { api, influx, shared, datasets: map };
}

function fake_res() {
    return {
        statusCode: null, body: null, headers: {}, writableEnded: false,
        listeners: {},
        status(s) { this.statusCode = s; return this; },
        json(b) { this.body = b; this.writableEnded = true; return this; },
        set(k, v) { this.headers[k] = v; return this; },
        on(e, f) { this.listeners[e] = f; },
        off(e) { delete this.listeners[e]; },
    };
}

/* Starts a series request. `res.done` settles when the route ends. */
function start(api, auth, body) {
    const res = fake_res();
    res.done = api.series({ auth, body }, res).catch(err => {
        if (!err.status) throw err;
        res.statusCode = err.status;
    }).then(() => res);
    return res;
}

const call = (api, auth, body) => start(api, auth, body).done;

/* The parts of an answer that do not depend on when it was made. */
const answer = res => {
    const { asOf, ...body } = res.body;
    return body;
};

const whole_device = device => ({
    structure: Constants.App.SparkplugSrc, config: { source: device } });

/* Lets every promise and immediate settle, without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);


beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
});
afterEach(() => {
    vi.useRealTimers();
});


describe("work keys and sizes", () => {
    test("keys differ when any part differs, and keep part boundaries", () => {
        expect(work_key(["a", "b"])).toBe(work_key(["a", "b"]));
        expect(work_key(["a", "b"])).not.toBe(work_key(["a", "c"]));
        expect(work_key(["ab", "c"])).not.toBe(work_key(["a", "bc"]));
        expect(work_key(["q", [1, 2]])).not.toBe(work_key(["q", [12]]));
    });

    test("a one-day one-minute answer is estimated at a few MB", () => {
        const points = Array.from({ length: 1500 }, (_, i) => [i * MINUTE, 1.5, 60]);
        const metrics = Array.from({ length: 50 }, () => ({
            device: D1, metric: "A/B", type: "d", unit: null, points }));
        const bytes = size_of(metrics);
        expect(bytes).toBeGreaterThan(50 * 1500 * 32);
        expect(bytes).toBeLessThan(50 * 1500 * 200);
        expect(size_of(new Map([[D1, [[0, 7]]]]))).toBeGreaterThan(size_of([[0, 7]]));
    });
});

describe("work in flight", () => {
    test("callers of one key share one run", async () => {
        const flights = new InFlight();
        let runs = 0;
        let finish;
        const start_work = () => {
            runs++;
            return new Promise(r => { finish = r; });
        };
        const calls = Array.from({ length: 10 },
            () => flights.run("k", new AbortController().signal, start_work));
        expect(runs).toBe(1);
        expect(calls.map(c => c.joined)).toEqual([false, ...Array(9).fill(true)]);
        finish("rows");
        expect(await Promise.all(calls.map(c => c.promise))).toEqual(Array(10).fill("rows"));
        expect(flights.size).toBe(0);

        /* Once it has finished, the next caller starts it again. */
        flights.run("k", new AbortController().signal, start_work);
        expect(runs).toBe(2);
    });

    test("a failure reaches every caller", async () => {
        const flights = new InFlight();
        let fail;
        const start_work = () => new Promise((_, r) => { fail = r; });
        const a = flights.run("k", new AbortController().signal, start_work);
        const b = flights.run("k", new AbortController().signal, start_work);
        fail(new Error("boom"));
        await expect(a.promise).rejects.toThrow("boom");
        await expect(b.promise).rejects.toThrow("boom");
    });

    test("a caller that leaves does not stop the work for the others", async () => {
        const flights = new InFlight();
        let work_signal, finish;
        const start_work = s => {
            work_signal = s;
            return new Promise(r => { finish = r; });
        };
        const leaving = new AbortController();
        const a = flights.run("k", leaving.signal, start_work);
        const b = flights.run("k", new AbortController().signal, start_work);
        leaving.abort(new Error("went away"));
        await expect(a.promise).rejects.toThrow("went away");
        expect(work_signal.aborted).toBe(false);
        finish("rows");
        expect(await b.promise).toBe("rows");
    });

    test("the work stops when the last caller leaves, and the next caller starts afresh", async () => {
        const flights = new InFlight();
        const signals = [];
        const start_work = s => {
            signals.push(s);
            return new Promise(() => {});
        };
        const one = new AbortController(), two = new AbortController();
        const a = flights.run("k", one.signal, start_work);
        const b = flights.run("k", two.signal, start_work);
        a.promise.catch(() => {});
        b.promise.catch(() => {});
        one.abort(new Error("one"));
        expect(signals[0].aborted).toBe(false);
        two.abort(new Error("two"));
        expect(signals[0].aborted).toBe(true);
        expect(flights.size).toBe(0);

        const c = flights.run("k", new AbortController().signal, start_work);
        expect(c.joined).toBe(false);
        expect(signals.length).toBe(2);
    });

    test("an aborted caller does not start or join anything", async () => {
        const flights = new InFlight();
        const ctl = new AbortController();
        ctl.abort(new Error("gone"));
        const start_work = vi.fn();
        await expect(flights.run("k", ctl.signal, start_work).promise).rejects.toThrow("gone");
        expect(start_work).not.toHaveBeenCalled();
    });
});

describe("the answer cache", () => {
    function cache(opts = {}) {
        const c = { t: 0 };
        const cache = new AnswerCache({ ttl_ms: 1000, max_bytes: 10000, now: () => c.t, ...opts });
        return { cache, c };
    }

    test("a miss, then a hit", () => {
        const { cache: k } = cache();
        expect(k.get("a")).toBe(undefined);
        k.set("a", [1, 2, 3]);
        expect(k.get("a")).toEqual([1, 2, 3]);
        expect(k.stats).toMatchObject({ hits: 1, misses: 1, stored: 1 });
    });

    test("an entry expires after its time to live", () => {
        const { cache: k, c } = cache();
        k.set("a", [1]);
        c.t = 999;
        expect(k.get("a")).toEqual([1]);
        c.t = 1000;
        expect(k.get("a")).toBe(undefined);
        expect(k.size).toBe(0);
        expect(k.bytes).toBe(0);
        expect(k.stats.expired).toBe(1);
    });

    test("over its memory budget the least recently used entry goes first", () => {
        const big = Array(300).fill(0);
        const bytes = size_of(big) + 2;
        const { cache: k } = cache({ max_bytes: bytes * 3 });
        k.set("a", big);
        k.set("b", big);
        k.set("c", big);
        /* Using a makes b the least recently used. */
        k.get("a");
        k.set("d", big);
        expect([...k.entries.keys()]).toEqual(["c", "a", "d"]);
        expect(k.bytes).toBeLessThanOrEqual(bytes * 3);
        expect(k.stats.evicted).toBe(1);
    });

    test("expired entries go before live ones when the budget is reached", () => {
        const big = Array(300).fill(0);
        const bytes = size_of(big) + 2;
        const { cache: k, c } = cache({ max_bytes: bytes * 2 });
        k.set("a", big);
        c.t = 500;
        k.set("b", big);
        c.t = 1200;
        k.set("c", big);
        expect([...k.entries.keys()]).toEqual(["b", "c"]);
    });

    test("an answer bigger than the whole budget is not kept", () => {
        const { cache: k } = cache({ max_bytes: 100 });
        expect(k.set("a", Array(100).fill(0))).toBe(false);
        expect(k.size).toBe(0);
    });

    test("invalidating a tag drops only its entries", () => {
        const { cache: k } = cache();
        k.set("a", [1], [DS]);
        k.set("b", [2], [DS, DS2]);
        k.set("c", [3], [DS2]);
        k.set("d", [4]);
        expect(k.invalidate(DS)).toBe(2);
        expect([...k.entries.keys()]).toEqual(["c", "d"]);
        expect(k.invalidate(DS)).toBe(0);
        k.clear();
        expect(k.size).toBe(0);
        expect(k.bytes).toBe(0);
    });
});

describe("identical requests in flight", () => {
    test("N identical requests at once run one query of each kind", async () => {
        const influx = fake_influx({ held: true });
        const { api } = make_api({ influx });
        const body = { ...day, devices: [D1, D2], mean: mean_ab };

        const reqs = Array.from({ length: 20 }, () => start(api, ROOT, body));
        await settle();
        expect(influx.seen.length).toBe(2);
        influx.finish_all();
        const done = await Promise.all(reqs.map(r => r.done));

        expect(done.every(r => r.statusCode == 200)).toBe(true);
        const first = answer(done[0]);
        expect(first.metrics[0].points).toEqual([[Date.parse("2026-10-08T00:00:00Z"), 8.5, 2]]);
        for (const r of done) expect(answer(r)).toEqual(first);
        expect(influx.seen.length).toBe(2);
    });

    test("requests for different metrics share the counts", async () => {
        const influx = fake_influx({ held: true });
        const { api } = make_api({ influx });
        const a = start(api, ROOT, { ...day, devices: [D1, D2], mean: mean_ab });
        const b = start(api, ROOT, { ...day, devices: [D1, D2],
            mean: [{ device: D2, metric: "A/B" }] });
        await settle();
        expect(influx.seen.filter(q => !q.includes("yield(name")).length).toBe(1);
        expect(influx.seen.filter(q => q.includes("yield(name")).length).toBe(2);
        influx.finish_all();
        await Promise.all([a.done, b.done]);
        expect(a.statusCode).toBe(200);
        expect(b.statusCode).toBe(200);
        expect(a.body.devices).toEqual(b.body.devices);
    });

    test("one request going away does not cancel the query the others wait for", async () => {
        const influx = fake_influx({ held: true });
        const { api } = make_api({ influx });
        const body = { ...day, devices: [D1] };
        const a = start(api, ROOT, body);
        const b = start(api, ROOT, body);
        await settle();
        expect(influx.seen.length).toBe(1);

        a.listeners.close();
        await a.done;
        expect(a.statusCode).toBe(null);
        expect(influx.cancelled).toBe(0);

        influx.finish_all();
        await b.done;
        expect(b.statusCode).toBe(200);
        expect(b.body.devices[D1].count.length).toBe(2);
    });

    test("when every request goes away the query is cancelled", async () => {
        const influx = fake_influx({ held: true });
        const { api } = make_api({ influx });
        const body = { ...day, devices: [D1] };
        const a = start(api, ROOT, body);
        const b = start(api, ROOT, body);
        await settle();
        a.listeners.close();
        b.listeners.close();
        await Promise.all([a.done, b.done]);
        expect(influx.cancelled).toBe(1);

        /* The next request runs the query again. */
        const c = start(api, ROOT, body);
        await settle();
        expect(influx.seen.length).toBe(2);
        influx.pending.at(-1).finish();
        expect((await c.done).statusCode).toBe(200);
    });

    test("with sharing off, every request runs its own queries", async () => {
        const influx = fake_influx({ held: true });
        const { api } = make_api({ influx, shared: SharedAnswers.off(), concurrency: 20 });
        const body = { ...day, devices: [D1], mean: mean_ab };
        const reqs = Array.from({ length: 5 }, () => start(api, ROOT, body));
        await settle();
        expect(influx.seen.length).toBe(10);
        influx.finish_all();
        await Promise.all(reqs.map(r => r.done));

        const again = start(api, ROOT, body);
        await settle();
        expect(influx.seen.length).toBe(12);
        influx.finish_all();
        expect((await again.done).statusCode).toBe(200);
    });
});

describe("closed-range cache", () => {
    async function run(api, auth, body, influx) {
        const res = start(api, auth, body);
        await settle();
        influx.finish_all();
        return res.done;
    }

    test("a later identical request is answered without InfluxDB", async () => {
        const influx = fake_influx({ held: true });
        const { api, shared } = make_api({ influx });
        const body = { ...day, devices: [D1], mean: mean_ab };
        const first = await run(api, ROOT, body, influx);
        expect(influx.seen.length).toBe(2);

        const second = await run(api, ROOT, body, influx);
        expect(influx.seen.length).toBe(2);
        expect(answer(second)).toEqual(answer(first));
        expect(shared.cache.stats.hits).toBe(2);
    });

    test("counts are cached apart from means, so other metrics reuse them", async () => {
        const influx = fake_influx({ held: true });
        const { api } = make_api({ influx });
        await run(api, ROOT, { ...day, devices: [D1, D2], mean: mean_ab }, influx);
        expect(influx.seen.length).toBe(2);

        await run(api, ROOT, { ...day, devices: [D1, D2],
            mean: [{ device: D2, metric: "A/B" }] }, influx);
        expect(influx.seen.length).toBe(3);
        expect(influx.seen[2]).toContain("yield(name");
    });

    test("an answer expires after the time to live", async () => {
        const influx = fake_influx({ held: true });
        const { api } = make_api({ influx });
        const body = { ...day, devices: [D1] };
        await run(api, ROOT, body, influx);
        vi.advanceTimersByTime(SHARED_DEFAULTS.ttl_ms - 1);
        await run(api, ROOT, body, influx);
        expect(influx.seen.length).toBe(1);
        vi.advanceTimersByTime(1);
        await run(api, ROOT, body, influx);
        expect(influx.seen.length).toBe(2);
    });

    test("an answer that reaches the open tail is never cached", async () => {
        const influx = fake_influx({ held: true });
        const { api, shared } = make_api({ influx });
        /* Ends now, then ends just inside the settle margin. */
        const ends = [NOW, NOW - SHARED_DEFAULTS.settle_ms + MINUTE];
        for (const to of ends) {
            const body = { devices: [D1], every: "1m", count: true, mean: mean_ab,
                from: new Date(to - 60 * MINUTE).toISOString(), to: new Date(to).toISOString() };
            const before = influx.seen.length;
            await run(api, ROOT, body, influx);
            await run(api, ROOT, body, influx);
            expect(influx.seen.length).toBe(before + 4);
        }
        expect(shared.cache.size).toBe(0);

        /* At the margin itself the range is closed. */
        const to = NOW - SHARED_DEFAULTS.settle_ms;
        const body = { devices: [D1], every: "1m", count: true,
            from: new Date(to - 60 * MINUTE).toISOString(), to: new Date(to).toISOString() };
        await run(api, ROOT, body, influx);
        await run(api, ROOT, body, influx);
        expect(shared.cache.size).toBe(1);
    });

    test("an open-tail request still shares a query in flight", async () => {
        const influx = fake_influx({ held: true });
        const { api } = make_api({ influx });
        const body = { devices: [D1], every: "1m", count: true,
            from: new Date(NOW - 60 * MINUTE).toISOString(), to: new Date(NOW).toISOString() };
        const reqs = [start(api, ROOT, body), start(api, ROOT, body)];
        await settle();
        expect(influx.seen.length).toBe(1);
        influx.finish_all();
        await Promise.all(reqs.map(r => r.done));
    });

    test("with the cache off, only queries in flight are shared", async () => {
        const influx = fake_influx({ held: true });
        const { api, shared } = make_api({ influx, shared: new SharedAnswers({ cache: false }) });
        expect(shared.cache).toBe(null);
        const body = { ...day, devices: [D1] };
        await run(api, ROOT, body, influx);
        await run(api, ROOT, body, influx);
        expect(influx.seen.length).toBe(2);
    });

    test("prior values added to a cached answer do not change the cache", async () => {
        const influx = fake_influx({ held: true });
        const { api, shared } = make_api({ influx });
        const body = { ...day, devices: [D1], mean: mean_ab, prior: true };
        const first = await run(api, ROOT, body, influx);
        const second = await run(api, ROOT, body, influx);
        expect(second.body.metrics[0].prior).toEqual([Date.parse("2026-10-07T23:00:00Z"), 3]);
        expect(answer(second)).toEqual(answer(first));
        for (const { value } of shared.cache.entries.values())
            if (Array.isArray(value))
                for (const s of value) expect(s).not.toHaveProperty("prior");
    });
});

describe("counts from the coverage summary", () => {
    const HOUR = 60 * MINUTE;
    const DAY = 24 * HOUR;
    const coverage = state => ({ bucket: "acs_coverage", read_state: () => state });
    const body = {
        devices: [D1], count: true, every: "1w",
        from: new Date(NOW - 365 * DAY).toISOString(),
        to: new Date(NOW - 10 * DAY).toISOString(),
    };

    async function run(api, influx) {
        const res = start(api, ROOT, body);
        await settle();
        influx.finish_all();
        return res.done;
    }

    test("counts with pending ranges are never cached", async () => {
        const influx = fake_influx({ held: true });
        const state = { covered_from: NOW - 30 * DAY, summary_to: NOW - 2 * HOUR };
        const { api, shared } = make_api({ influx, reader_opts: { coverage: coverage(state) } });
        const first = await run(api, influx);
        expect(first.body.pending.length).toBe(1);
        const queries = influx.seen.length;
        await run(api, influx);
        expect(influx.seen.length).toBe(2 * queries);
        expect(shared.cache.size).toBe(0);
    });

    test("complete counts are cached, and a new summary state reads afresh", async () => {
        const influx = fake_influx({ held: true });
        const state = { covered_from: -Infinity, summary_to: NOW - 2 * HOUR };
        const { api, shared } = make_api({ influx, reader_opts: { coverage: coverage(state) } });
        const first = await run(api, influx);
        expect(first.body.pending).toBeUndefined();
        expect(first.body.source).toBe("coverage");
        const queries = influx.seen.length;
        await run(api, influx);
        expect(influx.seen.length).toBe(queries);
        expect(shared.cache.size).toBe(1);

        /* The summary stops before the request now: raw data answers
         * the rest, which is new work with a new key. */
        state.summary_to = NOW - 20 * DAY;
        const third = await run(api, influx);
        expect(third.body.source).toBe("mixed");
        expect(influx.seen.length).toBeGreaterThan(queries);
    });
});

describe("dataset changes drop cached answers", () => {
    async function run(api, body, influx) {
        const res = start(api, ROOT, body);
        await settle();
        influx.finish_all();
        return res.done;
    }

    test("a changed dataset's answers are dropped and others kept", async () => {
        const influx = fake_influx({ held: true });
        const datasets = { [DS]: whole_device(D1), [DS2]: whole_device(D2) };
        const { api, shared } = make_api({ influx, datasets });
        const changes = new rx.Subject();
        shared.follow(changes);

        await run(api, { ...day, dataset: DS }, influx);
        await run(api, { ...day, dataset: DS2 }, influx);
        expect(influx.seen.length).toBe(2);

        changes.next({ changed: new Set([DS]) });
        await run(api, { ...day, dataset: DS }, influx);
        await run(api, { ...day, dataset: DS2 }, influx);
        expect(influx.seen.length).toBe(3);

        /* null means any dataset may have changed. */
        changes.next({ changed: null });
        expect(shared.cache.size).toBe(0);
        shared.stop();
    });

    test("a new definition reads new queries even before the change arrives", async () => {
        const influx = fake_influx({ held: true });
        const { api, datasets } = make_api({ influx, datasets: { [DS]: whole_device(D1) } });
        const first = await run(api, { ...day, dataset: DS }, influx);
        expect(Object.keys(first.body.devices)).toEqual([D1]);

        datasets.next(new Map([[DS, whole_device(D2)]]));
        const second = await run(api, { ...day, dataset: DS }, influx);
        expect(influx.seen.length).toBe(2);
        expect(Object.keys(second.body.devices)).toEqual([D2]);
        expect(influx.seen[1]).toContain(D2);
        expect(influx.seen[1]).not.toContain(D1);
    });
});

describe("sharing never widens a caller's permissions", () => {
    test("callers with different device grants never share rows", async () => {
        const influx = fake_influx({ held: true });
        const { api } = make_api({ influx, grants: { [ALICE]: [D1, D2], [BOB]: [D1] } });
        const body = { ...day, devices: [D1, D2], mean: [{ device: D2, metric: "A/B" }] };

        const alice = start(api, ALICE, body);
        await settle();
        const bob = start(api, BOB, body);
        await settle();

        /* Bob's count query names only D1, so it cannot join Alice's. */
        const counts = influx.seen.filter(q => !q.includes("yield(name"));
        expect(counts.length).toBe(2);
        expect(counts[1]).toContain(D1);
        expect(counts[1]).not.toContain(D2);

        influx.finish_all();
        await Promise.all([alice.done, bob.done]);
        expect(Object.keys(alice.body.devices)).toEqual([D1, D2]);
        expect(Object.keys(bob.body.devices)).toEqual([D1]);
        expect(bob.body.denied).toEqual([D2]);
        expect(bob.body.metrics).toEqual([]);

        /* And Alice's cached answer does not reach Bob later. */
        const again = start(api, BOB, body);
        await settle();
        influx.finish_all();
        await again.done;
        expect(Object.keys(again.body.devices)).toEqual([D1]);
        expect(again.body.metrics).toEqual([]);
        expect(JSON.stringify(again.body.devices)).not.toContain(D2);
    });

    test("a caller without the dataset grant gets 403 while another's query runs and after it is cached", async () => {
        const influx = fake_influx({ held: true });
        const { api } = make_api({ influx, read: { [ALICE]: [DS] },
            datasets: { [DS]: whole_device(D1) } });
        const body = { ...day, dataset: DS, mean: mean_ab };

        const alice = start(api, ALICE, body);
        await settle();
        const bob = start(api, BOB, body);
        await settle();
        expect((await bob.done).statusCode).toBe(403);

        influx.finish_all();
        expect((await alice.done).statusCode).toBe(200);
        const seen = influx.seen.length;

        expect((await call(api, BOB, body)).statusCode).toBe(403);
        expect((await call(api, ALICE, body)).statusCode).toBe(200);
        expect(influx.seen.length).toBe(seen);
    });

    test("two datasets of one device share only what both grant", async () => {
        /* Each dataset grants one metric of D1. Counts are per device,
         * so both grant the same counts, and share them; each means
         * query names its own metric. */
        const sub = metric => ({ structure: Constants.App.SparkplugSubset,
            config: { source: D1, metrics: [{ instance: D1, metric }] } });
        const origin = {
            Instance_UUID: D1,
            Load: { Sparkplug_Type: "Double", Record_To_Historian: true },
            Temp: { Sparkplug_Type: "Double", Record_To_Historian: true },
        };
        const influx = fake_influx({ held: true });
        const { api } = make_api({ influx,
            read: { [ALICE]: [DS], [BOB]: [DS2] },
            datasets: { [DS]: sub("Load"), [DS2]: sub("Temp") },
            cdb: { get_config: async () => ({ originMap: origin }) } });

        const alice = start(api, ALICE, { ...day, dataset: DS,
            mean: [{ device: D1, metric: "Load" }] });
        const bob = start(api, BOB, { ...day, dataset: DS2,
            mean: [{ device: D1, metric: "Temp" }] });
        await settle();
        const counts = influx.seen.filter(q => !q.includes("yield(name"));
        const means = influx.seen.filter(q => q.includes("yield(name"));
        expect(counts.length).toBe(1);
        expect(means.length).toBe(2);
        expect(means.find(q => q.includes("Load"))).not.toContain("Temp");
        expect(means.find(q => q.includes("Temp"))).not.toContain("Load");
        influx.finish_all();
        await Promise.all([alice.done, bob.done]);
        expect(alice.statusCode).toBe(200);
        expect(bob.statusCode).toBe(200);

        /* Bob cannot ask for Alice's metric through his dataset. */
        const stolen = start(api, BOB, { ...day, dataset: DS2,
            mean: [{ device: D1, metric: "Load" }] });
        await settle();
        expect((await stolen.done).statusCode).toBe(422);
    });
});

describe("the load-test pattern", () => {
    /* The Data tab load of the load test: one day at one minute, counts
     * and a mean, the dataset's devices. Each InfluxDB query costs 3 s
     * of fake time, and 4 run at once. */
    const COST = 3000;
    /* Ten datasets, each of its own device. */
    const devices = Array.from({ length: 10 }, (_, i) =>
        `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const uuids = devices.map((_, i) =>
        `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`);
    const datasets = Object.fromEntries(uuids.map((ds, i) => [ds, whole_device(devices[i])]));
    const body = dataset => ({
        dataset, from: "2026-10-07T23:00:00.000Z", to: "2026-10-09T00:00:00.000Z",
        every: "1m", count: true,
        mean: [{ device: devices[uuids.indexOf(dataset)], metric: "A/B" }],
    });

    /* Sends one request per user at once, and runs fake time until all
     * have answered. Returns the answers and the fake time they took. */
    async function crowd(api, sets) {
        const t0 = Date.now();
        const reqs = sets.map(ds => start(api, ROOT, body(ds)));
        let done = false;
        const all = Promise.all(reqs.map(r => r.done)).then(r => { done = true; return r; });
        while (!done) await vi.advanceTimersByTimeAsync(100);
        return { answers: await all, ms: Date.now() - t0 };
    }

    test("100 users on one dataset cost one query of each kind", async () => {
        const influx = fake_influx({ cost_ms: COST });
        const { api } = make_api({ influx, datasets });
        const { answers, ms } = await crowd(api, Array(100).fill(uuids[0]));

        expect(answers.every(r => r.statusCode == 200)).toBe(true);
        expect(influx.seen.length).toBe(2);
        expect(ms).toBeLessThanOrEqual(COST + 100);

        /* A second wave is answered from the cache. */
        const again = await crowd(api, Array(100).fill(uuids[0]));
        expect(again.answers.every(r => r.statusCode == 200)).toBe(true);
        expect(influx.seen.length).toBe(2);
    });

    test("100 users over 10 datasets cost one query per distinct query", async () => {
        const influx = fake_influx({ cost_ms: COST });
        const { api } = make_api({ influx, datasets });
        const sets = Array.from({ length: 100 }, (_, i) => uuids[i % 10]);
        const { answers, ms } = await crowd(api, sets);

        expect(answers.every(r => r.statusCode == 200)).toBe(true);
        expect(influx.seen.length).toBe(20);
        expect(new Set(influx.seen).size).toBe(20);
        expect(influx.max_running).toBeLessThanOrEqual(4);
        /* 20 queries through 4 slots at 3 s each. */
        expect(ms).toBeLessThanOrEqual(5 * COST + 100);
        for (const [i, r] of answers.entries())
            expect(Object.keys(r.body.devices)).toEqual([devices[i % 10]]);
    });

    test("without sharing the same crowd queues 200 queries and most time out", async () => {
        const influx = fake_influx({ cost_ms: COST });
        const { api } = make_api({ influx, datasets, shared: SharedAnswers.off() });
        const { answers } = await crowd(api, Array(100).fill(uuids[0]));

        /* 4 slots at 3 s a query drain 160 queries in the 120 s request
         * limit, so at most 80 users are answered and the rest time
         * out. */
        const ok = answers.filter(r => r.statusCode == 200).length;
        expect(ok).toBeGreaterThan(70);
        expect(ok).toBeLessThanOrEqual(80);
        expect(answers.filter(r => r.statusCode == 504).length).toBe(100 - ok);
        expect(influx.seen.length).toBeGreaterThan(100);
    });
});

describe("the request log shows shared answers", () => {
    /* A debug that keeps every line by tag. */
    function capture_debug() {
        const lines = [];
        return {
            lines,
            of: tag => lines.filter(l => l.tag == tag).map(l => l.text),
            bound: tag => (...args) => lines.push({ tag, text: util.format(...args) }),
        };
    }

    const servers = [];
    afterEach(async () => {
        await Promise.all(servers.splice(0).map(s => new Promise(r => {
            s.closeAllConnections();
            s.close(r);
        })));
    });

    async function serve(influx, clock) {
        const log = capture_debug();
        const { api } = make_api({ influx, Reader: ObservedSeriesReader,
            reader_opts: { now: clock.now } });
        const app = express();
        app.use(express.json());
        app.use((req, res, next) => { req.auth = ROOT; next(); });
        app.use(request_log({ debug: log, now: clock.now }));
        app.use("/v1", api.routes);
        const server = http.createServer(app);
        await new Promise(r => server.listen(0, "127.0.0.1", r));
        servers.push(server);
        return { log, port: server.address().port };
    }

    function send(port, body) {
        return new Promise((resolve, reject) => {
            const data = JSON.stringify(body);
            const req = http.request({
                host: "127.0.0.1", port, method: "POST", path: "/v1/series",
                headers: { "Content-Type": "application/json" },
            }, res => {
                res.resume();
                res.on("end", () => resolve({ status: res.statusCode, headers: res.headers }));
            });
            req.on("error", reject);
            req.end(data);
        });
    }

    test("miss, joined and hit, in the log line and Server-Timing", async () => {
        /* Real timers here: the requests go over a socket. Time in the
         * log comes from the test's own clock. */
        vi.useRealTimers();
        const clock = { t: 0, now: () => clock.t };
        const influx = fake_influx({ held: true });
        const { log, port } = await serve(influx, clock);
        const body = { ...day, devices: [D1], mean: mean_ab };

        const first = send(port, body);
        await vi.waitFor(() => expect(influx.pending.length).toBe(2));
        const second = send(port, body);
        /* Give the second request time to reach the shared pieces. */
        await new Promise(r => setTimeout(r, 50));
        clock.t = 400;
        influx.finish_all();
        const [a, b] = await Promise.all([first, second]);
        const c = await send(port, body);

        expect(influx.seen.length).toBe(2);
        expect(a.headers["server-timing"]).toBe(
            "queue;dur=0, influx;dur=400, shared;desc=miss, total;dur=400");
        expect(b.headers["server-timing"]).toBe(
            "shared;desc=joined;dur=400, total;dur=400");
        expect(c.headers["server-timing"]).toBe("shared;desc=hit, total;dur=0");

        await vi.waitFor(() => expect(log.of("request").length).toBe(3));
        const lines = log.of("request");
        expect(lines.find(l => l.includes("shared=miss"))).toMatch(/queries=2 .* shared=miss bytes=/);
        expect(lines.find(l => l.includes("shared=joined"))).toMatch(/ shared=joined joined=400ms bytes=/);
        expect(lines.find(l => l.includes("shared=hit"))).not.toMatch(/queries=/);
    });
});

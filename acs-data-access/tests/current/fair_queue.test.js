/*
 * ACS Data Access Service
 * Tests for the series query queue: callers served in turn, and the
 * early 503 for queries that could not finish in time.
 * Copyright 2026 University of Sheffield
 *
 * These run the FairQueue on its own, the SeriesReader around it, and
 * the series route, against a fake InfluxDB. Time is vitest's fake
 * clock, moved by hand.
 */

import * as rx from "rxjs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { APIv1 } from "../../lib/api-v1.js";
import { DataFlow } from "../../lib/dataflow.js";
import {
    Durations, FairQueue, QUEUE_DEFAULTS, current_request, within_request,
} from "../../lib/fair-queue.js";
import { ObservedSeriesReader } from "../../lib/request-log.js";
import { SeriesAbort, SeriesReader } from "../../lib/series-reader.js";
import { SharedAnswers } from "../../lib/shared-answers.js";

const D1 = "11111111-1111-1111-1111-111111111111";
const ROOT = "root@EXAMPLE.ORG";
const ALICE = "alice@EXAMPLE.ORG";
const BOB = "bob@EXAMPLE.ORG";

const SECOND = 1000;
const NOW = Date.parse("2026-10-09T08:00:00.000Z");

const debug = { bound: () => () => {} };

/* Lets every promise settle, without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

/* A task that ends when the test says. `log` gets its name when it
 * starts. */
function held(log, name) {
    let finish;
    const fn = () => {
        log.push(name);
        return new Promise(resolve => { finish = resolve; });
    };
    fn.finish = v => finish(v);
    return fn;
}

/* A fake InfluxDB. Each query takes `cost_ms` of fake time. `seen` is
 * every query it ran, in the order they started. */
function fake_influx({ cost_ms = SECOND, held: hold = false } = {}) {
    const influx = { seen: [], pending: [] };
    influx.queryRows = (query, consumer, signal) => {
        const text = String(query);
        influx.seen.push(text);
        let over = false;
        const finish = () => {
            if (over) return;
            over = true;
            if (text.includes("count()") || text.includes("|> count"))
                consumer.next({ topLevelInstance: D1,
                    _time: "2026-10-08T00:00:00Z", _value: "7" }, { toObject: v => v });
            consumer.complete();
        };
        signal?.addEventListener("abort", () => { over = true; });
        if (hold) influx.pending.push(finish);
        else setTimeout(finish, cost_ms);
    };
    influx.finish_all = () => influx.pending.splice(0).forEach(f => f());
    return influx;
}

function reader_with(influx, opts = {}) {
    return new SeriesReader({
        debug, influx_bucket: "default", query_api: influx, concurrency: 1,
        ...opts,
    });
}

/* Queues `n` queries for a caller with a far deadline, so none is
 * refused. Returns their promises, which never reject. */
function queue_for(reader, caller, n, { prefix = caller, kind = "counts" } = {}) {
    const signal = new AbortController().signal;
    return within_request({ caller, deadline: Date.now() + 24 * 3600 * SECOND }, () =>
        Array.from({ length: n }, (_, i) =>
            reader.query_rows(`${prefix} ${i}`, signal, "sparkplug", kind)
                .catch(err => err)));
}

/* The series route over a SeriesReader. ROOT may do anything. */
function make_api(reader) {
    const flow = Object.create(DataFlow.prototype);
    flow.datasets = new rx.BehaviorSubject(new Map());
    const api = new APIv1({
        data: flow,
        debug,
        auth: {
            fetch_acl: async () => () => true,
            check_acl: async () => true,
        },
        cdb: { get_config: async () => undefined },
    });
    api.seriesReader = reader;
    return api;
}

function fake_res() {
    return {
        statusCode: null, body: null, headers: {}, writableEnded: false,
        status(s) { this.statusCode = s; return this; },
        json(b) { this.body = b; this.writableEnded = true; return this; },
        set(k, v) { this.headers[k] = v; return this; },
        on() {},
        off() {},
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

/* A one-day count over one device: one query. */
const day_counts = {
    devices: [D1],
    from: "2026-10-08T00:00:00.000Z",
    to: "2026-10-09T00:00:00.000Z",
    every: "1h",
    count: true,
};


beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
});
afterEach(() => {
    vi.useRealTimers();
});


describe("serving callers in turn", () => {
    test("a free slot runs a task at once", async () => {
        const q = new FairQueue({ concurrency: 2 });
        const log = [];
        const a = held(log, "a");
        const p = q.run(a, { caller: ALICE });
        expect(log).toEqual(["a"]);
        expect(q.running).toBe(1);
        expect(q.waiting).toBe(0);
        a.finish(7);
        await expect(p).resolves.toBe(7);
        expect(q.running).toBe(0);
    });

    test("callers take turns, and each caller's tasks keep their order", async () => {
        const q = new FairQueue({ concurrency: 1 });
        const log = [];
        const tasks = {};
        const add = (caller, name) => {
            tasks[name] = held(log, name);
            q.run(tasks[name], { caller });
        };
        add(ALICE, "a0");
        for (const n of ["a1", "a2", "a3"]) add(ALICE, n);
        add(BOB, "b1");
        add(BOB, "b2");
        add(ROOT, "r1");

        for (const name of ["a0", "a1", "b1", "r1", "a2", "b2"]) {
            expect(log.at(-1)).toBe(name);
            tasks[name].finish();
            await settle();
        }
        expect(log).toEqual(["a0", "a1", "b1", "r1", "a2", "b2", "a3"]);
    });

    test("50 queries of one caller delay another caller's query by one query", async () => {
        const influx = fake_influx({ cost_ms: SECOND });
        const reader = reader_with(influx, { concurrency: 1 });
        queue_for(reader, ALICE, 50);
        await settle();
        const t0 = Date.now();
        let bob_at = null;
        const [bob] = queue_for(reader, BOB, 1);
        bob.then(() => { bob_at = Date.now(); });

        await vi.advanceTimersByTimeAsync(3 * SECOND);
        /* Alice's first query had the slot, one more of hers had her
         * turn, then Bob's ran. */
        expect(influx.seen.slice(0, 3)).toEqual([`${ALICE} 0`, `${ALICE} 1`, `${BOB} 0`]);
        expect(bob_at - t0).toBe(3 * SECOND);
        await vi.advanceTimersByTimeAsync(60 * SECOND);
    });

    test("with 4 slots, a second caller's query waits one slot turn at most", async () => {
        const influx = fake_influx({ cost_ms: SECOND });
        const reader = reader_with(influx, { concurrency: 4 });
        queue_for(reader, ALICE, 50);
        await settle();
        const [bob] = queue_for(reader, BOB, 1);
        let bob_at = null;
        bob.then(() => { bob_at = Date.now(); });
        await vi.advanceTimersByTimeAsync(2 * SECOND);
        /* Four of Alice's ran first; in the next round Bob's is the
         * second query to start. */
        expect(influx.seen.indexOf(`${BOB} 0`)).toBe(5);
        expect(bob_at - NOW).toBe(2 * SECOND);
        await vi.advanceTimersByTimeAsync(60 * SECOND);
    });

    test("a task runs in the async context it was queued in", async () => {
        const q = new FairQueue({ concurrency: 1 });
        const log = [];
        const first = held(log, "first");
        within_request({ caller: ALICE }, () => q.run(first));
        const seen = within_request({ caller: BOB, deadline: 5 },
            () => q.run(() => current_request()));
        /* Alice's task ends, and Bob's starts from her promise's
         * callback, yet sees Bob's request. */
        first.finish();
        await expect(seen).resolves.toEqual({ caller: BOB, deadline: 5 });
    });

    test("a task whose signal aborts while it waits leaves the queue", async () => {
        const q = new FairQueue({ concurrency: 1 });
        const log = [];
        const first = held(log, "first");
        q.run(first, { caller: ALICE });
        const ctl = new AbortController();
        const gone = q.run(held(log, "gone"), { caller: BOB, signal: ctl.signal });
        const next = held(log, "next");
        q.run(next, { caller: ROOT });
        expect(q.waiting).toBe(2);

        ctl.abort(new SeriesAbort("client closed"));
        await expect(gone).rejects.toMatchObject({ reason: "client closed" });
        expect(q.waiting).toBe(1);
        expect(q.turns).toEqual([ROOT]);
        first.finish();
        await settle();
        expect(log).toEqual(["first", "next"]);
    });

    test("raising the concurrency starts waiting tasks", async () => {
        const q = new FairQueue({ concurrency: 1 });
        const log = [];
        q.run(held(log, "a"), { caller: ALICE });
        q.run(held(log, "b"), { caller: BOB });
        expect(log).toEqual(["a"]);
        q.concurrency = 2;
        expect(log).toEqual(["a", "b"]);
    });
});

describe("run times", () => {
    test("a moving average per kind, and every kind for a new one", () => {
        const d = new Durations(0.5);
        expect(d.get("means")).toBeNull();
        d.add("means", 1000);
        d.add("means", 3000);
        expect(d.get("means")).toBe(2000);
        d.add("counts", 100);
        expect(d.get("counts")).toBe(100);
        /* `all` is 1000, then 2000, then 1050. */
        expect(d.get("last")).toBe(1050);
    });

    test("the queue learns each kind's run time, but not from a stopped task", async () => {
        const q = new FairQueue({ concurrency: 1 });
        q.run(() => new Promise(r => setTimeout(r, 4 * SECOND)), { kind: "means" });
        await vi.advanceTimersByTimeAsync(4 * SECOND);
        expect(q.durations.get("means")).toBe(4 * SECOND);

        const ctl = new AbortController();
        const p = q.run(() => new Promise((_, reject) => ctl.signal.addEventListener("abort",
            () => reject(ctl.signal.reason))), { kind: "counts", signal: ctl.signal });
        await vi.advanceTimersByTimeAsync(SECOND);
        ctl.abort(new Error("stop"));
        await expect(p).rejects.toThrow("stop");
        expect(q.durations.kinds.has("counts")).toBe(false);
    });
});

describe("estimating the wait", () => {
    test("no wait with a slot free, whatever the run times", () => {
        const q = new FairQueue({ concurrency: 2 });
        q.durations.add("counts", 60 * SECOND);
        q.run(() => new Promise(() => {}), { caller: ALICE, kind: "counts" });
        expect(q.estimate(BOB, "counts")).toEqual({ wait_ms: 0, ahead: 0 });
    });

    test("the work ahead in turn, shared by the slots", async () => {
        const q = new FairQueue({ concurrency: 2 });
        q.durations.add("counts", 10 * SECOND);
        const never = () => new Promise(() => {});
        for (let i = 0; i < 2; i++) q.run(never, { caller: ALICE, kind: "counts" });
        await vi.advanceTimersByTimeAsync(4 * SECOND);
        for (let i = 0; i < 5; i++) q.run(never, { caller: ALICE, kind: "counts" });

        /* A new caller waits behind one of Alice's: the running two have
         * 6 s each left, and her next takes 10 s. (6 + 6 + 10) / 2. */
        expect(q.estimate(BOB, "counts")).toEqual({ wait_ms: 11 * SECOND, ahead: 1 });
        /* Alice's own next waits behind all five of hers. */
        expect(q.estimate(ALICE, "counts")).toEqual({ wait_ms: 31 * SECOND, ahead: 5 });
    });

    test("callers after a caller in the turns get one task fewer ahead of it", () => {
        const q = new FairQueue({ concurrency: 1 });
        const never = () => new Promise(() => {});
        q.run(never, { caller: ROOT });
        for (let i = 0; i < 3; i++) q.run(never, { caller: ALICE });
        q.run(never, { caller: BOB });
        q.run(never, { caller: ROOT });
        /* Turns: Alice (3), Bob (1), root (1). Bob's second would be in
         * round 2: Alice 2, Bob 1, root 1. */
        expect(q.ahead(BOB)).toHaveLength(4);
        /* A new caller is served after everyone's first. */
        expect(q.ahead("carol@EXAMPLE.ORG")).toHaveLength(3);
    });

    test("no estimate before any query has finished", () => {
        const q = new FairQueue({ concurrency: 1 });
        const never = () => new Promise(() => {});
        q.run(never, { caller: ALICE });
        q.run(never, { caller: ALICE });
        expect(q.estimate(BOB).wait_ms).toBeNull();
    });
});

describe("refusing early", () => {
    function busy_queue(n, run_ms = 10 * SECOND) {
        const q = new FairQueue({ concurrency: 1 });
        q.durations.add("counts", run_ms);
        const never = () => new Promise(() => {});
        for (let i = 0; i < n; i++) q.run(never, { caller: ALICE, kind: "counts" });
        return q;
    }

    test("never with nothing waiting, however long the running query", () => {
        const q = busy_queue(1, 3600 * SECOND);
        expect(q.waiting).toBe(0);
        expect(q.refuse("counts", { caller: BOB, deadline: Date.now() + 1 })).toBeNull();
        expect(q.refuse("counts", { caller: BOB, deadline: Date.now() - 1 })).toBeNull();
    });

    test("never on an idle queue", () => {
        const q = new FairQueue({ concurrency: 1 });
        q.durations.add("counts", 3600 * SECOND);
        expect(q.refuse("counts", { caller: BOB, deadline: Date.now() })).toBeNull();
    });

    test("never without a deadline", () => {
        const q = busy_queue(100);
        expect(q.refuse("counts", { caller: BOB, deadline: null })).toBeNull();
        expect(q.refuse("counts", undefined)).toBeNull();
    });

    test("when the wait and the run would pass the deadline", () => {
        const q = busy_queue(13);
        /* Twelve of Alice's wait. Bob's waits behind the running one
         * and one of hers: 20 s, then runs 10 s. */
        expect(q.refuse("counts", { caller: BOB, deadline: Date.now() + 30 * SECOND })).toBeNull();
        expect(q.refuse("counts", { caller: BOB, deadline: Date.now() + 29 * SECOND }))
            .toEqual({ wait_ms: 20 * SECOND, retry_after: 1 });
        /* Alice's next would wait 130 s. */
        expect(q.refuse("counts", { caller: ALICE, deadline: Date.now() + 120 * SECOND }))
            .toEqual({ wait_ms: 130 * SECOND, retry_after: 20 });
    });

    test("never for a request's own queries, so a high average comes down", async () => {
        const q = new FairQueue({ concurrency: 4 });
        q.durations.add("counts", 30 * SECOND);
        const work = () => new Promise(r => setTimeout(r, SECOND));
        /* Twenty queries of 1 s each, on a queue nobody else uses. */
        const all = within_request({ caller: ALICE, deadline: Date.now() + 120 * SECOND }, () =>
            Array.from({ length: 20 }, () => {
                expect(q.refuse("counts")).toBeNull();
                return q.run(work, { kind: "counts" });
            }));
        expect(q.waiting).toBe(16);
        await vi.advanceTimersByTimeAsync(5 * SECOND);
        await Promise.all(all);
        expect(q.durations.get("counts")).toBeLessThan(2 * SECOND);
    });

    test("a request's own queries are left out of the wait for others", () => {
        const q = busy_queue(3);
        within_request({ caller: BOB, deadline: Date.now() + 30 * SECOND }, () => {
            /* Alice's running query and one of hers: 20 s, then 10 s. */
            for (let i = 0; i < 5; i++) {
                expect(q.refuse("counts")).toBeNull();
                q.run(() => new Promise(() => {}), { kind: "counts" });
            }
        });
        /* The same caller's next request does wait behind them. */
        expect(q.refuse("counts", { caller: BOB, deadline: Date.now() + 30 * SECOND })).not.toBeNull();
    });

    test("Retry-After stays within its bounds", () => {
        const q = busy_queue(200);
        expect(q.refuse("counts", { caller: ALICE, deadline: Date.now() + 120 * SECOND })
            .retry_after).toBe(QUEUE_DEFAULTS.max_retry_s);
    });
});

describe("the series reader and route", () => {
    test("a request that could not finish in time gets 503 at once with Retry-After", async () => {
        const influx = fake_influx({ cost_ms: 30 * SECOND });
        const reader = reader_with(influx, { concurrency: 1 });
        reader.queue.durations.add("counts", 31 * SECOND);
        /* Alice's ten queries need over 300 s. Bob's would wait behind
         * the running one and one more of hers, 62 s, then run 31 s: it
         * fits. */
        queue_for(reader, ALICE, 10);
        await settle();
        const fits = start(make_api(reader), BOB, day_counts);
        await settle();
        expect(reader.queue.waiting).toBe(10);

        /* Root's would wait behind Bob's too: 93 s, plus 31 s, is more
         * than the 120 s a request may take. */
        const t0 = Date.now();
        const refused = start(make_api(reader), ROOT, day_counts);
        const res = await refused.done;
        expect(Date.now()).toBe(t0);
        expect(res.statusCode).toBe(503);
        expect(Number(res.headers["Retry-After"])).toBeGreaterThanOrEqual(QUEUE_DEFAULTS.min_retry_s);
        expect(Number(res.headers["Retry-After"])).toBeLessThanOrEqual(QUEUE_DEFAULTS.max_retry_s);
        expect(reader.queue.waiting).toBe(10);

        await vi.advanceTimersByTimeAsync(90 * SECOND);
        expect((await fits.done).statusCode).toBe(200);
        expect(influx.seen.some(q => q.startsWith(ALICE))).toBe(true);
        await vi.advanceTimersByTimeAsync(600 * SECOND);
    });

    test("the request log's own clock does not move deadlines", async () => {
        /* The request log times queries on performance.now(), which
         * counts from the process start, not from 1970. */
        const influx = fake_influx({ cost_ms: SECOND });
        const reader = new ObservedSeriesReader({
            debug, influx_bucket: "default", query_api: influx, concurrency: 1,
            now: () => 5,
        });
        reader.queue.durations.add("counts", SECOND);
        queue_for(reader, ALICE, 3);
        await settle();
        const res = start(make_api(reader), BOB, day_counts);
        await vi.advanceTimersByTimeAsync(10 * SECOND);
        expect((await res.done).statusCode).toBe(200);
    });

    test("an empty queue never refuses, whatever the learned run times", async () => {
        const influx = fake_influx({ cost_ms: 10 * SECOND });
        const reader = reader_with(influx, { concurrency: 1 });
        reader.queue.durations.add("counts", 3600 * SECOND);
        const res = start(make_api(reader), BOB, day_counts);
        await vi.advanceTimersByTimeAsync(10 * SECOND);
        expect((await res.done).statusCode).toBe(200);
    });

    test("the queue full still answers 503 with Retry-After 5", async () => {
        const influx = fake_influx({ held: true });
        const reader = reader_with(influx, { concurrency: 1, max_queue: 2 });
        queue_for(reader, ALICE, 3);
        await settle();
        const res = await start(make_api(reader), BOB, day_counts).done;
        expect(res.statusCode).toBe(503);
        expect(res.headers["Retry-After"]).toBe("5");
        influx.finish_all();
    });

    test("a query joined from another request takes no place and is never refused", async () => {
        const influx = fake_influx({ held: true });
        const reader = reader_with(influx, {
            concurrency: 1, shared: new SharedAnswers({ cache: false }) });
        reader.queue.durations.add("counts", 100 * SECOND);
        const api = make_api(reader);

        /* Alice's chart starts its count query, and her other queries
         * fill the queue past what fits in Bob's budget. */
        const alice = start(api, ALICE, day_counts);
        await settle();
        expect(reader.queue.running).toBe(1);
        queue_for(reader, ALICE, 5);
        await settle();
        expect(reader.queue.waiting).toBe(5);

        /* Bob's identical chart joins her running query. */
        const bob = start(api, BOB, day_counts);
        await settle();
        expect(reader.queue.waiting).toBe(5);
        expect(reader.queue.running).toBe(1);
        expect(influx.seen).toHaveLength(1);

        influx.pending.shift()();
        await settle();
        expect((await alice.done).statusCode).toBe(200);
        expect((await bob.done).statusCode).toBe(200);
        expect((await bob.done).body.devices[D1].count).toEqual(
            (await alice.done).body.devices[D1].count);
        while (influx.pending.length) { influx.finish_all(); await settle(); }
    });

    test("a refused request's other queries leave the queue", async () => {
        const influx = fake_influx({ held: true });
        const reader = reader_with(influx, { concurrency: 1 });
        reader.queue.durations.add("last", 30 * SECOND);
        reader.queue.durations.add("counts", 100 * SECOND);
        reader.queue.durations.add("means", 1);
        queue_for(reader, ALICE, 2, { kind: "last" });
        await settle();
        expect(reader.queue.waiting).toBe(1);

        const queued = [];
        const run = reader.queue.run.bind(reader.queue);
        reader.queue.run = (fn, opts) => { queued.push(opts.kind); return run(fn, opts); };

        /* Bob's queries would wait 60 s. His means then fit (they are
         * quick) and are queued, his counts do not. */
        const res = await start(make_api(reader), BOB, {
            ...day_counts, mean: [{ device: D1, metric: "A/B" }],
        }).done;
        expect(res.statusCode).toBe(503);
        expect(queued).toEqual(["means"]);
        await settle();
        expect(reader.queue.waiting).toBe(1);
        while (influx.pending.length) { influx.finish_all(); await settle(); }
    });
});

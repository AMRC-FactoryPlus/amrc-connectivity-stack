/*
 * ACS Data Access Service
 * The series query queue: callers served in turn, and an early refusal
 * for queries that could not finish in time.
 * Copyright 2026 University of Sheffield
 *
 * Data Access runs a few series queries in InfluxDB at once (the
 * slots). Queries that find every slot taken wait here. Each caller
 * (the principal a request authenticated as) has its own line, and the
 * lines are served in turn: one query from each caller with a query
 * waiting, then round again. Within one caller's line, queries run in
 * the order they came. So a caller with 50 queries waiting delays
 * another caller's single query by at most one query of its own.
 *
 * A query that waits takes time from its request's budget, and a
 * request that runs out of budget fails with 504. When a query comes,
 * the queue estimates how long it would wait (see estimate) and, if it
 * could not finish before its request's deadline, refuses it at once,
 * so the request can answer 503 with Retry-After instead of failing two
 * minutes later. A request's own queries never count against it, so a
 * request that needs many queries is not refused on a queue that
 * nobody else is waiting in.
 *
 * The queue knows a query's caller and deadline from the request it
 * runs for: the series route runs its queries inside within_request.
 * A query outside any request belongs to one anonymous caller and is
 * never refused early.
 */

import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";

/* The request a query runs for: `{ caller, deadline }`. */
const context = new AsyncLocalStorage();

/** Default settings. */
export const QUEUE_DEFAULTS = {
    concurrency: 4,
    /* How much each new duration moves a kind's average. */
    weight: 0.2,
    /* The bounds of Retry-After, in seconds. */
    min_retry_s: 1,
    max_retry_s: 30,
};

/** Runs `fn` as part of a request, so the queries it makes are queued
 * under the request's caller and refused early if they could not
 * finish before its deadline.
 * @param req.caller The principal the request authenticated as.
 * @param req.deadline When the request's time runs out, in ms on the
 *   queue's clock, or null for no early refusal. */
export function within_request (req, fn) {
    return context.run({ caller: req.caller ?? "", deadline: req.deadline ?? null }, fn);
}

/** The request the current code runs for, or undefined. */
export function current_request () {
    return context.getStore();
}

/** A moving average of how long queries of each kind take to run. */
export class Durations {
    constructor (weight = QUEUE_DEFAULTS.weight) {
        this.weight = weight;
        /* kind => ms */
        this.kinds = new Map();
        /* Every kind together, for a kind with no samples yet. */
        this.all = null;
    }

    /** Records that a query of this kind ran for `ms`. */
    add (kind, ms) {
        const w = this.weight;
        const was = this.kinds.get(kind);
        this.kinds.set(kind, was == null ? ms : was + w * (ms - was));
        this.all = this.all == null ? ms : this.all + w * (ms - this.all);
    }

    /** The expected run time of a query of this kind, in ms, or null
     * before any query has finished. */
    get (kind) {
        return this.kinds.get(kind) ?? this.all;
    }
}

/** A queue that runs at most `concurrency` tasks at once and serves
 * waiting callers in turn. */
export class FairQueue {
    /**
     * @param opts.concurrency Tasks to run at once (default 4).
     * @param opts.now The clock, in ms (default Date.now).
     * @param opts.durations The Durations to learn run times in.
     * @param opts.min_retry_s, opts.max_retry_s Bounds of the
     *   Retry-After an early refusal suggests, in seconds.
     */
    constructor (opts = {}) {
        this.now = opts.now ?? (() => Date.now());
        this.durations = opts.durations ?? new Durations(opts.weight);
        this.min_retry_s = opts.min_retry_s ?? QUEUE_DEFAULTS.min_retry_s;
        this.max_retry_s = opts.max_retry_s ?? QUEUE_DEFAULTS.max_retry_s;
        /* caller => tasks waiting, oldest first. */
        this.lines = new Map();
        /* Callers with tasks waiting, in the order they are served. */
        this.turns = [];
        /* Tasks running: Set of { kind, started }. */
        this.active = new Set();
        this.waiting = 0;
        this.#concurrency = Number(opts.concurrency) || QUEUE_DEFAULTS.concurrency;
    }

    #concurrency;

    get concurrency () { return this.#concurrency; }
    set concurrency (n) {
        this.#concurrency = n;
        this.#next();
    }

    /** Tasks running now. */
    get running () { return this.active.size; }

    /** Queues `fn` and runs it when a slot is free and its caller's turn
     * comes. `fn` runs in the async context of this call, so it still
     * sees the request it was queued for.
     * @param opts.caller Whose line the task waits in (default: the
     *   current request's caller).
     * @param opts.kind What sort of query it is, for its run time.
     * @param opts.signal An AbortSignal. If it aborts while the task
     *   waits, the task leaves the queue and the promise rejects with
     *   the signal's reason. A task stopped by its signal teaches the
     *   queue no run time.
     * @returns A promise of fn's result. */
    run (fn, opts = {}) {
        const { kind = "query", signal } = opts;
        const caller = opts.caller ?? current_request()?.caller ?? "";
        if (signal?.aborted) return Promise.reject(signal.reason);

        return new Promise((resolve, reject) => {
            const task = {
                caller, kind, signal,
                req: current_request(),
                fn: AsyncResource.bind(fn),
                resolve, reject,
            };
            if (signal) {
                task.on_abort = () => {
                    this.#remove(task);
                    reject(signal.reason);
                };
                signal.addEventListener("abort", task.on_abort, { once: true });
            }
            let line = this.lines.get(caller);
            if (!line) {
                line = [];
                this.lines.set(caller, line);
                this.turns.push(caller);
            }
            line.push(task);
            this.waiting++;
            this.#next();
        });
    }

    /** Starts waiting tasks while slots are free, one per caller in
     * turn. */
    #next () {
        while (this.active.size < this.#concurrency && this.turns.length) {
            const caller = this.turns.shift();
            const line = this.lines.get(caller);
            const task = line.shift();
            this.waiting--;
            if (line.length) this.turns.push(caller);
            else this.lines.delete(caller);
            this.#start(task);
        }
    }

    #start (task) {
        task.signal?.removeEventListener("abort", task.on_abort);
        const slot = { kind: task.kind, req: task.req, started: this.now() };
        this.active.add(slot);
        const done = () => {
            this.active.delete(slot);
            if (!task.signal?.aborted)
                this.durations.add(task.kind, this.now() - slot.started);
            this.#next();
        };
        let promise;
        try {
            promise = Promise.resolve(task.fn());
        }
        catch (err) {
            promise = Promise.reject(err);
        }
        promise.then(
            value => { done(); task.resolve(value); },
            err => { done(); task.reject(err); });
    }

    #remove (task) {
        const line = this.lines.get(task.caller);
        const i = line?.indexOf(task) ?? -1;
        if (i < 0) return;
        line.splice(i, 1);
        this.waiting--;
        if (!line.length) {
            this.lines.delete(task.caller);
            this.turns.splice(this.turns.indexOf(task.caller), 1);
        }
        this.#next();
    }

    /** The tasks that would start before a new task of this caller,
     * serving callers in turn from now on. The new task would be the
     * caller's k-th waiting task, so it starts in round k: every caller
     * served before it in that round has min(waiting, k) tasks ahead of
     * it, and every caller served after it has min(waiting, k - 1).
     * @param req Leave out the tasks of this request.
     * @returns An array of the kinds of those tasks. */
    ahead (caller, req = null) {
        const line_of = c => {
            const line = this.lines.get(c) ?? [];
            return req ? line.filter(t => t.req !== req) : line;
        };
        const own = line_of(caller).length;
        const k = own + 1;
        /* A caller with nothing waiting joins at the end of the turns. */
        const at = own ? this.turns.indexOf(caller) : this.turns.length;
        const kinds = [];
        this.turns.forEach((c, i) => {
            const line = line_of(c);
            const n = c == caller ? k - 1 : Math.min(line.length, i < at ? k : k - 1);
            for (let j = 0; j < n; j++) kinds.push(line[j].kind);
        });
        return kinds;
    }

    /** How long a new task of this caller and kind would wait for a
     * slot, in ms, or null if no query has finished yet to learn from.
     *
     * If a slot would be free for it, the wait is 0. Otherwise the
     * queue counts the work before it: what the running tasks have left
     * (their kind's average less the time they have run, at least 0)
     * and the average run time of each task that would start before it.
     * The slots share that work, so the wait is the work divided by the
     * number of slots. It is an estimate, and it assumes no new caller
     * comes between this task and its turn.
     * @param req Leave out the tasks of this request.
     * @returns `{ wait_ms, ahead }`, `ahead` being the number of tasks
     *   that would start before it. */
    estimate (caller, kind = "query", req = null) {
        const ahead = this.ahead(caller, req);
        const active = [...this.active].filter(s => !req || s.req !== req);
        const free = this.#concurrency - active.length;
        if (ahead.length < free) return { wait_ms: 0, ahead: ahead.length };

        const now = this.now();
        let work = 0;
        for (const slot of active) {
            const d = this.durations.get(slot.kind);
            if (d == null) return { wait_ms: null, ahead: ahead.length };
            work += Math.max(0, d - (now - slot.started));
        }
        for (const k of ahead) {
            const d = this.durations.get(k);
            if (d == null) return { wait_ms: null, ahead: ahead.length };
            work += d;
        }
        return { wait_ms: work / this.#concurrency, ahead: ahead.length };
    }

    /** Whether a new task should be refused because it could not finish
     * before its request's deadline: its expected wait plus its own
     * expected run time is more than the time the request has left.
     *
     * The request's own tasks do not count: refusing it for them would
     * refuse it every time, and stop the very queries whose run times
     * would bring the averages down. A task is never refused when no
     * task of another request is waiting, when the estimate has nothing
     * to learn from yet, or when its request has no deadline. So an idle queue always takes a query, and a task
     * that would get a slot at once is never refused for the time it
     * runs.
     * @returns null to queue the task, or `{ retry_after, wait_ms }`,
     *   `retry_after` being the seconds after which the queue ahead is
     *   expected to have drained enough for it to fit, within the
     *   bounds. */
    refuse (kind = "query", req = current_request()) {
        if (!req || req.deadline == null) return null;
        const others = [...this.lines.values()].some(l => l.some(t => t.req !== req));
        if (!others) return null;
        const { wait_ms } = this.estimate(req.caller, kind, req);
        const run_ms = this.durations.get(kind);
        if (wait_ms == null || run_ms == null || wait_ms == 0) return null;

        const left = req.deadline - this.now();
        const over = wait_ms + run_ms - left;
        if (over <= 0) return null;
        const secs = Math.ceil(over / 1000);
        return {
            wait_ms,
            retry_after: Math.min(this.max_retry_s, Math.max(this.min_retry_s, secs)),
        };
    }
}

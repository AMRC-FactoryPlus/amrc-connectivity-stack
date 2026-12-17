/*
 * ACS Data Access Service
 * Shared answers: identical series work in flight runs once, and
 * closed-range answers are kept for a short time.
 * Copyright 2026 University of Sheffield
 *
 * Two users who load the same chart at the same time used to cost
 * InfluxDB and Data Access twice. Here identical InfluxDB queries that
 * run at the same time share one execution and its rows, and identical
 * answer pieces (the counts, or the means) share one execution and its
 * shaping. A piece whose time range is closed is also kept in a cache
 * for a few minutes, so a user who comes a little later gets it without
 * any InfluxDB work.
 *
 * Every key here is made from the Flux text of the queries, which the
 * series reader builds only after the request's permission check. That
 * text names every device, metric and time window the query reads, so
 * two callers share rows or an answer only when their own permissions
 * already gave them exactly the same query. A caller is never handed
 * something its permissions did not give it.
 *
 * It also holds the closed-chunk cache: the answers of the closed
 * hours of a range that reaches now, which the series reader joins with
 * a fresh read of the open tail. See chunks.js. Its keys are made the
 * same way, from the Flux text that reads the chunk.
 *
 * This module knows nothing of the query queue: the series reader calls
 * it around its queue, so the queue can change without changing this.
 */

import { createHash } from "node:crypto";

import * as rx from "rxjs";

const MB = 1024 * 1024;

/** Default settings. */
export const SHARED_DEFAULTS = {
    /* How long a closed-range answer stays in the cache. */
    ttl_ms: 5 * 60 * 1000,
    /* The most memory the cache may use, as Data Access estimates it. */
    max_bytes: 256 * MB,
    /* How long after a range ends it counts as closed. Data that
     * arrives later than this is missed for at most ttl_ms. */
    settle_ms: 10 * 60 * 1000,
    /* How long a closed chunk stays in the chunk cache. Data that
     * arrives later than settle_ms is missed for at most this long. */
    chunk_ttl_ms: 60 * 60 * 1000,
    /* The most memory the chunk cache may use. */
    chunk_max_bytes: 256 * MB,
};

/** A key for a piece of work, from its parts. The parts hold whole
 * Flux scripts, so they are hashed to a short key. */
export function work_key (parts) {
    const hash = createHash("sha256");
    for (const p of parts) {
        hash.update(typeof p == "string" ? p : JSON.stringify(p) ?? "null");
        /* A separator no Flux text or JSON holds, so ["ab", "c"] and
         * ["a", "bc"] differ. */
        hash.update("\u0000");
    }
    return hash.digest("base64url");
}

/** An estimate of the memory a shaped answer holds, in bytes. It
 * counts V8's usual sizes for numbers, strings, arrays, objects and
 * Maps. It walks the whole value, which costs far less than the
 * shaping that made it. */
export function size_of (value) {
    switch (typeof value) {
        case "number": return 8;
        case "boolean": return 4;
        case "string": return 16 + value.length * 2;
        case "object": break;
        default: return 8;
    }
    if (value == null) return 8;
    if (ArrayBuffer.isView(value)) return 64 + value.byteLength;
    if (Array.isArray(value)) {
        let n = 32 + value.length * 8;
        for (const v of value)
            if (typeof v == "object" || typeof v == "string") n += size_of(v);
        return n;
    }
    if (value instanceof Map) {
        let n = 64;
        for (const [k, v] of value) n += 32 + size_of(k) + size_of(v);
        return n;
    }
    let n = 32;
    for (const [k, v] of Object.entries(value)) n += 16 + size_of(k) + size_of(v);
    return n;
}

/** Work in flight, shared by everyone who asks for the same key while
 * it runs. A caller that gives up (its signal aborts) leaves without
 * stopping the work for the others. The work is stopped when the last
 * caller leaves, so nobody pays for work nobody waits for. */
export class InFlight {
    constructor () {
        /* key => { ctl, callers, promise } */
        this.flights = new Map();
    }

    get size () { return this.flights.size; }

    /** Joins the work for `key`, or starts it with `start(signal)` if
     * none is running. The signal given to `start` aborts only when
     * every caller has left.
     * @returns `{ promise, joined }`: the caller's own promise of the
     *   result, which rejects with the caller's abort reason if its
     *   signal aborts first, and whether the work was already running. */
    run (key, signal, start) {
        if (signal.aborted)
            return { promise: Promise.reject(signal.reason), joined: false };

        let flight = this.flights.get(key);
        const joined = !!flight;
        if (!flight) {
            const ctl = new AbortController();
            flight = { ctl, callers: 0 };
            try {
                flight.promise = Promise.resolve(start(ctl.signal));
            }
            catch (err) {
                flight.promise = Promise.reject(err);
            }
            const done = () => {
                if (this.flights.get(key) === flight) this.flights.delete(key);
            };
            flight.promise.then(done, done);
            this.flights.set(key, flight);
        }
        flight.callers++;
        return { promise: this.#follow(key, flight, signal), joined };
    }

    #follow (key, flight, signal) {
        return new Promise((resolve, reject) => {
            let left = false;
            const leave = () => {
                left = true;
                signal.removeEventListener("abort", on_abort);
                flight.callers--;
            };
            const on_abort = () => {
                leave();
                reject(signal.reason);
                /* Nobody waits for the work any more: stop it, and let
                 * the next caller start it afresh. */
                if (flight.callers == 0) {
                    if (this.flights.get(key) === flight) this.flights.delete(key);
                    flight.ctl.abort(signal.reason);
                }
            };
            signal.addEventListener("abort", on_abort, { once: true });
            flight.promise.then(
                value => { if (!left) { leave(); resolve(value); } },
                err => { if (!left) { leave(); reject(err); } });
        });
    }
}

/** A cache of closed-range answers: each entry lives for a fixed time,
 * and the least recently used entries go first when the cache holds
 * more than its memory budget. An entry carries tags (the datasets it
 * answered) so a changed dataset can drop its entries. */
export class AnswerCache {
    /**
     * @param opts.ttl_ms How long an entry lives.
     * @param opts.max_bytes The memory budget, as size_of estimates it.
     * @param opts.now The clock, in ms (default Date.now).
     */
    constructor (opts = {}) {
        this.ttl_ms = opts.ttl_ms ?? SHARED_DEFAULTS.ttl_ms;
        this.max_bytes = opts.max_bytes ?? SHARED_DEFAULTS.max_bytes;
        this.now = opts.now ?? (() => Date.now());
        /* key => { value, bytes, expires, tags }, least recently used
         * first. */
        this.entries = new Map();
        /* tag => Set of keys. */
        this.by_tag = new Map();
        this.bytes = 0;
        this.stats = { hits: 0, misses: 0, stored: 0, evicted: 0, expired: 0, invalidated: 0 };
    }

    get size () { return this.entries.size; }

    /** The value for `key`, or undefined. A hit becomes the most
     * recently used entry. */
    get (key) {
        const entry = this.entries.get(key);
        if (!entry) {
            this.stats.misses++;
            return undefined;
        }
        if (entry.expires <= this.now()) {
            this.#remove(key);
            this.stats.expired++;
            this.stats.misses++;
            return undefined;
        }
        this.entries.delete(key);
        this.entries.set(key, entry);
        this.stats.hits++;
        return entry.value;
    }

    /** Stores a value. A value bigger than the whole budget is not
     * stored. Older entries leave until the cache fits its budget,
     * expired ones first. */
    set (key, value, tags = []) {
        const bytes = size_of(value) + 2 * key.length;
        if (bytes > this.max_bytes) return false;
        if (this.entries.has(key)) this.#remove(key);

        this.entries.set(key, {
            value, bytes, expires: this.now() + this.ttl_ms, tags: [...tags],
        });
        this.bytes += bytes;
        for (const t of tags) {
            if (!this.by_tag.has(t)) this.by_tag.set(t, new Set());
            this.by_tag.get(t).add(key);
        }
        this.stats.stored++;

        if (this.bytes > this.max_bytes) this.prune();
        while (this.bytes > this.max_bytes) {
            const [oldest] = this.entries.keys();
            this.#remove(oldest);
            this.stats.evicted++;
        }
        return true;
    }

    /** Drops every expired entry. */
    prune () {
        const now = this.now();
        for (const [key, entry] of this.entries)
            if (entry.expires <= now) {
                this.#remove(key);
                this.stats.expired++;
            }
    }

    /** Drops every entry carrying the tag. */
    invalidate (tag) {
        const keys = this.by_tag.get(tag);
        if (!keys) return 0;
        const n = keys.size;
        for (const key of [...keys]) this.#remove(key);
        this.stats.invalidated += n;
        return n;
    }

    /** Drops everything. */
    clear () {
        this.stats.invalidated += this.entries.size;
        this.entries.clear();
        this.by_tag.clear();
        this.bytes = 0;
    }

    #remove (key) {
        const entry = this.entries.get(key);
        if (!entry) return;
        this.entries.delete(key);
        this.bytes -= entry.bytes;
        for (const t of entry.tags) {
            const keys = this.by_tag.get(t);
            keys?.delete(key);
            if (keys?.size == 0) this.by_tag.delete(t);
        }
    }
}

/** Shared answers for the series reader: query coalescing, piece
 * coalescing, the closed-range cache and the closed-chunk cache, each
 * of which can be off. */
export class SharedAnswers {
    /**
     * @param opts.debug The service's Debug (optional).
     * @param opts.coalesce Share identical work in flight (default true).
     * @param opts.cache Keep closed-range answers (default true).
     * @param opts.ttl_ms How long a cached answer lives.
     * @param opts.max_bytes The cache's memory budget.
     * @param opts.settle_ms How long after its end a range is closed.
     * @param opts.chunks Keep closed chunks of ranges that reach now
     *   (default true).
     * @param opts.chunk_ttl_ms How long a closed chunk lives.
     * @param opts.chunk_max_bytes The chunk cache's memory budget.
     * @param opts.now The clock, in ms (default Date.now).
     */
    constructor (opts = {}) {
        this.log = opts.debug?.bound("shared") ?? (() => {});
        this.coalesce = opts.coalesce !== false;
        this.settle_ms = num(opts.settle_ms, SHARED_DEFAULTS.settle_ms);
        this.cache = opts.cache === false ? null : new AnswerCache({
            ttl_ms: num(opts.ttl_ms, SHARED_DEFAULTS.ttl_ms),
            max_bytes: num(opts.max_bytes, SHARED_DEFAULTS.max_bytes),
            now: opts.now,
        });
        this.chunks = opts.chunks === false ? null : new AnswerCache({
            ttl_ms: num(opts.chunk_ttl_ms, SHARED_DEFAULTS.chunk_ttl_ms),
            max_bytes: num(opts.chunk_max_bytes, SHARED_DEFAULTS.chunk_max_bytes),
            now: opts.now,
        });
        this.queries = new InFlight();
        this.pieces = new InFlight();
        this.subscription = null;
    }

    /** Sharing that does nothing: every call runs its own work. */
    static off () {
        return new SharedAnswers({ coalesce: false, cache: false, chunks: false });
    }

    /** Whether a request's range is closed: it ends settle_ms or more
     * before as_of, so no new data is expected inside it. Only closed
     * answers are cached. */
    closed (req, as_of) {
        return req.to <= as_of - this.settle_ms;
    }

    /** Runs one InfluxDB query, or joins the same query in flight.
     * @param key The query's key (see work_key).
     * @param signal The caller's AbortSignal.
     * @param start `signal => Promise` that runs the query.
     * @returns `{ promise, how }`, `how` being `joined` or `miss`, or
     *   null when coalescing is off. */
    query (key, signal, start) {
        if (!this.coalesce)
            return { promise: start(signal), how: null };
        const { promise, joined } = this.queries.run(key, signal, start);
        return { promise, how: joined ? "joined" : "miss" };
    }

    /** Gives an answer piece from the cache, or joins the same piece in
     * flight, or builds it.
     * @param key The piece's key (see work_key).
     * @param opts.signal The caller's AbortSignal.
     * @param opts.cacheable Whether the piece may be cached and served
     *   from the cache: its range is closed and complete.
     * @param opts.tags The datasets the piece answers, for invalidation.
     * @param build `signal => Promise` that builds the piece.
     * @returns `{ promise, how }`, `how` being `hit`, `joined` or
     *   `miss`, or null when sharing is off. */
    piece (key, opts, build) {
        const { signal, cacheable = false, tags = [] } = opts;
        const cache = cacheable ? this.cache : null;

        if (cache) {
            const value = cache.get(key);
            if (value !== undefined)
                return { promise: Promise.resolve(value), how: "hit" };
        }

        const run = s => Promise.resolve(build(s)).then(value => {
            if (cache) cache.set(key, value, tags);
            return value;
        });
        if (!this.coalesce)
            return { promise: run(signal), how: cache ? "miss" : null };
        const { promise, joined } = this.pieces.run(key, signal, run);
        return { promise, how: joined ? "joined" : "miss" };
    }

    /** A closed chunk from the chunk cache, or undefined. */
    chunk_get (key) {
        return this.chunks?.get(key);
    }

    /** Keeps a closed chunk.
     * @param tags The datasets it answers, for invalidation. */
    chunk_set (key, value, tags = []) {
        this.chunks?.set(key, value, tags);
    }

    /** Drops the cached answers and chunks of these datasets, or every
     * cached answer and chunk for null. */
    invalidate (datasets) {
        for (const [name, cache] of [["answers", this.cache], ["chunks", this.chunks]]) {
            if (!cache) continue;
            if (datasets == null) {
                if (cache.size) this.log("Dropping all %d cached %s", cache.size, name);
                cache.clear();
                continue;
            }
            let n = 0;
            for (const d of datasets) n += cache.invalidate(d);
            if (n) this.log("Dropped %d cached %s of changed datasets", n, name);
        }
    }

    /** Drops cached answers whenever datasets change.
     * @param changes DataFlow#changes: `{ changed }` values, `changed`
     *   being a Set of dataset UUIDs, or null when any may differ. */
    follow (changes) {
        if ((!this.cache && !this.chunks) || this.subscription) return;
        this.subscription = changes.pipe(
            rx.retry({ delay: 5000 }),
        ).subscribe(({ changed }) => this.invalidate(changed ?? null));
    }

    stop () {
        this.subscription?.unsubscribe();
        this.subscription = null;
    }
}

function num (value, dflt) {
    const n = Number(value);
    return value == null || value === "" || !Number.isFinite(n) || n < 0 ? dflt : n;
}

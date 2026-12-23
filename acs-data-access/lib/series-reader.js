/*
 * ACS Data Access Service
 * Runs the Flux queries for POST /v1/series.
 *
 * The series route has its own query queue, separate from the CSV
 * export's limiter, so a long download does not stall the timeline.
 * The queue serves callers in turn: see FairQueue.
 *
 * Counts and means keep InfluxDB's bytes as they arrive and decode and
 * shape them in one job, on a worker thread when the answer is large:
 * see WorkerPool. A request that reaches now reads its closed hours
 * from the closed-chunk cache where it can: see chunks.js.
 */

import {
    count_query, mean_query, last_query, prior_query,
    shape_means, finish_means, shape_last, shape_prior, merge_runs,
    group_by_windows, split_windows, COVERAGE_STEPS, LIMITS,
} from "./series.js";
import {
    MEASUREMENT, plan_count, plan_source, intersect, split_coverage,
    coverage_query,
} from "./coverage.js";
import { is_missing_bucket } from "./influx-reader.js";
import { SeriesQuery } from "./series-query.js";
import { SharedAnswers, work_key } from "./shared-answers.js";
import { FairQueue, within_request } from "./fair-queue.js";
import { rollup_step, rollup_groups } from "./rollup.js";
import { chunk_plan, split_piece, join_piece } from "./chunks.js";
import { raw_rows } from "./series-decode.js";
import { WorkerPool } from "./worker-pool.js";

/* The store a source reads when it names none. See Constants.Store. */
const DEFAULT_STORE = "sparkplug";
const UNS = "uns";

/* Sorts spans and merges those that overlap or touch. */
function merge_spans(spans) {
    const out = [];
    for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
        const prev = out[out.length - 1];
        if (prev && a <= prev[1]) prev[1] = Math.max(prev[1], b);
        else out.push([a, b]);
    }
    return out;
}

/* Groups with their windows cut to a span, dropping those left empty. */
function clip_groups(groups, { a, b }) {
    return groups
        .map(g => ({ ...g, windows: intersect(g.windows, [[a, b]]) }))
        .filter(g => g.windows.length);
}

/** Default time limits. The InfluxDB client the reader uses must
 * allow at least query_timeout_ms, or its own timeout (10 s by
 * default) ends a query first. */
export const SERIES_DEFAULTS = {
    query_timeout_ms: 90000,
    timeout_ms: 120000,
};

/** Why a series request stopped early. `busy`: too many queries
 * waiting. `overloaded`: the queue ahead is too long for the query to
 * finish in time, with `retry_after` in seconds. */
export class SeriesAbort extends Error {
    constructor(reason, extra = {}) {
        super(`Series query aborted: ${reason}`);
        this.reason = reason;
        if (extra.retry_after != null) this.retry_after = extra.retry_after;
    }
}

/** A query that InfluxDB started to answer and then gave up on.
 * InfluxDB has sent `200` by then, so it reports the error as a table
 * with the columns `error` and `reference` in place of the rows. */
export class SeriesQueryError extends Error {
    constructor(message) {
        super(`InfluxDB ended the query: ${message}`);
        /* InfluxDB ran out of time, or something cancelled the query. */
        this.timeout = /deadline exceeded|cancell?ed|timed? ?out/i.test(message);
    }
}

/* Whether a table is InfluxDB's error table. Every series query keeps
 * a fixed set of data columns, so no result of ours has these two
 * alone. */
function is_error_table(meta) {
    const labels = meta?.columns?.map(c => c.label);
    return labels?.length == 2
        && labels.includes("error") && labels.includes("reference");
}

export class SeriesReader {
    /**
     * @param opts.influx_client An InfluxDB client.
     * @param opts.influx_org The InfluxDB org.
     * @param opts.buckets The raw data bucket of each store,
     *   `{ sparkplug, uns }`. A store with no bucket cannot be read.
     * @param opts.influx_bucket The `sparkplug` bucket, when `buckets`
     *   is not given.
     * @param opts.concurrency Queries to run at once (default 4).
     * @param opts.query_timeout_ms Time allowed for one query, counted
     *   from when it starts running, not while it waits (default 90 s).
     * @param opts.timeout_ms Time allowed for one request, waiting
     *   included (default 120 s).
     * @param opts.max_queue Queries that may wait for a slot, across
     *   all requests (default 400). More fail with 503.
     * @param opts.refuse_early Refuse a query at once when it could not
     *   finish before its request's deadline (default true). See
     *   FairQueue#refuse.
     * @param opts.clock The clock for request deadlines and the
     *   queue's estimates, in ms (default Date.now).
     * @param opts.coverage The `sparkplug` store's Coverage, or null to
     *   count raw data only.
     * @param opts.coverages The Coverage of each store, `{ sparkplug,
     *   uns }`, in place of `coverage`. A store without one counts raw
     *   data only.
     * @param opts.shared The SharedAnswers that identical queries and
     *   answer pieces go through (default: no sharing).
     * @param opts.rollups The Rollup of each store, `{ sparkplug, uns }`.
     *   Means and counts at 1m or coarser read whole rolled-up minutes
     *   from it, and the rest raw. A store without one reads raw data.
     * @param opts.pool The WorkerPool that decodes and shapes counts and
     *   means (default: everything inline).
     */
    constructor(opts) {
        this.log = opts.debug.bound("series");
        this.buckets = opts.buckets ?? { [DEFAULT_STORE]: opts.influx_bucket };
        /* Not the client's own query API: that cannot stop a query
         * in InfluxDB. See SeriesQuery. */
        this.query_api = opts.query_api ?? new SeriesQuery(opts);
        this.clock = opts.clock ?? (() => Date.now());
        /* Queries wait here for a slot, each caller in turn. */
        this.queue = new FairQueue({ concurrency: opts.concurrency, now: this.clock });
        this.query_timeout_ms = Number(opts.query_timeout_ms) || SERIES_DEFAULTS.query_timeout_ms;
        this.timeout_ms = Number(opts.timeout_ms) || SERIES_DEFAULTS.timeout_ms;
        this.max_queue = Number(opts.max_queue) || 400;
        this.refuse_early = opts.refuse_early !== false;
        this.coverages = opts.coverages ?? { [DEFAULT_STORE]: opts.coverage ?? null };
        this.shared = opts.shared ?? SharedAnswers.off();
        this.rollups = opts.rollups ?? {};
        this.pool = opts.pool ?? WorkerPool.inline();
        /* The UNS bucket may not exist yet when Data Access starts. */
        this.warned_missing = false;
    }

    /** The default store's summary, which GET /coverage/status reports
     * first. */
    get coverage() {
        return this.coverages[DEFAULT_STORE] ?? null;
    }

    /** Whether this reader has a bucket for the store. */
    has_store(store) {
        return !!this.buckets[store];
    }

    /** What a store's coverage summary holds, or null if it is not
     * ready. */
    coverage_state(store = DEFAULT_STORE) {
        return this.coverages[store]?.read_state() ?? null;
    }

    /** What a store's rollups hold for reads, or null. */
    rollup_state(store = DEFAULT_STORE) {
        return this.rollups[store]?.read_state() ?? null;
    }

    /** The groups to read at this step: each split into a rollup half
     * (`rollup: true`) and a raw half where the rollups can answer. */
    with_rollups(groups, every, rstate) {
        return rstate && rollup_step(every) ? rollup_groups(groups, rstate) : groups;
    }

    /** The bucket a group reads. */
    bucket_of(g, store) {
        return g.rollup ? this.rollups[store].bucket : this.buckets[store];
    }

    /** Every store's coverage state, read once for a request.
     * @returns {object} store => state or null. */
    coverage_states() {
        return Object.fromEntries(Object.keys(this.buckets)
            .map(s => [s, this.coverage_state(s)]));
    }

    /** Whether counts for this request can read the summary. */
    uses_coverage(req, state = this.coverage_state()) {
        return req.count && state != null && COVERAGE_STEPS.has(req.every);
    }

    /** Counts per device per bucket. At 1h or coarser, with the summary
     * ready, the summary answers the hours it holds and raw data answers
     * the rest (the newest hours, and old hours the backfill has not
     * reached, if they fit within the raw count limit).
     * Raw data is counted one window per query: see split_windows.
     * The counts are one shared piece: see SharedAnswers#piece. They do
     * not depend on the metrics charted, so requests for different
     * metrics of the same devices share them.
     * @param state The coverage state read once for this request.
     * @param store The store to count.
     * @param ranges The most raw count queries to make.
     * @param share `{ cacheable, tags }` for the shared piece.
     * @returns {counts: Map, source, pending: [[a, b]]} */
    async counts(req, groups, signal, state, store = DEFAULT_STORE,
            ranges = LIMITS.ranges, share = {}, rstate = this.rollup_state(store)) {
        const { every } = req;
        const { queries, source, pending } = this.count_plan(
            req, groups, state, store, ranges, rstate);

        const key = work_key(["counts", store, every, source, pending,
            ...queries.map(String)]);
        return this.piece(key, {
            signal,
            /* Pending hours fill in as the backfill runs. */
            cacheable: share.cacheable && pending.length == 0,
            tags: share.tags,
        }, async s => ({
            counts: await this.decode("counts", queries, s, store, { every }),
            source, pending,
        }));
    }

    /** Counts per device per bucket from raw data (or the rollups), read
     * slice by slice through the closed-chunk cache. See read_chunked.
     * @returns As counts(), or null if the slices cannot be joined. */
    async chunked_counts(req, groups, signal, store, ranges, rstate, slices, tags) {
        const { every } = req;
        const counts = await this.read_chunked({
            kind: "counts", slices, ranges, tags, params: { every },
            queries: (span, budget = ranges) =>
                this.raw_count_queries(clip_groups(groups, span), every, store, budget, rstate),
        }, signal, store);
        return counts && { counts, source: "raw", pending: [] };
    }

    /** The queries that count groups from raw data, reading whole
     * rolled-up minutes from the rollups. One window per query: see
     * split_windows. */
    raw_count_queries(groups, every, store, ranges, rstate) {
        return split_windows(this.with_rollups(groups, every, rstate), ranges)
            .map(g => count_query({ every, ...g, bucket: this.bucket_of(g, store) }));
    }

    /** The queries that count a request, and where the counts come
     * from. Runs nothing.
     * @returns {queries, source, pending} */
    count_plan(req, groups, state, store = DEFAULT_STORE, ranges = LIMITS.ranges,
            rstate = this.rollup_state(store)) {
        const { every } = req;
        /* Raw counts read whole rolled-up minutes from the rollups. */
        const raw_count = gs => this.raw_count_queries(gs, every, store, ranges, rstate);

        if (!this.uses_coverage(req, state))
            return {
                queries: raw_count(groups),
                source: "raw",
                pending: [],
            };

        const plan = plan_count({ from: req.from, to: req.to, state });
        const cov_bucket = this.coverages[store].bucket;
        const queries = [];
        const raw_groups = [];
        let edge_raw = false;
        for (const g of groups) {
            const { hourly, daily, raw: edges } = plan.coverage
                ? split_coverage(intersect(g.windows, [plan.coverage]), every)
                : { hourly: [], daily: [], raw: [] };

            /* Raw parts of the plan, plus the part-hours at window edges
             * that the summary cannot answer. */
            if (edges.length) edge_raw = true;
            const raw = merge_spans([...intersect(g.windows, plan.raw), ...edges]);
            if (raw.length)
                raw_groups.push({ devices: g.devices, windows: raw });

            for (const [measurement, spans] of [
                [MEASUREMENT.hourly, hourly], [MEASUREMENT.daily, daily],
            ]) {
                const q = coverage_query({
                    bucket: cov_bucket, measurement, devices: g.devices, spans, every,
                });
                if (q) queries.push(q);
            }
        }

        /* The part-hours at the two edges of one window are two raw
         * spans with the whole window between them. Read each on its
         * own, so the raw read is the part-hours and no more. */
        queries.push(...raw_count(raw_groups));

        return {
            queries,
            source: edge_raw && plan.raw.length == 0 ? "mixed" : plan_source(plan),
            pending: plan.pending,
        };
    }

    /** Gives one answer piece through the shared answers, and tells the
     * request log how it came. See SharedAnswers#piece. */
    piece(key, opts, build) {
        const { promise, how } = this.shared.piece(key, opts, build);
        /* A piece this request builds itself reports its queries. */
        if (how == "hit" || how == "joined") this.watch_shared(how, promise);
        return promise;
    }

    /** Tells the request log that this request's work came from the
     * cache (`hit`), from work another request had in flight
     * (`joined`), or from its own query (`miss`), and when the wait
     * for it ended. The request log overrides this. */
    note_shared(how) {
        return () => {};
    }

    watch_shared(how, promise) {
        if (!how) return;
        const end = this.note_shared(how);
        promise.then(end, end);
    }

    /** Returns an AbortController that aborts after the timeout. Its
     * `deadline` is when, on the reader's clock. */
    controller() {
        const ctl = new AbortController();
        ctl.deadline = this.clock() + this.timeout_ms;
        const timer = setTimeout(
            () => ctl.abort(new SeriesAbort("timeout")), this.timeout_ms);
        ctl.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
        ctl.done = () => clearTimeout(timer);
        return ctl;
    }

    /** Runs one Flux query and collects its rows as objects. Rows carry
     * a `result` column naming their yield. The query's own timeout
     * starts when it gets a slot. If too many queries are waiting, it
     * fails with SeriesAbort("busy") without queueing. If the queue
     * ahead of it is too long for it to finish before its request's
     * deadline, it fails with SeriesAbort("overloaded") without
     * queueing: see FairQueue#refuse. If InfluxDB
     * ends the query with an error table, it fails with
     * SeriesQueryError. However a query fails or is abandoned, its
     * request to InfluxDB is closed, so InfluxDB stops running it.
     *
     * historian-uns creates the UNS bucket when it starts, which may be
     * after Data Access. Until then a `uns` query reads nothing, rather
     * than failing the request.
     *
     * The same query (Flux text and store) asked for while it runs is
     * not run again: the callers share its rows, and the callers that
     * join it take no place in the queue. See SharedAnswers.
     * @param kind What the query reads (`counts`, `means`, `last`,
     *   `prior`), so the queue can learn how long each kind takes. */
    query_rows(query, signal, store = DEFAULT_STORE, kind = "query") {
        const key = work_key(["query", store, String(query)]);
        const { promise, how } = this.shared.query(key, signal,
            s => this.#query_store(query, s, store, kind));
        this.watch_shared(how, promise);
        return promise;
    }

    /** Runs one Flux query as query_rows does, but keeps InfluxDB's
     * bytes undecoded, for decode. Error tables are found when the
     * bytes are decoded.
     * @returns `{ sab, length }`: see series-decode.js raw_rows. */
    query_raw(query, signal, store = DEFAULT_STORE, kind = "query") {
        const key = work_key(["raw", store, String(query)]);
        const { promise, how } = this.shared.query(key, signal,
            s => this.#query_store(query, s, store, kind, true));
        this.watch_shared(how, promise);
        return promise;
    }

    /** Runs a piece's queries and decodes and shapes their answers in
     * one job of the worker pool: on a worker thread when the answer is
     * large, inline when it is small. A query API that cannot hand over
     * raw bytes (as in tests) gives rows, which are shaped inline.
     * @param kind `counts` or `means`: see series-decode.js run_job.
     * @param params The job's other fields.
     * @returns The shaped value. */
    async decode(kind, queries, signal, store, params) {
        const raw = typeof this.query_api.queryRaw == "function";
        const parts = await Promise.all(queries.map(q => raw
            ? this.query_raw(q, signal, store, kind)
            : this.query_rows(q, signal, store, kind).then(rows => ({ rows }))));
        const out = await this.pool.run({ kind, parts, ...params }, signal);
        if (out.error != null) throw new SeriesQueryError(out.error);
        if (raw) this.note_rows(out.rows);
        return out.value;
    }

    /** Tells the request log how many rows a decode read. The request
     * log overrides this. */
    note_rows(rows) {}

    /** Tells the request log how many closed chunks a piece found in
     * the chunk cache, of how many. The request log overrides this. */
    note_chunks(hit, closed) {}

    /* Runs one query in its store, with no sharing. */
    #query_store(query, signal, store, kind, raw = false) {
        if (this.queue.waiting >= this.max_queue)
            return Promise.reject(new SeriesAbort("busy"));
        const refused = this.refuse_early && this.queue.refuse(kind);
        if (refused)
            return Promise.reject(new SeriesAbort("overloaded",
                { retry_after: refused.retry_after }));

        const run = () => this.#query(query, signal, kind, raw);
        if (store == UNS)
            return run().catch(err => {
                if (!is_missing_bucket(err)) throw err;
                if (!this.warned_missing)
                    this.log("The UNS bucket does not exist yet; reading it as empty");
                this.warned_missing = true;
                return raw ? raw_rows([]) : [];
            });
        return run();
    }

    #query(query, signal, kind, raw) {
        return this.queue.run(() => new Promise((resolve, reject) => {
            if (signal.aborted) return reject(signal.reason);

            let cancellable;
            const finish = () => {
                clearTimeout(timer);
                signal.removeEventListener("abort", on_abort);
            };
            /* Closes the request, so InfluxDB stops the query too.
             * Settle the promise first: closing reports an error of
             * its own. */
            const request = new AbortController();
            const stop = reason => {
                finish();
                reject(reason);
                cancellable?.cancel();
                request.abort();
            };
            const on_abort = () => stop(signal.reason);
            const timer = setTimeout(
                () => stop(new SeriesAbort("timeout")), this.query_timeout_ms);
            signal.addEventListener("abort", on_abort, { once: true });

            const consumer = {
                error: err => stop(err),
                useCancellable: c => { cancellable = c; },
            };
            if (raw) {
                /* The bytes as they come. decode parses them, and finds
                 * an error table then. */
                const chunks = [];
                consumer.next = chunk => { chunks.push(chunk); };
                consumer.complete = () => { finish(); resolve(raw_rows(chunks)); };
                return this.query_api.queryRaw(query, consumer, request.signal);
            }

            /* A query that fails part way arrives as an error table,
             * not as an error. Without this test its rows are dropped
             * or misread, and the caller sees less data than there is. */
            const rows = [];
            consumer.next = (values, meta) => {
                if (is_error_table(meta))
                    return stop(new SeriesQueryError(meta.toObject(values).error));
                rows.push(meta.toObject(values));
            };
            consumer.complete = () => { finish(); resolve(rows); };
            this.query_api.queryRows(query, consumer, request.signal);
        }), { kind, signal });
    }

    /** The newest data time per device. For a dataset, only data
     * inside the device's source windows (and the lookback) counts, so
     * `last` never shows data outside what the dataset grants. These
     * windows are not clipped to the request, so a live device shows
     * its newest data even when the request ends earlier.
     * @param last_windows Map of device UUID to its unclipped windows.
     * @param store The store to read.
     * @param ranges The most queries to make. */
    async last(req, last_windows, as_of, signal, store = DEFAULT_STORE,
            ranges = LIMITS.ranges) {
        const bucket = this.buckets[store];
        const start = as_of - req.last.lookback;

        if (!req.dataset) {
            const devices = [...last_windows.keys()];
            if (!devices.length) return new Map();
            return shape_last(await this.query_rows(
                last_query({ bucket, devices, start }), signal, store, "last"));
        }

        const groups = group_by_windows(last_windows)
            .map(g => ({
                devices: g.devices,
                windows: intersect(g.windows, [[start, Infinity]]),
            }))
            .filter(g => g.windows.length);
        const parts = await Promise.all(split_windows(groups, ranges).map(g =>
            this.query_rows(last_query({ bucket, start, ...g }), signal, store, "last")));
        return shape_last(parts.flat());
    }

    /** Runs the queries a parsed request needs.
     * @param req The output of parse_request.
     * @param windows Map of permitted device UUID to its windows.
     * @param as_of The request time in ms.
     * @param signal An AbortSignal.
     * @param state The coverage state, read once for the request (by
     *   default, read now).
     * @param last_windows For a dataset, the device windows `last` may
     *   read, not clipped to the request (by default, `windows`).
     * @param store The store to read.
     * @param ranges The most queries each of the counts, the means and
     *   the last times may make by reading one window per query. See
     *   split_windows.
     * @returns {counts: Map|null, source, pending, metrics: Array, last: Map|null}
     */
    async run(req, windows, as_of, signal, state = this.coverage_state(),
            last_windows = windows, store = DEFAULT_STORE, ranges = LIMITS.ranges) {
        const { every } = req;
        const bucket = this.buckets[store];
        const groups = group_by_windows(windows);

        /* Closed answers may be cached. `datasets` names the datasets
         * the request reads, so a change to one drops its answers. */
        const share = {
            cacheable: this.shared.closed(req, as_of),
            tags: req.datasets ?? [],
        };

        /* What the rollups hold, read once for this store. */
        const rstate = this.rollup_state(store);
        /* A range that reaches now reads its closed hours through the
         * chunk cache. Counts from the coverage summary do not. */
        const slices = this.chunk_slices(req, as_of, share, rstate);
        const whole_counts = () =>
            this.counts(req, groups, signal, state, store, ranges, share, rstate);
        const counts = !req.count ? null
            : slices && !this.uses_coverage(req, state)
                ? this.chunked_counts(req, groups, signal, store, ranges, rstate,
                    slices, share.tags).then(c => c ?? whole_counts())
                : whole_counts();

        /* Only the groups that have a metric to read use the budget. */
        const mean_groups = groups
            .map(g => {
                const in_group = new Set(g.devices);
                return { ...g, metrics: req.mean.filter(m => in_group.has(m.device)) };
            })
            .filter(g => g.metrics.length);
        const mean_queries = this.mean_queries(mean_groups, every, store, ranges, rstate);
        /* The shaped means are one shared piece, for this list of
         * metrics. With no query there is nothing worth sharing. */
        const whole_means = () => this.piece(
            work_key(["means", store, every, req.mean, ...mean_queries.map(String)]),
            { signal, ...share },
            s => this.decode("means", mean_queries, s, store,
                { metrics: req.mean, every, store }));
        const means = !mean_queries.length
            ? shape_means([], req.mean, every, store)
            : slices
                ? this.read_chunked({
                    kind: "means", slices, ranges, tags: share.tags,
                    params: { metrics: req.mean, every, store },
                    queries: (span, budget = ranges) => this.mean_queries(
                        clip_groups(mean_groups, span), every, store, budget, rstate),
                }, signal, store).then(m => m ? finish_means(m, req.mean) : whole_means())
                : whole_means();

        const last = req.last
            ? this.last(req, last_windows, as_of, signal, store, ranges) : null;

        /* The value before the window, for the metrics this store's
         * devices hold. Device requests only, so the windows are the
         * request's. */
        const prior_query_text = req.prior ? prior_query({
            bucket, store, start: req.from - LIMITS.prior_lookback, stop: req.from,
            metrics: req.mean.filter(m => windows.has(m.device)),
        }) : null;
        const prior_rows = prior_query_text
            ? this.query_rows(prior_query_text, signal, store, "prior") : [];

        const [c, m, l, p] = await Promise.all([counts, means, last, prior_rows]);
        /* The series may be shared with other requests: copy them
         * before adding to them. */
        const metrics = m.map(s => ({ ...s }));
        if (req.prior) {
            const priors = shape_prior(p, req.mean, store);
            metrics.forEach((s, i) => { s.prior = priors[i]; });
        }
        return {
            counts: c?.counts ?? null,
            source: c?.source ?? "raw",
            pending: c?.pending ?? [],
            metrics,
            last: l ?? (req.last ? new Map() : null),
        };
    }

    /** The queries that read the means of groups, each group with its
     * metrics. One window per query: see split_windows. */
    mean_queries(mean_groups, every, store, ranges, rstate) {
        return split_windows(this.with_rollups(mean_groups, every, rstate), ranges)
            .map(g => mean_query({
                bucket: this.bucket_of(g, store), metrics: g.metrics, windows: g.windows,
                every, store, rollup: !!g.rollup }))
            .filter(q => q);
    }

    /** The slices of a request that reaches now: closed chunks, then
     * the open tail. See chunks.js chunk_plan. A chunk is closed when it
     * ends settle_ms or more before the request and, where the rollups
     * answer this step, at or before the end of the rollups. Null for a
     * closed request, which the answer cache serves whole, and where
     * nothing is closed yet.
     * @param share The request's `{ cacheable }`. */
    chunk_slices(req, as_of, share, rstate) {
        if (share.cacheable || !this.shared.chunks) return null;
        let final_to = as_of - this.shared.settle_ms;
        if (rstate && rollup_step(req.every))
            final_to = Math.min(final_to, rstate.rolled_to);
        return chunk_plan({ from: req.from, to: req.to, every: req.every, final_to });
    }

    /** Reads a piece (counts or means) slice by slice. A closed slice
     * comes from the chunk cache if it holds it. The other slices are
     * read in runs: each run of neighbouring slices is one read, whose
     * answer is split at the slice edges, and its closed slices are
     * kept. A live view refreshed within the hour then reads its open
     * tail and nothing more, and the first read of a range is one read,
     * as without the cache.
     *
     * A chunk's key is the Flux text that would read that chunk alone,
     * built after the permission check. It names every device, metric,
     * window and bucket the chunk reads, so a chunk is shared only
     * between callers whose own permissions give them exactly the same
     * query, as in SharedAnswers.
     * @param spec.kind `counts` or `means`.
     * @param spec.slices From chunk_slices.
     * @param spec.queries `(span, budget) => [Flux]`: the queries that
     *   read the piece within `{ a, b }`.
     * @param spec.ranges The most single-window queries the reads may
     *   make, shared between the runs.
     * @param spec.params The decode job's other fields.
     * @param spec.tags The datasets the piece answers, for invalidation.
     * @returns The joined value (for means, collect_means' form), or
     *   null if the slices cannot be joined: the caller reads whole. */
    async read_chunked(spec, signal, store) {
        const { kind, slices, params, tags } = spec;
        const key_of = span => work_key(["chunk", kind, store, params.every,
            params.metrics ?? null, span.a, span.b, ...spec.queries(span).map(String)]);

        const parts = slices.map(sl => ({ ...sl, key: sl.closed ? key_of(sl) : null }));
        let hit = 0;
        for (const p of parts) {
            if (!p.key) continue;
            p.value = this.shared.chunk_get(p.key);
            if (p.value !== undefined) hit++;
        }
        this.note_chunks(hit, parts.filter(p => p.closed).length);

        /* Neighbouring slices the cache does not hold. */
        const runs = [];
        parts.forEach((p, i) => {
            if (p.value !== undefined) return;
            const run = runs[runs.length - 1];
            if (run && run.end == i) {
                run.parts.push(p);
                run.end++;
            }
            else runs.push({ parts: [p], end: i + 1 });
        });
        const budget = Math.max(1, Math.floor(spec.ranges / Math.max(1, runs.length)));

        await Promise.all(runs.map(async ({ parts: run }) => {
            const span = { a: run[0].a, b: run[run.length - 1].b };
            const queries = spec.queries(span, budget);
            const edges = run.map(p => [p.a, p.b]);
            const values = await this.piece(
                work_key(["run", kind, store, params.metrics ?? null, edges, ...queries.map(String)]),
                { signal },
                async s => split_piece(kind,
                    await this.decode(kind, queries, s, store, { ...params, partial: true }),
                    run));
            run.forEach((p, i) => {
                p.value = values[i];
                if (p.key) this.shared.chunk_set(p.key, values[i], tags);
            });
        }));

        return join_piece(kind, parts.map(p => p.value), params.metrics);
    }

    /** Runs a request against each store it reads, and merges the
     * results by device. See merge_runs.
     * @param by_store Map of store to `{ windows, last_windows }`.
     * @param states Each store's coverage state, read once for the
     *   request: store => state or null.
     * @param who `{ caller, deadline }`: the principal the request
     *   authenticated as, whose line its queries wait in, and when its
     *   time runs out (see controller). Without it the queries wait in
     *   one anonymous line and are never refused early.
     * The stores share the budget of single-window queries.
     * @returns As run(). */
    async run_stores(req, by_store, as_of, signal, states, who = null) {
        const ranges = Math.floor(LIMITS.ranges / Math.max(1, by_store.size));
        const all = () => Promise.all([...by_store].map(
            ([store, { windows, last_windows }]) => this.run(
                req, windows, as_of, signal, states[store] ?? null,
                last_windows, store, ranges)));
        const results = await (who ? within_request(who, all) : all());
        return merge_runs(results);
    }
}

/*
 * ACS Data Access Service
 * One log line per request, with the time and InfluxDB work behind it.
 * Copyright 2026 University of Sheffield
 *
 * The middleware keeps a RequestStats for each request in an
 * AsyncLocalStorage, so the series reader can add its queries to the
 * request that made them without the route passing anything down.
 * The query queue runs a function in its caller's async context, so a query
 * that waits for a slot still finds its request.
 *
 * The line goes to the `request` debug tag. The caller's principal goes
 * to the `caller` tag on a line of its own, which the chart leaves off
 * by default.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";

import { SeriesReader } from "./series-reader.js";

/* The store is `{ stats, query }`: the request's RequestStats, and
 * inside SeriesReader.query_rows the query waiting for its slot. */
const context = new AsyncLocalStorage();

const ms = t => Math.round(t);

/* The time covered by a list of [start, end] spans, in ms. An open
 * span (end null) runs to now. Spans overlap, so this is their union,
 * not the sum. */
function union_ms (list, now) {
    const spans = list
        .map(([a, b]) => [a, b ?? now])
        .sort((x, y) => x[0] - y[0]);
    let total = 0, start = null, end = null;
    for (const [a, b] of spans) {
        if (end == null || a > end) {
            if (end != null) total += end - start;
            start = a;
            end = b;
        }
        else end = Math.max(end, b);
    }
    if (end != null) total += end - start;
    return total;
}

/** What one request cost: its InfluxDB queries, what it returned and
 * how many bytes went on the wire. */
export class RequestStats {
    constructor (now = performance.now()) {
        this.started = now;
        this.queries = 0;
        this.rows = 0;
        /* The longest any of the request's queries waited for a slot. */
        this.queue_ms = 0;
        /* [start, end] of each query; end is null while it runs. */
        this.spans = [];
        /* Bytes written to the socket, after compression. */
        this.bytes = 0;
        /* Bytes of the body before compression, when it was sent whole. */
        this.body_bytes = null;
        /* What a series answer held. See summarise. */
        this.series = null;
        /* How the request's shared work came: pieces from the cache,
         * work joined from another request, and its own queries. See
         * SharedAnswers. */
        this.shared = { hit: 0, joined: 0, miss: 0 };
        /* [start, end] of each wait for another request's work. */
        this.joined_spans = [];
        /* Closed chunks the chunk cache held, of those the request
         * read. See SeriesReader#read_chunked. */
        this.chunks = { hit: 0, closed: 0 };
    }

    /** Records shared work. Returns a function to call when the wait
     * for it ends. */
    shared_started (how, now = performance.now()) {
        this.shared[how]++;
        if (how != "joined") return () => {};
        const span = [now, null];
        this.joined_spans.push(span);
        return (end = performance.now()) => { span[1] ??= end; };
    }

    /** One word for how the request's work came: `miss` if it ran any
     * query of its own, else `joined` if it waited for another
     * request's work, else `hit` if the cache answered it. Null if it
     * had no shared work. */
    shared_summary () {
        const { hit, joined, miss } = this.shared;
        return miss ? "miss" : joined ? "joined" : hit ? "hit" : null;
    }

    /** Records a query that got its slot. Returns its span. */
    query_started (queued, now = performance.now()) {
        this.queries++;
        this.queue_ms = Math.max(this.queue_ms, now - queued);
        const span = [now, null];
        this.spans.push(span);
        return span;
    }

    /** The time at least one query was running, in ms. Queries run in
     * parallel, so this is the union of their spans, not the sum. */
    influx_ms (now = performance.now()) {
        return union_ms(this.spans, now);
    }

    /** The time the request waited for other requests' work, in ms. */
    joined_ms (now = performance.now()) {
        return union_ms(this.joined_spans, now);
    }

    add_bytes (chunk, encoding) {
        if (chunk == null || typeof chunk == "function") return;
        this.bytes += typeof chunk == "string"
            ? Buffer.byteLength(chunk, typeof encoding == "string" ? encoding : "utf8")
            : chunk.length;
    }

    /** Reads what a POST v1/series answer holds: where the counts came
     * from, the points returned, and the raw points the means and raw
     * counts summarised. Other bodies are left alone. */
    summarise (body) {
        if (!body || typeof body.source != "string" || !Array.isArray(body.metrics))
            return;
        let points = 0, raw = 0;
        for (const m of body.metrics) {
            for (const p of m.points ?? []) raw += Number(p[2]) || 0;
            points += m.points?.length ?? 0;
        }
        for (const d of Object.values(body.devices ?? {})) {
            const count = d.count ?? [];
            points += count.length;
            if (body.source == "raw")
                for (const c of count) raw += Number(c[1]) || 0;
        }
        this.series = { source: body.source, points, raw };
    }

    /** The Server-Timing header value. Durations are in ms. */
    server_timing (now = performance.now()) {
        const parts = [];
        if (this.queries) {
            parts.push(`queue;dur=${ms(this.queue_ms)}`);
            parts.push(`influx;dur=${ms(this.influx_ms(now))}`);
        }
        const shared = this.shared_summary();
        if (shared) {
            const joined = this.joined_spans.length
                ? `;dur=${ms(this.joined_ms(now))}` : "";
            parts.push(`shared;desc=${shared}${joined}`);
        }
        parts.push(`total;dur=${ms(now - this.started)}`);
        return parts.join(", ");
    }

    /** The key=value fields of the log line. */
    fields (encoding, now = performance.now()) {
        const out = [];
        if (this.series) {
            out.push(`source=${this.series.source}`);
            out.push(`points=${this.series.points}`);
            out.push(`raw=${this.series.raw}`);
        }
        if (this.queries) {
            out.push(`queries=${this.queries}`);
            out.push(`rows=${this.rows}`);
            out.push(`queue=${ms(this.queue_ms)}ms`);
            out.push(`influx=${ms(this.influx_ms(now))}ms`);
        }
        const shared = this.shared_summary();
        if (shared) {
            out.push(`shared=${shared}`);
            if (this.joined_spans.length)
                out.push(`joined=${ms(this.joined_ms(now))}ms`);
        }
        if (this.chunks.closed)
            out.push(`chunks=${this.chunks.hit}/${this.chunks.closed}`);
        out.push(`bytes=${this.bytes}`);
        if (encoding && this.body_bytes != null)
            out.push(`${encoding}=${this.body_bytes}`);
        return out.join(" ");
    }
}

/** The RequestStats of the request this code runs for, or undefined. */
export function current_stats () {
    return context.getStore()?.stats;
}

/** Express middleware: one log line per request, and a Server-Timing
 * header. Put it before the compression middleware, so it counts the
 * bytes that go on the wire.
 * @param opts.debug The service's Debug. */
export function request_log (opts) {
    const log = opts.debug.bound("request");
    const log_caller = opts.debug.bound("caller");
    const now = opts.now ?? (() => performance.now());

    return (req, res, next) => {
        const stats = new RequestStats(now());
        const { write, end, json, send, writeHead } = res;

        res.write = function (chunk, encoding, cb) {
            stats.add_bytes(chunk, encoding);
            return write.call(this, chunk, encoding, cb);
        };
        res.end = function (chunk, encoding, cb) {
            stats.add_bytes(chunk, encoding);
            return end.call(this, chunk, encoding, cb);
        };
        res.json = function (body) {
            stats.summarise(body);
            return json.call(this, body);
        };
        res.send = function (body) {
            if (typeof body == "string") stats.body_bytes = Buffer.byteLength(body);
            else if (Buffer.isBuffer(body)) stats.body_bytes = body.length;
            return send.call(this, body);
        };
        res.writeHead = function (...args) {
            if (!this.headersSent)
                this.setHeader("Server-Timing", stats.server_timing(now()));
            return writeHead.apply(this, args);
        };

        res.once("close", () => {
            const t = now();
            const status = res.writableFinished ? res.statusCode : "closed";
            const path = req.originalUrl.split("?")[0];
            const encoding = res.getHeader("Content-Encoding");
            log("%s %s %s %dms %s", req.method, path, status,
                ms(t - stats.started), stats.fields(encoding, t));
            log_caller("%s %s by %s", req.method, path, req.auth ?? "(none)");
        });

        context.run({ stats, query: null }, next);
    };
}

/** Wraps an InfluxDB query API so each query adds itself to the stats
 * of the request it runs for. */
export function observe_queries (query_api, now = () => performance.now()) {
    const observed = Object.create(query_api);
    /* A raw query hands over bytes, not rows: the reader counts its rows
     * when it decodes them (ObservedSeriesReader#note_rows). */
    if (typeof query_api.queryRaw == "function")
        observed.queryRaw = function (query, consumer, ...rest) {
            const ctx = context.getStore();
            if (!ctx?.query)
                return query_api.queryRaw(query, consumer, ...rest);
            const span = ctx.stats.query_started(ctx.query.queued, now());
            const ended = () => { span[1] ??= now(); };
            return query_api.queryRaw(query, {
                ...consumer,
                error: err => {
                    ended();
                    return consumer.error(err);
                },
                complete: () => {
                    ended();
                    return consumer.complete();
                },
            }, ...rest);
        };
    observed.queryRows = function (query, consumer, ...rest) {
        const ctx = context.getStore();
        if (!ctx?.query)
            return query_api.queryRows(query, consumer, ...rest);

        const { stats } = ctx;
        const span = stats.query_started(ctx.query.queued, now());
        const ended = () => { span[1] ??= now(); };
        return query_api.queryRows(query, {
            ...consumer,
            next: (values, meta) => {
                stats.rows++;
                return consumer.next(values, meta);
            },
            error: err => {
                ended();
                return consumer.error(err);
            },
            complete: () => {
                ended();
                return consumer.complete();
            },
        }, ...rest);
    };
    return observed;
}

/** A SeriesReader whose queries report to the request that made them:
 * how long each waited for a slot, how long it ran and the rows
 * InfluxDB sent. */
export class ObservedSeriesReader extends SeriesReader {
    constructor (opts) {
        super(opts);
        this.now = opts.now ?? (() => performance.now());
        this.query_api = observe_queries(this.query_api, this.now);
    }

    query_rows (...args) {
        const stats = current_stats();
        if (!stats) return super.query_rows(...args);
        const query = { queued: this.now() };
        return context.run({ stats, query }, () => super.query_rows(...args));
    }

    query_raw (...args) {
        const stats = current_stats();
        if (!stats) return super.query_raw(...args);
        const query = { queued: this.now() };
        return context.run({ stats, query }, () => super.query_raw(...args));
    }

    note_rows (rows) {
        const stats = current_stats();
        if (stats) stats.rows += rows;
    }

    note_chunks (hit, closed) {
        const stats = current_stats();
        if (!stats) return;
        stats.chunks.hit += hit;
        stats.chunks.closed += closed;
    }

    note_shared (how) {
        const stats = current_stats();
        if (!stats) return () => {};
        const end = stats.shared_started(how, this.now());
        return () => end(this.now());
    }
}

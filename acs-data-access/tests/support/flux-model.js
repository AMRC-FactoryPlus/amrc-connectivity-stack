/*
 * ACS Data Access Service
 * A small in-memory model of InfluxDB for tests: it stores points and
 * runs the subset of Flux that Data Access writes for series reads and
 * rollups.
 *
 * It parses pipelines of from(), range(), filter(), aggregateWindow(),
 * set(), drop(), keep(), group(), sum(), count(), last(), to() and
 * yield(), and union(tables: [...]) of them. Filter bodies are turned
 * into JavaScript. Windows follow Flux: they count from the Unix
 * epoch plus the offset, and a window's _start is clipped to the range.
 * It is not InfluxDB: the same Flux has been run against InfluxDB 2.3
 * (see tests/influx). It counts the stored points each from() reads, so
 * tests can compare the work of two plans.
 */

import { annotated_csv, send_csv } from "./annotated-csv.js";

const UNIT = { w: 7 * 86400e3, d: 86400e3, h: 3600e3, m: 60e3, s: 1e3 };

export function duration(text) {
    let ms = 0;
    for (const [, n, u] of String(text).matchAll(/(\d+)(w|d|h|m|s)/g))
        ms += Number(n) * UNIT[u];
    return ms;
}

/* Splits `a, b: [x, y], c: f(z)` at top-level commas. */
function split_args(text) {
    const out = [];
    let depth = 0, start = 0, quote = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quote) {
            if (c == "\\") i++;
            else if (c == '"') quote = false;
            continue;
        }
        if (c == '"') quote = true;
        else if ("([{".includes(c)) depth++;
        else if (")]}".includes(c)) depth--;
        else if (c == "," && depth == 0) {
            out.push(text.slice(start, i).trim());
            start = i + 1;
        }
    }
    const last = text.slice(start).trim();
    if (last) out.push(last);
    return out;
}

function named_args(text) {
    const out = {};
    for (const a of split_args(text)) {
        const i = a.indexOf(":");
        out[a.slice(0, i).trim()] = a.slice(i + 1).trim();
    }
    return out;
}

const unquote = s => JSON.parse(s);
const string_list = s => JSON.parse(s);
const time_literal = s => {
    const t = Date.parse(s);
    if (Number.isNaN(t)) throw new Error(`model: not a time literal: ${s}`);
    return t;
};

/* Turns a Flux predicate body into a JavaScript function of r. */
export function predicate(body) {
    let js = body
        .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, m => String(Date.parse(m)))
        .replace(/!=/g, "!==")
        .replace(/(?<![!=<>])==(?!=)/g, "===")
        .replace(/not exists r\.(\w+)/g, '(r["$1"] === undefined)')
        .replace(/exists r\.(\w+)/g, '(r["$1"] !== undefined)')
        .replace(/r\.(\w+) =~ (\/(?:[^/\\]|\\.)+\/)/g, '$2.test(r["$1"] ?? "")')
        .replace(/\bnot\b/g, "!")
        .replace(/ and /g, " && ")
        .replace(/ or /g, " || ")
        .replace(/\br\.(\w+)/g, 'r["$1"]');
    return new Function("r", `return (${js});`);
}

/** Reads a balanced call `name(...)` at `i`. */
function read_call(text, i) {
    const m = /^(\w+)\(/.exec(text.slice(i));
    if (!m) throw new Error(`model: expected a call at ${text.slice(i, i + 40)}`);
    let depth = 0, quote = false, j = i + m[1].length;
    for (; j < text.length; j++) {
        const c = text[j];
        if (quote) {
            if (c == "\\") j++;
            else if (c == '"') quote = false;
            continue;
        }
        if (c == '"') quote = true;
        else if (c == "/" && text[j - 1] == " " && text[j - 2] == "~") {
            /* A regex literal. */
            for (j++; text[j] != "/"; j++) if (text[j] == "\\") j++;
        }
        else if (c == "(" || c == "[") depth++;
        else if (c == ")" || c == "]") {
            depth--;
            if (depth == 0) break;
        }
    }
    return { name: m[1], args: text.slice(i + m[1].length + 1, j), end: j + 1 };
}

const skip_ws = (text, i) => {
    while (i < text.length && /\s/.test(text[i])) i++;
    return i;
};

/* Parses an expression (a from() pipeline or a union) and the ops
 * piped after it. */
function read_expr(text, i) {
    i = skip_ws(text, i);
    const head = read_call(text, i);
    let source;
    if (head.name == "from")
        source = { kind: "from", bucket: unquote(named_args(head.args).bucket) };
    else if (head.name == "union") {
        const inner = head.args.replace(/^\s*tables:\s*\[/, "").replace(/\]\s*$/, "");
        const parts = [];
        let k = 0;
        while ((k = skip_ws(inner, k)) < inner.length) {
            const e = read_expr(inner, k);
            parts.push(e.expr);
            k = skip_ws(inner, e.end);
            if (inner[k] == ",") k++;
        }
        source = { kind: "union", parts };
    }
    else throw new Error(`model: unknown source ${head.name}`);

    const ops = [];
    let j = head.end;
    for (;;) {
        const k = skip_ws(text, j);
        if (text.slice(k, k + 2) != "|>") break;
        const op = read_call(text, skip_ws(text, k + 2));
        ops.push(op);
        j = op.end;
    }
    return { expr: { source, ops }, end: j };
}

/** Parses a script into its top-level expressions. */
export function parse(script) {
    const exprs = [];
    let i = 0;
    while ((i = skip_ws(script, i)) < script.length) {
        if (/^(import|option)\b/.test(script.slice(i))) {
            i = script.indexOf("\n", i);
            if (i < 0) break;
            continue;
        }
        const e = read_expr(script, i);
        exprs.push(e.expr);
        i = e.end;
    }
    return exprs;
}

const TAG_SKIP = new Set(["_measurement", "_field", "_value", "_time", "_start", "_stop", "result", "table"]);

/* The columns that identify a series. */
const series_key = row => JSON.stringify(Object.keys(row)
    .filter(k => k == "_measurement" || k == "_field" || !TAG_SKIP.has(k))
    .sort().map(k => [k, row[k]]));

export class FluxModel {
    constructor () {
        /* bucket => Map(series key => {tags, points: Map(time => value)}) */
        this.buckets = new Map();
        /* Points read by from() per bucket since the last reset. */
        this.reads = new Map();
        this.queries = [];
    }

    bucket (name) {
        if (!this.buckets.has(name)) this.buckets.set(name, new Map());
        return this.buckets.get(name);
    }

    /** Writes a point. `tags` holds the tags (string values) only. */
    write (bucket, measurement, field, tags, time, value) {
        const b = this.bucket(bucket);
        const meta = { ...tags, _measurement: measurement, _field: field };
        const key = series_key(meta);
        if (!b.has(key)) b.set(key, { meta, points: new Map(), sorted: null });
        const s = b.get(key);
        s.points.set(time, value);
        s.sorted = null;
    }

    /** Points stored in a bucket. */
    size (bucket) {
        let n = 0;
        for (const s of this.bucket(bucket).values()) n += s.points.size;
        return n;
    }

    reset_reads () {
        this.reads = new Map();
    }

    /** Runs a script and returns its rows, each with a `result`. */
    run (script) {
        this.queries.push(script);
        const out = [];
        for (const expr of parse(script)) {
            let yielded = false;
            const tables = this.eval(expr, name => { yielded = name; });
            const name = yielded || "_result";
            for (const t of tables)
                for (const r of t.rows) out.push({ result: name, ...r });
        }
        return out;
    }

    eval ({ source, ops }, on_yield) {
        let tables;
        let range = null;
        if (source.kind == "union")
            tables = source.parts.flatMap(p => this.eval(p, () => {}));
        else {
            /* from() needs range() and its filters to know what it reads. */
            const filters = [];
            let k = 0;
            for (; k < ops.length; k++) {
                const op = ops[k];
                if (op.name == "range") {
                    const a = named_args(op.args);
                    range = [time_literal(a.start), time_literal(a.stop)];
                }
                else if (op.name == "filter")
                    filters.push(predicate(named_args(op.args).fn.replace(/^\(r\) =>\s*/, "")));
                else break;
            }
            /* last() straight after the filters runs in storage, which
             * reads one point per series. */
            tables = this.scan(source.bucket, range, filters, ops[k]?.name == "last");
            ops = ops.slice(k);
        }
        for (const op of ops) tables = this.apply(op, tables, on_yield);
        return tables;
    }

    scan (bucket, range, filters, last = false) {
        if (!range) throw new Error("model: from() without range()");
        const [start, stop] = range;
        const out = [];
        let read = 0;
        for (const s of this.bucket(bucket).values()) {
            if (!s.sorted) s.sorted = [...s.points].sort((a, b) => a[0] - b[0]);
            const rows = [];
            const pts = s.sorted;
            let lo = 0, hi = pts.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (pts[mid][0] < start) lo = mid + 1; else hi = mid;
            }
            for (let i = lo; i < pts.length && pts[i][0] < stop; i++) {
                const [t, v] = pts[i];
                const r = { ...s.meta, _start: start, _stop: stop, _time: t, _value: v };
                if (filters.every(f => f(r))) rows.push(r);
            }
            read += last ? Math.min(rows.length, 1) : rows.length;
            if (rows.length) out.push({ rows });
        }
        this.reads.set(bucket, (this.reads.get(bucket) ?? 0) + read);
        return out;
    }

    apply (op, tables, on_yield) {
        const a = op.args.trim() ? named_args(op.args) : {};
        const each = fn => tables.map(t => ({ rows: t.rows.map(fn) }));
        switch (op.name) {
        case "filter": {
            const f = predicate(a.fn.replace(/^\(r\) =>\s*/, ""));
            return tables.map(t => ({ rows: t.rows.filter(f) })).filter(t => t.rows.length);
        }
        case "aggregateWindow": {
            const every = duration(a.every);
            const offset = a.offset ? duration(a.offset) : 0;
            const fn = a.fn;
            return tables.map(t => {
                const win = new Map();
                for (const r of t.rows) {
                    const ws = Math.floor((r._time - offset) / every) * every + offset;
                    if (!win.has(ws)) win.set(ws, []);
                    win.get(ws).push(r);
                }
                const rows = [...win].sort((x, y) => x[0] - y[0]).map(([ws, rs]) => {
                    const { _time, _value, ...key } = rs[0];
                    const value = fn == "count" ? rs.length
                        : fn == "sum" ? rs.reduce((n, r) => n + Number(r._value), 0)
                        : null;
                    if (value == null) throw new Error(`model: fn ${fn}`);
                    return { ...key, _time: Math.max(ws, rs[0]._start), _value: value };
                });
                return { rows };
            });
        }
        case "set":
            return each(r => ({ ...r, [unquote(a.key)]: unquote(a.value) }));
        case "drop": {
            const cols = new Set(string_list(a.columns));
            return each(r => Object.fromEntries(Object.entries(r).filter(([k]) => !cols.has(k))));
        }
        case "keep": {
            const cols = new Set(string_list(a.columns));
            return each(r => Object.fromEntries(Object.entries(r).filter(([k]) => cols.has(k))));
        }
        case "group": {
            const cols = a.columns ? string_list(a.columns) : [];
            const out = new Map();
            for (const t of tables) for (const r of t.rows) {
                const k = JSON.stringify(cols.map(c => r[c]));
                if (!out.has(k)) out.set(k, { rows: [], cols });
                out.get(k).rows.push(r);
            }
            return [...out.values()];
        }
        case "sum":
        case "count":
            return tables.map(t => {
                const r0 = t.rows[0];
                const key = Object.fromEntries((t.cols ?? []).map(c => [c, r0[c]]));
                const value = op.name == "count" ? t.rows.length
                    : t.rows.reduce((n, r) => n + Number(r._value), 0);
                return { rows: [{ ...key, _value: value }], cols: t.cols };
            });
        case "last":
            return tables.map(t => ({
                rows: [t.rows.reduce((x, y) => y._time >= x._time ? y : x)],
            }));
        case "to": {
            const bucket = unquote(a.bucket);
            for (const t of tables) for (const r of t.rows) {
                const tags = Object.fromEntries(Object.entries(r)
                    .filter(([k, v]) => !TAG_SKIP.has(k) && typeof v == "string"));
                this.write(bucket, r._measurement, r._field, tags, r._time, r._value);
            }
            return tables;
        }
        case "yield":
            on_yield(unquote(a.name));
            return tables;
        default:
            throw new Error(`model: unknown op ${op.name}`);
        }
    }

    /** A query API for SeriesReader: rows come out as InfluxDB would
     * send them, with times as RFC 3339 strings.
     * @param opts.raw Also offer queryRaw, which sends the rows as
     *   annotated CSV bytes (see annotated-csv.js). */
    query_api (opts = {}) {
        const rows_of = query => this.run(query).map(r => {
            const row = { ...r };
            for (const k of ["_time", "_start", "_stop"])
                if (typeof row[k] == "number") row[k] = new Date(row[k]).toISOString();
            return row;
        });
        const api = {
            queryRows: (query, { next, error, complete }) => {
                setImmediate(() => {
                    let rows;
                    try { rows = rows_of(query); }
                    catch (err) { return error(err); }
                    for (const row of rows)
                        next(row, { toObject: v => v, columns: Object.keys(row).map(label => ({ label })) });
                    complete();
                });
            },
        };
        if (opts.raw)
            api.queryRaw = (query, consumer) => {
                setImmediate(() => {
                    let rows;
                    try { rows = rows_of(query); }
                    catch (err) { return consumer.error(err); }
                    send_csv(annotated_csv(rows), consumer, opts.chunk ?? 4096);
                });
            };
        return api;
    }
}

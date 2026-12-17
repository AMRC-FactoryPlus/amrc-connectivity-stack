/*
 * ACS Data Access Service
 * Series: bucketed counts, means and last-data times for devices.
 *
 * This module holds the pure parts of POST /v1/series: request
 * validation, the step ladder, bucket alignment, window merging, the Flux
 * builders and the shaping of query results. It does no I/O, so the unit
 * tests can run it without a cluster.
 */

import { flux, fluxExpression } from "@influxdata/influxdb-client";

import { valid_uuid } from "./validate.js";
import { uns_path_test } from "./flux.js";
import { site_calendar, flux_duration } from "./calendar.js";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The bucket sizes the route accepts, smallest first. The string is
 * also the Flux duration literal, so only these values reach Flux. */
export const LADDER = [
    ["10s", 10 * SECOND],
    ["30s", 30 * SECOND],
    ["1m", MINUTE],
    ["5m", 5 * MINUTE],
    ["15m", 15 * MINUTE],
    ["30m", 30 * MINUTE],
    ["1h", HOUR],
    ["6h", 6 * HOUR],
    ["1d", DAY],
    ["1w", 7 * DAY],
];
const STEP_MS = new Map(LADDER);

/** Steps that align to local midnight (and Monday) in the site's
 * calendar time zone. Shorter steps align to the Unix epoch, which is
 * the same as UTC. */
const CALENDAR_STEPS = new Set(["1d", "1w"]);

/** The length of a step in ms. A calendar step's length varies, so
 * this is its usual length. */
export const step_ms = every => STEP_MS.get(every);

/** Whether a step follows the site's calendar rather than the epoch. */
export const calendar_step = every => CALENDAR_STEPS.has(every);

/* The site's calendar, from CALENDAR_TIME_ZONE. Built when the module
 * loads, so a bad zone stops Data Access at start-up. */
const CALENDAR = site_calendar();
export const TIME_ZONE = CALENDAR.zone;

export const LIMITS = {
    devices: 500,
    groups: 100,
    ranges: 100,
    mean: 50,
    buckets: 2000,
    default_points: 300,
    count_span: 14 * DAY,
    coverage_span: 3653 * DAY,
    mean_span: 400 * DAY,
    last_lookback: 90 * DAY,
    prior_lookback: 30 * DAY,
    default_lookback: "30d",
    metric_length: 1024,
};

/** Steps whose counts the coverage summary can answer. */
export const COVERAGE_STEPS = new Set(["1h", "6h", "1d", "1w"]);

/** The stores a device request may read. See Constants.Store. */
export const STORES = ["sparkplug", "uns"];
const UNS = "uns";

/* Birth metadata the historian writes on every rebirth. These are not
 * data, so they never count as data arriving. */
export const BIRTH_METADATA = ["Schema_UUID:s", "Instance_UUID:s"];

const NUMERIC_TYPES = ["d", "i", "u"];
const MEAN_TYPES = new Set(["d", "i", "u", "b", "s"]);

const ISO_rx = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const LOOKBACK_rx = /^([1-9]\d{0,4})(m|h|d|w)$/;
const LOOKBACK_UNIT = { m: MINUTE, h: HOUR, d: DAY, w: 7 * DAY };


/** An error that the route sends as a JSON body `{error, message, ...}`. */
export class SeriesError extends Error {
    constructor(status, error, message, extra = {}) {
        super(message);
        this.status = status;
        this.error = error;
        this.extra = extra;
    }

    body() {
        return { error: this.error, message: this.message, ...this.extra };
    }
}

const invalid = (message, extra) =>
    new SeriesError(422, "invalid_request", message, extra);


/*
 * ---------------------------------------------------------------
 * Bucket alignment
 * ---------------------------------------------------------------
 */

/** The start of the bucket that contains instant t.
 * @param cal The Calendar for 1d and 1w; the site's by default. */
export function bucket_start(t, every, cal = CALENDAR) {
    if (CALENDAR_STEPS.has(every))
        return cal.bucket_start(t, every);
    const step = STEP_MS.get(every);
    return Math.floor(t / step) * step;
}

/** The start of the bucket after the one that starts at `start`. */
export function next_bucket(start, every, cal = CALENDAR) {
    if (CALENDAR_STEPS.has(every))
        return cal.next_bucket(start, every);
    return start + STEP_MS.get(every);
}

/** How many buckets overlap [from, to). Stops counting above `cap`. */
export function bucket_count(from, to, every, cap = Infinity, cal = CALENDAR) {
    if (to <= from) return 0;
    const first = bucket_start(from, every, cal);

    if (!CALENDAR_STEPS.has(every)) {
        const step = STEP_MS.get(every);
        return Math.floor((to - 1 - first) / step) + 1;
    }

    let n = 0;
    for (let s = first; s < to && n <= cap; s = next_bucket(s, every, cal))
        n++;
    return n;
}

/** The smallest ladder step that gives at most `points` buckets, or the
 * largest step if none does.
 * @param only Optional set of steps to choose from. */
export function choose_every(from, to, points, only = null) {
    const steps = LADDER.map(l => l[0]).filter(e => !only || only.has(e));
    for (const every of steps) {
        if (bucket_count(from, to, every, points) <= points)
            return every;
    }
    return steps[steps.length - 1];
}


/*
 * ---------------------------------------------------------------
 * Request validation
 * ---------------------------------------------------------------
 */

function parse_time(value, name) {
    if (typeof value != "string" || !ISO_rx.test(value))
        throw invalid(`"${name}" must be an ISO 8601 date-time.`);
    /* Date.parse rolls 30 February over to March; refuse that. */
    const [y, mo, d, H, M, S] = value.split(/[-T:.Z+]/).map(Number);
    const wall = new Date(Date.UTC(y, mo - 1, d, H, M, S));
    const t = Date.parse(value);
    if (isNaN(t) || wall.getUTCDate() != d || wall.getUTCHours() != H
        || wall.getUTCMinutes() != M || wall.getUTCSeconds() != S)
        throw invalid(`"${name}" is not a valid date-time.`);
    return t;
}

function parse_lookback(last) {
    const text = last === true ? LIMITS.default_lookback : last.lookback ?? LIMITS.default_lookback;
    const m = typeof text == "string" ? LOOKBACK_rx.exec(text) : null;
    if (!m)
        throw invalid(`"last.lookback" must be a duration such as "30d".`);
    const ms = Number(m[1]) * LOOKBACK_UNIT[m[2]];
    if (ms > LIMITS.last_lookback)
        throw invalid(`"last.lookback" may be at most 90d.`);
    return ms;
}

/** Splits a full Sparkplug metric name into the Influx `path` tag and
 * the measurement name without its type suffix. */
export function split_metric(metric) {
    const i = metric.lastIndexOf("/");
    return i < 0
        ? { path: "", name: metric }
        : { path: metric.slice(0, i), name: metric.slice(i + 1) };
}

function parse_mean(list) {
    if (!Array.isArray(list))
        throw invalid(`"mean" must be a list.`);
    if (list.length > LIMITS.mean)
        throw new SeriesError(413, "too_many_metrics",
            `At most ${LIMITS.mean} "mean" metrics are allowed.`,
            { limit: LIMITS.mean });

    return list.map((m, i) => {
        if (m == null || typeof m != "object")
            throw invalid(`"mean[${i}]" must be an object.`);
        if (!valid_uuid(m.device))
            throw invalid(`"mean[${i}].device" is not a valid UUID.`);
        if (typeof m.metric != "string" || m.metric == ""
            || m.metric.length > LIMITS.metric_length)
            throw invalid(`"mean[${i}].metric" must be a non-empty metric name.`);
        const { path, name } = split_metric(m.metric);
        if (name == "")
            throw invalid(`"mean[${i}].metric" must not end with "/".`);
        if (m.type != null && !MEAN_TYPES.has(m.type))
            throw invalid(`"mean[${i}].type" must be one of d, i, u, b or s.`);
        return { device: m.device, metric: m.metric, path, name, type: m.type ?? null };
    });
}

/** Checks a request body. Returns a normalised request, or throws a
 * SeriesError. Times are epoch milliseconds.
 * @param opts.coverage Whether the coverage summary is ready. Counts at
 *   1h or coarser may then span up to 10 years instead of 14 days. */
export function parse_request(body, now = Date.now(), opts = {}) {
    if (body == null || typeof body != "object" || Array.isArray(body))
        throw new SeriesError(400, "bad_request", "The body must be a JSON object.");

    const has_devices = body.devices != null;
    const has_dataset = body.dataset != null;
    if (has_devices == has_dataset)
        throw invalid(`Give exactly one of "devices" and "dataset".`);

    /* Which bucket a device request reads. A dataset's sources each
     * carry their own. */
    let store = null;
    if (body.store != null) {
        if (has_dataset)
            throw invalid(`"store" applies only to "devices": a dataset's sources say where they are stored.`);
        if (!STORES.includes(body.store))
            throw invalid(`"store" must be one of ${STORES.join(", ")}.`);
    }
    if (has_devices)
        store = body.store ?? STORES[0];

    let devices = null, dataset = null;
    if (has_devices) {
        if (!Array.isArray(body.devices) || body.devices.length == 0)
            throw invalid(`"devices" must be a non-empty list.`);
        if (body.devices.length > LIMITS.devices)
            throw new SeriesError(413, "too_many_devices",
                `At most ${LIMITS.devices} devices are allowed.`,
                { limit: LIMITS.devices });
        const bad = body.devices.find(d => !valid_uuid(d));
        if (bad !== undefined)
            throw invalid(`"devices" contains an invalid UUID.`);
        devices = [...new Set(body.devices)];
    }
    else {
        if (!valid_uuid(body.dataset))
            throw invalid(`"dataset" is not a valid UUID.`);
        dataset = body.dataset;
    }

    const from = parse_time(body.from, "from");
    const to = parse_time(body.to, "to");
    if (from >= to)
        throw invalid(`"from" must be before "to".`);

    let every = body.every ?? null;
    if (every != null && !STEP_MS.has(every))
        throw invalid(`"every" must be one of ${LADDER.map(l => l[0]).join(", ")}.`);

    let points = LIMITS.default_points;
    if (body.points != null) {
        if (!Number.isInteger(body.points) || body.points < 1 || body.points > LIMITS.buckets)
            throw invalid(`"points" must be an integer from 1 to ${LIMITS.buckets}.`);
        points = body.points;
    }
    /* Counts over more than 14 days need the coverage summary, which
     * has nothing finer than an hour: choose only from its steps. */
    if (every == null)
        every = choose_every(from, to, points,
            body.count === true && to - from > LIMITS.count_span ? COVERAGE_STEPS : null);

    if (bucket_count(from, to, every, LIMITS.buckets) > LIMITS.buckets) {
        const suggest = choose_every(from, to, LIMITS.buckets);
        throw invalid(
            `Over ${LIMITS.buckets} buckets at "${every}". Use "every": "${suggest}" or larger.`,
            { limit: LIMITS.buckets, every: suggest });
    }

    if (body.count != null && typeof body.count != "boolean")
        throw invalid(`"count" must be true or false.`);
    const count = body.count === true;

    const mean = body.mean == null ? [] : parse_mean(body.mean);

    let last = null;
    if (body.last != null && body.last !== false) {
        if (body.last !== true && typeof body.last != "object")
            throw invalid(`"last" must be true or {"lookback": ...}.`);
        last = { lookback: parse_lookback(body.last) };
    }

    if (body.prior != null && typeof body.prior != "boolean")
        throw invalid(`"prior" must be true or false.`);
    const prior = body.prior === true;
    if (prior && dataset)
        throw invalid(`"prior" works only with "devices".`);

    if (count && to - from > LIMITS.count_span) {
        if (!COVERAGE_STEPS.has(every))
            throw invalid(
                `"count" over more than 14 days needs "every" of 1h or more.`,
                { limit: "14d" });
        if (!opts.coverage)
            throw no_coverage();
        if (to - from > LIMITS.coverage_span)
            throw invalid(`"count" spans may be at most 10 years.`, { limit: "3653d" });
    }
    if (mean.length && to - from > LIMITS.mean_span)
        throw invalid(`"mean" spans may be at most 400 days.`, { limit: "400d" });

    if (devices) {
        const known = new Set(devices);
        const stray = mean.find(m => !known.has(m.device));
        if (stray)
            throw invalid(`"mean" device ${stray.device} is not in "devices".`);
    }

    return { devices, dataset, store, from, to, every, count, mean, last, prior };
}

const no_coverage = () => invalid(
    `"count" over more than 14 days needs the coverage summary, which is not available yet.`,
    { limit: "14d" });

/** Checks that the coverage summary of every store a request reads is
 * ready, when its counts need one. parse_request checks this for a
 * device request; a dataset's stores are only known once it resolves.
 * @param req The output of parse_request.
 * @param ready Whether each store's summary is ready: store => boolean.
 * @param stores The stores the request reads. */
export function check_coverage(req, ready, stores) {
    if (!req.count || req.to - req.from <= LIMITS.count_span) return;
    if (stores.some(s => !ready(s)))
        throw no_coverage();
}


/*
 * ---------------------------------------------------------------
 * Windows
 * ---------------------------------------------------------------
 */

/** Merges a device's dataset source windows into sorted, disjoint
 * intervals within [from, to). A null start or end means unbounded.
 * @param sources [{from, to}] with ISO strings or null.
 * @returns [[start_ms, end_ms], ...]
 */
export function merge_windows(sources, from, to) {
    const spans = sources
        .map(s => [
            Math.max(s.from == null ? from : Date.parse(s.from), from),
            Math.min(s.to == null ? to : Date.parse(s.to), to),
        ])
        .filter(([a, b]) => a < b)
        .sort((x, y) => x[0] - y[0]);

    const out = [];
    for (const [a, b] of spans) {
        const prev = out[out.length - 1];
        if (prev && a <= prev[1])
            prev[1] = Math.max(prev[1], b);
        else
            out.push([a, b]);
    }
    return out;
}

/** Groups devices that share an identical window set, so each group
 * runs as one query.
 * @param windows Map of device UUID to [[start, end], ...].
 * @returns [{devices: [uuid], windows: [[start, end]]}], empty sets left out.
 */
export function group_by_windows(windows) {
    const groups = new Map();
    for (const [device, ws] of windows) {
        if (!ws.length) continue;
        const key = JSON.stringify(ws);
        if (!groups.has(key)) groups.set(key, { devices: [], windows: ws });
        groups.get(key).devices.push(device);
    }
    return [...groups.values()];
}


/** Splits window sets into single windows, so that each query has one
 * `range` and needs no `_time` filter. InfluxDB cannot run a `_time`
 * filter in storage, and then no aggregate runs in storage either: the
 * query reads every raw point between the first window and the last.
 *
 * Every window is its own query, so a dataset with many windows could
 * fill the query queue. The budget bounds that: the groups make at
 * most `budget` queries between them, or one each if there are more
 * groups than that. Groups with the fewest windows are split first.
 * The windows that do not fit stay together in one query, which reads
 * them with a `_time` filter as before.
 * @param groups [{windows: [[start, end]], ...}], as group_by_windows.
 * @param budget The most queries the groups may make.
 * @returns The groups, each window set now one window where it fits. */
export function split_windows(groups, budget = LIMITS.ranges) {
    let spare = budget - groups.length;
    const out = [];
    const by_size = [...groups].sort((a, b) => a.windows.length - b.windows.length);
    for (const g of by_size) {
        const extra = g.windows.length - 1;
        const n = Math.max(0, Math.min(extra, spare));
        if (n == 0) {
            out.push(g);
            continue;
        }
        spare -= n;
        /* All of them, or the first n with the rest in one query. */
        const single = n == extra ? g.windows : g.windows.slice(0, n);
        for (const w of single) out.push({ ...g, windows: [w] });
        if (n < extra) out.push({ ...g, windows: g.windows.slice(n) });
    }
    return out;
}


/*
 * ---------------------------------------------------------------
 * Flux builders
 *
 * Every value goes through the `flux` tagged template, which writes
 * strings as escaped Flux string literals and Dates as time literals.
 * Durations come only from the validated LADDER. Never paste a value
 * into a query any other way.
 *
 * Each series is aggregated on its own before anything merges series
 * of one device. A device has metrics of several types, and merging
 * them first fails with "schema collision". Keep it that way.
 * ---------------------------------------------------------------
 */

const join = (parts, op) => fluxExpression(parts.map(String).join(` ${op} `));
const paren = q => flux`(${q})`;

/* The parts of a query's range, each with its own window arguments.
 * Steps up to 6h have one part, with windows from the Unix epoch.
 *
 * 1d and 1w follow the local calendar. InfluxDB works out windows in
 * its storage engine only in UTC: under a local `location` it streams
 * every raw point through Flux instead, about 100 times slower. So the
 * range is split at each clock change, and each part has UTC windows
 * shifted by that part's offset to start at local midnight (and
 * Monday). A window cut at a clock change gives two rows for one local
 * day, and shape_counts and shape_means add them up. See
 * Calendar#segments for why this matches local windows exactly. */
function window_parts(windows, every, cal) {
    const start = windows[0][0];
    const stop = windows[windows.length - 1][1];
    if (!CALENDAR_STEPS.has(every))
        return [{ start, stop, args: fluxExpression(`every: ${every}`) }];
    return cal.segments(start, stop, every).map(seg => ({
        start: seg.start,
        stop: seg.stop,
        args: fluxExpression(seg.offset
            ? `every: ${every}, offset: ${flux_duration(seg.offset)}`
            : `every: ${every}`),
    }));
}

/* One stream from the streams of each part. Each part keeps its own
 * from(), so each is still worked out in storage. */
function union_of(streams) {
    if (streams.length == 1) return fluxExpression(streams[0]);
    return fluxExpression(`union(tables: [\n${streams.join(",\n")},\n])`);
}

/* A _time filter, only when the envelope covers gaps. Storage cannot
 * run it, so the reader sends one window per query where it can: see
 * split_windows. */
function time_filter(windows) {
    if (windows.length < 2) return fluxExpression("");
    const parts = windows.map(([a, b]) =>
        flux`(r._time >= ${new Date(a)} and r._time < ${new Date(b)})`);
    return flux`\n  |> filter(fn: (r) => ${join(parts, "or")})`;
}

function device_filter(devices) {
    return join(devices.map(d => flux`r.topLevelInstance == ${d}`), "or");
}

function birth_filter() {
    return join(BIRTH_METADATA.map(m => flux`r._measurement != ${m}`), "and");
}

/** Count of data points per device per bucket.
 * @param calendar The Calendar for 1d and 1w; the site's by default.
 * @param rollup Read a rollup bucket (see rollup.js): add up its
 *   minute counts, which keep the raw series' tags, instead of counting
 *   raw points. The windows must then be whole minutes. */
export function count_query({ bucket, devices, windows, every, calendar = CALENDAR,
        rollup = false }) {
    const field = rollup ? "count" : "value";
    const fn = fluxExpression(rollup ? "sum" : "count");
    const parts = window_parts(windows, every, calendar).map(p => String(flux`from(bucket: ${bucket})
  |> range(start: ${new Date(p.start)}, stop: ${new Date(p.stop)})
  |> filter(fn: (r) => ${device_filter(devices)})
  |> filter(fn: (r) => r._field == ${field})
  |> filter(fn: (r) => ${birth_filter()})${time_filter(windows)}
  |> aggregateWindow(${p.args}, fn: ${fn}, createEmpty: false, timeSrc: "_start")`));
    return String(flux`${union_of(parts)}
  |> group(columns: ["topLevelInstance", "_time"])
  |> sum()
  |> group()
  |> keep(columns: ["topLevelInstance", "_time", "_value"])`);
}

/* InfluxDB stores no empty tags, so a top-level metric (empty path)
 * has no path column at all, and `r.path == ""` never matches it.
 * The UNS bucket's path starts with the Sparkplug device ID; see
 * uns_path_test, which escapes the folder for a regex literal.
 *
 * Never test a tag against "" here. InfluxDB cannot run that test in
 * storage, and one such test anywhere in an `or` of metric clauses
 * keeps the whole filter out of storage: the query then reads every
 * series in the bucket, and no aggregate runs in storage either.
 * `not exists` is the form storage accepts. */
function path_clause(path, store) {
    if (store == UNS) return fluxExpression(uns_path_test(path));
    return path == ""
        ? fluxExpression(`(not exists r.path)`)
        : flux`r.path == ${path}`;
}

function metric_clause(m, types, store) {
    const names = join(types.map(t => flux`r._measurement == ${`${m.name}:${t}`}`), "or");
    return flux`(r.topLevelInstance == ${m.device} and ${path_clause(m.path, store)} and (${names}))`;
}

/** The folder of a UNS bucket path. That path is `<device ID>/<folder>`,
 * and a root metric's path is the device ID alone, so its folder is "".
 * shape_means strips the device segment from the result rows: doing it
 * in Flux needs a map() over every raw point, which made UNS means
 * several times slower. */
export function uns_folder(path) {
    return String(path ?? "").replace(/^[^/]+\/?/, "");
}

const KEEP = `["topLevelInstance", "path", "_measurement", "_time", "_value"]`;
const KEEP_UNIT = `["topLevelInstance", "path", "_measurement", "_time", "unit"]`;

/* Sum, count and newest unit per raw series. Each yield reads from its
 * own from(), with no group() before the aggregate, so InfluxDB works
 * out each window in storage. A shared stream or a group() first makes
 * it read every raw point instead: 24 h of a 25 Hz metric went from
 * under a second to 30 s. So does a filter part that storage cannot
 * run (see path_clause). One metric can be several raw series (its
 * other tags changed), so shape_means adds them up per bucket.
 *
 * Storage has no sum of booleans, and toFloat() before the aggregate
 * keeps the aggregate in Flux. The sum of a boolean read as 0 and 1 is
 * its number of true points, and storage can count those: it runs a
 * test of `_value` against a literal, and a count of any type. A bucket
 * with no true point has no sum row, which shape_means reads as 0.
 *
 * A rollup bucket (see rollup.js) holds each raw series' sum (the count
 * of true points for a boolean) and count per minute, under the raw
 * series' measurement and tags. Its branches add those up instead, and
 * give the same rows. */
function mean_branch({ bucket, metrics, types, windows, every, bool, suffix, store, calendar,
        rollup = false }) {
    const clauses = paren(join(metrics.map(m => metric_clause(m, types(m), store)), "or"));
    const y = n => flux`${n + suffix}`;
    const source = (start, stop, field) => String(flux`from(bucket: ${bucket})
  |> range(start: ${new Date(start)}, stop: ${new Date(stop)})
  |> filter(fn: (r) => r._field == ${field})
  |> filter(fn: (r) => ${clauses})${time_filter(windows)}`);
    const sum_field = rollup ? "sum" : "value";
    const count_field = rollup ? "count" : "value";
    const sum_fn = fluxExpression(rollup ? "sum" : bool ? "count" : "sum");
    const count_fn = fluxExpression(rollup ? "sum" : "count");
    const bool_filter = bool && !rollup ? `\n  |> filter(fn: (r) => r._value == true)` : "";

    const parts = window_parts(windows, every, calendar);
    const sums = union_of(parts.map(p => source(p.start, p.stop, sum_field) + bool_filter + String(flux`
  |> aggregateWindow(${p.args}, fn: ${sum_fn}, createEmpty: false, timeSrc: "_start")`)));
    const counts = union_of(parts.map(p => source(p.start, p.stop, count_field) + String(flux`
  |> aggregateWindow(${p.args}, fn: ${count_fn}, createEmpty: false, timeSrc: "_start")`)));
    const all = fluxExpression(source(windows[0][0], windows[windows.length - 1][1], count_field));

    return String(flux`${sums}
  |> keep(columns: ${fluxExpression(KEEP)}) |> yield(name: ${y("sum")})
${counts}
  |> keep(columns: ${fluxExpression(KEEP)}) |> yield(name: ${y("n")})
${all}
  |> last()
  |> keep(columns: ${fluxExpression(KEEP_UNIT)}) |> yield(name: ${y("unit")})
`);
}

/** Sum and point count per raw series per bucket, plus the newest unit.
 * shape_means turns them into means.
 * Booleans run in their own branch, only when asked for: their sum is
 * a count of true points (see mean_branch).
 * String metrics have no mean and are not queried.
 * @param store The store the bucket holds; `uns` reads the UNS form of
 *   `path` (see uns_folder).
 * @param calendar The Calendar for 1d and 1w; the site's by default.
 * @param rollup Read a rollup bucket: see mean_branch. The windows must
 *   then be whole minutes.
 * @returns The Flux script, or null if nothing needs querying. */
export function mean_query({ bucket, metrics, windows, every, store = null,
        calendar = CALENDAR, rollup = false }) {
    const numeric = metrics.filter(m => m.type == null || NUMERIC_TYPES.includes(m.type));
    const bools = metrics.filter(m => m.type == "b");
    if (!numeric.length && !bools.length) return null;

    let script = "";
    if (numeric.length)
        script += mean_branch({
            bucket, metrics: numeric, windows, every,
            types: m => m.type ? [m.type] : NUMERIC_TYPES,
            bool: false, suffix: "", store, calendar, rollup,
        });
    if (bools.length)
        script += mean_branch({
            bucket, metrics: bools, windows, every,
            types: () => ["b"],
            bool: true, suffix: "_b", store, calendar, rollup,
        });
    return script;
}

/** The newest raw point of each metric before the window, within the
 * prior lookback, so a chart can start at the window's left edge with
 * the value that held there. last() runs in storage, so this reads one
 * point per raw series however busy the metric is. Untyped metrics
 * read their numeric types, as in mean_query; strings and booleans
 * need their type.
 * @returns The Flux script, or null if nothing needs querying. */
export function prior_query({ bucket, metrics, start, stop, store = null }) {
    if (!metrics.length) return null;
    const clauses = paren(join(metrics.map(m =>
        metric_clause(m, m.type ? [m.type] : NUMERIC_TYPES, store)), "or"));
    return String(flux`from(bucket: ${bucket})
  |> range(start: ${new Date(start)}, stop: ${new Date(stop)})
  |> filter(fn: (r) => r._field == "value")
  |> filter(fn: (r) => ${clauses})
  |> last()
  |> keep(columns: ${fluxExpression(KEEP)})`);
}

/** The newest data time per device within the lookback. _value is
 * dropped before the merge so mixed types do not collide.
 * @param windows Optional [[a, b]]: only data inside them counts (a
 *   dataset's windows). Without them, the range runs to now. */
export function last_query({ bucket, devices, start, windows = null }) {
    const range = windows
        ? flux`range(start: ${new Date(windows[0][0])}, stop: ${new Date(windows[windows.length - 1][1])})${time_filter(windows)}`
        : flux`range(start: ${new Date(start)})`;
    return String(flux`from(bucket: ${bucket})
  |> ${range}
  |> filter(fn: (r) => ${device_filter(devices)})
  |> filter(fn: (r) => r._field == "value")
  |> filter(fn: (r) => ${birth_filter()})
  |> last()
  |> keep(columns: ["topLevelInstance", "_time"])
  |> group(columns: ["topLevelInstance"])
  |> max(column: "_time")
  |> group()`);
}


/*
 * ---------------------------------------------------------------
 * Result shaping
 * ---------------------------------------------------------------
 */

const suffix_of = measurement => /:([iudbs])$/.exec(measurement)?.[1] ?? null;
const base_of = measurement => measurement.replace(/:[iudbs]$/, "");

/** Turns count rows into sparse [[bucket_start_ms, count], ...] per
 * device. Window starts that Flux clipped to the range start are moved
 * back to the bucket start. */
export function shape_counts(rows, every, cal = CALENDAR) {
    const out = new Map();
    for (const r of rows) {
        const t = bucket_start(Date.parse(r._time), every, cal);
        const per = out.get(r.topLevelInstance) ?? new Map();
        per.set(t, (per.get(t) ?? 0) + Number(r._value));
        out.set(r.topLevelInstance, per);
    }
    return new Map([...out].map(([d, per]) =>
        [d, [...per].sort((a, b) => a[0] - b[0])]));
}

/** Turns sum, n and unit rows into one series per requested metric.
 * Rows of one device, path and name with different numeric suffixes
 * merge into one series, weighted by n. Rows of one raw path and type
 * (series that differ only in other tags) add up.
 * In the uns bucket the rows carry the whole path; series of one
 * folder under different device IDs (a renamed device) merge too.
 * @param rows Rows with a `result` column naming the yield.
 * @param metrics The parsed `mean` entries, in request order.
 * @param store The store the rows came from.
 */
export function shape_means(rows, metrics, every, store = null, cal = CALENDAR) {
    return finish_means(collect_means(rows, metrics, every, store, cal), metrics);
}

/** The first half of shape_means: per requested metric, its points
 * and its newest unit row `{ t, unit, type }` (or null), still
 * carrying the unit row's time. The closed-chunk cache splits and
 * joins these by time: see chunks.js. String metrics have no entry.
 * @returns An array in request order of `{ points, unit }` or null
 *   where the rows hold nothing for the metric. */
export function collect_means(rows, metrics, every, store = null, cal = CALENDAR) {
    const series = new Map();
    const folder = store == UNS ? uns_folder : p => p ?? "";
    const key = (device, path, name) => JSON.stringify([device, path ?? "", name]);
    const get = k => {
        if (!series.has(k)) series.set(k, { buckets: new Map(), unit: null });
        return series.get(k);
    };

    for (const r of rows) {
        const kind = String(r.result).replace(/_b$/, "");
        const s = get(key(r.topLevelInstance, folder(r.path), base_of(r._measurement)));
        const type = suffix_of(r._measurement);
        const t = Date.parse(r._time);

        if (kind == "unit") {
            if (!s.unit || t > s.unit.t) s.unit = { t, unit: r.unit ?? null, type };
            continue;
        }
        const b = bucket_start(t, every, cal);
        /* A cell is one path and type's sum and n in one bucket. The
         * raw path keeps two device IDs' series apart until merge_cells. */
        const by_cell = s.buckets.get(b) ?? new Map();
        const ck = JSON.stringify([type, r.path ?? ""]);
        const cell = by_cell.get(ck) ?? { type, sum: 0, n: 0 };
        cell[kind] += Number(r._value);
        by_cell.set(ck, cell);
        s.buckets.set(b, by_cell);
    }

    return metrics.map(m => {
        if (m.type == "s") return null;
        const s = series.get(key(m.device, m.path, m.name));
        if (!s) return null;
        const points = [...s.buckets]
            .sort((a, b) => a[0] - b[0])
            .map(([t, by_cell]) => merge_cells(t, [...by_cell.values()]
                .filter(c => m.type ? c.type == m.type : NUMERIC_TYPES.includes(c.type))))
            .filter(p => p);
        return { points, unit: s.unit };
    });
}

/** The second half of shape_means: the answer's series from what
 * collect_means gave.
 * @param parts collect_means' array, in request order. */
export function finish_means(parts, metrics) {
    return metrics.map((m, i) => {
        const out = { device: m.device, metric: m.metric, type: m.type, unit: null, points: [] };
        const part = parts[i];
        if (!part) return out;
        if (part.unit) {
            out.unit = part.unit.unit || null;
            out.type = m.type ?? part.unit.type;
        }
        out.points = part.points;
        return out;
    });
}

function merge_cells(t, cells) {
    let n = 0, sum = 0;
    for (const c of cells) {
        n += c.n;
        sum += c.sum;
    }
    return n ? [t, sum / n, n] : null;
}

/** Merges the results of one request run against several stores.
 * A device a dataset reaches through both stores gets both stores'
 * data: counts add up, means merge weighted by point count, and `last`
 * is the newer time. This is the same as reading a device twice
 * through one store's sources would give for a download.
 * @param results The SeriesReader#run results, one per store.
 * @returns One result in the same shape. */
export function merge_runs(results) {
    if (results.length == 1) return results[0];

    const sum_counts = maps => {
        const out = new Map();
        for (const m of maps) for (const [d, pts] of m ?? []) {
            const per = out.get(d) ?? new Map();
            for (const [t, n] of pts) per.set(t, (per.get(t) ?? 0) + n);
            out.set(d, per);
        }
        return new Map([...out].map(([d, per]) =>
            [d, [...per].sort((a, b) => a[0] - b[0])]));
    };

    const merge_series = list => {
        const first = list[0];
        const out = { ...first, points: [] };
        /* The newer prior of the stores. */
        if ("prior" in first)
            out.prior = list.map(s => s.prior).filter(Boolean)
                .reduce((a, b) => !a || b[0] > a[0] ? b : a, null);
        const by_t = new Map();
        for (const s of list) {
            out.unit ??= s.unit;
            out.type ??= s.type;
            for (const [t, mean, n] of s.points) {
                const cell = by_t.get(t) ?? { sum: 0, n: 0 };
                cell.sum += mean * n;
                cell.n += n;
                by_t.set(t, cell);
            }
        }
        out.points = [...by_t]
            .sort((a, b) => a[0] - b[0])
            .map(([t, c]) => [t, c.sum / c.n, c.n]);
        return out;
    };

    const last = results.some(r => r.last)
        ? new Map(results.flatMap(r => [...r.last ?? []])
            .sort((a, b) => a[1].localeCompare(b[1])))
        : null;

    const sources = new Set(results.map(r => r.source));
    const pending = results.flatMap(r => r.pending)
        .sort((a, b) => a[0] - b[0])
        .reduce((out, [a, b]) => {
            const prev = out[out.length - 1];
            if (prev && a <= prev[1]) prev[1] = Math.max(prev[1], b);
            else out.push([a, b]);
            return out;
        }, []);

    return {
        counts: results.some(r => r.counts) ? sum_counts(results.map(r => r.counts)) : null,
        source: sources.size == 1 ? [...sources][0] : "mixed",
        pending,
        metrics: results[0].metrics.map((_, i) =>
            merge_series(results.map(r => r.metrics[i]))),
        last,
    };
}

/** Turns prior rows into one `[ms, value]` per requested metric, in
 * request order, or null where the metric has no point in the
 * lookback. The newest of a metric's raw series wins. Booleans read as
 * 0 and 1, as in the means.
 * @param metrics The parsed `mean` entries, in request order. */
export function shape_prior(rows, metrics, store = null) {
    const folder = store == UNS ? uns_folder : p => p ?? "";
    const key = (device, path, name) => JSON.stringify([device, path ?? "", name]);
    const newest = new Map();
    for (const r of rows) {
        const k = key(r.topLevelInstance, folder(r.path), base_of(r._measurement));
        const t = Date.parse(r._time);
        if (t <= (newest.get(k)?.t ?? -Infinity)) continue;
        newest.set(k, { t, type: suffix_of(r._measurement), value: r._value });
    }
    return metrics.map(m => {
        const n = newest.get(key(m.device, m.path, m.name));
        if (!n) return null;
        const value = n.type == "b" ? (n.value === true || n.value === "true" ? 1 : 0)
            : n.type == "s" ? String(n.value)
            : Number(n.value);
        return [n.t, value];
    });
}

/** Turns last rows into a map of device UUID to ISO time. A device
 * read by several queries (one per window) keeps its newest time. */
export function shape_last(rows) {
    const newest = new Map();
    for (const r of rows) {
        const t = Date.parse(r._time);
        if (!(t <= newest.get(r.topLevelInstance)))
            newest.set(r.topLevelInstance, t);
    }
    return new Map([...newest].map(([d, t]) => [d, new Date(t).toISOString()]));
}

/** The Cache-Control value: closed history may be cached briefly. */
export function cache_control(req, as_of) {
    const step = STEP_MS.get(req.every);
    return req.to < as_of - 2 * step
        ? "private, max-age=300"
        : "no-store";
}

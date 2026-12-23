/*
 * ACS Data Access Service
 * Rollups: the pure parts of the minute rollups.
 *
 * The rollups are an InfluxDB bucket per raw bucket that holds, for each
 * raw series and each minute with data, the number of points (field
 * `count`) and, for numbers and booleans, their sum (field `sum`; the
 * number of true points for a boolean). Each rollup point keeps the
 * measurement and every tag of its raw series, so a read filters the
 * rollups exactly as it filters raw data. Sums and counts add up, so a
 * mean or a count over any window of whole minutes is the same from the
 * rollups as from raw data, apart from float rounding.
 *
 * This module builds the Flux for the InfluxDB task, the backfill
 * chunks and the marker, and plans which part of a read comes from the
 * rollups and which from raw data. It does no I/O.
 */

import { flux, fluxExpression } from "@influxdata/influxdb-client";

import { raw_points, floor_day, prev_day } from "./coverage.js";
import { next_bucket } from "./series.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Change this when the rollup rule changes. The backfill marker
 * records it, and a mismatch starts a rebuild. */
export const ROLLUP_RULE_VERSION = 1;

export const ROLLUP_DEFAULTS = {
    bucket: "acs_rollup",
    task: "acs-rollup",
    /* The task runs every this many minutes, this long after the
     * minute, so data that arrives a little after its minute ends is
     * in the first pass. */
    every_minutes: 5,
    offset_seconds: 60,
    /* Each run rolls up the last recount_minutes again, and the run at
     * the top of each hour the last recount_hours. */
    recount_minutes: 15,
    recount_hours: 6,
    /* Shard group duration for a bucket that keeps data for ever. */
    shard_group_seconds: 30 * 24 * 3600,
    pause_ms: 1000,
    repair_days: 7,
    /* The daily repair also looks for late data in older days: every
     * night in the days up to this old, and once every this many days
     * in each day older than that. */
    check_days: 30,
    /* The daily repair runs at this local hour, an hour after the
     * coverage summary's. */
    repair_hour: 4,
    min_time: Date.parse("2000-01-01T00:00:00Z"),
    empty_days: 365,
    timeout_ms: 10 * 60 * 1000,
    /* How often Data Access reads the task's runs to move the end of
     * what reads may take from the rollups. */
    refresh_ms: MINUTE,
    /* A hole in the task's runs that starts this long ago is rolled up
     * by Data Access itself: the task's hourly recount does not reach
     * it. */
    gap_ms: 2 * HOUR,
};

export const ROLLUP_MEASUREMENT = { state: "rollup_state" };
export const ROLLUP_FIELD = { sum: "sum", count: "count" };

/** Steps whose means and counts the rollups can answer: whole minutes.
 * Shorter steps read raw data. */
export const ROLLUP_STEPS = new Set(["1m", "5m", "15m", "30m", "1h", "6h", "1d", "1w"]);

export const floor_minute = t => Math.floor(t / MINUTE) * MINUTE;
export const ceil_minute = t => Math.ceil(t / MINUTE) * MINUTE;


/*
 * ---------------------------------------------------------------
 * Bucket settings
 * ---------------------------------------------------------------
 */

/** The shard group duration for a rollup bucket with this retention
 * (seconds, 0 for ever). Rollups are about 30 times smaller than 1 Hz
 * raw data, so a bucket that keeps data for ever gets 30-day shards.
 * A bucket with a retention gets InfluxDB's own default for it, which
 * is never longer than the retention. */
export function rollup_shard_seconds(every_seconds) {
    const s = Number(every_seconds) || 0;
    if (s <= 0) return ROLLUP_DEFAULTS.shard_group_seconds;
    if (s < 2 * 86400) return 3600;
    if (s <= 180 * 86400) return 86400;
    return 7 * 86400;
}


/*
 * ---------------------------------------------------------------
 * Flux for writing the rollups
 *
 * Each aggregate reads from its own from(), straight after the
 * filters, so InfluxDB works out every minute in its storage engine
 * and Flux sees one row per series per minute. The aggregates keep the
 * raw series' group key (measurement, field and every tag), set()
 * renames the field, and to() writes every string column as a tag, so
 * each rollup series has the tags of its raw series.
 *
 * Booleans: storage has no sum of booleans, so the sum is a count of
 * the true points, as in the raw means (series.js mean_branch).
 * Strings have a count and no sum: counts include them.
 * ---------------------------------------------------------------
 */

/** The rollup rows for raw points in [start, stop), before to(). The
 * bounds are Flux expressions or Dates. Minutes are UTC minutes, the
 * same in every time zone. */
export function rollup_stream({ raw_bucket, start, stop }) {
    const raw = () => raw_points({ raw_bucket, start, stop });
    const window = fn => flux`aggregateWindow(every: 1m, fn: ${fluxExpression(fn)}, createEmpty: false, timeSrc: "_start")`;
    return flux`union(tables: [
    ${raw()}
      |> ${window("count")}
      |> set(key: "_field", value: ${ROLLUP_FIELD.count}),
    ${raw()}
      |> filter(fn: (r) => r._measurement =~ /:[diu]$/)
      |> ${window("sum")}
      |> set(key: "_field", value: ${ROLLUP_FIELD.sum}),
    ${raw()}
      |> filter(fn: (r) => r._measurement =~ /:b$/)
      |> filter(fn: (r) => r._value == true)
      |> ${window("count")}
      |> set(key: "_field", value: ${ROLLUP_FIELD.sum}),
  ])
  |> drop(columns: ["_start", "_stop"])`;
}

const to_bucket = (bucket, org) => flux`to(bucket: ${bucket}, org: ${org})`;

/* Ends a written stream with one small row: the number of series
 * minutes written. to() passes every written row on, and without this
 * they would all stream back to Data Access. */
const written = flux`
  |> filter(fn: (r) => r._field == ${ROLLUP_FIELD.count})
  |> keep(columns: ["_value"])
  |> group()
  |> count()
  |> yield(name: "minutes")`;

function check_recount(name, value, max) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > max)
        throw new RangeError(`${name} must be an integer from 1 to ${max}`);
    return n;
}

/** The Flux of the rollup task. Every few minutes it rolls up the last
 * `recount_minutes` closed minutes again, so data that arrives a few
 * minutes late is counted. The run at the top of each hour (UTC) rolls
 * up the last `recount_hours`, which catches data up to that late.
 * Older late data waits for the daily repair. Rolling a minute up
 * again overwrites its points. */
export function task_script(opts) {
    const {
        raw_bucket, bucket, org,
        task = ROLLUP_DEFAULTS.task,
        recount_minutes = ROLLUP_DEFAULTS.recount_minutes,
        recount_hours = ROLLUP_DEFAULTS.recount_hours,
    } = opts;
    const minutes = check_recount("recount_minutes", recount_minutes, 120);
    const hours = check_recount("recount_hours", recount_hours, 48);
    const every = fluxExpression(`${ROLLUP_DEFAULTS.every_minutes}m`);
    const offset = fluxExpression(`${ROLLUP_DEFAULTS.offset_seconds}s`);
    const v = fluxExpression;

    return String(flux`import "date"

option task = {name: ${task}, every: ${every}, offset: ${offset}}

stop = date.truncate(t: now(), unit: 1m)
start = if date.minute(t: stop) == 0
    then date.sub(d: ${v(`${hours}h`)}, from: stop)
    else date.sub(d: ${v(`${minutes}m`)}, from: stop)

${rollup_stream({ raw_bucket, start: v("start"), stop: v("stop") })}
  |> ${to_bucket(bucket, org)}
`);
}

/** The Flux for one backfill, repair or catch-up chunk [start, stop),
 * whole minutes. Repeating a chunk overwrites its own points. It
 * returns one row at most, `minutes`: see written_minutes(). */
export function chunk_script({ raw_bucket, bucket, org, start, stop }) {
    const a = new Date(start), b = new Date(stop);
    return String(flux`${rollup_stream({ raw_bucket, start: a, stop: b })}
  |> ${to_bucket(bucket, org)}${written}
`);
}

/** The number of series minutes a chunk wrote, from its rows. */
export function written_minutes(rows) {
    return rows
        .filter(r => r.result == "minutes")
        .reduce((n, r) => n + Number(r._value ?? 0), 0);
}

/** The Flux that looks for late data in [start, stop), whole hours: the
 * points in the raw bucket and the points the rollups count, per hour.
 * See late_hours(). */
export function check_script({ raw_bucket, bucket, start, stop }) {
    const a = new Date(start), b = new Date(stop);
    const hourly = (fn, name) => flux`
  |> aggregateWindow(every: 1h, fn: ${fluxExpression(fn)}, createEmpty: false, timeSrc: "_start")
  |> group(columns: ["_time"])
  |> sum()
  |> yield(name: ${name})`;
    return String(flux`${raw_points({ raw_bucket, start: a, stop: b })}${hourly("count", "raw")}

from(bucket: ${bucket})
  |> range(start: ${a}, stop: ${b})
  |> filter(fn: (r) => r._field == ${ROLLUP_FIELD.count})${hourly("sum", "rolled")}
`);
}

/** The hours the raw bucket holds more points in than the rollups
 * count, from the rows of check_script(): starts in ms, oldest first. */
export function late_hours(rows) {
    const of = name => new Map(rows
        .filter(r => r.result == name)
        .map(r => [Date.parse(r._time), Number(r._value)]));
    const rolled = of("rolled");
    return [...of("raw")]
        .filter(([t, n]) => n > (rolled.get(t) ?? 0))
        .map(([t]) => t)
        .sort((x, y) => x - y);
}

/** The full local days one night looks for late data in, newest first:
 * those older than the repair's, down to `from`. */
export function check_chunks(now, { repair_days, check_days, from }) {
    const out = [];
    let stop = floor_day(now);
    for (let age = 1; stop > from; age++) {
        const start = prev_day(stop);
        if (age > repair_days && (age <= check_days || age % check_days == 0))
            out.push({ start, stop });
        stop = start;
    }
    return out;
}

/** The interval a task run rolled up, from its scheduled time (ms).
 * Inside a task, now() is the scheduled time; the offset only delays
 * the run.
 * @returns [start, stop] in ms. */
export function run_interval(scheduled, opts = {}) {
    const minutes = opts.recount_minutes ?? ROLLUP_DEFAULTS.recount_minutes;
    const hours = opts.recount_hours ?? ROLLUP_DEFAULTS.recount_hours;
    const stop = floor_minute(scheduled);
    const top = new Date(stop).getUTCMinutes() == 0;
    return [stop - (top ? hours * HOUR : minutes * MINUTE), stop];
}


/*
 * ---------------------------------------------------------------
 * The marker
 *
 * One point per field in the rollup bucket, at the time it is written,
 * and the newest is the marker. Not at time 0, as the coverage marker
 * is: this bucket has the raw bucket's retention, and InfluxDB refuses
 * a point older than that.
 *   upper          The local midnight the backfill started below.
 *   backfilled_to  Everything in [backfilled_to, upper) is rolled up.
 *   complete       The backfill is done.
 *   oldest_data    The oldest day with raw data found, or -1.
 *   rolled_to      Everything in [backfilled_to, rolled_to) is rolled
 *                  up: by the backfill, by the task's runs, or by Data
 *                  Access where the task missed some.
 *   rule           ROLLUP_RULE_VERSION when the backfill started.
 *   rebuild        The rebuild request that started it ("" if none).
 * Rollup minutes do not depend on the calendar time zone, so the
 * marker has none: a new zone does not rebuild the rollups.
 * ---------------------------------------------------------------
 */

/** The marker query. One row per field. */
export function state_query({ bucket }) {
    return String(flux`from(bucket: ${bucket})
  |> range(start: 0)
  |> filter(fn: (r) => r._measurement == ${ROLLUP_MEASUREMENT.state})
  |> last()
  |> keep(columns: ["_field", "_value"])`);
}

/** Turns marker rows into a state object, or null if there is none. */
export function parse_state(rows) {
    if (!rows.length) return null;
    const f = Object.fromEntries(rows.map(r => [r._field, r._value]));
    const num = v => v == null || v === "" ? null : Number(v);
    const state = {
        upper: num(f.upper),
        backfilled_to: num(f.backfilled_to),
        complete: f.complete === true || f.complete === "true",
        rule: num(f.rule),
        rebuild: f.rebuild == null ? "" : String(f.rebuild),
        oldest_data: num(f.oldest_data),
        rolled_to: num(f.rolled_to),
    };
    if (state.oldest_data != null && state.oldest_data < 0) state.oldest_data = null;
    if (state.upper == null || state.backfilled_to == null || state.rolled_to == null)
        return null;
    return state;
}

/** Line protocol for the marker, written at `now` (ms). */
export function state_lines(state, now) {
    const esc = s => String(s).replace(/[\\"]/g, c => "\\" + c);
    const fields = [
        `upper=${Math.trunc(state.upper)}i`,
        `backfilled_to=${Math.trunc(state.backfilled_to)}i`,
        `complete=${state.complete ? "true" : "false"}`,
        `rule=${Math.trunc(state.rule)}i`,
        `rebuild="${esc(state.rebuild ?? "")}"`,
        `oldest_data=${Math.trunc(state.oldest_data ?? -1)}i`,
        `rolled_to=${Math.trunc(state.rolled_to)}i`,
    ];
    return `${ROLLUP_MEASUREMENT.state} ${fields.join(",")} ${Math.trunc(now)}`;
}

/** A fresh marker for a backfill that starts now. The first chunk is
 * the current local day up to the last closed minute, and the task
 * rolls up the minutes after that. */
export function fresh_state(now, rebuild = "") {
    const upper = next_bucket(floor_day(now), "1d");
    return {
        upper, backfilled_to: upper, complete: false, rule: ROLLUP_RULE_VERSION,
        rebuild, oldest_data: null, rolled_to: floor_minute(now),
    };
}

/** Whether a stored marker must be thrown away and the backfill run
 * again: no marker, a new rollup rule or a new rebuild request. */
export function needs_rebuild(state, rebuild = "") {
    if (!state) return true;
    if (state.rule != ROLLUP_RULE_VERSION) return true;
    return rebuild != "" && rebuild != state.rebuild;
}

/** Merges a marker about to be written with the one held, so two
 * writers (the backfill and the task watcher) never undo each other's
 * progress. A marker of another backfill (a rebuild) replaces it. */
export function merge_state(held, next) {
    if (!held || held.upper != next.upper || held.rule != next.rule
            || held.rebuild != next.rebuild)
        return { ...next };
    const min = (a, b) => a == null ? b : b == null ? a : Math.min(a, b);
    return {
        ...next,
        backfilled_to: Math.min(held.backfilled_to, next.backfilled_to),
        complete: held.complete || next.complete,
        oldest_data: min(held.oldest_data, next.oldest_data),
        rolled_to: Math.max(held.rolled_to, next.rolled_to),
    };
}

/** Moves `rolled_to` on over the intervals of the task's successful
 * runs that join it, and finds a hole the task will not fill itself.
 * @param rolled_to Everything before this (down to the backfill) is
 *   rolled up.
 * @param runs The task's runs, as InfluxDB lists them.
 * @param now The time now (ms).
 * @returns {rolled_to, gap: [a, b] | null}. A gap is a span the task's
 *   runs missed, too old for its hourly recount to reach. */
export function advance(rolled_to, runs, opts = {}, now = Date.now()) {
    const gap_ms = opts.gap_ms ?? ROLLUP_DEFAULTS.gap_ms;
    const spans = runs
        .filter(r => r.status == "success")
        .map(r => Date.parse(r.scheduledFor))
        .filter(t => !Number.isNaN(t))
        .map(t => run_interval(t, opts))
        .sort((x, y) => x[0] - y[0]);

    let t = rolled_to;
    for (const [a, b] of spans)
        if (a <= t && b > t) t = b;

    /* The newest stretch of joined runs. */
    let seg = null;
    for (const [a, b] of spans) {
        if (seg && a <= seg[1]) seg[1] = Math.max(seg[1], b);
        else seg = [a, b];
    }

    const old = t < floor_minute(now) - gap_ms;
    if (!old) return { rolled_to: t, gap: null };
    if (seg && seg[0] > t) return { rolled_to: t, gap: [t, seg[0]] };
    if (!seg || seg[1] <= t) return { rolled_to: t, gap: [t, floor_minute(now)] };
    return { rolled_to: t, gap: null };
}

/** Splits a span into pieces of at most `size` ms. */
export function pieces([a, b], size = HOUR) {
    const out = [];
    for (let s = a; s < b; s = Math.min(s + size, b))
        out.push([s, Math.min(s + size, b)]);
    return out;
}


/*
 * ---------------------------------------------------------------
 * Read planning
 * ---------------------------------------------------------------
 */

/** Whether a mean or count at this step can read the rollups. */
export function rollup_step(every) {
    return ROLLUP_STEPS.has(every);
}

/** Splits a device group's windows into the spans read from the rollups
 * (whole minutes the rollups hold) and from raw data (part-minutes at
 * window edges, the minutes after `rolled_to`, and the minutes below
 * the backfill).
 * @param state {covered_from, rolled_to} in ms. covered_from is
 *   -Infinity once the backfill has reached its floor.
 * @returns {rollup: [[a,b]], raw: [[a,b]]}, each sorted and disjoint. */
export function split_rollup(windows, state) {
    const rollup = [], raw = [];
    const push = (list, a, b) => {
        if (a >= b) return;
        const prev = list[list.length - 1];
        if (prev && a <= prev[1]) prev[1] = Math.max(prev[1], b);
        else list.push([a, b]);
    };
    for (const [a, b] of windows) {
        const lo = Math.max(ceil_minute(a), state.covered_from);
        const hi = Math.min(floor_minute(b), state.rolled_to);
        if (lo >= hi) {
            push(raw, a, b);
            continue;
        }
        push(raw, a, lo);
        push(rollup, lo, hi);
        push(raw, hi, b);
    }
    return { rollup, raw };
}

/** Splits device groups for the read path: each group becomes a rollup
 * group and a raw group, with `rollup: true` on the first. Without a
 * state, the groups read raw data as they are.
 * @param groups [{devices, windows, ...}], as group_by_windows. */
export function rollup_groups(groups, state) {
    if (!state) return groups;
    const out = [];
    for (const g of groups) {
        const { rollup, raw } = split_rollup(g.windows, state);
        if (rollup.length) out.push({ ...g, windows: rollup, rollup: true });
        if (raw.length) out.push({ ...g, windows: raw });
    }
    return out;
}

/*
 * ACS Data Access Service
 * Tests: local days and weeks read with UTC windows across clock changes.
 *
 * InfluxDB makes windows in its storage engine only in UTC, so 1d and
 * 1w queries split their range at each clock change and shift each
 * part's UTC windows to local midnight. These tests run the Flux the
 * builders write through a model of InfluxDB's aggregateWindow (UTC
 * windows from the epoch plus the offset, clipped to the range), shape
 * the rows as the route does, and check the answer against local
 * calendar days worked out straight from Intl, which is what windows
 * under a local `location` gave before.
 */

import { afterEach, describe, expect, test, vi } from "vitest";

import { Calendar, flux_duration } from "../../lib/calendar.js";
import {
    count_query, mean_query, shape_counts, shape_means, bucket_start, next_bucket,
} from "../../lib/series.js";

const D1 = "11111111-1111-1111-1111-111111111111";
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const STEP = { "1d": DAY, "1w": 7 * DAY };

const T = s => Date.parse(s);
const iso = t => new Date(t).toISOString();


/*
 * ---------------------------------------------------------------
 * The reference: local dates straight from Intl
 * ---------------------------------------------------------------
 */

const formats = new Map();
function local(t, zone) {
    if (!formats.has(zone))
        formats.set(zone, new Intl.DateTimeFormat("en-GB", {
            timeZone: zone, hourCycle: "h23", weekday: "short",
            year: "numeric", month: "2-digit", day: "2-digit",
            hour: "2-digit", minute: "2-digit", second: "2-digit",
        }));
    const p = Object.fromEntries(formats.get(zone).formatToParts(new Date(t))
        .map(x => [x.type, x.value]));
    return {
        date: `${p.year}-${p.month}-${p.day}`,
        time: `${p.hour}:${p.minute}:${p.second}`,
        wd: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday),
    };
}

/* The local date of the day, or of the Monday of the week, holding t. */
function local_key(t, zone, every) {
    const l = local(t, zone);
    if (every == "1d") return l.date;
    const [y, m, d] = l.date.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d - l.wd)).toISOString().slice(0, 10);
}

/* Sum and count of the points per local day or week. */
function reference(points, zone, every) {
    const out = new Map();
    for (const [t, v] of points) {
        const k = local_key(t, zone, every);
        const cell = out.get(k) ?? { sum: 0, n: 0 };
        cell.sum += v;
        cell.n++;
        out.set(k, cell);
    }
    return out;
}

/* Points every 7 minutes, plus one on each side of every clock change
 * and of every local midnight, with small integer values so sums are
 * exact. */
function make_points(from, to, zone) {
    const ts = new Set();
    for (let t = from; t < to; t += 7 * MINUTE) ts.add(t);
    const cal = new Calendar({ zone });
    for (const c of cal.transitions(from, to))
        for (const dt of [-SECOND, 0, SECOND]) ts.add(c + dt);
    for (let d = cal.bucket_start(from, "1d"); d < to; d = cal.next_bucket(d, "1d"))
        for (const dt of [-SECOND, 0, SECOND]) ts.add(d + dt);
    return [...ts].filter(t => t >= from && t < to).sort((a, b) => a - b)
        .map((t, i) => [t, (i % 13) + 1]);
}


/*
 * ---------------------------------------------------------------
 * A model of InfluxDB running the Flux
 * ---------------------------------------------------------------
 */

const UNIT = { d: DAY, h: HOUR, m: MINUTE, s: SECOND };
const parse_duration = s =>
    [...s.matchAll(/(\d+)([dhms])/g)].reduce((n, [, v, u]) => n + Number(v) * UNIT[u], 0);

/* Each from() stream of a script: its yield, range, window and
 * aggregate. A count_query has no yield, so its streams are "_result". */
function streams_of(script) {
    const out = [];
    const parts = script.split(/(yield\(name: "\w+"\))/);
    for (let i = 0; i < parts.length; i += 2) {
        const name = /yield\(name: "(\w+)"\)/.exec(parts[i + 1] ?? "")?.[1] ?? "_result";
        for (const chunk of parts[i].split("from(bucket:").slice(1)) {
            const range = /range\(start: (\S+), stop: (\S+)\)/.exec(chunk);
            const win = /aggregateWindow\(every: (\w+)(?:, offset: (\w+))?, fn: (\w+)/.exec(chunk);
            out.push({
                name,
                start: T(range[1]),
                stop: T(range[2]),
                every: win?.[1] ?? null,
                offset: win?.[2] ? parse_duration(win[2]) : 0,
                fn: win?.[3] ?? "last",
                location: /location/.test(chunk),
            });
        }
    }
    return out;
}

/* aggregateWindow in UTC: windows start at the epoch plus the offset,
 * every step, and a window's _start is clipped to the range start. */
function run_stream(s, points) {
    const cells = new Map();
    for (const [t, v] of points) {
        if (t < s.start || t >= s.stop) continue;
        const step = STEP[s.every];
        const ws = Math.floor((t - s.offset) / step) * step + s.offset;
        const start = Math.max(ws, s.start);
        cells.set(start, (cells.get(start) ?? 0) + (s.fn == "count" ? 1 : v));
    }
    return [...cells].map(([t, v]) => ({ result: s.name, _time: iso(t), _value: v }));
}

function run(script, points, row = {}) {
    return streams_of(script)
        .filter(s => s.every)
        .flatMap(s => run_stream(s, points).map(r => ({ ...row, ...r })));
}


/*
 * ---------------------------------------------------------------
 * The check
 * ---------------------------------------------------------------
 */

const METRIC = { device: D1, metric: "Axes/X/Load", path: "Axes/X", name: "Load", type: "d" };

/* Runs a count and a mean over [from, to) in `zone` and checks both
 * against the local calendar, bucket by bucket. */
function check(zone, from, to, every) {
    const cal = new Calendar({ zone });
    const points = make_points(from, to, zone);
    const want = reference(points, zone, every);
    const windows = [[from, to]];

    const cq = count_query({ bucket: "default", devices: [D1], windows, every, calendar: cal });
    const counts = shape_counts(run(cq, points, { topLevelInstance: D1 }), every, cal).get(D1);

    const mq = mean_query({ bucket: "default", metrics: [METRIC], windows, every, calendar: cal });
    const [series] = shape_means(run(mq, points,
        { topLevelInstance: D1, path: "Axes/X", _measurement: "Load:d" }), [METRIC], every, null, cal);

    /* No stream asks InfluxDB for local windows. */
    for (const s of streams_of(cq).concat(streams_of(mq))) {
        expect(s.location).toBe(false);
        expect(s.offset).toBeGreaterThanOrEqual(0);
        if (s.every) expect(s.offset).toBeLessThan(STEP[s.every]);
    }

    const keys = [...want.keys()];
    expect(counts.map(([t]) => local_key(t, zone, every))).toEqual(keys);
    expect(series.points.map(([t]) => local_key(t, zone, every))).toEqual(keys);
    for (const [i, k] of keys.entries()) {
        const { sum, n } = want.get(k);
        expect(counts[i][1]).toBe(n);
        expect(series.points[i]).toEqual([counts[i][0], sum / n, n]);
        /* Each bucket is keyed by the first instant of its local day. */
        const t = counts[i][0];
        expect(local_key(t, zone, every)).toBe(k);
        expect(local_key(t - SECOND, zone, every)).not.toBe(k);
    }
    return { cal, cq, mq, counts, want };
}


describe("Calendar", () => {
    test("finds the clock changes of each zone", () => {
        const year = [T("2026-01-01T00:00:00Z"), T("2027-01-01T00:00:00Z")];
        const changes = zone => new Calendar({ zone }).transitions(...year).map(iso);
        expect(changes("Europe/London")).toEqual(
            ["2026-03-29T01:00:00.000Z", "2026-10-25T01:00:00.000Z"]);
        expect(changes("Australia/Sydney")).toEqual(
            ["2026-04-04T16:00:00.000Z", "2026-10-03T16:00:00.000Z"]);
        expect(changes("America/Santiago")).toEqual(
            ["2026-04-05T03:00:00.000Z", "2026-09-06T04:00:00.000Z"]);
        expect(changes("Asia/Tokyo")).toEqual([]);
        expect(changes("UTC")).toEqual([]);
    });

    test("splits a range at each clock change with that part's offset", () => {
        const cal = new Calendar({ zone: "Europe/London" });
        const segs = cal.segments(T("2026-01-10T00:00:00Z"), T("2026-12-10T00:00:00Z"), "1d");
        expect(segs.map(s => [iso(s.start), iso(s.stop), flux_duration(s.offset)])).toEqual([
            ["2026-01-10T00:00:00.000Z", "2026-03-29T01:00:00.000Z", "0s"],
            ["2026-03-29T01:00:00.000Z", "2026-10-25T01:00:00.000Z", "23h"],
            ["2026-10-25T01:00:00.000Z", "2026-12-10T00:00:00.000Z", "0s"],
        ]);
        const weeks = cal.segments(T("2026-01-10T00:00:00Z"), T("2026-12-10T00:00:00Z"), "1w");
        expect(weeks.map(s => flux_duration(s.offset))).toEqual(["4d", "3d23h", "4d"]);

        const tokyo = new Calendar({ zone: "Asia/Tokyo" });
        expect(tokyo.segments(T("2026-01-01T00:00:00Z"), T("2026-12-01T00:00:00Z"), "1d")
            .map(s => flux_duration(s.offset))).toEqual(["15h"]);
        expect(tokyo.segments(T("2026-01-01T00:00:00Z"), T("2026-12-01T00:00:00Z"), "1w")
            .map(s => flux_duration(s.offset))).toEqual(["3d15h"]);

        /* West of UTC the offset is still positive. */
        const santiago = new Calendar({ zone: "America/Santiago" });
        expect(santiago.segments(T("2026-06-01T00:00:00Z"), T("2026-07-01T00:00:00Z"), "1d")
            .map(s => flux_duration(s.offset))).toEqual(["4h"]);
    });

    test("a day whose midnight the clocks skip starts at the change", () => {
        /* Chile goes from 00:00 to 01:00 on 6 September 2026. */
        const cal = new Calendar({ zone: "America/Santiago" });
        expect(iso(cal.midnight(2026, 9, 6))).toBe("2026-09-06T04:00:00.000Z");
        expect(local(T("2026-09-06T04:00:00Z"), "America/Santiago").time).toBe("01:00:00");
        expect(iso(cal.midnight(2026, 9, 7))).toBe("2026-09-07T03:00:00.000Z");
        /* And back from 00:00 to 23:00 on 5 April: 4 April has 25 hours. */
        expect(next_bucket(cal.midnight(2026, 4, 4), "1d", cal) - cal.midnight(2026, 4, 4))
            .toBe(25 * HOUR);
    });

    test("flux_duration writes Flux duration literals", () => {
        expect(flux_duration(0)).toBe("0s");
        expect(flux_duration(23 * HOUR)).toBe("23h");
        expect(flux_duration(3 * DAY + 23 * HOUR)).toBe("3d23h");
        expect(flux_duration(4 * DAY + 30 * MINUTE + 5 * SECOND)).toBe("4d30m5s");
    });

    test("refuses a name that is not a time zone", () => {
        expect(() => new Calendar({ zone: "Mars/Olympus_Mons" })).toThrow(RangeError);
        expect(() => new Calendar({ zone: "" })).toThrow(RangeError);
    });

    test("knows which zones are whole hours from UTC", () => {
        expect(new Calendar({ zone: "Europe/London" }).whole_hours()).toBe(true);
        expect(new Calendar({ zone: "Australia/Sydney" }).whole_hours()).toBe(true);
        expect(new Calendar({ zone: "Asia/Kolkata" }).whole_hours()).toBe(false);
        expect(new Calendar({ zone: "Australia/Lord_Howe" }).whole_hours()).toBe(false);
    });
});


/* The bucket starts before this change, for Europe/London, written
 * out again here so the new code can be checked against them. */
const old_format = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", hourCycle: "h23",
    year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", second: "numeric", weekday: "short",
});
function old_parts(t) {
    const p = {};
    for (const { type, value } of old_format.formatToParts(new Date(t))) p[type] = value;
    return { y: +p.year, m: +p.month, d: +p.day, H: +p.hour, M: +p.minute, S: +p.second,
        wd: { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[p.weekday] };
}
function old_offset(t) {
    const p = old_parts(t);
    return Date.UTC(p.y, p.m - 1, p.d, p.H, p.M, p.S) - Math.floor(t / SECOND) * SECOND;
}
function old_midnight(y, m, d) {
    const guess = Date.UTC(y, m - 1, d);
    return guess - old_offset(guess - old_offset(guess));
}
function old_bucket_start(t, every) {
    const p = old_parts(t);
    return old_midnight(p.y, p.m, every == "1w" ? p.d - p.wd : p.d);
}


describe("Europe/London, the default zone", () => {
    test("bucket starts are the same as before, every hour of 2024 to 2027", () => {
        for (let t = T("2024-01-01T00:30:00Z"); t < T("2028-01-01T00:00:00Z"); t += HOUR)
            for (const every of ["1d", "1w"])
                expect(bucket_start(t, every)).toBe(old_bucket_start(t, every));
    });

    test("days across the March change, including the 23-hour day", () => {
        const { counts } = check("Europe/London",
            T("2026-03-26T10:20:00Z"), T("2026-04-02T05:00:00Z"), "1d");
        const short = counts.find(([t]) => iso(t) == "2026-03-29T00:00:00.000Z");
        expect(next_bucket(short[0], "1d") - short[0]).toBe(23 * HOUR);
    });

    test("days across the October change, including the 25-hour day", () => {
        const { counts, cq } = check("Europe/London",
            T("2026-10-22T00:00:00Z"), T("2026-10-29T00:00:00Z"), "1d");
        const long = counts.find(([t]) => iso(t) == "2026-10-24T23:00:00.000Z");
        expect(next_bucket(long[0], "1d") - long[0]).toBe(25 * HOUR);
        /* One stream per offset, cut at 01:00 UTC. */
        expect(streams_of(cq).map(s => [iso(s.start), s.offset / HOUR])).toEqual([
            ["2026-10-22T00:00:00.000Z", 23],
            ["2026-10-25T01:00:00.000Z", 0],
        ]);
    });

    test("weeks across both changes in one range", () => {
        const { cq } = check("Europe/London",
            T("2026-02-15T13:00:00Z"), T("2026-11-20T00:00:00Z"), "1w");
        expect(streams_of(cq)).toHaveLength(3);
    });

    test("days over a whole year", () => {
        check("Europe/London", T("2025-12-31T00:00:00Z"), T("2027-01-02T00:00:00Z"), "1d");
    });
});


describe("other zones", () => {
    test("Asia/Tokyo, no clock changes: one stream, windows from 15:00 UTC", () => {
        const { cq } = check("Asia/Tokyo", T("2026-03-01T00:00:00Z"), T("2026-04-15T00:00:00Z"), "1d");
        expect(streams_of(cq).map(s => s.offset)).toEqual([15 * HOUR]);
        check("Asia/Tokyo", T("2026-03-01T00:00:00Z"), T("2026-06-15T00:00:00Z"), "1w");
    });

    test("Australia/Sydney, southern hemisphere: both changes", () => {
        check("Australia/Sydney", T("2026-03-30T00:00:00Z"), T("2026-04-10T00:00:00Z"), "1d");
        check("Australia/Sydney", T("2026-09-28T07:00:00Z"), T("2026-10-08T00:00:00Z"), "1d");
        check("Australia/Sydney", T("2026-02-01T00:00:00Z"), T("2026-11-30T00:00:00Z"), "1w");
    });

    test("America/Santiago: clock changes at midnight", () => {
        check("America/Santiago", T("2026-04-01T00:00:00Z"), T("2026-04-09T00:00:00Z"), "1d");
        check("America/Santiago", T("2026-09-02T00:00:00Z"), T("2026-09-10T00:00:00Z"), "1d");
        check("America/Santiago", T("2026-03-01T00:00:00Z"), T("2026-10-01T00:00:00Z"), "1w");
    });

    test("UTC", () => {
        const { cq } = check("UTC", T("2026-03-01T00:00:00Z"), T("2026-04-01T00:00:00Z"), "1d");
        expect(cq).toContain("aggregateWindow(every: 1d, fn: count");
    });
});


describe("queries", () => {
    test("a calendar mean has one from() per part in each yield, and one for the unit", () => {
        const cal = new Calendar({ zone: "Europe/London" });
        const windows = [[T("2026-03-20T00:00:00Z"), T("2026-04-05T00:00:00Z")]];
        const q = mean_query({ bucket: "default", metrics: [METRIC, { ...METRIC, type: "b" }],
            windows, every: "1d", calendar: cal });
        const by_yield = name => streams_of(q).filter(s => s.name == name);
        for (const y of ["sum", "n", "sum_b", "n_b"])
            expect(by_yield(y)).toHaveLength(2);
        expect(by_yield("unit")).toHaveLength(1);
        expect(by_yield("unit")[0].start).toBe(windows[0][0]);
        expect(by_yield("unit_b")).toHaveLength(1);
        /* No group() and no shared stream, which would stop the storage
         * engine working out the windows. */
        expect(q).not.toContain("group(");
        expect(q).not.toMatch(/^\w+ =/m);
    });

    test("steps below a day are one stream with no offset", () => {
        const windows = [[T("2026-03-28T00:00:00Z"), T("2026-03-30T00:00:00Z")]];
        const q = count_query({ bucket: "default", devices: [D1], windows, every: "1h" });
        expect(q).not.toContain("union(");
        expect(q).toContain("aggregateWindow(every: 1h, fn: count");
    });

    test("several windows keep their _time filter in every part", () => {
        const windows = [[T("2026-03-20T00:00:00Z"), T("2026-03-22T00:00:00Z")],
            [T("2026-04-01T00:00:00Z"), T("2026-04-03T00:00:00Z")]];
        const q = count_query({ bucket: "default", devices: [D1], windows, every: "1d" });
        expect(q.match(/r\._time >= 2026-03-20T00:00:00\.000Z/g)).toHaveLength(2);
    });
});


describe("CALENDAR_TIME_ZONE", () => {
    const saved = process.env.CALENDAR_TIME_ZONE;
    afterEach(() => {
        if (saved == null) delete process.env.CALENDAR_TIME_ZONE;
        else process.env.CALENDAR_TIME_ZONE = saved;
        vi.resetModules();
    });

    test("defaults to Europe/London", async () => {
        delete process.env.CALENDAR_TIME_ZONE;
        vi.resetModules();
        const { TIME_ZONE } = await import("../../lib/series.js");
        expect(TIME_ZONE).toBe("Europe/London");
    });

    test("sets the zone of series buckets and the coverage summary", async () => {
        process.env.CALENDAR_TIME_ZONE = "Asia/Tokyo";
        vi.resetModules();
        const series = await import("../../lib/series.js");
        const coverage = await import("../../lib/coverage.js");
        expect(series.TIME_ZONE).toBe("Asia/Tokyo");
        expect(iso(series.bucket_start(T("2026-03-01T16:00:00Z"), "1d")))
            .toBe("2026-03-01T15:00:00.000Z");
        expect(coverage.task_script({ raw_bucket: "default", bucket: "acs_coverage", org: "o" }))
            .toContain(`timezone.location(name: "Asia/Tokyo")`);
        expect(coverage.fresh_state(T("2026-03-01T16:00:00Z")).zone).toBe("Asia/Tokyo");
    });

    test("refuses an unknown zone or one that is not whole hours", async () => {
        process.env.CALENDAR_TIME_ZONE = "Mars/Olympus_Mons";
        vi.resetModules();
        await expect(import("../../lib/series.js")).rejects.toThrow(RangeError);
        process.env.CALENDAR_TIME_ZONE = "Asia/Kolkata";
        vi.resetModules();
        await expect(import("../../lib/series.js")).rejects.toThrow(/whole number of hours/);
    });
});

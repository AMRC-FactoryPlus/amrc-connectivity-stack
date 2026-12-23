/*
 * ACS Data Access Service
 * The rollup read path gives the same answers as raw data.
 *
 * A model dataset goes into an in-memory model of InfluxDB (see
 * tests/support/flux-model.js). The rollup chunk Flux runs on it to
 * build the rollups, and SeriesReader then answers the same request
 * twice: from raw data only, and from rollups plus raw data. The
 * answers must match at every step from 1m to 1w.
 */

import { describe, expect, test, beforeAll } from "vitest";

import { SeriesReader } from "../../lib/series-reader.js";
import { chunk_script, pieces, ROLLUP_FIELD } from "../../lib/rollup.js";
import { FluxModel } from "../support/flux-model.js";

const D1 = "11111111-1111-1111-1111-111111111111";
const D2 = "22222222-2222-2222-2222-222222222222";
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T = s => Date.parse(s);
const debug = { bound: () => () => {} };

const RAW = "default";
const ROLLUP = "acs_rollup";

/* Every series of the model, written at `rate` points a second over
 * each of `spans`. Values are not round numbers, so float sums are
 * really tested. */
function fill(model, { device, measurement, tags = {}, spans, every_ms, value }) {
    let i = 0;
    for (const [a, b] of spans)
        for (let t = a; t < b; t += every_ms, i++)
            model.write(RAW, measurement, "value",
                { topLevelInstance: device, ...tags }, t, value(i, t));
}

/* Rolls up [a, b) as the backfill would: an hour per chunk. */
function roll(model, a, b) {
    for (const [s, e] of pieces([a, b], HOUR))
        model.run(chunk_script({ raw_bucket: RAW, bucket: ROLLUP, org: "o", start: s, stop: e }));
}

function reader(model, rstate) {
    return new SeriesReader({
        debug, buckets: { sparkplug: RAW }, query_api: model.query_api(),
        rollups: rstate ? { sparkplug: { bucket: ROLLUP, read_state: () => rstate } } : {},
    });
}

const metric = (device, path, name, type = null) =>
    ({ device, metric: path ? `${path}/${name}` : name, path, name, type });

/* Compares two answers: counts exactly, means to float rounding. */
function expect_same(a, b) {
    expect([...b.counts].sort()).toEqual([...a.counts].sort());
    expect(b.metrics.length).toBe(a.metrics.length);
    a.metrics.forEach((sa, i) => {
        const sb = b.metrics[i];
        expect({ ...sb, points: null }).toEqual({ ...sa, points: null });
        expect(sb.points.map(p => [p[0], p[2]])).toEqual(sa.points.map(p => [p[0], p[2]]));
        sa.points.forEach((p, j) => {
            const q = sb.points[j][1];
            expect(Math.abs(q - p[1])).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(p[1])));
        });
    });
}

describe("rollups plus raw data answer as raw data alone", () => {
    /* Three weeks around the London clock change of 25 October 2026. */
    const from = T("2026-10-12T00:00:10Z");
    const as_of = T("2026-11-02T12:00:30Z");
    /* The backfill has not reached below 20 October (London midnight),
     * and the task has rolled up to 11:40 on the last day. */
    const rstate = { covered_from: T("2026-10-19T23:00:00Z"), rolled_to: T("2026-11-02T11:40:00Z") };
    const late = T("2026-10-25T00:10:30.500Z");
    const model = new FluxModel();

    const mean = [
        metric(D1, "Line/A", "Temp"),
        metric(D1, "", "Fast"),
        metric(D1, "Line/A", "Gappy", "i"),
        metric(D1, "", "On", "b"),
        metric(D2, "Line/A", "Temp"),
    ];
    const windows = new Map([
        [D1, [[from, as_of]]],
        /* A window that starts and ends inside minutes. */
        [D2, [[T("2026-10-24T22:00:20Z"), T("2026-11-02T11:59:45.250Z")]]],
    ]);

    beforeAll(() => {
        /* 1 Hz through the clock change night. */
        fill(model, { device: D1, measurement: "Temp:d", tags: { path: "Line/A", unit: "C" },
            spans: [[T("2026-10-24T22:00:00Z"), T("2026-10-25T04:00:00Z")]],
            every_ms: SECOND, value: i => 20 + Math.sin(i / 300) * 3.3 + i * 1e-5 });
        /* 10 Hz for an hour across 01:00 UTC, when the clocks go back. */
        fill(model, { device: D1, measurement: "Fast:d",
            spans: [[T("2026-10-25T00:30:00Z"), T("2026-10-25T01:30:00Z")]],
            every_ms: 100, value: i => Math.cos(i / 77) * 0.1 });
        /* Integers with gaps, two hours a day for three weeks, as two
         * raw series (the unit tag changed on the 20th). */
        const days = n => Array.from({ length: n }, (_, d) => T("2026-10-12T06:00:00Z") + d * DAY);
        fill(model, { device: D1, measurement: "Gappy:i", tags: { path: "Line/A", unit: "rpm" },
            spans: days(8).map(t => [t, t + 2 * HOUR]),
            every_ms: 7 * SECOND, value: i => (i * 37) % 1000 });
        fill(model, { device: D1, measurement: "Gappy:i", tags: { path: "Line/A", unit: "RPM" },
            spans: days(22).slice(8).map(t => [t, t + 2 * HOUR]),
            every_ms: 7 * SECOND, value: i => (i * 41) % 1000 - 500 });
        /* A boolean, true about a third of the time. */
        fill(model, { device: D1, measurement: "On:b",
            spans: [[T("2026-10-25T00:00:00Z"), T("2026-10-25T02:00:00Z")],
                [T("2026-11-02T11:00:00Z"), T("2026-11-02T12:00:00Z")]],
            every_ms: SECOND, value: i => i % 3 == 0 });
        /* A string, counted but never averaged, and birth metadata,
         * which is neither. */
        fill(model, { device: D1, measurement: "Name:s",
            spans: [[T("2026-10-15T00:00:00Z"), T("2026-10-26T00:00:00Z")]],
            every_ms: 37 * MINUTE + 13 * SECOND, value: i => `n${i}` });
        fill(model, { device: D1, measurement: "Schema_UUID:s",
            spans: [[T("2026-10-15T00:00:00Z"), T("2026-10-16T00:00:00Z")]],
            every_ms: HOUR, value: () => "x" });
        /* A second device, live at the end, in the minutes after the
         * rollups' end too. */
        fill(model, { device: D2, measurement: "Temp:d", tags: { path: "Line/A", unit: "C" },
            spans: [[T("2026-10-24T23:00:00Z"), T("2026-10-25T03:00:00Z")],
                [T("2026-11-02T11:00:00Z"), T("2026-11-02T12:00:30Z")]],
            every_ms: SECOND, value: i => 18.25 + (i % 600) / 7 });

        roll(model, rstate.covered_from, rstate.rolled_to);
        /* A point that arrives after its minute was rolled up (edge
         * store and forward). */
        model.write(RAW, "Temp:d", "value", { topLevelInstance: D1, path: "Line/A", unit: "C" }, late, 99.5);
    });

    const request = every => ({
        from, to: as_of, every, count: true, mean, last: null, prior: false, datasets: [],
    });
    const answer = (rs, every) => reader(model, rs)
        .run(request(every), windows, as_of, new AbortController().signal, null);

    test("the rollups hold sum and count per raw series and minute", () => {
        /* The minute from 00:40 on the clock change night. */
        const rows = model.run(`from(bucket: "${ROLLUP}")
  |> range(start: 2026-10-25T00:40:00.000Z, stop: 2026-10-25T00:41:00.000Z)
  |> filter(fn: (r) => r.topLevelInstance == "${D1}")`);
        const of = (m, f) => rows.find(r => r._measurement == m && r._field == f);
        let sum = 0;
        for (let k = 0; k < 60; k++) {
            const i = (T("2026-10-25T00:40:00Z") - T("2026-10-24T22:00:00Z")) / SECOND + k;
            sum += 20 + Math.sin(i / 300) * 3.3 + i * 1e-5;
        }
        expect(of("Temp:d", ROLLUP_FIELD.count)._value).toBe(60);
        expect(of("Temp:d", ROLLUP_FIELD.sum)._value).toBeCloseTo(sum, 9);
        expect(of("Temp:d", ROLLUP_FIELD.count)).toMatchObject({ path: "Line/A", unit: "C" });
        expect(of("Fast:d", ROLLUP_FIELD.count)._value).toBe(600);
        /* Booleans: the sum is the number of true points. */
        expect(of("On:b", ROLLUP_FIELD.count)._value).toBe(60);
        expect(of("On:b", ROLLUP_FIELD.sum)._value).toBe(20);
        /* No birth metadata, and the rollups are far smaller than raw. */
        expect(model.size(ROLLUP)).toBeLessThan(model.size(RAW) / 10);
        const birth = model.run(`from(bucket: "${ROLLUP}")
  |> range(start: 2026-10-15T00:00:00.000Z, stop: 2026-10-16T00:00:00.000Z)
  |> filter(fn: (r) => r._measurement == "Schema_UUID:s")`);
        expect(birth).toEqual([]);
    });

    test("a late point makes the rollups lag until the minute is rolled up again", async () => {
        const raw = await answer(null, "1m");
        const mixed = await answer(rstate, "1m");
        const at = raw.metrics[0].points.find(p => p[0] == T("2026-10-25T00:10:00Z"));
        const stale = mixed.metrics[0].points.find(p => p[0] == T("2026-10-25T00:10:00Z"));
        expect(at[2]).toBe(61);
        expect(stale[2]).toBe(60);

        /* The repair rolls the hour up again. */
        roll(model, T("2026-10-25T00:00:00Z"), T("2026-10-25T01:00:00Z"));
        const fixed = (await answer(rstate, "1m")).metrics[0].points
            .find(p => p[0] == T("2026-10-25T00:10:00Z"));
        expect(fixed[2]).toBe(61);
        expect(fixed[1]).toBeCloseTo(at[1], 9);
    });

    for (const every of ["1m", "5m", "15m", "30m", "1h", "6h", "1d", "1w"])
        test(`at ${every}`, async () => {
            const raw = await answer(null, every);
            const mixed = await answer(rstate, every);
            expect(raw.metrics.some(s => s.points.length)).toBe(true);
            expect(raw.counts.get(D1).length).toBeGreaterThan(0);
            expect_same(raw, mixed);
        });

    test("steps under a minute read raw data only", async () => {
        model.reset_reads();
        await answer(rstate, "30s");
        expect(model.reads.get(ROLLUP) ?? 0).toBe(0);
    });

    test("1d buckets start at London midnight on both sides of the clock change", async () => {
        const mixed = await answer(rstate, "1d");
        const days = mixed.metrics[0].points.map(p => new Date(p[0]).toISOString());
        expect(days).toEqual(["2026-10-23T23:00:00.000Z", "2026-10-24T23:00:00.000Z"]);
    });
});

describe("points read for a one-day page", () => {
    /* The load test's page: one device, 60 metrics (5 at 10 Hz, 55 at
     * 1 Hz), 50 of them charted at 1m, with counts. The model holds two
     * hours, and the day's figures follow from the counts per hour. */
    test("rollups read about 1% of the raw points", async () => {
        const model = new FluxModel();
        const a = T("2026-10-08T08:00:00Z"), b = T("2026-10-08T10:00:00Z");
        for (let m = 0; m < 60; m++)
            fill(model, { device: D1, measurement: `M${m}:d`, spans: [[a, b]],
                every_ms: m < 5 ? 100 : SECOND, value: i => i * 0.5 });
        roll(model, a, b - 5 * MINUTE);
        const rstate = { covered_from: a, rolled_to: b - 5 * MINUTE };
        const req = {
            from: a, to: b, every: "1m", count: true, last: null, prior: false, datasets: [],
            mean: Array.from({ length: 50 }, (_, m) => metric(D1, "", `M${m}`)),
        };
        const windows = new Map([[D1, [[a, b]]]]);

        model.reset_reads();
        const raw = await reader(model, null).run(req, windows, b, new AbortController().signal, null);
        const raw_read = model.reads.get(RAW);

        model.reset_reads();
        const mixed = await reader(model, rstate).run(req, windows, b, new AbortController().signal, null);
        const tail_read = model.reads.get(RAW) ?? 0;
        const rollup_read = model.reads.get(ROLLUP) ?? 0;
        expect_same(raw, mixed);

        /* Raw: the count reads all 60 metrics once and the means read
         * the 50 charted twice (the unit's last() reads one point per
         * series). */
        const raw_hour = 60 * 3600 + 5 * 9 * 3600 + 2 * (50 * 3600 + 5 * 9 * 3600);
        expect(raw_read).toBe(2 * raw_hour + 50);
        /* Rollups: one row per series per minute for the count, two
         * for the means, and the 5-minute tail raw. */
        expect(rollup_read).toBe(115 * (60 + 2 * 50) + 50);
        const tail_hour = raw_hour / 12;
        expect(tail_read).toBe(tail_hour + 50);

        /* The same page over a 26 hour day. */
        const day_raw = 26 * raw_hour;
        const day_mixed = (26 * 60 - 5) * (60 + 2 * 50) + tail_hour;
        console.log(`one-day page: raw ${day_raw} points, rollups+raw ${day_mixed} `
            + `(${(100 * day_mixed / day_raw).toFixed(2)}%)`);
        expect(day_mixed / day_raw).toBeLessThan(0.02);
    /* A large in-memory model: slow CI runners need more than the
     * default 5 s to compute it. The limit only bounds a failure. */
    }, 60_000);
});

describe("with the coverage summary", () => {
    test("counts at 1h read coverage, and the raw parts read whole minutes from the rollups", () => {
        const r = new SeriesReader({
            debug, buckets: { sparkplug: RAW }, query_api: { queryRows: () => {} },
            coverages: { sparkplug: { bucket: "acs_coverage", read_state: () => null } },
            rollups: { sparkplug: { bucket: ROLLUP, read_state: () => null } },
        });
        const req = { from: T("2026-10-08T00:00:00Z"), to: T("2026-10-08T12:00:30Z"), every: "1h", count: true };
        const groups = [{ devices: [D1], windows: [[req.from, req.to]] }];
        const state = { covered_from: -Infinity, summary_to: T("2026-10-08T10:00:00Z") };
        const rstate = { covered_from: -Infinity, rolled_to: T("2026-10-08T11:55:00Z") };
        const { queries } = r.count_plan(req, groups, state, "sparkplug", 100, rstate);
        const from = q => /from\(bucket: "([^"]+)"\)/.exec(q)[1];
        expect(queries.map(from)).toEqual(["acs_coverage", ROLLUP, RAW]);
        expect(queries[1]).toContain("range(start: 2026-10-08T10:00:00.000Z, stop: 2026-10-08T11:55:00.000Z)");
        expect(queries[1]).toContain(`r._field == "count"`);
        expect(queries[1]).toContain("fn: sum");
        expect(queries[2]).toContain("range(start: 2026-10-08T11:55:00.000Z, stop: 2026-10-08T12:00:30.000Z)");
        /* Without rollups, the same raw parts are counted raw. */
        expect(r.count_plan(req, groups, state, "sparkplug", 100, null).queries.map(from))
            .toEqual(["acs_coverage", RAW]);
    });
});

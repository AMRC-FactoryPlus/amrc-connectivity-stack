/*
 * ACS Data Access Service
 * The minute rollups against a real InfluxDB 2.x.
 *
 * Not part of `npm test`. Run it against a throwaway local InfluxDB:
 *
 *   docker run -d -p 18099:8086 -e DOCKER_INFLUXDB_INIT_MODE=setup \
 *     -e DOCKER_INFLUXDB_INIT_USERNAME=admin \
 *     -e DOCKER_INFLUXDB_INIT_PASSWORD=<any> \
 *     -e DOCKER_INFLUXDB_INIT_ORG=default \
 *     -e DOCKER_INFLUXDB_INIT_BUCKET=default \
 *     -e DOCKER_INFLUXDB_INIT_ADMIN_TOKEN=<token> influxdb:2.3
 *   INFLUX_TEST_URL=http://localhost:18099 INFLUX_TEST_TOKEN=<token> \
 *     npx vitest run tests/influx
 *
 * It creates its own buckets and task, and deletes them after.
 */

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { InfluxAdmin } from "../../lib/coverage-service.js";
import { Rollup } from "../../lib/rollup-service.js";
import { check_script, chunk_script, late_hours } from "../../lib/rollup.js";
import { SeriesReader } from "../../lib/series-reader.js";
import { SeriesQuery, series_influx } from "../../lib/series-query.js";

const URL = process.env.INFLUX_TEST_URL;
const TOKEN = process.env.INFLUX_TEST_TOKEN;
const ORG = process.env.INFLUX_TEST_ORG ?? "default";

const D1 = "11111111-1111-1111-1111-111111111111";
const D2 = "22222222-2222-2222-2222-222222222222";
const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const T = s => Date.parse(s);
const debug = { bound: () => () => {} };
const RAW = "rollup_it_raw";
const env = {
    ROLLUP_BUCKET: "rollup_it_rollup", ROLLUP_TASK: "rollup-it", ROLLUP_PAUSE_MS: "0",
};

const metric = (device, path, name, type = null) =>
    ({ device, metric: path ? `${path}/${name}` : name, path, name, type });

describe.skipIf(!URL)("rollups on InfluxDB", () => {
    const admin = URL && new InfluxAdmin({ url: URL, token: TOKEN, timeout_ms: 120000 });
    let org_id, rollup;
    const lines = [];
    const point = (m, tags, t, v) => {
        const tag = Object.entries(tags).map(([k, x]) => `,${k}=${x}`).join("");
        const val = typeof v == "string" ? `"${v}"` : typeof v == "boolean" ? String(v)
            : Number.isInteger(v) && m.endsWith(":i") ? `${v}i` : String(v);
        lines.push(`${m}${tag} value=${val} ${t}`);
    };
    const fill = (m, tags, [a, b], step, fn) => {
        let i = 0;
        for (let t = a; t < b; t += step, i++) point(m, tags, t, fn(i));
    };

    const from = T("2026-10-12T00:00:10Z");
    const as_of = T("2026-11-02T12:00:30Z");
    const covered_from = T("2026-10-19T23:00:00Z");
    const rolled_to = T("2026-11-02T11:40:00Z");

    beforeAll(async () => {
        org_id = await admin.org_id(ORG);
        for (const name of [RAW, env.ROLLUP_BUCKET]) {
            const b = await admin.find_bucket(org_id, name);
            if (b) await admin.call("DELETE", `/api/v2/buckets/${b.id}`);
        }
        await admin.create_bucket(org_id, RAW, 7 * 86400, "test", 365 * 86400);

        const L = { topLevelInstance: D1, path: "Line/A", unit: "C" };
        fill("Temp:d", L, [T("2026-10-24T22:00:00Z"), T("2026-10-25T04:00:00Z")], SECOND,
            i => 20 + Math.sin(i / 300) * 3.3 + i * 1e-5);
        fill("Fast:d", { topLevelInstance: D1 }, [T("2026-10-25T00:30:00Z"), T("2026-10-25T01:30:00Z")],
            100, i => Math.cos(i / 77) * 0.1);
        for (let d = 0; d < 22; d++) {
            const a = T("2026-10-12T06:00:00Z") + d * DAY;
            fill("Gappy:i", { topLevelInstance: D1, path: "Line/A", unit: d < 8 ? "rpm" : "RPM" },
                [a, a + 2 * HOUR], 7 * SECOND, i => (i * 37) % 1000 - 300);
        }
        for (const span of [[T("2026-10-25T00:00:00Z"), T("2026-10-25T02:00:00Z")],
            [T("2026-11-02T11:00:00Z"), T("2026-11-02T12:00:00Z")]])
            fill("On:b", { topLevelInstance: D1 }, span, SECOND, i => i % 3 == 0);
        fill("Name:s", { topLevelInstance: D1 }, [T("2026-10-15T00:00:00Z"), T("2026-10-26T00:00:00Z")],
            37 * MINUTE, i => `n${i}`);
        fill("Schema_UUID:s", { topLevelInstance: D1 }, [T("2026-10-15T00:00:00Z"), T("2026-10-16T00:00:00Z")],
            HOUR, () => "x");
        for (const span of [[T("2026-10-24T23:00:00Z"), T("2026-10-25T03:00:00Z")],
            [T("2026-11-02T11:00:00Z"), T("2026-11-02T12:00:30Z")]])
            fill("Temp:d", { topLevelInstance: D2, path: "Line/A", unit: "C" }, span, SECOND,
                i => 18.25 + (i % 600) / 7);
        for (let i = 0; i < lines.length; i += 20000)
            await admin.write(org_id, RAW, lines.slice(i, i + 20000).join("\n"));

        rollup = new Rollup({ debug, admin, org: ORG, raw_bucket: RAW, env });
        await rollup.ensure();
    }, 300000);

    afterAll(async () => {
        if (!admin || !org_id) return;
        for (const t of await admin.find_tasks(org_id, env.ROLLUP_TASK)) await admin.delete_task(t.id);
        for (const name of [RAW, env.ROLLUP_BUCKET]) {
            const b = await admin.find_bucket(org_id, name);
            if (b) await admin.call("DELETE", `/api/v2/buckets/${b.id}`);
        }
    });

    test("provisioning is idempotent and copies the raw retention", async () => {
        const calls = [];
        const spy = new Proxy(admin, { get: (o, k) => {
            const v = o[k];
            if (typeof v != "function") return v;
            return (...a) => { calls.push(k); return v.apply(o, a); };
        } });
        const again = new Rollup({ debug, admin: spy, org: ORG, raw_bucket: RAW, env });
        await again.ensure();
        expect(calls.filter(c => /create|update|delete/.test(c))).toEqual([]);
        const b = await admin.find_bucket(org_id, env.ROLLUP_BUCKET);
        expect(b.retentionRules[0].everySeconds).toBe(365 * 86400);
        expect(b.retentionRules[0].shardGroupDurationSeconds).toBe(7 * 86400);
        const [task] = await admin.find_tasks(org_id, env.ROLLUP_TASK);
        expect(task.flux).toBe(rollup.task_flux());
    });

    test("the chunk Flux runs in storage and writes sum and count per series and minute", async () => {
        const prof = `import "profiler"\noption profiler.enabledProfilers = ["operator"]\n`;
        const rows = await admin.query(ORG, prof + chunk_script({ raw_bucket: RAW,
            bucket: env.ROLLUP_BUCKET, org: ORG,
            start: T("2026-10-25T00:00:00Z"), stop: T("2026-10-25T01:00:00Z") }));
        const ops = rows.filter(r => r.result == "_profiler").map(r => r.Type ?? r._value);
        const names = rows.filter(r => r.result == "_profiler").map(r => JSON.stringify(r));
        expect(names.filter(n => n.includes("ReadWindowAggregate"))).toHaveLength(3);
        expect(names.some(n => /filterTransformation|fixedWindow|aggregateTransformation|ReadRange/.test(n)))
            .toBe(false);
        expect(ops.length).toBeGreaterThan(0);
        const written = rows.find(r => r.result == "minutes");
        /* Series minutes with data: Temp 60, Fast 30 (from 00:30), On
         * 60, D2's Temp 60, and one string point. */
        expect(Number(written._value)).toBe(211);

        const got = await admin.query(ORG, `from(bucket: "${env.ROLLUP_BUCKET}")
  |> range(start: 2026-10-25T00:40:00Z, stop: 2026-10-25T00:41:00Z)
  |> filter(fn: (r) => r.topLevelInstance == "${D1}")`);
        const of = (m, f) => got.find(r => r._measurement == m && r._field == f);
        let sum = 0;
        for (let k = 0; k < 60; k++) {
            const i = 9600 + k;
            sum += 20 + Math.sin(i / 300) * 3.3 + i * 1e-5;
        }
        expect(Number(of("Temp:d", "count")._value)).toBe(60);
        expect(Number(of("Temp:d", "sum")._value)).toBeCloseTo(sum, 9);
        expect(of("Temp:d", "sum")).toMatchObject({ path: "Line/A", unit: "C" });
        expect(Number(of("Fast:d", "count")._value)).toBe(600);
        expect(Number(of("On:b", "count")._value)).toBe(60);
        expect(Number(of("On:b", "sum")._value)).toBe(20);
    }, 60000);

    test("the marker is kept in a bucket with a retention", async () => {
        const state = { ...rollup.fresh_marker(), rolled_to: 1 };
        await rollup.write_marker(state);
        await rollup.write_marker({ ...state, rolled_to: 2 });
        expect(await rollup.read_marker()).toEqual({ ...state, rolled_to: 2 });
        rollup.marker = null;
    });

    test("late data is found by the hour, and rolled up", async () => {
        const day = [T("2026-10-20T23:00:00Z"), T("2026-10-21T23:00:00Z")];
        const check = async () => late_hours(await admin.query(ORG, check_script({
            raw_bucket: RAW, bucket: env.ROLLUP_BUCKET, start: day[0], stop: day[1] })));
        await rollup.roll(day);
        expect(await check()).toEqual([]);
        const at = T("2026-10-21T15:00:00Z");
        await admin.write(org_id, RAW, `Late:d,topLevelInstance=${D2} value=1.5 ${at + 90 * SECOND}`);
        expect(await check()).toEqual([at]);
        await rollup.roll([at, at + HOUR]);
        expect(await check()).toEqual([]);
    }, 60000);

    test("rollups plus raw data answer as raw data alone at every step", async () => {
        await rollup.roll([covered_from, rolled_to]);
        const query_api = new SeriesQuery({
            influx_client: series_influx({ url: URL, token: TOKEN, timeout: 60000 }),
            influx_org: ORG,
        });
        const state = { covered_from, rolled_to };
        const reader = rs => new SeriesReader({ debug, buckets: { sparkplug: RAW }, query_api,
            rollups: rs ? { sparkplug: { bucket: env.ROLLUP_BUCKET, read_state: () => rs } } : {} });
        const mean = [metric(D1, "Line/A", "Temp"), metric(D1, "", "Fast"),
            metric(D1, "Line/A", "Gappy", "i"), metric(D1, "", "On", "b"), metric(D2, "Line/A", "Temp")];
        const windows = new Map([[D1, [[from, as_of]]],
            [D2, [[T("2026-10-24T22:00:20Z"), T("2026-11-02T11:59:45.250Z")]]]]);
        const timings = [];
        for (const every of ["1m", "5m", "15m", "30m", "1h", "6h", "1d", "1w"]) {
            const req = { from, to: as_of, every, count: true, mean, last: null, prior: false, datasets: [] };
            const t0 = Date.now();
            const a = await reader(null).run(req, windows, as_of, new AbortController().signal, null);
            const t1 = Date.now();
            const b = await reader(state).run(req, windows, as_of, new AbortController().signal, null);
            timings.push(`${every} raw ${t1 - t0} ms, rollups ${Date.now() - t1} ms`);
            expect([...b.counts].sort()).toEqual([...a.counts].sort());
            a.metrics.forEach((s, i) => {
                const r = b.metrics[i];
                expect(r.unit).toBe(s.unit);
                expect(r.points.map(p => [p[0], p[2]])).toEqual(s.points.map(p => [p[0], p[2]]));
                s.points.forEach((p, j) => expect(Math.abs(r.points[j][1] - p[1]))
                    .toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(p[1]))));
            });
            expect(a.metrics.some(s => s.points.length)).toBe(true);
        }
        console.log(timings.join("\n"));
    }, 300000);
});

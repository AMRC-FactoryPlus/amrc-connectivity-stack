/*
 * ACS Data Access Service
 * Unit tests for the coverage summary: provisioning, backfill, repair
 * and the read path of POST /v1/series.
 *
 * These run against fakes (the InfluxDB HTTP API and query API), so
 * they need no cluster.
 */

import * as rx from "rxjs";
import { describe, expect, test, vi } from "vitest";

import { UUIDs } from "@amrc-factoryplus/rx-client";
import { APIv1 } from "../../lib/api-v1.js";
import { DataAccess as Constants } from "../../lib/constants.js";
import { DataFlow } from "../../lib/dataflow.js";
import { SeriesReader } from "../../lib/series-reader.js";
import { parse_request, LIMITS } from "../../lib/series.js";
import { Coverage, InfluxAdmin, short_message, undici_limit_ms } from "../../lib/coverage-service.js";
import {
    RULE_VERSION, MEASUREMENT,
    task_script, chunk_script, hours_script, day_script, coverage_query, written_hours,
    plan_count, plan_source, split_coverage, intersect,
    fresh_state, needs_rebuild, next_chunk, repair_chunks, parse_state,
    probe_window, after_probe, retry_delay, previous_query,
    floor_day, ceil_day, prev_day, next_local_hour,
} from "../../lib/coverage.js";

const D1 = "11111111-1111-1111-1111-111111111111";
const D2 = "22222222-2222-2222-2222-222222222222";
const ROOT = "root@EXAMPLE.ORG";
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const T = s => Date.parse(s);
const iso = t => new Date(t).toISOString();
const debug = { bound: () => () => {} };


/*
 * ---------------------------------------------------------------
 * Fakes
 * ---------------------------------------------------------------
 */

/* A fake InfluxDB management API with an in-memory org, buckets, tasks
 * and backfill marker. */
function fake_admin({ bucket = false, task = null } = {}) {
    const calls = [];
    const fields = new Map();
    const admin = {
        calls,
        fields,
        buckets: bucket ? [{ id: "b1", name: "acs_coverage" }] : [],
        tasks: task ? [{ id: "t1", name: "acs-coverage", status: "active", createdAt: "1", ...task }] : [],
        runs: [],
        async org_id(name) { calls.push(["org_id", name]); return "o1"; },
        async find_bucket(org, name) {
            calls.push(["find_bucket", org, name]);
            return this.buckets.find(b => b.name == name) ?? null;
        },
        async create_bucket(org, name, shard) {
            calls.push(["create_bucket", org, name, shard]);
            const b = { id: "b1", name };
            this.buckets.push(b);
            return b;
        },
        async find_tasks(org, name) {
            calls.push(["find_tasks", org, name]);
            return this.tasks.filter(t => t.name == name)
                .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        },
        async create_task(org, flux) {
            calls.push(["create_task", org]);
            const t = { id: `t${this.tasks.length + 1}`, name: "acs-coverage",
                status: "active", flux, createdAt: String(this.tasks.length + 1) };
            this.tasks.push(t);
            return t;
        },
        async delete_task(id) {
            calls.push(["delete_task", id]);
            this.tasks = this.tasks.filter(t => t.id != id);
            return {};
        },
        async update_task(id, flux) {
            calls.push(["update_task", id]);
            const t = this.tasks.find(t => t.id == id);
            t.flux = flux;
            return t;
        },
        async task_runs() { return this.runs; },
        async write(org, bucket, lines) {
            calls.push(["write", bucket]);
            /* Parse the marker line back into fields. */
            const [, body] = lines.split(" ");
            for (const kv of body.match(/\w+=("(?:[^"\\]|\\.)*"|[^,]+)/g)) {
                const [k, v] = [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)];
                fields.set(k,
                    v.startsWith('"') ? v.slice(1, -1)
                    : v.endsWith("i") ? Number(v.slice(0, -1))
                    : v == "true");
            }
            return {};
        },
    };
    return admin;
}

/* A fake for InfluxAdmin.query. It answers the marker, previous-point
 * and newest-hour queries, and records the chunks it is asked to
 * summarise: "day" (a whole-day chunk), "hours" (an hour-by-hour
 * fallback) and "sum" (the day's sum after the fallback), and the
 * windows it is asked to probe for data ("probes").
 *
 * By default raw data runs without a break from `earliest` to now (none
 * at all if it is null).
 * @param has_data (start, stop) => whether a chunk has data.
 * @param previous (start, stop) => the newest data time in a probe
 *   window, or null.
 * @param fail_on (chunk, kind) => whether that chunk fails. */
function fake_query_api(admin, {
    earliest = null, newest = null, fail_on = () => false,
    has_data = (a, b) => earliest != null && b > earliest,
    previous = (a, b) => earliest != null && b > earliest ? b - 1 : null,
} = {}) {
    const chunks = [];
    const probes = [];
    const all = [];
    const queries = [];
    return {
        chunks,
        probes,
        all,
        queries,
        async query(org, query, { signal } = {}) {
            queries.push(query);
            await new Promise(r => setImmediate(r));
            if (signal?.aborted) throw signal.reason;
            const range = /range\(start: (\S+?), stop: (\S+?)\)/.exec(query);
            if (query.includes(MEASUREMENT.state))
                return [...admin.fields].map(([_field, _value]) => ({ _field, _value }));
            if (query.includes("max(column") && query.includes(`from(bucket: "default")`)) {
                const w = { start: T(range[1]), stop: T(range[2]) };
                probes.push(w);
                const t = previous(w.start, w.stop);
                return t == null ? [] : [{ _time: iso(t) }];
            }
            if (query.includes("max(column"))
                return newest == null ? [] : [{ _time: iso(newest) }];
            if (query.includes("to(bucket")) {
                const kind = !query.includes(`from(bucket: "default")`) ? "sum"
                    : query.includes(MEASUREMENT.daily) ? "day" : "hours";
                const chunk = { start: T(range[1]), stop: T(range[2]) };
                all.push({ ...chunk, kind });
                if (fail_on(chunk, kind)) throw new Error("chunk failed");
                if (kind == "day") chunks.push(chunk);
                /* The scripts end in a count of what they wrote. */
                if (kind != "sum" && has_data(chunk.start, chunk.stop))
                    return [{ result: "hours", _value: 5 }];
            }
            return [];
        },
    };
}

function make_coverage({ admin = fake_admin(), env = {}, now = T("2026-10-08T10:30:00Z"),
        log = () => {}, ...q } = {}) {
    const query_api = fake_query_api(admin, q);
    admin.query = query_api.query;
    const cov = new Coverage({
        debug: { bound: () => log }, admin, org: "default", raw_bucket: "default",
        env, now: () => now, sleep: async () => {},
    });
    return { cov, admin, query_api };
}


/*
 * ---------------------------------------------------------------
 * Provisioning
 * ---------------------------------------------------------------
 */

describe("provisioning", () => {
    test("creates a missing bucket and task", async () => {
        const { cov, admin } = make_coverage();
        const ids = await cov.ensure();
        expect(ids).toEqual({ org_id: "o1", bucket_id: "b1", task_id: "t1" });
        expect(admin.calls.map(c => c[0])).toContain("create_bucket");
        expect(admin.calls.map(c => c[0])).toContain("create_task");
        expect(admin.calls.find(c => c[0] == "create_bucket")[3]).toBe(30 * 24 * 3600);
        expect(admin.tasks[0].flux).toBe(cov.task_flux());
    });

    test("is idempotent: a second start changes nothing", async () => {
        const { cov, admin } = make_coverage();
        await cov.ensure();
        admin.calls.length = 0;
        await cov.ensure();
        const writes = admin.calls.filter(c => /create|update/.test(c[0]));
        expect(writes).toEqual([]);
    });

    test("updates a task whose Flux differs from this version", async () => {
        const admin = fake_admin({ bucket: true, task: { flux: "old" } });
        const { cov } = make_coverage({ admin });
        await cov.ensure();
        expect(admin.calls.map(c => c[0])).toEqual(
            ["org_id", "find_bucket", "find_tasks", "update_task"]);
        expect(admin.tasks[0].flux).toBe(cov.task_flux());
    });

    test("keeps the oldest of duplicate tasks and deletes the rest", async () => {
        const { cov: probe } = make_coverage();
        const admin = fake_admin({ bucket: true, task: { flux: probe.task_flux() } });
        admin.tasks.push({ id: "t9", name: "acs-coverage", status: "active",
            flux: probe.task_flux(), createdAt: "9" });
        const { cov } = make_coverage({ admin });
        const ids = await cov.ensure();
        expect(ids.task_id).toBe("t1");
        expect(admin.calls).toContainEqual(["delete_task", "t9"]);
        expect(admin.tasks.map(t => t.id)).toEqual(["t1"]);
    });

    test("leaves an inactive task inactive", async () => {
        const { cov: probe } = make_coverage();
        const admin = fake_admin({ bucket: true, task: { flux: probe.task_flux(), status: "inactive" } });
        const { cov } = make_coverage({ admin });
        await cov.ensure();
        expect(admin.calls.filter(c => /create|update/.test(c[0]))).toEqual([]);
        expect(cov.status().task.status).toBe("inactive");
    });

    test("settings come from the environment", () => {
        const { cov } = make_coverage({ env: {
            COVERAGE_BUCKET: "cov2", COVERAGE_TASK: "cov2-task",
            COVERAGE_RECOUNT_HOURS: "3", COVERAGE_ENABLED: "false",
        } });
        expect(cov.enabled).toBe(false);
        expect(cov.task_flux()).toContain(`to(bucket: "cov2", org: "default")`);
        expect(cov.task_flux()).toContain(`name: "cov2-task"`);
        expect(cov.task_flux()).toContain("date.sub(d: 3h, from: stop)");
    });

    test("run retries provisioning until it works", async () => {
        const admin = fake_admin();
        let fails = 2;
        const org_id = admin.org_id.bind(admin);
        admin.org_id = async n => { if (fails-- > 0) throw new Error("down"); return org_id(n); };
        const { cov } = make_coverage({ admin, env: { COVERAGE_BACKFILL: "false" } });
        cov.repair_days = 0;
        await cov.run();
        cov.stop();
        expect(cov.ids?.task_id).toBe("t1");
        expect(cov.last_error).toBe(null);
    });
});

describe("InfluxAdmin", () => {
    function fetcher(answers) {
        const seen = [];
        const fetch = async (url, init) => {
            seen.push({ url, ...init });
            const [status, body] = answers.shift();
            return {
                status, ok: status < 300,
                json: async () => body, text: async () => JSON.stringify(body),
            };
        };
        return { fetch, seen };
    }

    test("a missing bucket is null, not an error", async () => {
        const { fetch, seen } = fetcher([[404, { code: "not found" }]]);
        const admin = new InfluxAdmin({ url: "http://influx/", token: "secret", fetch });
        expect(await admin.find_bucket("o1", "acs_coverage")).toBe(null);
        expect(seen[0].url).toBe("http://influx/api/v2/buckets?orgID=o1&name=acs_coverage");
        expect(seen[0].headers.Authorization).toBe("Token secret");
    });

    test("creates a bucket that never expires with a 30 day shard group", async () => {
        const { fetch, seen } = fetcher([[201, { id: "b1" }]]);
        const admin = new InfluxAdmin({ url: "http://influx", token: "t", fetch });
        await admin.create_bucket("o1", "acs_coverage", 2592000, "d");
        expect(JSON.parse(seen[0].body)).toEqual({
            orgID: "o1", name: "acs_coverage", description: "d",
            retentionRules: [{ type: "expire", everySeconds: 0, shardGroupDurationSeconds: 2592000 }],
        });
    });

    test("errors carry the status but not the token", async () => {
        const { fetch } = fetcher([[401, { message: "unauthorized" }]]);
        const admin = new InfluxAdmin({ url: "http://influx", token: "secret", fetch });
        const err = await admin.create_task("o1", "x").catch(e => e);
        expect(err.statusCode).toBe(401);
        expect(err.message).not.toContain("secret");
    });
});


describe("InfluxAdmin.query", () => {
    const csv = [
        "#datatype,string,long,dateTime:RFC3339",
        "#group,false,false,false",
        "#default,_result,,",
        ",result,table,_time",
        ",,0,2026-10-01T10:00:00Z",
        "",
    ].join("\r\n");
    const body = text => (async function* () {
        const bytes = new TextEncoder().encode(text);
        /* Split the body so rows cross chunk boundaries. */
        for (let i = 0; i < bytes.length; i += 7) yield bytes.slice(i, i + 7);
    })();

    test("posts the Flux with the annotated CSV dialect and parses the rows", async () => {
        const seen = [];
        const fetch = async (url, init) => {
            seen.push({ url, ...init });
            return { ok: true, status: 200, body: body(csv) };
        };
        const admin = new InfluxAdmin({ url: "http://influx", token: "secret", fetch });
        const ctl = new AbortController();
        const rows = await admin.query("my org", "from(bucket: \"x\")", { signal: ctl.signal });
        expect(rows).toEqual([{ result: "_result", table: 0, _time: "2026-10-01T10:00:00Z" }]);
        expect(seen[0].url).toBe("http://influx/api/v2/query?org=my+org");
        expect(seen[0].signal).toBe(ctl.signal);
        expect(seen[0].headers.Authorization).toBe("Token secret");
        const sent = JSON.parse(seen[0].body);
        expect(sent.query).toBe("from(bucket: \"x\")");
        expect(sent.dialect.annotations).toEqual(["datatype", "group", "default"]);
    });

    test("an error status throws without the token", async () => {
        const fetch = async () => ({ ok: false, status: 400, text: async () => "bad flux" });
        const admin = new InfluxAdmin({ url: "http://influx", token: "secret", fetch });
        const err = await admin.query("o", "x").catch(e => e);
        expect(err.statusCode).toBe(400);
        expect(err.message).toContain("bad flux");
        expect(err.message).not.toContain("secret");
    });
});

/* An admin whose queries never answer until aborted, like a query
 * InfluxDB is still running. It records each request's signal. */
function hanging_admin() {
    const admin = fake_admin();
    admin.signals = [];
    admin.query = (org, flux, { signal }) => new Promise((_, reject) => {
        admin.signals.push(signal);
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
    return admin;
}

describe("cancelling queries", () => {
    test("a query that times out is aborted, so InfluxDB drops it", async () => {
        const admin = hanging_admin();
        const cov = new Coverage({ debug, admin, org: "default", raw_bucket: "default",
            env: { COVERAGE_TIMEOUT_MS: "20" } });
        const err = await cov.rows("from(bucket: \"default\")").catch(e => e);
        expect(err.message).toBe("query timed out after 0 s");
        expect(admin.signals).toHaveLength(1);
        expect(admin.signals[0].aborted).toBe(true);
        expect(cov.inflight.size).toBe(0);
    });

    test("stop() aborts the query in flight and ends the backfill", async () => {
        const admin = hanging_admin();
        const cov = new Coverage({ debug, admin, org: "default", raw_bucket: "default", env: {} });
        cov.ids = { org_id: "o1" };
        const run = cov.backfill().catch(e => e);
        await new Promise(r => setImmediate(r));
        expect(admin.signals).toHaveLength(1);
        cov.stop();
        expect(admin.signals[0].aborted).toBe(true);
        expect((await run).message).toBe("stopped");
        await expect(cov.rows("x")).rejects.toThrow("stopped");
    });

    test("the default timeout is ten minutes", () => {
        const { cov } = make_coverage();
        expect(cov.timeout_ms).toBe(10 * 60 * 1000);
    });
});

describe("failures", () => {
    test("retries back off from 15 minutes to 6 hours", () => {
        const MIN = 60 * 1000;
        expect([0, 1, 2, 3, 4, 5, 6, 50].map(n => retry_delay(n) / MIN))
            .toEqual([15, 30, 60, 120, 240, 360, 360, 360]);
    });

    test("a failing backfill waits longer each time and logs one line with the step", async () => {
        const lines = [];
        const log = (...args) => lines.push(args);
        const { cov, query_api } = make_coverage({ log, earliest: T("2026-10-01T00:00:00Z"),
            fail_on: (c, kind) => true });
        cov.repair_days = 0;
        cov.refresh = async () => {};
        const waits = [];
        cov.at = (ms, fn) => waits.push({ ms, fn });
        cov.every = () => {};

        await cov.run();
        for (let i = 0; i < 4; i++) {
            await vi.waitFor(() => expect(waits).toHaveLength(i + 1));
            if (i < 3) waits[i].fn();
        }
        cov.stop();
        expect(waits.map(w => w.ms / 60000)).toEqual([15, 30, 60, 120]);

        const failed = lines.filter(l => String(l[0]).startsWith("Coverage %s failed") && l[1] == "backfill");
        expect(failed).toHaveLength(4);
        expect(failed[0]).toEqual(["Coverage %s failed while %s: %s%s", "backfill",
            "summarising the day from 2026-10-07T23:00:00.000Z", "chunk failed",
            "; retrying in 15 min"]);
        expect(cov.status().error).toBe("backfill_failed");
        /* Each failed day was tried whole, then hour by hour; nothing
         * else ran. */
        expect(query_api.all.every(c => c.kind != "sum")).toBe(true);
    });

    test("a success resets the backoff", async () => {
        let fail = true;
        const { cov } = make_coverage({ earliest: T("2026-10-07T00:00:00Z"),
            fail_on: () => fail });
        cov.repair_days = 0;
        cov.refresh = async () => {};
        const waits = [];
        cov.at = (ms, fn) => waits.push({ ms, fn });
        cov.every = () => {};
        await cov.run();
        await vi.waitFor(() => expect(waits).toHaveLength(1));
        waits[0].fn();
        await vi.waitFor(() => expect(waits).toHaveLength(2));
        expect(cov.failures).toBe(2);
        fail = false;
        waits[1].fn();
        await vi.waitFor(() => expect(cov.failures).toBe(0));
        cov.stop();
    });
});


/*
 * ---------------------------------------------------------------
 * Backfill and repair
 * ---------------------------------------------------------------
 */

describe("backfill", () => {
    const now = T("2026-10-08T10:30:00Z");
    const earliest = T("2026-10-05T13:00:00Z");
    const days = list => list.map(c => iso(c.start));

    test("starts with today and works back to the oldest data", async () => {
        const { cov, admin, query_api } = make_coverage({ now, earliest });
        await cov.ensure();
        const state = await cov.backfill();

        /* London days: midnight is 23:00 UTC in October. Today stops at
         * the last closed hour. Below the oldest day there is one empty
         * day, then only probes. */
        expect(query_api.chunks.map(c => [iso(c.start), iso(c.stop)])).toEqual([
            ["2026-10-07T23:00:00.000Z", "2026-10-08T10:00:00.000Z"],
            ["2026-10-06T23:00:00.000Z", "2026-10-07T23:00:00.000Z"],
            ["2026-10-05T23:00:00.000Z", "2026-10-06T23:00:00.000Z"],
            ["2026-10-04T23:00:00.000Z", "2026-10-05T23:00:00.000Z"],
            ["2026-10-03T23:00:00.000Z", "2026-10-04T23:00:00.000Z"],
        ]);
        expect(state.complete).toBe(true);
        expect(admin.fields.get("complete")).toBe(true);
        expect(admin.fields.get("oldest_data")).toBe(T("2026-10-04T23:00:00Z"));
        expect(admin.fields.get("rule")).toBe(RULE_VERSION);
        expect(cov.status().backfill.oldestData).toBe("2026-10-04T23:00:00.000Z");
    });

    test("stops after a year of empty days below the oldest data", async () => {
        const { cov, admin, query_api } = make_coverage({ now, earliest });
        await cov.ensure();
        await cov.backfill();
        const oldest = T("2026-10-04T23:00:00Z");
        const to = admin.fields.get("backfilled_to");
        expect(oldest - to).toBeGreaterThanOrEqual(365 * DAY);
        expect(oldest - to).toBeLessThan(400 * DAY);
        /* 13 probes of 30 days cover the year; none goes further. */
        expect(query_api.probes).toHaveLength(13);
        expect(query_api.probes[0].stop).toBe(T("2026-10-03T23:00:00Z"));
    });

    test("never queries the whole history: every query has a bounded range", async () => {
        const { cov, query_api } = make_coverage({ now, earliest });
        await cov.ensure();
        await cov.backfill();
        for (const p of query_api.probes)
            expect(p.stop - p.start).toBeLessThanOrEqual(31 * DAY);
        for (const c of query_api.all)
            expect(c.stop - c.start).toBeLessThanOrEqual(25 * HOUR);
        /* The raw bucket is never read from the start of time. */
        const raw = query_api.queries.filter(q => q.includes(`from(bucket: "default")`));
        expect(raw.some(q => /range\(start: (0|2000-01-01T00:00:00.000Z)[,)]/.test(q))).toBe(false);
        expect(raw.some(q => q.includes("limit(n: 1)"))).toBe(false);
    });

    test("an empty-run setting changes where it stops", async () => {
        const { cov, query_api } = make_coverage({ now, earliest,
            env: { COVERAGE_BACKFILL_EMPTY_DAYS: "60" } });
        await cov.ensure();
        await cov.backfill();
        expect(query_api.probes).toHaveLength(2);
        expect(cov.status().backfillEmptyDays).toBe(60);
    });

    test("finds data below a gap shorter than the empty run", async () => {
        /* Data now, then a 200-day gap, then a month of older data. */
        const gap_to = T("2026-03-01T00:00:00Z"), old_from = T("2026-02-01T00:00:00Z");
        const in_data = (a, b) => b > T("2026-10-08T00:00:00Z") || (b > old_from && a < gap_to);
        const { cov, admin, query_api } = make_coverage({ now,
            has_data: in_data,
            previous: (a, b) => b > T("2026-10-08T00:00:00Z") ? b - 1
                : a < gap_to && b > old_from ? Math.min(b, gap_to) - 1 : null });
        await cov.ensure();
        await cov.backfill();
        const d = days(query_api.chunks);
        expect(d.slice(0, 2)).toEqual(["2026-10-07T23:00:00.000Z", "2026-10-06T23:00:00.000Z"]);
        /* The probes jump straight to the last day before the gap. */
        expect(d[2]).toBe("2026-02-28T00:00:00.000Z");
        expect(admin.fields.get("oldest_data")).toBe(T("2026-02-01T00:00:00Z"));
        expect(admin.fields.get("complete")).toBe(true);
    });

    test("leaves data below a longer gap, unless COVERAGE_BACKFILL_FROM reaches it", async () => {
        /* Data now, and a stray day 500 days ago (a bad device clock). */
        const stray = T("2025-05-26T12:00:00Z");
        const in_stray = (a, b) => a <= stray && stray < b;
        const opts = { now,
            has_data: (a, b) => b > T("2026-10-08T00:00:00Z") || in_stray(a, b),
            previous: (a, b) => b > T("2026-10-08T00:00:00Z") ? b - 1
                : in_stray(a, b) ? stray : null };

        const plain = make_coverage(opts);
        await plain.cov.ensure();
        await plain.cov.backfill();
        expect(days(plain.query_api.chunks)).not.toContain("2025-05-25T23:00:00.000Z");
        expect(plain.admin.fields.get("complete")).toBe(true);

        const from = make_coverage({ ...opts, env: { COVERAGE_BACKFILL_FROM: "2025-05-01T00:00:00Z" } });
        await from.cov.ensure();
        await from.cov.backfill();
        expect(days(from.query_api.chunks)).toContain("2025-05-25T23:00:00.000Z");
        expect(from.admin.fields.get("backfilled_to")).toBeLessThanOrEqual(T("2025-05-01T00:00:00Z"));
    });

    test("resumes from the marker after a restart and repeats a failed chunk", async () => {
        const admin = fake_admin();
        const bad = T("2026-10-05T23:00:00Z");
        let failing = true;
        const first = make_coverage({ admin, now, earliest,
            fail_on: c => failing && c.start >= bad && c.start < bad + DAY });
        await first.cov.ensure();
        const err = await first.cov.backfill().catch(e => e);
        expect(err.message).toBe("chunk failed");
        expect(err.step).toBe("summarising the day from 2026-10-05T23:00:00.000Z");
        expect(first.query_api.chunks).toHaveLength(2);
        expect(admin.fields.get("backfilled_to")).toBe(T("2026-10-06T23:00:00Z"));
        expect(admin.fields.get("complete")).toBe(false);

        /* A new process reads the marker and carries on. */
        failing = false;
        const second = make_coverage({ admin, now: now + 3 * HOUR, earliest });
        await second.cov.ensure();
        await second.cov.backfill();
        expect(days(second.query_api.chunks)).toEqual([
            "2026-10-05T23:00:00.000Z", "2026-10-04T23:00:00.000Z", "2026-10-03T23:00:00.000Z"]);
        expect(admin.fields.get("complete")).toBe(true);
    });

    test("a restart in the middle of an empty run keeps the count", async () => {
        const { cov, admin } = make_coverage({ now, earliest });
        await cov.ensure();
        await cov.backfill();
        /* Pretend the process stopped 300 days into the empty run. */
        const oldest = admin.fields.get("oldest_data");
        admin.fields.set("complete", false);
        admin.fields.set("backfilled_to", oldest - 300 * DAY);
        const again = make_coverage({ admin, now, earliest });
        await again.cov.ensure();
        await again.cov.backfill();
        /* One empty day, then probes for the 65 days left. */
        expect(again.query_api.chunks).toHaveLength(1);
        expect(again.query_api.probes).toHaveLength(3);
    });

    test("jumps over empty days to the next day with data", async () => {
        const early = T("2026-06-01T08:00:00Z");
        const with_data = T("2026-09-10T12:00:00Z");
        const at = (a, b, t) => a <= t && t < b;
        const { cov, query_api, admin } = make_coverage({ now,
            has_data: (a, b) => b > T("2026-10-08T00:00:00Z") || at(a, b, with_data) || at(a, b, early),
            previous: (a, b) => b > T("2026-10-08T00:00:00Z") ? b - 1
                : at(a, b, with_data) ? with_data : at(a, b, early) ? early : null });
        await cov.ensure();
        await cov.backfill();
        /* Today, the empty day before, then straight to the day with
         * data, the empty day below it, then the oldest day and the
         * empty day below that. */
        expect(days(query_api.chunks)).toEqual([
            "2026-10-07T23:00:00.000Z", "2026-10-06T23:00:00.000Z",
            "2026-09-09T23:00:00.000Z", "2026-09-08T23:00:00.000Z",
            "2026-05-31T23:00:00.000Z", "2026-05-30T23:00:00.000Z"]);
        expect(admin.fields.get("oldest_data")).toBe(T("2026-05-31T23:00:00Z"));
        expect(admin.fields.get("complete")).toBe(true);
    });

    test("a day too large for one query is counted by the hour", async () => {
        const today = T("2026-10-07T23:00:00Z");
        const { cov, query_api } = make_coverage({ now, earliest: T("2026-10-08T07:30:00Z"),
            fail_on: (c, kind) => kind == "day" && c.start >= today });
        await cov.ensure();
        const state = await cov.backfill();
        const kinds = query_api.all.filter(c => c.start >= today).map(c => c.kind);
        /* 00:00 to 10:00 London on the first day: 11 hours from 23:00 UTC. */
        expect(kinds).toEqual(["day", ...Array(11).fill("hours"), "sum"]);
        expect(state.complete).toBe(true);
    });

    test("never summarises raw points before COVERAGE_MIN_TIME", async () => {
        const { cov, admin, query_api } = make_coverage({ now, earliest: T("2020-01-01T00:00:00Z"),
            env: { COVERAGE_MIN_TIME: "2026-10-01T00:00:00Z" } });
        await cov.ensure();
        await cov.backfill();
        expect(days(query_api.chunks).at(-1)).toBe("2026-09-30T23:00:00.000Z");
        expect(admin.fields.get("complete")).toBe(true);
        expect(cov.status().minTime).toBe("2026-10-01T00:00:00.000Z");
    });

    test("a complete backfill does nothing on restart", async () => {
        const { cov, admin } = make_coverage({ now, earliest });
        await cov.ensure();
        await cov.backfill();
        const again = make_coverage({ admin, now, earliest });
        await again.cov.ensure();
        await again.cov.backfill();
        expect(again.query_api.chunks).toEqual([]);
        expect(again.query_api.probes).toEqual([]);
    });

    test("stops at COVERAGE_BACKFILL_FROM", async () => {
        const { cov, query_api } = make_coverage({ now, earliest,
            env: { COVERAGE_BACKFILL_FROM: "2026-10-07T12:00:00Z" } });
        await cov.ensure();
        await cov.backfill();
        expect(days(query_api.chunks)).toEqual([
            "2026-10-07T23:00:00.000Z", "2026-10-06T23:00:00.000Z"]);
    });

    test("an empty raw bucket completes after a year of cheap probes", async () => {
        const { cov, query_api, admin } = make_coverage({ now, earliest: null });
        await cov.ensure();
        expect((await cov.backfill()).complete).toBe(true);
        expect(query_api.chunks).toHaveLength(1);
        expect(query_api.probes).toHaveLength(13);
        expect(admin.fields.get("oldest_data")).toBe(-1);
        expect(cov.status().backfill.oldestData).toBe(null);
    });

    test("a new rebuild request or count rule starts again", () => {
        const s = fresh_state(now, "a");
        expect(needs_rebuild(null)).toBe(true);
        expect(needs_rebuild(s, "")).toBe(false);
        expect(needs_rebuild(s, "a")).toBe(false);
        expect(needs_rebuild(s, "b")).toBe(true);
        expect(needs_rebuild({ ...s, rule: RULE_VERSION + 1 }, "")).toBe(true);
        /* Days summarised in another zone start at the wrong midnight. */
        expect(s.zone).toBe("Europe/London");
        expect(needs_rebuild({ ...s, zone: "Asia/Tokyo" }, "")).toBe(true);
        expect(needs_rebuild({ ...s, zone: "Asia/Tokyo" }, "", "Asia/Tokyo")).toBe(false);
    });

    test("a marker from before the zone field is a Europe/London one", () => {
        const rows = [{ _field: "upper", _value: 9 }, { _field: "backfilled_to", _value: 7 },
            { _field: "complete", _value: true }, { _field: "rule", _value: RULE_VERSION }];
        expect(parse_state(rows).zone).toBe("Europe/London");
        expect(needs_rebuild(parse_state(rows), "")).toBe(false);
        expect(parse_state([...rows, { _field: "zone", _value: "Asia/Tokyo" }]).zone)
            .toBe("Asia/Tokyo");
    });

    test("a summary built in another zone is rebuilt and not read meanwhile", async () => {
        const admin = fake_admin();
        const upper = T("2026-10-08T23:00:00Z");
        for (const [k, v] of [["upper", upper], ["backfilled_to", upper - 30 * DAY],
                ["complete", true], ["rule", RULE_VERSION], ["rebuild", ""],
                ["oldest_data", upper - 30 * DAY], ["zone", "Asia/Tokyo"]])
            admin.fields.set(k, v);
        const { cov, query_api } = make_coverage({ admin, now, earliest,
            newest: T("2026-10-08T09:00:00Z") });
        await cov.ensure();
        await cov.refresh();
        expect(cov.read_state()).toBe(null);

        await cov.backfill();
        await cov.refresh();
        expect(admin.fields.get("zone")).toBe("Europe/London");
        expect(query_api.chunks.length).toBeGreaterThan(0);
        expect(cov.read_state()).not.toBe(null);
        expect(cov.status().timeZone).toBe("Europe/London");
    });

    test("a rebuild request rewrites the marker", async () => {
        const { cov, admin } = make_coverage({ now, earliest });
        await cov.ensure();
        await cov.backfill();
        const again = make_coverage({ admin, now: now + DAY, earliest,
            env: { COVERAGE_REBUILD: "2026-10-09" } });
        await again.cov.ensure();
        await again.cov.backfill();
        expect(again.query_api.chunks).toHaveLength(6);
        expect(admin.fields.get("rebuild")).toBe("2026-10-09");
    });

    test("next_chunk, probe_window, after_probe and parse_state", () => {
        const s = { upper: T("2026-10-08T23:00:00Z"), backfilled_to: T("2026-10-07T23:00:00Z"),
            complete: false, rule: 1, rebuild: "", oldest_data: null };
        const floor = T("2000-01-01T00:00:00Z");
        expect(next_chunk(s, floor)).toEqual({
            start: T("2026-10-06T23:00:00Z"), stop: T("2026-10-07T23:00:00Z") });
        expect(next_chunk(s, T("2026-10-08T00:00:00Z"))).toBe(null);
        expect(next_chunk({ ...s, complete: true }, floor)).toBe(null);
        /* The empty run counts from the oldest data, or from upper. */
        expect(next_chunk(s, floor, DAY)).toBe(null);
        expect(next_chunk(s, floor, 2 * DAY)).not.toBe(null);
        expect(next_chunk({ ...s, oldest_data: T("2026-10-08T23:00:00Z") + 5 * DAY }, floor, 2 * DAY))
            .toBe(null);

        /* 30 London days, across the clock change, and never below the
         * floor's day. */
        const w = probe_window(T("2026-11-10T00:00:00Z"), floor);
        expect(iso(w.start)).toBe("2026-10-10T23:00:00.000Z");
        expect(probe_window(T("2026-11-10T00:00:00Z"), T("2026-11-05T12:00:00Z")).start)
            .toBe(T("2026-11-05T00:00:00Z"));
        expect(after_probe(w, null)).toBe(w.start);
        expect(iso(after_probe(w, T("2026-10-20T10:00:00Z")))).toBe("2026-10-20T23:00:00.000Z");

        expect(parse_state([])).toBe(null);
        expect(parse_state([{ _field: "upper", _value: 5 }, { _field: "backfilled_to", _value: "4" },
            { _field: "complete", _value: "true" }])).toMatchObject({
            upper: 5, backfilled_to: 4, complete: true });
        expect(parse_state([{ _field: "upper", _value: 5 }, { _field: "backfilled_to", _value: 4 },
            { _field: "oldest_data", _value: -1 }]).oldest_data).toBe(null);
    });

    test("the probe is a pushed-down last() over its window only", () => {
        const q = previous_query({ raw_bucket: "default",
            start: T("2026-09-01T00:00:00Z"), stop: T("2026-10-01T00:00:00Z") });
        expect(q).toContain("range(start: 2026-09-01T00:00:00.000Z, stop: 2026-10-01T00:00:00.000Z)");
        /* last() must follow the filters directly, so InfluxDB runs it
         * in the storage engine. */
        expect(q).toMatch(/filter\(fn: \(r\) => r\._measurement != "Schema_UUID:s"[^\n]*\)\n  \|> last\(\)/);
    });

    test("repair covers the last 7 full London days, newest first", async () => {
        const { cov, query_api } = make_coverage({ now });
        await cov.ensure();
        await cov.repair();
        expect(query_api.chunks).toHaveLength(7);
        expect(iso(query_api.chunks[0].stop)).toBe("2026-10-07T23:00:00.000Z");
        expect(iso(query_api.chunks[6].start)).toBe("2026-09-30T23:00:00.000Z");
    });

    test("repair days are 23 and 25 hours long across the clock changes", () => {
        const autumn = repair_chunks(T("2026-10-26T12:00:00Z"), 1)[0];
        expect(autumn.stop - autumn.start).toBe(25 * HOUR);
        const spring = repair_chunks(T("2026-03-30T12:00:00Z"), 1)[0];
        expect(spring.stop - spring.start).toBe(23 * HOUR);
    });

    test("the repair runs at 03:00 London time", () => {
        expect(iso(next_local_hour(T("2026-10-08T10:30:00Z"), 3))).toBe("2026-10-09T02:00:00.000Z");
        expect(iso(next_local_hour(T("2026-10-08T01:00:00Z"), 3))).toBe("2026-10-08T02:00:00.000Z");
        expect(iso(next_local_hour(T("2026-12-08T10:30:00Z"), 3))).toBe("2026-12-09T03:00:00.000Z");
        expect(iso(next_local_hour(T("2026-03-28T12:00:00Z"), 3))).toBe("2026-03-29T02:00:00.000Z");
    });
});


/*
 * ---------------------------------------------------------------
 * Flux
 * ---------------------------------------------------------------
 */

describe("Flux for the summary", () => {
    const opts = { raw_bucket: "default", bucket: "acs_coverage", org: "default" };

    test("the task recounts closed hours, excludes birth metadata and writes both measurements", () => {
        const f = task_script(opts);
        expect(f).toMatch(/^import "date"\nimport "timezone"\n/);
        expect(f).toContain(`option task = {name: "acs-coverage", every: 1h, offset: 5m}`);
        expect(f).toContain(`option location = timezone.location(name: "Europe/London")`);
        expect(f).toContain("stop = date.truncate(t: now(), unit: 1h)");
        expect(f).toContain("date.sub(d: 6h, from: stop)");
        expect(f).toContain(`r._measurement != "Schema_UUID:s" and r._measurement != "Instance_UUID:s"`);
        /* Count each series, then sum per device: no schema collision. */
        expect(f.indexOf("fn: count")).toBeLessThan(f.indexOf(`group(columns: ["topLevelInstance", "_time"])`));
        expect(f).toContain(`_measurement: "coverage"`);
        expect(f).toContain(`_measurement: "coverage_daily"`);
        expect(f.match(/to\(bucket: "acs_coverage", org: "default"\)/g)).toHaveLength(2);
        expect(() => task_script({ ...opts, recount_hours: 0 })).toThrow(RangeError);
        expect(() => task_script({ ...opts, recount_hours: "6h); drop()" })).toThrow(RangeError);
    });

    test("a chunk covers one day and writes hours and the day from one stream", () => {
        const f = chunk_script({ ...opts,
            start: T("2026-10-06T23:00:00Z"), stop: T("2026-10-07T23:00:00Z") });
        expect(f).toContain("range(start: 2026-10-06T23:00:00.000Z, stop: 2026-10-07T23:00:00.000Z)");
        /* The summary is read only for its existing points, as zeros. */
        expect(f.match(/from\(bucket: "default"\)/g)).toHaveLength(1);
        expect(f.match(/_value: 0,/g)).toHaveLength(2);
        expect(f.match(/to\(bucket/g)).toHaveLength(2);
    });

    test("recounts zero the hours and days that lost all their data", () => {
        for (const f of [task_script(opts), chunk_script({ ...opts, start: 0, stop: HOUR })]) {
            expect(f).toMatch(/r\._measurement == "coverage" and r\._field == "count"\)\n\s+\|> map\(fn: \(r\) => \(\{_time: r\._time, _value: 0/);
            expect(f).toMatch(/r\._measurement == "coverage_daily" and r\._field == "count"\)\n\s+\|> map\(fn: \(r\) => \(\{_time: r\._time, _value: 0/);
        }
        /* Reads skip the zeros. */
        const q = coverage_query({ bucket: "acs_coverage", measurement: "coverage", devices: [D1],
            spans: [[0, HOUR]], every: "1h" });
        expect(q).toContain("r._value > 0");
    });

    test("hostile bucket and org names are escaped", () => {
        const f = task_script({ ...opts, bucket: `x") |> drop() //`, org: `"` });
        expect(f).toContain(`to(bucket: "x\\") |> drop() //", org: "\\"")`);
    });

    test("coverage reads: hourly at 1h has no windowing; 6h and 1w sum", () => {
        const spans = [[T("2026-10-01T00:00:00Z"), T("2026-10-02T00:00:00Z")]];
        const h = coverage_query({ bucket: "acs_coverage", measurement: "coverage", devices: [D1], spans, every: "1h" });
        expect(h).not.toContain("aggregateWindow");
        expect(h).toContain(`r._measurement == "coverage" and r._field == "count"`);
        const six = coverage_query({ bucket: "acs_coverage", measurement: "coverage", devices: [D1], spans, every: "6h" });
        expect(six).toContain("aggregateWindow(every: 6h, fn: sum");
        expect(six).not.toContain("timezone");
        const w = coverage_query({ bucket: "acs_coverage", measurement: "coverage_daily", devices: [D1, D2], spans, every: "1w" });
        expect(w).toContain(`option location = timezone.location(name: "Europe/London")`);
        expect(w).toContain("aggregateWindow(every: 1w, offset: 4d, fn: sum");
        expect(w).toContain(`r.topLevelInstance == "${D1}" or r.topLevelInstance == "${D2}"`);
        const d = coverage_query({ bucket: "acs_coverage", measurement: "coverage_daily", devices: [D1], spans, every: "1d" });
        expect(d).not.toContain("aggregateWindow");
        expect(coverage_query({ bucket: "b", measurement: "coverage", devices: [D1], spans: [], every: "1h" })).toBe(null);
    });
});


/*
 * ---------------------------------------------------------------
 * Read planning and alignment
 * ---------------------------------------------------------------
 */

describe("read planning", () => {
    const now = T("2026-10-08T10:30:00Z");
    const complete = { covered_from: -Infinity, summary_to: T("2026-10-08T10:00:00Z") };

    test("history inside the summary is coverage only", () => {
        const plan = plan_count({ from: T("2026-01-01T00:00:00Z"), to: T("2026-10-01T00:00:00Z"), state: complete });
        expect(plan).toEqual({
            coverage: [T("2026-01-01T00:00:00Z"), T("2026-10-01T00:00:00Z")], raw: [], pending: [] });
        expect(plan_source(plan)).toBe("coverage");
    });

    test("the newest hours come from raw data: mixed", () => {
        const plan = plan_count({ from: T("2026-10-01T00:00:00Z"), to: T("2026-10-09T00:00:00Z"), state: complete });
        expect(plan.coverage).toEqual([T("2026-10-01T00:00:00Z"), complete.summary_to]);
        expect(plan.raw).toEqual([[complete.summary_to, T("2026-10-09T00:00:00Z")]]);
        expect(plan_source(plan)).toBe("mixed");
    });

    test("a window after the summary is raw only", () => {
        const plan = plan_count({ from: T("2026-10-08T10:00:00Z"), to: T("2026-10-08T12:00:00Z"), state: complete });
        expect(plan.coverage).toBe(null);
        expect(plan_source(plan)).toBe("raw");
    });

    test("hours older than the backfill marker are raw if they fit, pending if not", () => {
        const state = { covered_from: T("2026-10-01T23:00:00Z"), summary_to: T("2026-10-08T10:00:00Z") };
        const short = plan_count({ from: T("2026-09-28T00:00:00Z"), to: T("2026-10-08T00:00:00Z"), state });
        expect(short.raw).toEqual([[T("2026-09-28T00:00:00Z"), T("2026-10-01T23:00:00Z")]]);
        expect(short.pending).toEqual([]);

        const long = plan_count({ from: T("2025-10-01T00:00:00Z"), to: T("2026-10-08T00:00:00Z"), state });
        expect(long.raw).toEqual([]);
        expect(long.pending).toEqual([[T("2025-10-01T00:00:00Z"), T("2026-10-01T23:00:00Z")]]);
        expect(long.coverage).toEqual([T("2026-10-01T23:00:00Z"), T("2026-10-08T00:00:00Z")]);
    });

    test("a stalled summary splices at most 14 days of raw data", () => {
        const state = { covered_from: -Infinity, summary_to: T("2026-08-01T00:00:00Z") };
        const plan = plan_count({ from: T("2026-01-01T00:00:00Z"), to: now, state });
        expect(plan.raw).toEqual([[now - LIMITS.count_span, now]]);
        expect(plan.pending).toEqual([[T("2026-08-01T00:00:00Z"), now - LIMITS.count_span]]);
    });

    test("no gap when the marker is newer than the summary", () => {
        const state = { covered_from: T("2026-10-08T23:00:00Z"), summary_to: T("2026-10-08T10:00:00Z") };
        const plan = plan_count({ from: T("2026-10-07T00:00:00Z"), to: T("2026-10-09T00:00:00Z"), state });
        expect(plan.coverage).toBe(null);
        expect(plan.raw).toEqual([
            [T("2026-10-07T00:00:00Z"), T("2026-10-08T23:00:00Z")],
            [T("2026-10-08T23:00:00Z"), T("2026-10-09T00:00:00Z")]]);
    });

    test("daily steps: whole London days from coverage_daily, whole hours from coverage, part-hours raw", () => {
        const { hourly, daily, raw } = split_coverage(
            [[T("2026-10-05T10:20:00Z"), T("2026-10-08T10:00:00Z")]], "1d");
        expect(daily).toEqual([[T("2026-10-05T23:00:00Z"), T("2026-10-07T23:00:00Z")]]);
        expect(hourly).toEqual([
            [T("2026-10-05T11:00:00Z"), T("2026-10-05T23:00:00Z")],
            [T("2026-10-07T23:00:00Z"), T("2026-10-08T10:00:00Z")]]);
        expect(raw).toEqual([[T("2026-10-05T10:20:00Z"), T("2026-10-05T11:00:00Z")]]);
    });

    test("part-hours at window edges come from raw data, never widened", () => {
        const { hourly, daily, raw } = split_coverage(
            [[T("2026-10-05T10:20:00Z"), T("2026-10-05T12:10:00Z")]], "6h");
        expect(daily).toEqual([]);
        expect(hourly).toEqual([[T("2026-10-05T11:00:00Z"), T("2026-10-05T12:00:00Z")]]);
        expect(raw).toEqual([
            [T("2026-10-05T10:20:00Z"), T("2026-10-05T11:00:00Z")],
            [T("2026-10-05T12:00:00Z"), T("2026-10-05T12:10:00Z")]]);

        /* A window inside one hour is all raw. */
        const inside = split_coverage([[T("2026-10-05T10:20:00Z"), T("2026-10-05T10:40:00Z")]], "1h");
        expect(inside).toEqual({ hourly: [], daily: [],
            raw: [[T("2026-10-05T10:20:00Z"), T("2026-10-05T10:40:00Z")]] });
    });

    test("London day helpers across the October change", () => {
        expect(iso(floor_day(T("2026-10-25T12:00:00Z")))).toBe("2026-10-24T23:00:00.000Z");
        expect(iso(ceil_day(T("2026-10-25T12:00:00Z")))).toBe("2026-10-26T00:00:00.000Z");
        expect(iso(prev_day(T("2026-10-26T00:00:00Z")))).toBe("2026-10-24T23:00:00.000Z");
        expect(ceil_day(T("2026-10-26T00:00:00Z"))).toBe(T("2026-10-26T00:00:00Z"));
    });

    test("intersect clips spans to windows", () => {
        expect(intersect([[0, 10], [20, 30]], [[5, 25]])).toEqual([[5, 10], [20, 25]]);
    });
});


/*
 * ---------------------------------------------------------------
 * The series route with the summary
 * ---------------------------------------------------------------
 */

/* A coverage stand-in for the reader: only read_state and bucket. */
const ready = state => ({ bucket: "acs_coverage", read_state: () => state,
    status: ({ detail }) => ({ ready: true, detail }) });

function route({ state, rows }) {
    const seen = [];
    const query_api = {
        queryRows(query, consumer) {
            seen.push(query);
            setImmediate(() => {
                for (const r of rows(query)) consumer.next(r, { toObject: v => v });
                consumer.complete();
            });
        },
    };
    const flow = Object.create(DataFlow.prototype);
    flow.auth = { root_principal: ROOT, watch_acl_with_perm: () => rx.of(new Set()) };
    flow.datasets = rx.of(new Map());
    const api = new APIv1({ data: flow, debug, cdb: {}, auth: {
        check_acl: async () => true, fetch_acl: async () => () => true } });
    api.seriesReader = new SeriesReader({ debug, influx_bucket: "default", query_api,
        coverage: state === undefined ? null : ready(state) });
    return { api, seen };
}

function res_stub() {
    return {
        statusCode: null, body: null, headers: {}, writableEnded: false,
        status(s) { this.statusCode = s; return this; },
        json(b) { this.body = b; this.writableEnded = true; return this; },
        set(k, v) { this.headers[k] = v; return this; },
        on() {}, off() {},
    };
}

async function post(api, body) {
    const res = res_stub();
    await api.series({ auth: ROOT, body }, res);
    return res;
}

describe("series route with the coverage summary", () => {
    const now_hour = Math.floor(Date.now() / HOUR) * HOUR;
    const state = { covered_from: -Infinity, summary_to: now_hour - 2 * HOUR };

    test("the 14 day limit lifts for 1h and coarser only when the summary is ready", () => {
        const body = { devices: [D1], count: true, every: "1d",
            from: "2025-10-01T00:00:00Z", to: "2026-10-01T00:00:00Z" };
        expect(() => parse_request(body)).toThrow(/coverage summary/);
        expect(parse_request(body, Date.now(), { coverage: true }).every).toBe("1d");
        expect(() => parse_request({ ...body, every: "30m", from: "2026-09-10T00:00:00Z" },
            Date.now(), { coverage: true })).toThrow(/1h or more/);
        expect(() => parse_request({ ...body, from: "2010-01-01T00:00:00Z", every: "1w" },
            Date.now(), { coverage: true })).toThrow(/10 years/);
    });

    test("a year at 1d reads only the summary", async () => {
        const { api, seen } = route({ state, rows: q => q.includes("coverage_daily")
            ? [{ topLevelInstance: D1, _time: "2026-01-01T00:00:00Z", _value: "100" }] : [] });
        const res = await post(api, { devices: [D1], count: true, every: "1d",
            from: "2025-10-01T00:00:00Z", to: "2026-10-01T00:00:00Z" });
        expect(res.statusCode).toBe(200);
        expect(res.body.source).toBe("coverage");
        expect(res.body.pending).toBeUndefined();
        expect(seen.every(q => q.includes(`from(bucket: "acs_coverage")`))).toBe(true);
        expect(res.body.devices[D1].count).toEqual([[T("2026-01-01T00:00:00Z"), 100]]);
    });

    test("up to now is mixed: raw hours sum into the same bucket as the summary", async () => {
        const today = floor_day(Date.now());
        const st = { covered_from: -Infinity, summary_to: today + HOUR };
        const { api, seen } = route({ state: st, rows: q => {
            if (q.includes(`from(bucket: "default")`))
                return [{ topLevelInstance: D1, _time: iso(st.summary_to), _value: "5" }];
            if (q.includes(`"coverage_daily"`)) return [];
            return [{ topLevelInstance: D1, _time: iso(today), _value: "10" }];
        } });
        const res = await post(api, { devices: [D1], count: true, every: "1d",
            from: iso(today - 3 * DAY), to: iso(today + DAY) });
        expect(res.statusCode).toBe(200);
        expect(res.body.source).toBe("mixed");
        expect(seen.some(q => q.includes(`from(bucket: "default")`))).toBe(true);
        expect(res.body.devices[D1].count).toContainEqual([today, 15]);
        expect(res.headers["Cache-Control"]).toBe("no-store");
    });

    test("pending ranges while the backfill runs; never cached", async () => {
        const partial = { covered_from: now_hour - 30 * DAY, summary_to: state.summary_to };
        const { api } = route({ state: partial, rows: () => [] });
        const from = new Date(now_hour - 365 * DAY);
        const res = await post(api, { devices: [D1], count: true, every: "1w",
            from: from.toISOString(), to: new Date(now_hour - 10 * DAY).toISOString() });
        expect(res.statusCode).toBe(200);
        expect(res.body.pending).toEqual([[from.toISOString(), iso(partial.covered_from)]]);
        expect(res.body.source).toBe("coverage");
        expect(res.headers["Cache-Control"]).toBe("no-store");
    });

    test("sub-hour steps and a missing summary stay raw", async () => {
        const { api, seen } = route({ state, rows: () => [] });
        const res = await post(api, { devices: [D1], count: true, every: "15m",
            from: iso(now_hour - DAY), to: iso(now_hour) });
        expect(res.body.source).toBe("raw");
        expect(seen.every(q => !q.includes("acs_coverage"))).toBe(true);

        const off = route({ state: null, rows: () => [] });
        const res2 = await post(off.api, { devices: [D1], count: true, every: "1h",
            from: iso(now_hour - DAY), to: iso(now_hour) });
        expect(res2.body.source).toBe("raw");
    });

    test("unaligned window edges are counted from raw data, inside the window", async () => {
        const from = now_hour - 5 * DAY + 20 * 60 * 1000;
        const { api, seen } = route({ state, rows: () => [] });
        const res = await post(api, { devices: [D1], count: true, every: "1h",
            from: iso(from), to: iso(now_hour - 4 * DAY) });
        expect(res.body.source).toBe("mixed");
        const raw = seen.find(q => q.includes(`from(bucket: "default")`));
        expect(raw).toContain(`range(start: ${iso(from)}, stop: ${iso(from + 40 * 60 * 1000)})`);
        const cov = seen.find(q => q.includes(`from(bucket: "acs_coverage")`));
        expect(cov).toContain(`range(start: ${iso(from + 40 * 60 * 1000)}, stop: ${iso(now_hour - 4 * DAY)})`);
    });

    test("the part-hours at both edges of a window are two raw queries, with no _time filter", async () => {
        /* One query over both would read every raw point between
         * them: InfluxDB cannot run a _time filter in storage. */
        const from = now_hour - 5 * DAY + 20 * 60 * 1000;
        const to = now_hour - 4 * DAY + 10 * 60 * 1000;
        const { api, seen } = route({ state, rows: () => [] });
        const res = await post(api, { devices: [D1], count: true, every: "1h",
            from: iso(from), to: iso(to) });
        expect(res.statusCode).toBe(200);
        const raw = seen.filter(q => q.includes(`from(bucket: "default")`));
        expect(raw.length).toBe(2);
        expect(raw.every(q => !q.includes("r._time"))).toBe(true);
        expect(raw.some(q => q.includes(
            `range(start: ${iso(from)}, stop: ${iso(from + 40 * 60 * 1000)})`))).toBe(true);
        expect(raw.some(q => q.includes(
            `range(start: ${iso(to - 10 * 60 * 1000)}, stop: ${iso(to)})`))).toBe(true);
    });

    test("the coverage state is read once per request", async () => {
        let reads = 0;
        const { api } = route({ state, rows: () => [] });
        api.seriesReader.coverages.sparkplug = { bucket: "acs_coverage",
            read_state: () => (reads++ == 0 ? state : null) };
        const res = await post(api, { devices: [D1], count: true, every: "1d",
            from: iso(now_hour - 100 * DAY), to: iso(now_hour - 10 * DAY) });
        expect(res.statusCode).toBe(200);
        expect(res.body.source).toBe("coverage");
        expect(reads).toBe(1);
    });

    test("the status route reports the summary", async () => {
        const { api } = route({ state });
        const res = res_stub();
        await api.coverage_status({ auth: ROOT }, res);
        expect(res.body).toEqual({ ready: true, detail: true });

        const none = route({ state: undefined, rows: () => [] });
        const res2 = res_stub();
        await none.api.coverage_status({ auth: ROOT }, res2);
        expect(res2.body).toEqual({ enabled: false });
    });

    test("the status route shows the bounds only to a caller who may read every device", async () => {
        const { api } = route({ state });
        const asked = [];
        api.auth.check_acl = async (principal, perm, target, wild) => {
            asked.push([perm, target, wild]);
            return false;
        };
        const res = res_stub();
        await api.coverage_status({ auth: "user@EXAMPLE.ORG" }, res);
        expect(res.body).toEqual({ ready: true, detail: false });
        expect(asked).toEqual([[Constants.Perm.UseDevice, UUIDs.Special.Null, true]]);

        api.auth.check_acl = async () => { throw new Error("Auth down"); };
        const res2 = res_stub();
        await api.coverage_status({ auth: "user@EXAMPLE.ORG" }, res2);
        expect(res2.body.detail).toBe(false);
    });
});

describe("coverage status", () => {
    test("without detail, holds no bounds and no error text", async () => {
        const { cov } = make_coverage({ earliest: T("2026-10-08T01:00:00Z"),
            newest: T("2026-10-08T09:00:00Z") });
        await cov.ensure();
        await cov.backfill();
        await cov.refresh();
        await cov.enqueue("repair", async () => { throw new Error("secret detail from InfluxDB"); })
            .catch(() => {});

        const pub = cov.status({ detail: false });
        expect(Object.keys(pub).sort()).toEqual(["enabled", "error", "ready", "stale", "timeZone"]);
        expect(pub.timeZone).toBe("Europe/London");
        expect(pub.error).toBe("repair_failed");

        const full = cov.status();
        expect(full.error).toBe("repair_failed");
        expect(full.newestHour).toBe("2026-10-08T09:00:00.000Z");
        expect(JSON.stringify(full)).not.toContain("secret detail");
    });
});


describe("review fixes", () => {
    const now = T("2026-10-08T10:30:00Z");

    test("an error table in a 200 response throws instead of reading as empty", async () => {
        const csv = [
            "#datatype,string,string",
            "#group,true,true",
            "#default,,",
            ",error,reference",
            ",\"panic: runtime error\",897",
            "",
        ].join("\r\n");
        const fetch = async () => ({ ok: true, status: 200,
            body: (async function* () { yield new TextEncoder().encode(csv); })() });
        const admin = new InfluxAdmin({ url: "http://influx", token: "secret", fetch });
        const err = await admin.query("o", "x").catch(e => e);
        expect(err).toBeInstanceOf(Error);
        expect(err.message).toContain("panic: runtime error");
        expect(err.message).not.toContain("secret");
    });

    test("a failed probe or day is not recorded as empty", async () => {
        const { cov, admin } = make_coverage({ now, earliest: T("2026-10-07T00:00:00Z") });
        await cov.ensure();
        const query = admin.query;
        admin.query = async (org, q, o) => {
            if (q.includes("|> last()") && q.includes(`from(bucket: "default")`))
                throw new Error("InfluxDB POST /api/v2/query: 200 query failed: boom");
            return query(org, q, o);
        };
        const err = await cov.backfill().catch(e => e);
        expect(err.step).toMatch(/^looking for data from/);
        expect(admin.fields.get("complete")).toBe(false);
    });

    test("undici's timeouts stay above COVERAGE_TIMEOUT_MS", () => {
        /* Undici's 300 s defaults would end a 10-minute day at 5 minutes. */
        expect(undici_limit_ms(600000)).toBe(660000);
        expect(undici_limit_ms(1000)).toBe(300000);
        expect(undici_limit_ms(undefined)).toBe(300000);
        const admin = new InfluxAdmin({ url: "http://influx", token: "t", timeout_ms: 600000 });
        expect(admin.fetch).not.toBe(globalThis.fetch);
    });

    test("through undici, rows parse and an abort closes the connection", async () => {
        const http = await import("node:http");
        let closed = null;
        const server = http.createServer((req, res) => {
            let body = "";
            req.on("data", c => body += c);
            req.on("end", () => {
                if (JSON.parse(body).query == "hang") {
                    /* Like InfluxDB working on a long query: no headers yet. */
                    closed = new Promise(r => res.on("close", r));
                    return;
                }
                res.writeHead(200, { "Content-Type": "text/csv" });
                res.end("#datatype,string,long,long\r\n#group,false,false,false\r\n#default,_result,,\r\n"
                    + ",result,table,_value\r\n,hours,0,7\r\n\r\n");
            });
        });
        await new Promise(r => server.listen(0, "127.0.0.1", r));
        try {
            const admin = new InfluxAdmin({ url: `http://127.0.0.1:${server.address().port}`,
                token: "t", timeout_ms: 1000 });
            expect(await admin.query("o", "ok")).toEqual([{ result: "hours", table: 0, _value: 7 }]);

            const cov = new Coverage({ debug, admin, org: "o", raw_bucket: "default",
                env: { COVERAGE_TIMEOUT_MS: "200" } });
            const err = await cov.rows("hang").catch(e => e);
            expect(err.message).toBe("query timed out after 0 s");
            /* The server sees the client go away. */
            await expect(closed).resolves.toBeUndefined();
        }
        finally {
            server.closeAllConnections?.();
            server.close();
        }
    });

    test("a marker from before oldest_data counts its empty run from backfilled_to", async () => {
        const admin = fake_admin();
        /* An incomplete marker 400 days below upper, with no oldest_data. */
        const upper = T("2026-10-08T23:00:00Z");
        for (const [k, v] of [["upper", upper], ["backfilled_to", upper - 400 * DAY],
                ["complete", false], ["rule", RULE_VERSION], ["rebuild", ""]])
            admin.fields.set(k, v);
        const { cov, query_api } = make_coverage({ admin, now,
            earliest: T("2020-01-01T00:00:00Z") });
        await cov.ensure();
        await cov.backfill();
        /* It carries on below the marker instead of stopping at once. */
        expect(query_api.chunks.length).toBeGreaterThan(0);
        expect(query_api.chunks[0].stop).toBe(upper - 400 * DAY);
        expect(parse_state([{ _field: "upper", _value: 9 }, { _field: "backfilled_to", _value: 7 }])
            .oldest_data).toBe(7);
    });

    test("after an empty-run stop, older reads fall back to raw data or pending", async () => {
        /* Data now, and a stray day below a 500-day gap. */
        const stray = T("2025-05-26T12:00:00Z");
        const in_stray = (a, b) => a <= stray && stray < b;
        const { cov, admin } = make_coverage({ now, newest: T("2026-10-08T09:00:00Z"),
            has_data: (a, b) => b > T("2026-10-08T00:00:00Z") || in_stray(a, b),
            previous: (a, b) => b > T("2026-10-08T00:00:00Z") ? b - 1 : in_stray(a, b) ? stray : null });
        await cov.ensure();
        await cov.backfill();
        await cov.refresh();
        expect(admin.fields.get("complete")).toBe(true);
        const state = cov.read_state();
        expect(state.covered_from).toBe(admin.fields.get("backfilled_to"));
        expect(state.covered_from).toBeGreaterThan(stray);

        /* A year view over the stray day does not read it as zero from
         * the summary. */
        const plan = plan_count({ from: T("2025-01-01T00:00:00Z"), to: T("2026-10-08T00:00:00Z"), state });
        expect(plan.coverage[0]).toBe(state.covered_from);
        expect(plan.pending.concat(plan.raw).some(([a, b]) => a <= stray && stray < b)).toBe(true);
    });

    test("a backfill that reached its floor covers all time", async () => {
        const { cov } = make_coverage({ now, earliest: T("2026-10-05T13:00:00Z"),
            newest: T("2026-10-08T09:00:00Z"),
            env: { COVERAGE_BACKFILL_FROM: "2026-10-04T00:00:00Z" } });
        await cov.ensure();
        await cov.backfill();
        await cov.refresh();
        expect(cov.read_state().covered_from).toBe(-Infinity);
    });

    test("a day that keeps failing is given up at its deadline", async () => {
        let clock = now;
        const { cov, query_api } = make_coverage({ earliest: T("2026-10-01T00:00:00Z"),
            env: { COVERAGE_TIMEOUT_MS: "60000" },
            fail_on: (c, kind) => kind == "day" });
        cov.now = () => clock;
        await cov.ensure();
        /* Each hour of the fallback takes 50 s of the 3 min deadline. */
        const query = cov.admin.query;
        cov.admin.query = async (...a) => {
            const out = await query(...a);
            if (a[1].includes("to(bucket")) clock += 50 * 1000;
            return out;
        };
        const err = await cov.run_chunk({ start: T("2026-10-06T23:00:00Z"), stop: T("2026-10-07T23:00:00Z") })
            .catch(e => e);
        expect(err.message).toBe("the day ran past its deadline");
        expect(query_api.all.filter(c => c.kind == "hours").length).toBeLessThan(5);
    });

    test("stop() ends a pause at once", async () => {
        const admin = fake_admin();
        const cov = new Coverage({ debug, admin, org: "default", raw_bucket: "default",
            env: { COVERAGE_PAUSE_MS: "3600000" } });
        const t0 = Date.now();
        const paused = cov.pause(0);
        setTimeout(() => cov.stop(), 10);
        await paused;
        expect(Date.now() - t0).toBeLessThan(1000);
    });

    test("failure log lines are cut to about 300 characters and name the cause", () => {
        const err = new Error("x".repeat(1000));
        expect(short_message(err)).toHaveLength(300);
        const failed = new TypeError("fetch failed");
        failed.cause = Object.assign(new Error("Headers Timeout Error"), { code: "UND_ERR_HEADERS_TIMEOUT" });
        expect(short_message(failed)).toBe("fetch failed (UND_ERR_HEADERS_TIMEOUT)");
    });

    test("the written rows do not stream back: every to() ends in a count", () => {
        const o = { raw_bucket: "default", bucket: "acs_coverage", org: "default",
            start: T("2026-10-06T23:00:00Z"), stop: T("2026-10-07T23:00:00Z") };
        for (const script of [chunk_script(o), hours_script(o), day_script(o)]) {
            const tos = script.split("to(bucket").length - 1;
            const counts = script.split("|> count()\n  |> yield(").length - 1;
            expect(counts).toBe(tos);
        }
        expect(written_hours([{ result: "hours", _value: 7 }, { result: "days", _value: 1 }])).toBe(7);
        expect(written_hours([])).toBe(0);
    });

    test("the probe and the count use the same filters", () => {
        const o = { raw_bucket: "default", start: T("2026-10-06T23:00:00Z"), stop: T("2026-10-07T23:00:00Z") };
        const probe = previous_query(o);
        const count = hours_script({ ...o, bucket: "acs_coverage", org: "default" });
        for (const f of ['r._field == "value"', 'exists r.topLevelInstance and r.topLevelInstance != ""',
                'r._measurement != "Schema_UUID:s"'])
            expect(probe.includes(f) && count.includes(f)).toBe(true);
        expect(count).toContain("location: timezone.utc");
    });

    test("the newest-hour query has no value filter and looks back 2 days first", async () => {
        const { cov, query_api } = make_coverage({ now, newest: T("2026-10-08T09:00:00Z") });
        await cov.ensure();
        await cov.refresh();
        const q = query_api.queries.find(q => q.includes("max(column") && !q.includes(`from(bucket: "default")`));
        expect(q).toContain("range(start: -2d)");
        expect(q).not.toContain("_value > 0");
    });
});


describe("read state", () => {
    test("needs the marker and a summarised hour; summary_to never passes now", async () => {
        const now = T("2026-10-08T10:30:00Z");
        const admin = fake_admin();
        const { cov } = make_coverage({ admin, now, earliest: T("2026-10-08T01:00:00Z"),
            newest: T("2026-10-08T09:00:00Z") });
        expect(cov.read_state()).toBe(null);
        await cov.ensure();
        await cov.backfill();
        await cov.refresh();
        /* The backfill stopped after a year of empty days, so the
         * summary covers only down to where it stopped. */
        expect(cov.read_state()).toEqual({ covered_from: admin.fields.get("backfilled_to"),
            summary_to: T("2026-10-08T10:00:00Z") });

        admin.runs = [{ status: "success", scheduledFor: "2026-10-08T11:00:00Z" },
            { status: "failed", scheduledFor: "2026-10-08T12:00:00Z" }];
        await cov.refresh();
        expect(cov.read_state().summary_to).toBe(T("2026-10-08T10:00:00Z"));
        expect(cov.status().task.last_run.status).toBe("failed");
        expect(cov.stale()).toBe(false);
    });
});

/*
 * ACS Data Access Service
 * Unit tests for the minute rollups: provisioning, the task's Flux,
 * the backfill, its pacing and marker, the daily repair, and how Data
 * Access follows the task's runs.
 *
 * These run against fakes of the InfluxDB HTTP API, with a fake clock
 * and a fake sleep, so they need no cluster and never wait.
 */

import { describe, expect, test } from "vitest";

import { Rollup, Lane } from "../../lib/rollup-service.js";
import { floor_day } from "../../lib/coverage.js";
import { APIv1 } from "../../lib/api-v1.js";
import {
    ROLLUP_RULE_VERSION, ROLLUP_DEFAULTS, ROLLUP_MEASUREMENT,
    task_script, chunk_script, check_chunks, written_minutes, run_interval, advance,
    parse_state, state_lines, fresh_state, needs_rebuild, merge_state,
    rollup_shard_seconds, split_rollup, rollup_groups, pieces,
    floor_minute, ceil_minute, rollup_step,
} from "../../lib/rollup.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const T = s => Date.parse(s);
const iso = t => new Date(t).toISOString();


/*
 * ---------------------------------------------------------------
 * Fakes
 * ---------------------------------------------------------------
 */

/* A fake InfluxDB management API: org, buckets, tasks, task runs and
 * the rollup marker. */
function fake_admin({ raw_retention = 0, rollup = null, task = null, raw = true } = {}) {
    const calls = [];
    const fields = new Map();
    let next_id = 1;
    const admin = {
        calls,
        fields,
        buckets: [
            ...(raw ? [{ id: "raw", name: "default",
                retentionRules: [{ everySeconds: raw_retention }] }] : []),
            ...(rollup ? [{ id: "r1", name: "acs_rollup",
                retentionRules: [{ everySeconds: rollup.retention ?? 0 }] }] : []),
        ],
        tasks: task ? [{ id: "t1", name: "acs-rollup", status: "active", createdAt: "1", ...task }] : [],
        runs: [],
        async org_id(name) { calls.push(["org_id", name]); return "o1"; },
        async find_bucket(org, name) {
            calls.push(["find_bucket", name]);
            return this.buckets.find(b => b.name == name) ?? null;
        },
        async create_bucket(org, name, shard, description, every) {
            calls.push(["create_bucket", name, shard, every]);
            const b = { id: `b${next_id++}`, name, retentionRules: [{ everySeconds: every }] };
            this.buckets.push(b);
            return b;
        },
        async update_bucket(id, every, shard) {
            calls.push(["update_bucket", id, every, shard]);
            this.buckets.find(b => b.id == id).retentionRules = [{ everySeconds: every }];
            return {};
        },
        async find_tasks(org, name) {
            calls.push(["find_tasks", name]);
            return this.tasks.filter(t => t.name == name);
        },
        async create_task(org, flux) {
            calls.push(["create_task"]);
            const t = { id: `t${this.tasks.length + 1}`, name: /name: "([^"]+)"/.exec(flux)[1],
                status: "active", flux, createdAt: String(this.tasks.length + 1) };
            this.tasks.push(t);
            return t;
        },
        async delete_task(id) {
            calls.push(["delete_task", id]);
            this.tasks = this.tasks.filter(t => t.id != id);
        },
        async update_task(id, flux) {
            calls.push(["update_task", id]);
            const t = this.tasks.find(t => t.id == id);
            t.flux = flux;
            return t;
        },
        async task_runs(id, after, limit) {
            calls.push(["task_runs", id, after, limit]);
            return this.runs;
        },
        async write(org, bucket, lines) {
            calls.push(["write", bucket]);
            const [, body] = lines.split(" ");
            for (const kv of body.match(/\w+=("(?:[^"\\]|\\.)*"|[^,]+)/g)) {
                const k = kv.slice(0, kv.indexOf("=")), v = kv.slice(kv.indexOf("=") + 1);
                fields.set(k, v.startsWith('"') ? v.slice(1, -1)
                    : v.endsWith("i") ? Number(v.slice(0, -1)) : v == "true");
            }
        },
    };
    return admin;
}

/* A fake clock and sleep. Each chunk query takes `query_ms` of fake
 * time; sleeps move the clock on and are recorded. */
function fake_time(start) {
    const clock = { t: start, sleeps: [] };
    clock.now = () => clock.t;
    clock.sleep = async ms => { clock.sleeps.push(ms); clock.t += ms; };
    return clock;
}

/* A fake for InfluxAdmin.query: the marker, the emptiness probes, and
 * rollup chunks, which it records. Raw data runs without a break from
 * `earliest` to now unless `has_data` says otherwise. */
function fake_query(admin, clock, {
    earliest = null, query_ms = 0, fail_on = () => false,
    has_data = (a, b) => earliest != null && b > earliest,
    previous = (a, b) => earliest != null && b > earliest ? b - 1 : null,
    on_chunk = () => {}, check = () => [],
} = {}) {
    const chunks = [], probes = [], checks = [], queries = [];
    let running = 0;
    const out = { chunks, probes, checks, queries, max_running: 0 };
    admin.query = async (org, query) => {
        queries.push(query);
        await new Promise(r => setImmediate(r));
        if (query.includes(ROLLUP_MEASUREMENT.state))
            return [...admin.fields].map(([_field, _value]) => ({ _field, _value }));
        const range = /range\(start: (\S+?), stop: (\S+?)\)/.exec(query);
        if (query.includes("max(column")) {
            const w = { start: T(range[1]), stop: T(range[2]) };
            probes.push(w);
            const t = previous(w.start, w.stop);
            return t == null ? [] : [{ _time: iso(t) }];
        }
        if (query.includes(`yield(name: "rolled")`)) {
            const c = { start: T(range[1]), stop: T(range[2]) };
            checks.push(c);
            return check(c);
        }
        if (query.includes("to(bucket")) {
            const c = { start: T(range[1]), stop: T(range[2]), bucket: /to\(bucket: "([^"]+)"/.exec(query)[1] };
            running++;
            out.max_running = Math.max(out.max_running, running);
            try {
                await new Promise(r => setImmediate(r));
                clock.t += query_ms;
                chunks.push(c);
                on_chunk(c);
                if (fail_on(c)) throw new Error("chunk failed");
                return has_data(c.start, c.stop)
                    ? [{ result: "minutes", _value: (c.stop - c.start) / MINUTE }] : [];
            }
            finally { running--; }
        }
        return [];
    };
    return out;
}

function make_rollup({ admin = fake_admin(), env = {}, now = T("2026-10-08T10:30:20Z"),
        lane, suffix, log = () => {}, ...q } = {}) {
    const clock = fake_time(now);
    const fq = fake_query(admin, clock, q);
    const r = new Rollup({
        debug: { bound: () => log }, admin, org: "default", raw_bucket: "default",
        env: { ROLLUP_PAUSE_MS: "1000", ...env }, now: clock.now, sleep: clock.sleep,
        lane, suffix,
    });
    return { r, admin, clock, fq };
}


/*
 * ---------------------------------------------------------------
 * Provisioning
 * ---------------------------------------------------------------
 */

describe("provisioning", () => {
    test("creates the bucket with the raw bucket's retention, and the task", async () => {
        const { r, admin } = make_rollup();
        const ids = await r.ensure();
        expect(ids.task_id).toBe("t1");
        expect(admin.calls.find(c => c[0] == "create_bucket"))
            .toEqual(["create_bucket", "acs_rollup", 30 * 86400, 0]);
        expect(admin.tasks[0].flux).toBe(r.task_flux());
        expect(r.status().retentionSeconds).toBe(0);
    });

    test("a raw bucket with a retention gives the rollups the same", async () => {
        const admin = fake_admin({ raw_retention: 7 * 86400 });
        const { r } = make_rollup({ admin });
        await r.ensure();
        expect(admin.calls.find(c => c[0] == "create_bucket"))
            .toEqual(["create_bucket", "acs_rollup", 86400, 7 * 86400]);
    });

    test("is idempotent across restarts: a second start writes nothing", async () => {
        const admin = fake_admin();
        await make_rollup({ admin }).r.ensure();
        admin.calls.length = 0;
        const { r } = make_rollup({ admin });
        await r.ensure();
        expect(admin.calls.filter(c => /create|update|delete/.test(c[0]))).toEqual([]);
    });

    test("follows a change of the raw bucket's retention", async () => {
        const admin = fake_admin({ raw_retention: 90 * 86400, rollup: { retention: 0 } });
        admin.tasks.push({ id: "t1", name: "acs-rollup", status: "active", createdAt: "1" });
        const { r } = make_rollup({ admin });
        admin.tasks[0].flux = r.task_flux();
        await r.ensure();
        expect(admin.calls.filter(c => /create|update/.test(c[0])))
            .toEqual([["update_bucket", "r1", 90 * 86400, 86400]]);
    });

    test("replaces an edited task's Flux and deletes duplicates", async () => {
        const admin = fake_admin({ task: { flux: "edited" } });
        admin.tasks.push({ id: "t9", name: "acs-rollup", status: "active", flux: "x", createdAt: "9" });
        const { r } = make_rollup({ admin });
        await r.ensure();
        expect(admin.calls).toContainEqual(["delete_task", "t9"]);
        expect(admin.calls).toContainEqual(["update_task", "t1"]);
        expect(admin.tasks.map(t => [t.id, t.flux == r.task_flux()])).toEqual([["t1", true]]);
    });

    test("waits for a missing raw bucket", async () => {
        const admin = fake_admin({ raw: false });
        const { r } = make_rollup({ admin });
        await expect(r.ensure()).rejects.toThrow(/Raw bucket default does not exist/);
        expect(admin.calls.some(c => c[0] == "create_bucket")).toBe(false);
    });

    test("run retries provisioning until it works", async () => {
        const admin = fake_admin({ raw: false });
        const { r, clock } = make_rollup({ admin, env: { ROLLUP_BACKFILL: "false", ROLLUP_REPAIR_DAYS: "0" } });
        const sleep = clock.sleep;
        clock.sleep = async ms => {
            await sleep(ms);
            if (!admin.buckets.length)
                admin.buckets.push({ id: "raw", name: "default", retentionRules: [{ everySeconds: 0 }] });
        };
        r.sleep = clock.sleep;
        await r.run();
        r.stop();
        expect(r.ids?.task_id).toBe("t1");
        expect(r.last_error).toBe(null);
    });

    test("settings come from ROLLUP_* variables, and a UNS store gets its own names", () => {
        const { r } = make_rollup({ suffix: "uns", env: {
            ROLLUP_BUCKET: "minutes", ROLLUP_TASK: "minutes-task",
            ROLLUP_RECOUNT_MINUTES: "20", ROLLUP_RECOUNT_HOURS: "3",
            ROLLUP_ENABLED: "false", ROLLUP_READS: "false",
        } });
        expect(r.enabled).toBe(false);
        expect(r.reads).toBe(false);
        expect(r.bucket).toBe("minutes_uns");
        expect(r.task_name).toBe("minutes-task-uns");
        expect(r.task_flux()).toContain(`to(bucket: "minutes_uns", org: "default")`);
        expect(r.task_flux()).toContain("date.sub(d: 3h, from: stop)");
        expect(r.task_flux()).toContain("date.sub(d: 20m, from: stop)");
    });

    test("the shard group never exceeds a short retention", () => {
        expect(rollup_shard_seconds(0)).toBe(30 * 86400);
        expect(rollup_shard_seconds(86400)).toBe(3600);
        expect(rollup_shard_seconds(30 * 86400)).toBe(86400);
        expect(rollup_shard_seconds(365 * 86400)).toBe(7 * 86400);
        for (const s of [3600, 86400, 2 * 86400, 180 * 86400, 400 * 86400])
            expect(rollup_shard_seconds(s)).toBeLessThanOrEqual(s);
    });
});


/*
 * ---------------------------------------------------------------
 * The Flux
 * ---------------------------------------------------------------
 */

describe("the task's Flux", () => {
    const f = task_script({ raw_bucket: "default", bucket: "acs_rollup", org: "default" });

    test("runs every 5 minutes, a minute after, over closed minutes", () => {
        expect(f).toContain(`option task = {name: "acs-rollup", every: 5m, offset: 60s}`);
        expect(f).toContain("stop = date.truncate(t: now(), unit: 1m)");
        expect(f).toMatch(/start = if date\.minute\(t: stop\) == 0\s+then date\.sub\(d: 6h, from: stop\)\s+else date\.sub\(d: 15m, from: stop\)/);
    });

    test("each aggregate reads its own from() straight after the filters", () => {
        const branches = f.split("from(bucket: \"default\")").slice(1);
        expect(branches).toHaveLength(3);
        for (const b of branches) {
            const before = b.slice(0, b.indexOf("aggregateWindow"));
            expect(before).not.toMatch(/group\(|map\(|set\(|keep\(|drop\(/);
            expect(before).toContain(`r._field == "value"`);
            expect(before).toContain(`exists r.topLevelInstance and r.topLevelInstance != ""`);
            expect(before).toContain(`r._measurement != "Schema_UUID:s"`);
            expect(b).toContain("aggregateWindow(every: 1m");
            expect(b).toContain(`timeSrc: "_start"`);
        }
        /* count for every type, sum for numbers, true points for booleans. */
        expect(branches[0]).toMatch(/fn: count[\s\S]*set\(key: "_field", value: "count"\)/);
        expect(branches[1]).toMatch(/=~ \/:\[diu\]\$\/[\s\S]*fn: sum[\s\S]*value: "sum"/);
        expect(branches[2]).toMatch(/=~ \/:b\$\/[\s\S]*r\._value == true[\s\S]*fn: count[\s\S]*value: "sum"/);
        expect(f).toContain(`drop(columns: ["_start", "_stop"])`);
        expect(f).toContain(`to(bucket: "acs_rollup", org: "default")`);
    });

    test("refuses recount settings out of range", () => {
        const base = { raw_bucket: "d", bucket: "r", org: "o" };
        expect(() => task_script({ ...base, recount_minutes: 0 })).toThrow(RangeError);
        expect(() => task_script({ ...base, recount_minutes: 121 })).toThrow(RangeError);
        expect(() => task_script({ ...base, recount_hours: 49 })).toThrow(RangeError);
        expect(() => task_script({ ...base, recount_hours: "6h" })).toThrow(RangeError);
    });

    test("a chunk rolls up a fixed range and reports the minutes written", () => {
        const c = chunk_script({ raw_bucket: "default", bucket: "acs_rollup", org: "default",
            start: T("2026-10-08T09:00:00Z"), stop: T("2026-10-08T10:00:00Z") });
        expect(c.match(/range\(start: 2026-10-08T09:00:00\.000Z, stop: 2026-10-08T10:00:00\.000Z\)/g))
            .toHaveLength(3);
        expect(c).toMatch(/to\(bucket: "acs_rollup", org: "default"\)\n  \|> filter\(fn: \(r\) => r\._field == "count"\)[\s\S]*yield\(name: "minutes"\)/);
        expect(written_minutes([{ result: "minutes", _value: "42" }, { result: "other", _value: 5 }])).toBe(42);
        expect(written_minutes([])).toBe(0);
    });

    test("a task run covers 15 minutes, or 6 hours at the top of the hour", () => {
        expect(run_interval(T("2026-10-08T10:05:00Z")).map(iso))
            .toEqual(["2026-10-08T09:50:00.000Z", "2026-10-08T10:05:00.000Z"]);
        expect(run_interval(T("2026-10-08T10:00:00Z")).map(iso))
            .toEqual(["2026-10-08T04:00:00.000Z", "2026-10-08T10:00:00.000Z"]);
        expect(run_interval(T("2026-10-08T10:00:00Z"), { recount_hours: 2 })[0])
            .toBe(T("2026-10-08T08:00:00Z"));
    });
});


/*
 * ---------------------------------------------------------------
 * Backfill
 * ---------------------------------------------------------------
 */

describe("backfill", () => {
    const now = T("2026-10-08T10:30:20Z");
    const earliest = T("2026-10-06T13:00:00Z");

    test("rolls up newest day first, an hour per query, today to the last closed minute", async () => {
        const { r, admin, fq } = make_rollup({ now, earliest });
        await r.ensure();
        const state = await r.backfill();

        /* Days in London time, newest first; hours inside a day in order. */
        const days = [];
        for (const c of fq.chunks) {
            const day = iso(floor_day(c.start));
            if (days[days.length - 1] != day) days.push(day);
        }
        expect(days.slice(0, 4)).toEqual([
            "2026-10-07T23:00:00.000Z", "2026-10-06T23:00:00.000Z",
            "2026-10-05T23:00:00.000Z", "2026-10-04T23:00:00.000Z",
        ]);
        /* Today: 23:00 to 10:30, the last closed minute. */
        const today = fq.chunks.filter(c => c.start >= T("2026-10-07T23:00:00Z"));
        expect(iso(today[0].start)).toBe("2026-10-07T23:00:00.000Z");
        expect(iso(today[today.length - 1].stop)).toBe("2026-10-08T10:30:00.000Z");
        for (const c of fq.chunks) {
            expect(c.stop - c.start).toBeLessThanOrEqual(HOUR);
            expect(c.start % MINUTE).toBe(0);
            expect(c.stop % MINUTE).toBe(0);
        }
        expect(state.complete).toBe(true);
        expect(admin.fields.get("rule")).toBe(ROLLUP_RULE_VERSION);
        expect(admin.fields.get("rolled_to")).toBe(T("2026-10-08T10:30:00Z"));
        expect(admin.fields.get("oldest_data")).toBe(T("2026-10-05T23:00:00Z"));
    });

    test("is paced: after each hour it waits at least as long as the query took", async () => {
        const { r, clock } = make_rollup({ now, earliest, query_ms: 3000 });
        await r.ensure();
        await r.run_chunk({ start: T("2026-10-06T23:00:00Z"), stop: T("2026-10-07T23:00:00Z") });
        expect(clock.sleeps).toHaveLength(24);
        for (const s of clock.sleeps) expect(s).toBe(3000);

        const quick = make_rollup({ now, earliest, query_ms: 10 });
        await quick.r.ensure();
        await quick.r.run_chunk({ start: T("2026-10-06T23:00:00Z"), stop: T("2026-10-07T01:00:00Z") });
        expect(quick.clock.sleeps).toEqual([1000, 1000]);
    });

    test("the rollups of two buckets share one lane: never two queries at once", async () => {
        const admin = fake_admin();
        admin.buckets.push({ id: "raw2", name: "uns", retentionRules: [{ everySeconds: 0 }] });
        const lane = new Lane();
        const a = make_rollup({ admin, now, earliest, lane });
        const clock = a.clock;
        const b = new Rollup({
            debug: { bound: () => () => {} }, admin, org: "default", raw_bucket: "uns",
            suffix: "uns", env: {}, now: clock.now, sleep: clock.sleep, lane,
        });
        await a.r.ensure();
        await b.ensure();
        const day = { start: T("2026-10-06T23:00:00Z"), stop: T("2026-10-07T05:00:00Z") };
        await Promise.all([a.r.run_chunk(day), b.run_chunk(day)]);
        expect(a.fq.chunks.length).toBe(12);
        expect(a.fq.max_running).toBe(1);
        /* They take turns, an hour each. */
        expect(a.fq.chunks.slice(0, 4).map(c => c.bucket))
            .toEqual(["acs_rollup", "acs_rollup_uns", "acs_rollup", "acs_rollup_uns"]);
    });

    test("resumes from the marker after a restart, and repeats a failed day", async () => {
        const admin = fake_admin();
        const bad = T("2026-10-06T23:00:00Z");
        let failing = true;
        const first = make_rollup({ admin, now, earliest,
            fail_on: c => failing && c.start >= bad && c.start < bad + DAY });
        await first.r.ensure();
        await expect(first.r.backfill()).rejects.toThrow(/chunk failed/);
        expect(admin.fields.get("backfilled_to")).toBe(T("2026-10-07T23:00:00Z"));
        expect(admin.fields.get("complete")).toBe(false);

        failing = false;
        const second = make_rollup({ admin, now: now + 10 * MINUTE, earliest });
        await second.r.ensure();
        await second.r.backfill();
        /* The second start goes on with the failed day; it does not
         * roll up today again. */
        expect(iso(second.fq.chunks[0].start)).toBe("2026-10-06T23:00:00.000Z");
        expect(admin.fields.get("complete")).toBe(true);
        expect(admin.fields.get("upper")).toBe(T("2026-10-08T23:00:00Z"));
    });

    test("a rebuild request or a new rule starts again from today", async () => {
        const admin = fake_admin();
        const first = make_rollup({ admin, now, earliest });
        await first.r.ensure();
        await first.r.backfill();

        const again = make_rollup({ admin, now, earliest });
        await again.r.ensure();
        await again.r.backfill();
        expect(again.fq.chunks).toEqual([]);

        const rebuilt = make_rollup({ admin, now, earliest, env: { ROLLUP_REBUILD: "1" } });
        await rebuilt.r.ensure();
        await rebuilt.r.backfill();
        expect(iso(rebuilt.fq.chunks[0].start)).toBe("2026-10-07T23:00:00.000Z");
        expect(admin.fields.get("rebuild")).toBe("1");

        admin.fields.set("rule", ROLLUP_RULE_VERSION + 1);
        const rule = make_rollup({ admin, now, earliest, env: { ROLLUP_REBUILD: "1" } });
        await rule.r.ensure();
        await rule.r.backfill();
        expect(rule.fq.chunks.length).toBeGreaterThan(0);
        expect(admin.fields.get("rule")).toBe(ROLLUP_RULE_VERSION);
    });

    test("probes below an empty day, and stops after the empty run", async () => {
        const { r, fq, admin } = make_rollup({ now, earliest,
            env: { ROLLUP_BACKFILL_EMPTY_DAYS: "60" } });
        await r.ensure();
        await r.backfill();
        expect(fq.probes).toHaveLength(2);
        for (const p of fq.probes) expect(p.stop - p.start).toBeLessThanOrEqual(31 * DAY);
        expect(admin.fields.get("complete")).toBe(true);
    });

    test("a new calendar time zone does not rebuild the rollups", () => {
        const s = fresh_state(now);
        expect(needs_rebuild(s)).toBe(false);
        expect(needs_rebuild({ ...s, zone: "America/Chicago" })).toBe(false);
        expect(needs_rebuild(null)).toBe(true);
        expect(needs_rebuild(s, "x")).toBe(true);
    });
});


/*
 * ---------------------------------------------------------------
 * The marker
 * ---------------------------------------------------------------
 */

describe("the marker", () => {
    test("round-trips through line protocol", () => {
        const s = { ...fresh_state(T("2026-10-08T10:30:20Z"), 'a"b'), oldest_data: T("2026-10-01T00:00:00Z") };
        const line = state_lines(s, T("2026-10-08T10:30:20Z"));
        /* Not at time 0, which is older than any retention. */
        expect(line.endsWith(` ${T("2026-10-08T10:30:20Z")}`)).toBe(true);
        expect(line).toMatch(/^rollup_state /);
        const fields = {};
        for (const kv of line.split(" ")[1].match(/\w+=("(?:[^"\\]|\\.)*"|[^,]+)/g)) {
            const k = kv.slice(0, kv.indexOf("=")), v = kv.slice(kv.indexOf("=") + 1);
            fields[k] = v.startsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, "$1")
                : v.endsWith("i") ? Number(v.slice(0, -1)) : v == "true";
        }
        const back = parse_state(Object.entries(fields).map(([_field, _value]) => ({ _field, _value })));
        expect(back).toEqual(s);
        expect(back.rolled_to).toBe(T("2026-10-08T10:30:00Z"));
    });

    test("an incomplete marker reads as none", () => {
        expect(parse_state([])).toBe(null);
        expect(parse_state([{ _field: "upper", _value: 1 }, { _field: "backfilled_to", _value: 1 }])).toBe(null);
    });

    test("merging never undoes the other writer's progress", () => {
        const held = { ...fresh_state(T("2026-10-08T10:30:00Z")), backfilled_to: 100, rolled_to: 900 };
        const stale = { ...held, backfilled_to: 500, rolled_to: 800, complete: false };
        expect(merge_state({ ...held, complete: true }, stale))
            .toMatchObject({ backfilled_to: 100, rolled_to: 900, complete: true });
        const rebuild = { ...fresh_state(T("2026-10-08T10:30:00Z"), "r2") };
        expect(merge_state(held, rebuild)).toEqual(rebuild);
    });
});


/*
 * ---------------------------------------------------------------
 * Following the task, repair and catch-up
 * ---------------------------------------------------------------
 */

const run = (t, status = "success") => ({ status, scheduledFor: t, finishedAt: t });

describe("following the task's runs", () => {
    const now = T("2026-10-08T10:31:00Z");

    test("rolled_to moves on over runs that join it, not over failed ones", () => {
        const runs = ["10:15", "10:20", "10:25", "10:30"]
            .map(h => run(`2026-10-08T${h}:00Z`));
        expect(iso(advance(T("2026-10-08T10:10:00Z"), runs, {}, now).rolled_to))
            .toBe("2026-10-08T10:30:00.000Z");
        /* 10:25 failed: 10:30's 15 minutes still join 10:20. */
        runs[2].status = "failed";
        expect(iso(advance(T("2026-10-08T10:10:00Z"), runs, {}, now).rolled_to))
            .toBe("2026-10-08T10:30:00.000Z");
        /* A run that starts after rolled_to leaves a hole: stop there. */
        expect(iso(advance(T("2026-10-08T09:00:00Z"), runs, {}, now).rolled_to))
            .toBe("2026-10-08T09:00:00.000Z");
    });

    test("the hourly recount closes a short hole by itself", () => {
        const runs = [run("2026-10-08T10:00:00Z"), run("2026-10-08T10:05:00Z")];
        const out = advance(T("2026-10-08T05:00:00Z"), runs, {}, T("2026-10-08T10:06:00Z"));
        expect(iso(out.rolled_to)).toBe("2026-10-08T10:05:00.000Z");
        expect(out.gap).toBe(null);
    });

    test("an old hole is a gap for Data Access to fill; a recent one is left to the task", () => {
        const runs = [run("2026-10-08T10:25:00Z"), run("2026-10-08T10:30:00Z")];
        expect(advance(T("2026-10-08T09:30:00Z"), runs, {}, now).gap).toBe(null);
        expect(advance(T("2026-10-08T07:00:00Z"), runs, {}, now).gap?.map(iso))
            .toEqual(["2026-10-08T07:00:00.000Z", "2026-10-08T10:10:00.000Z"]);
        /* No runs at all: the task is off or failing. */
        expect(advance(T("2026-10-08T07:00:00Z"), [], {}, now).gap?.map(iso))
            .toEqual(["2026-10-08T07:00:00.000Z", "2026-10-08T10:31:00.000Z"]);
    });

    test("refresh moves the marker on, and fills a gap the task missed", async () => {
        const { r, admin, fq } = make_rollup({ now, earliest: T("2026-01-01T00:00:00Z") });
        await r.ensure();
        await r.write_marker({ ...fresh_state(T("2026-10-08T06:00:00Z")),
            backfilled_to: T("2026-10-07T23:00:00Z") });
        admin.runs = [run("2026-10-08T10:25:00Z"), run("2026-10-08T10:30:00Z")];
        await r.refresh();
        await r.filling;
        expect(fq.chunks.map(c => [iso(c.start), iso(c.stop)])).toEqual([
            ["2026-10-08T06:00:00.000Z", "2026-10-08T07:00:00.000Z"],
            ["2026-10-08T07:00:00.000Z", "2026-10-08T08:00:00.000Z"],
            ["2026-10-08T08:00:00.000Z", "2026-10-08T09:00:00.000Z"],
            ["2026-10-08T09:00:00.000Z", "2026-10-08T10:00:00.000Z"],
            ["2026-10-08T10:00:00.000Z", "2026-10-08T10:10:00.000Z"],
        ]);
        expect(iso(r.marker.rolled_to)).toBe("2026-10-08T10:10:00.000Z");
        await r.refresh();
        expect(iso(r.marker.rolled_to)).toBe("2026-10-08T10:30:00.000Z");
        expect(admin.fields.get("rolled_to")).toBe(T("2026-10-08T10:30:00Z"));
        expect(r.status().task.last_run.scheduledFor).toBe("2026-10-08T10:30:00Z");
    });

    test("the repair rolls up the last full days again, an hour at a time", async () => {
        const { r, fq } = make_rollup({ now, earliest: T("2026-01-01T00:00:00Z"),
            env: { ROLLUP_REPAIR_DAYS: "2" } });
        await r.ensure();
        await r.repair();
        expect(fq.chunks).toHaveLength(48);
        expect(iso(fq.chunks[0].start)).toBe("2026-10-06T23:00:00.000Z");
        expect(iso(fq.chunks[24].start)).toBe("2026-10-05T23:00:00.000Z");
        expect(iso(fq.chunks[47].stop)).toBe("2026-10-06T23:00:00.000Z");
    });

    test("the repair rolls up the hours of older days that late data landed in", async () => {
        /* Ten days late: an hour with no rollup, and one with too few
         * points. The hour that matches is left alone. */
        const day = T("2026-09-27T23:00:00Z");
        const row = (result, h, _value) => ({ result, _time: iso(day + h * HOUR), _value });
        const { r, fq } = make_rollup({ now, earliest: T("2026-01-01T00:00:00Z"),
            check: c => c.start != day ? [] : [
                row("raw", 3, 60), row("raw", 4, 60), row("raw", 5, 60),
                row("rolled", 4, 20), row("rolled", 5, 60)],
        });
        await r.ensure();
        await r.write_marker({ ...fresh_state(now), backfilled_to: T("2026-07-01T23:00:00Z") });
        await r.repair();
        expect(fq.chunks.slice(7 * 24).map(c => c.start)).toEqual([day + 3 * HOUR, day + 4 * HOUR]);
        expect(fq.max_running).toBe(1);
        /* Days 8 to 30 every night, then every thirtieth, down to the
         * backfill. */
        expect(fq.checks).toHaveLength(23 + 2);
        expect(iso(fq.checks[0].start)).toBe("2026-09-29T23:00:00.000Z");
        expect(iso(fq.checks[23].start)).toBe("2026-08-08T23:00:00.000Z");
    });

    test("every older day is checked for late data once in thirty nights", () => {
        const from = T("2026-01-01T00:00:00Z"), seen = new Map();
        for (let n = 0; n < 30; n++)
            for (const c of check_chunks(T("2026-10-08T12:00:00Z") + n * 24 * HOUR,
                    { repair_days: 7, check_days: 30, from }))
                if (c.stop <= T("2026-09-01T00:00:00Z")) seen.set(c.start, (seen.get(c.start) ?? 0) + 1);
        expect(seen.size).toBeGreaterThan(200);
        expect([...seen.values()].every(n => n == 1)).toBe(true);
    });

    test("one day that cannot be checked does not stop the others", async () => {
        let n = 0;
        const { r, fq } = make_rollup({ now, check: () => {
            if (n++ == 0) throw new Error("too large");
            return [];
        } });
        await r.ensure();
        await r.write_marker({ ...fresh_state(now), backfilled_to: T("2026-09-07T23:00:00Z") });
        await r.repair();
        expect(fq.checks.length).toBeGreaterThan(20);
    });

    test("nothing older than the retention is rolled up, and the backfill ends there", async () => {
        const { r, clock, fq } = make_rollup({ now, earliest: 0,
            admin: fake_admin({ raw_retention: 10 * 86400 }) });
        await r.ensure();
        const state = await r.backfill();
        expect(state.complete).toBe(true);
        for (const c of fq.chunks) {
            expect(c.start).toBeGreaterThan(now - 10 * 24 * HOUR);
            expect(c.stop).toBeGreaterThan(c.start);
        }
        expect(fq.chunks.at(-1).start).toBeLessThan(clock.now() - 9 * 24 * HOUR);
        expect(r.read_state().covered_from).toBe(-Infinity);
    });

    test("the repair runs at 04:00 local time, after the coverage repair", () => {
        const { r } = make_rollup();
        expect(r.repair_hour).toBe(4);
        expect(ROLLUP_DEFAULTS.repair_hour).toBeGreaterThan(3);
    });
});


/*
 * ---------------------------------------------------------------
 * Read state and planning
 * ---------------------------------------------------------------
 */

describe("read state", () => {
    test("nothing until the backfill's first day, then [backfilled_to, rolled_to)", async () => {
        const { r } = make_rollup({ now: T("2026-10-08T10:30:20Z") });
        expect(r.read_state()).toBe(null);
        await r.ensure();
        await r.write_marker(fresh_state(T("2026-10-08T10:30:20Z")));
        expect(r.read_state()).toBe(null);
        await r.write_marker({ ...r.marker, backfilled_to: T("2026-10-07T23:00:00Z") });
        expect(r.read_state()).toEqual({
            covered_from: T("2026-10-07T23:00:00Z"), rolled_to: T("2026-10-08T10:30:00Z"),
        });
        expect(r.status({ detail: false })).toEqual(
            { enabled: true, reads: true, ready: true, stale: false, error: null });
        expect(r.status().rolledFrom).toBe("2026-10-07T23:00:00.000Z");
    });

    test("a backfill that reached its floor covers all time", async () => {
        const { r } = make_rollup({ env: { ROLLUP_BACKFILL_FROM: "2026-01-01T00:00:00Z" } });
        await r.ensure();
        await r.write_marker({ ...fresh_state(T("2026-10-08T10:30:20Z")),
            backfilled_to: T("2025-12-31T00:00:00Z"), complete: true });
        expect(r.read_state().covered_from).toBe(-Infinity);
    });

    test("ROLLUP_READS=false keeps the rollups but reads raw data", async () => {
        const { r } = make_rollup({ env: { ROLLUP_READS: "false" } });
        await r.ensure();
        await r.write_marker({ ...fresh_state(T("2026-10-08T10:30:20Z")),
            backfilled_to: T("2026-10-01T00:00:00Z") });
        expect(r.read_state()).toBe(null);
        expect(r.status().reads).toBe(false);
    });

    test("split_rollup reads whole rolled-up minutes from the rollups, the rest raw", () => {
        const state = { covered_from: T("2026-10-08T00:00:00Z"), rolled_to: T("2026-10-08T10:30:00Z") };
        const out = split_rollup([
            [T("2026-10-07T23:59:30Z"), T("2026-10-08T01:00:10Z")],
            [T("2026-10-08T10:00:00Z"), T("2026-10-08T10:40:00Z")],
        ], state);
        expect(out.rollup.map(w => w.map(iso))).toEqual([
            ["2026-10-08T00:00:00.000Z", "2026-10-08T01:00:00.000Z"],
            ["2026-10-08T10:00:00.000Z", "2026-10-08T10:30:00.000Z"],
        ]);
        expect(out.raw.map(w => w.map(iso))).toEqual([
            ["2026-10-07T23:59:30.000Z", "2026-10-08T00:00:00.000Z"],
            ["2026-10-08T01:00:00.000Z", "2026-10-08T01:00:10.000Z"],
            ["2026-10-08T10:30:00.000Z", "2026-10-08T10:40:00.000Z"],
        ]);
        /* Before the backfill, and inside a minute: raw. */
        expect(split_rollup([[T("2026-10-07T10:00:00Z"), T("2026-10-07T11:00:00Z")]], state))
            .toEqual({ rollup: [], raw: [[T("2026-10-07T10:00:00Z"), T("2026-10-07T11:00:00Z")]] });
        expect(split_rollup([[T("2026-10-08T05:00:10Z"), T("2026-10-08T05:00:50Z")]], state).rollup)
            .toEqual([]);
    });

    test("rollup_groups keeps each group's devices on both halves", () => {
        const state = { covered_from: -Infinity, rolled_to: T("2026-10-08T10:00:00Z") };
        const g = { devices: ["a", "b"], windows: [[T("2026-10-08T09:00:00Z"), T("2026-10-08T10:05:00Z")]] };
        expect(rollup_groups([g], state)).toEqual([
            { devices: ["a", "b"], windows: [[T("2026-10-08T09:00:00Z"), T("2026-10-08T10:00:00Z")]], rollup: true },
            { devices: ["a", "b"], windows: [[T("2026-10-08T10:00:00Z"), T("2026-10-08T10:05:00Z")]] },
        ]);
        expect(rollup_groups([g], null)).toEqual([g]);
    });

    test("steps of a minute and longer read the rollups", () => {
        expect(["10s", "30s"].map(rollup_step)).toEqual([false, false]);
        expect(["1m", "5m", "15m", "30m", "1h", "6h", "1d", "1w"].every(rollup_step)).toBe(true);
        expect(floor_minute(T("2026-10-08T10:30:59.999Z"))).toBe(T("2026-10-08T10:30:00Z"));
        expect(ceil_minute(T("2026-10-08T10:30:00.001Z"))).toBe(T("2026-10-08T10:31:00Z"));
        expect(pieces([0, 2.5 * HOUR]).map(p => p[1] - p[0])).toEqual([HOUR, HOUR, HOUR / 2]);
    });
});


describe("GET v1/rollup/status", () => {
    function call(rollups, may_read_all) {
        const res = { body: null, code: null,
            status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
        const self = { seriesReader: { rollups }, may_read_all_devices: async () => may_read_all };
        return APIv1.prototype.rollup_status.call(self, { auth: "someone" }, res).then(() => res);
    }

    test("gives each store's state; the detail only to callers who may read every device", async () => {
        const main = make_rollup();
        const uns = make_rollup({ suffix: "uns" });
        await main.r.ensure();
        await uns.r.ensure();
        const open = await call({ sparkplug: main.r, uns: uns.r }, false);
        expect(open.code).toBe(200);
        expect(Object.keys(open.body).sort()).toEqual(["enabled", "error", "reads", "ready", "stale", "uns"]);
        expect(open.body.uns.ready).toBe(false);
        const full = await call({ sparkplug: main.r, uns: uns.r }, true);
        expect(full.body.bucket).toBe("acs_rollup");
        expect(full.body.uns.bucket).toBe("acs_rollup_uns");
        expect(full.body.task.name).toBe("acs-rollup");
    });

    test("a site with rollups off says so", async () => {
        expect((await call({}, true)).body).toEqual({ enabled: false });
    });
});

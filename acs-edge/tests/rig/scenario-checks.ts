/*
 * ACS Edge Agent
 * Cluster rig scenarios: the checks each device must pass, and the report
 * Copyright 2026 University of Sheffield
 *
 * scenario.ts gathers what the cluster shows for each rig device and
 * hands it here, so the checks run without a cluster in the tests.
 */

import { decode } from "../golden/capture.js";
import type { Captured, Metric } from "../golden/capture.js";
import type { DeviceSummary } from "./summary.js";

/* What the cluster showed for one rig device during a scenario. */
export interface Observation {
    /* <node>/<device>, as in the recording. */
    key:        string,
    summary:    DeviceSummary,
    /* The device's UUID, from the Directory's record of it. */
    uuid?:      string,
    /* The Directory's record of the device, or null if it has none. */
    directory?: { online: boolean, node_id: string, device_id: string } | null,
    /* UNS messages that named the device as their InstanceUUID. */
    uns:        number,
    /* What i3X's value read gave: null if the device is not an i3X
     * object, else the newest Good component timestamp (ms), if any.
     * i3X leaves out a device with no schema or no ISA-95 placement. */
    i3x?:       { newest_good?: number } | null,
    /* Values the historian gave through i3X for the device's
     * components over the scenario. */
    history?:   number,
}

/* known: a failure listed as expected, which does not fail the
 * scenario. */
export type Outcome = "pass" | "fail" | "skip" | "known";

export interface CheckResult {
    check:  string,
    outcome: Outcome,
    detail: string,
}

export interface DeviceResult {
    key:    string,
    checks: CheckResult[],
}

/* The checks in the order they run. A check that depends on one that
 * failed is skipped, so each failure is reported once. */
export const CHECKS = ["born", "values", "directory", "uns", "i3x", "historian"] as const;

const pass = (check: string, detail: string): CheckResult => ({ check, outcome: "pass", detail });
const fail = (check: string, detail: string): CheckResult => ({ check, outcome: "fail", detail });
const skip = (check: string, detail: string): CheckResult => ({ check, outcome: "skip", detail });

/* Judge one device. started is when the scenario began, in ms. */
export function judge_device (o: Observation, started: number): DeviceResult {
    const s = o.summary;
    const checks: CheckResult[] = [];

    checks.push(s.born
        ? pass("born", `${s.births} DBIRTH`)
        : fail("born", "no DBIRTH in the recording"));

    const got = s.read.filter(name => (s.metrics[name]?.values ?? 0) > 0);
    if (!s.born) checks.push(skip("values", "not born"));
    else if (s.read.length == 0) checks.push(skip("values", "the config reads no metrics"));
    else checks.push(got.length > 0
        ? pass("values", `${got.length}/${s.read.length} read metrics got values`)
        : fail("values", `none of ${s.read.length} read metrics got a value`));

    const d = o.directory;
    const [node, device] = o.key.split("/");
    if (!d || !o.uuid) {
        checks.push(fail("directory", "the Directory has no record of the device"));
        for (const c of ["uns", "i3x", "historian"])
            checks.push(skip(c, "no UUID for the device"));
        return { key: o.key, checks };
    }
    if (!d.online) checks.push(fail("directory", "the Directory has the device offline"));
    else if (d.node_id != node || d.device_id != device)
        checks.push(fail("directory", `the Directory has it at ${d.node_id}/${d.device_id}`));
    else checks.push(pass("directory", "online"));

    const has_values = checks.find(c => c.check == "values")?.outcome == "pass";
    if (!has_values) checks.push(skip("uns", "no values to publish"));
    else checks.push(o.uns > 0
        ? pass("uns", `${o.uns} messages`)
        : fail("uns", "no UNS message named the device"));

    if (!has_values) checks.push(skip("i3x", "no values to read"));
    else if (o.i3x === null)
        checks.push(skip("i3x", "i3X has no object (no schema or no ISA-95 placement)"));
    else if (o.i3x?.newest_good === undefined)
        checks.push(fail("i3x", "i3X gave no Good component value"));
    else if (o.i3x.newest_good < started)
        checks.push(fail("i3x", "i3X's newest Good value is older than the scenario"));
    else checks.push(pass("i3x", "a Good value from the scenario"));

    if (checks.find(c => c.check == "i3x")?.outcome != "pass")
        checks.push(skip("historian", "i3X has no value for the device"));
    else checks.push((o.history ?? 0) > 0
        ? pass("historian", `${o.history} values`)
        : fail("historian", "the historian has no values from the scenario"));

    return { key: o.key, checks };
}

export interface ScenarioResult {
    scenario:   string,
    started:    string,
    seconds:    number,
    devices:    DeviceResult[],
    passed:     boolean,
}

/* known holds "<node>/<device> <check>" for failures to expect. */
export function judge (scenario: string, obs: Observation[], started: number,
    seconds: number, known: Set<string> = new Set()): ScenarioResult
{
    const devices = obs.map(o => judge_device(o, started))
        .map(d => ({ ...d, checks: d.checks.map(c =>
            c.outcome == "fail" && known.has(`${d.key} ${c.check}`)
                ? { ...c, outcome: "known" as Outcome } : c) }))
        .sort((a, b) => a.key.localeCompare(b.key));
    return {
        scenario, seconds,
        started: new Date(started).toISOString(),
        devices,
        passed: devices.length > 0
            && devices.every(d => d.checks.every(c => c.outcome != "fail")),
    };
}

/* The report: a count per check, then each failure. */
export function report (r: ScenarioResult): string {
    const lines = [`Scenario ${r.scenario}: ${r.devices.length} devices, ${r.seconds} s from ${r.started}`];
    /* The checks the devices had, in order: CHECKS, or OUTAGE_CHECKS
     * for the two-connections scenario. */
    const names: readonly string[] = r.devices.length
        ? [...new Set(r.devices.flatMap(d => d.checks.map(c => c.check)))] : CHECKS;
    const width = Math.max(10, ...names.map(n => n.length));
    for (const check of names) {
        const n = (o: Outcome) => r.devices.filter(d =>
            d.checks.find(c => c.check == check)?.outcome == o).length;
        const k = n("known") ? `, ${n("known")} known` : "";
        lines.push(`  ${check.padEnd(width)} ${n("pass")} pass, ${n("fail")} fail${k}, ${n("skip")} skipped`);
    }
    const failures = r.devices.flatMap(d => d.checks
        .filter(c => c.outcome == "fail" || c.outcome == "known")
        .map(c => `  ${c.outcome == "fail" ? "FAIL" : "KNOWN"} ${d.key} ${c.check}: ${c.detail}`));
    if (r.devices.length == 0) lines.push("  FAIL no rig devices were found");
    lines.push(...failures);
    lines.push(r.passed ? "PASS" : "FAIL");
    return lines.join("\n");
}

/* The two-connections scenario: one device that reads through two
 * connections, each connection's mock stopped in turn and started
 * again. See section 8 of
 * docs/design/2026-12-01-multiple-connections-design.md. */

/* What one connection's outage looked like on the device, from the
 * recording of that stage. */
export interface OutageObservation {
    /* <node>/<device>. */
    key:        string,
    /* The connection stopped: its rig id. */
    connection: string,
    /* DDEATH and DBIRTH of the device from the stop until the end of
     * the stage. */
    deaths:     number,
    births:     number,
    /* The device's metrics that read through the stopped connection,
     * and how many of them were published as null while it was down. */
    stopped_metrics: number,
    nulled:     number,
    /* Values of the connection's alert Active metric during the stage,
     * in order. */
    alert:      boolean[],
    /* Values the device's other connection delivered while this one
     * was down. */
    others:     number,
    /* Values the stopped connection's metrics got after it started
     * again. */
    recovered:  number,
}

/* The checks of one outage, in order. */
export const OUTAGE_CHECKS = [
    "stays alive", "nulls", "alert raised", "others deliver", "recovers", "alert cleared",
] as const;

/* Judge one connection's outage. */
export function judge_outage (o: OutageObservation): DeviceResult {
    const checks: CheckResult[] = [];
    const key = `${o.key} (${o.connection} stopped)`;

    checks.push(o.deaths == 0 && o.births == 0
        ? pass("stays alive", "no DDEATH and no DBIRTH")
        : fail("stays alive", `${o.deaths} DDEATH and ${o.births} DBIRTH`));

    if (o.stopped_metrics == 0)
        checks.push(fail("nulls", "the device reads nothing through the connection"));
    else checks.push(o.nulled == o.stopped_metrics
        ? pass("nulls", `${o.nulled} metrics published as null`)
        : fail("nulls", `${o.nulled} of ${o.stopped_metrics} metrics published as null`));

    const raised = o.alert.indexOf(true);
    checks.push(raised >= 0
        ? pass("alert raised", "Active went true")
        : fail("alert raised", "Active never went true"));

    checks.push(o.others > 0
        ? pass("others deliver", `${o.others} values from the other connection`)
        : fail("others deliver", "the other connection delivered nothing"));

    checks.push(o.recovered > 0
        ? pass("recovers", `${o.recovered} values after the connection started`)
        : fail("recovers", "no value after the connection started"));

    if (raised < 0) checks.push(skip("alert cleared", "the alert was never raised"));
    else checks.push(o.alert.slice(raised).includes(false)
        ? pass("alert cleared", "Active went false again")
        : fail("alert cleared", "Active stayed true"));

    return { key, checks };
}

/* One stage of the scenario: when the connection was stopped, when it
 * was started again, and when the stage's recording ended, in ms. */
export interface OutageStage {
    key:        string,
    /* The connection's rig id, its UUID and its driver id. */
    connection: string,
    uuid:       string,
    driver_id:  string,
    stopped:    number,
    restarted:  number,
    ended:      number,
}

/* Work out an outage from what the device published. `messages` is
 * the whole recording, from the device's first birth, so every alias
 * is known. A metric is on the stopped connection when its latest
 * birth gives that connection's UUID as its `connection` property. */
export function observe_outage (messages: Captured[], stage: OutageStage): OutageObservation {
    const [, device] = stage.key.split("/");
    const in_stage = (at: number) => at >= stage.stopped && at <= stage.ended;
    const count = (kind: string) => messages
        .filter(m => m.kind == kind && m.device == device && in_stage(m.at)).length;

    /* The DDATA that arrived between from and to, decoded with the
     * births before them so their aliases are known. Arrival times
     * are used because a metric need not carry a timestamp. */
    const window = (from: number, to: number) => decode(messages.filter(m =>
        (m.at >= from && m.at <= to)
        || (m.at < from && (m.kind == "NBIRTH" || m.kind == "DBIRTH")))).data;

    const births = decode(messages.filter(m => m.at <= stage.ended))
        .births.get(`DBIRTH ${device}`) ?? [];
    const birth = births[births.length - 1] ?? [];
    const conn_of = (m: Metric) => {
        try { return JSON.parse(m.props ?? "{}")?.connection?.value; }
        catch { return undefined; }
    };
    const mine = new Set(birth.filter(m => conn_of(m) == stage.uuid).map(m => m.name));
    const others = new Set(birth
        .filter(m => conn_of(m) && conn_of(m) != stage.uuid).map(m => m.name));
    const values = (names: Set<string>, data: Map<string, Metric[]>) => [...names]
        .flatMap(n => data.get(`${device}/${n}`) ?? []);

    const down = window(stage.stopped, stage.restarted);
    const after = window(stage.restarted, stage.ended);
    const nulled = new Set(values(mine, down)
        .filter(m => m.value == "null").map(m => m.name));
    const alert = (window(stage.stopped, stage.ended)
        .get(`${device}/Alerts/Connection/${stage.driver_id}/Active`) ?? [])
        .map(m => m.value == "true");

    return {
        key:        stage.key,
        connection: stage.connection,
        deaths:     count("DDEATH"),
        births:     count("DBIRTH"),
        stopped_metrics: mine.size,
        nulled:     nulled.size,
        alert,
        others:     values(others, down).filter(m => m.value != "null").length,
        recovered:  values(mine, after).filter(m => m.value != "null").length,
    };
}

/* Judge every outage of the scenario. known holds "<key> <check>" for
 * failures to expect, where key is "<node>/<device> (<id> stopped)". */
export function judge_outages (scenario: string, outages: OutageObservation[],
    started: number, seconds: number, known: Set<string> = new Set()): ScenarioResult
{
    const devices = outages.map(judge_outage)
        .map(d => ({ ...d, checks: d.checks.map(c =>
            c.outcome == "fail" && known.has(`${d.key} ${c.check}`)
                ? { ...c, outcome: "known" as Outcome } : c) }));
    return {
        scenario, seconds,
        started: new Date(started).toISOString(),
        devices,
        passed: devices.length > 0
            && devices.every(d => d.checks.every(c => c.outcome != "fail")),
    };
}

/* The preferred-source scenario: a device whose metrics have a
 * preferred source on a second rig connection, that connection's mock
 * stopped and started again. See
 * docs/design/2026-12-10-preferred-source-design.md. */

/* The times of the scenario's stages, in ms. */
export interface PreferredStage {
    /* <node>/<device>. */
    key:        string,
    /* The preferred connection: its rig id, its UUID and its driver id. */
    connection: string,
    uuid:       string,
    driver_id:  string,
    /* When the scenario started recording, when the mock was stopped,
     * when it was started again and when the recording ended. */
    started:    number,
    stopped:    number,
    restarted:  number,
    ended:      number,
}

/* What the device published during the scenario. */
export interface PreferredObservation {
    key:        string,
    connection: string,
    /* DDEATH and DBIRTH of the device after the stop. */
    deaths:     number,
    births:     number,
    /* The metrics whose latest birth names the connection as their
     * preferred source. */
    metrics:    number,
    /* The values of the "in use" metric, in order, with the stage each
     * arrived in. */
    in_use:     { value: boolean, stage: "before" | "stopped" | "restarted" }[],
    /* Values of the metrics while the preferred source was in use
     * before the stop, and after the return. */
    captured:   number,
    after_return: number,
    /* Values of the metrics published as null. */
    nulls:      number,
    /* Values of a metric whose timestamp was not later than the one
     * before it (section 7.4). */
    out_of_order: number,
    /* Values of the connection's Fault metric, in order. */
    faults:     string[],
    /* Whether the device published a connection alert for the
     * preferred connection, which a preferred-only connection has not. */
    connection_alert: boolean,
}

export const PREFERRED_CHECKS = [
    "takes over", "stays alive", "returns", "no nulls", "ordinary delivers",
    "takes over again", "in order", "no connection alert", "no fault",
] as const;

/* Work out the scenario from the device's Sparkplug output. */
export function observe_preferred (messages: Captured[], stage: PreferredStage): PreferredObservation {
    const [, device] = stage.key.split("/");
    const mine = messages.filter(m => m.at <= stage.ended);
    const out = decode(mine);
    const births = out.births.get(`DBIRTH ${device}`) ?? [];
    const birth = births[births.length - 1] ?? [];
    const pref_of = (m: Metric) => {
        try { return JSON.parse(m.props ?? "{}")?.preferredConnection?.value; }
        catch { return undefined; }
    };
    const names = birth.filter(m => pref_of(m) == stage.uuid).map(m => m.name);
    const in_use_name = `Preferred_Source/${stage.driver_id}/In_Use`;

    /* Each DDATA metric with the time its message arrived. */
    const timeline: { at: number, m: Metric }[] = [];
    for (const msg of mine) {
        if (msg.kind != "DDATA" || msg.device != device) continue;
        const one = decode([...mine.filter(b => b.at <= msg.at
            && (b.kind == "NBIRTH" || b.kind == "DBIRTH")), msg]);
        for (const [k, list] of one.data)
            if (k.startsWith(`${device}/`))
                for (const m of list) timeline.push({ at: msg.at, m });
    }
    const stage_of = (at: number) => at < stage.stopped ? "before" as const
        : at < stage.restarted ? "stopped" as const : "restarted" as const;
    const in_use = timeline.filter(x => x.m.name == in_use_name)
        .map(x => ({ value: x.m.value == "true", stage: stage_of(x.at) }));

    const values = timeline.filter(x => names.includes(x.m.name));
    const first_true = timeline.find(x => x.m.name == in_use_name && x.m.value == "true")?.at;
    const returned = timeline.find(x => x.m.name == in_use_name && x.m.value == "false"
        && x.at >= stage.stopped)?.at;
    let out_of_order = 0;
    const last = new Map<string, bigint>();
    for (const { m } of values) {
        const prev = last.get(m.name);
        if (prev !== undefined && m.ts_ns <= prev) out_of_order++;
        last.set(m.name, m.ts_ns);
    }
    const count = (kind: string) => mine.filter(m => m.kind == kind && m.device == device
        && m.at >= stage.stopped).length;

    return {
        key:        stage.key,
        connection: stage.connection,
        deaths:     count("DDEATH"),
        births:     count("DBIRTH"),
        metrics:    names.length,
        in_use,
        captured:   first_true === undefined ? 0 : values
            .filter(x => x.at >= first_true && x.at < stage.stopped && x.m.value != "null").length,
        after_return: returned === undefined ? 0 : values
            .filter(x => x.at > returned && x.at < stage.restarted && x.m.value != "null").length,
        nulls:      values.filter(x => x.m.value == "null").length,
        out_of_order,
        faults:     timeline.filter(x => x.m.name == `Preferred_Source/${stage.driver_id}/Fault`)
            .map(x => JSON.parse(x.m.value)),
        connection_alert: birth.some(m =>
            m.name.startsWith(`Alerts/Connection/${stage.driver_id}/`)),
    };
}

/* Judge the scenario for one device. */
export function judge_preferred (o: PreferredObservation): DeviceResult {
    const checks: CheckResult[] = [];
    const key = `${o.key} (preferred ${o.connection})`;
    const before = o.in_use.filter(u => u.stage == "before");
    const stopped = o.in_use.filter(u => u.stage == "stopped");
    const restarted = o.in_use.filter(u => u.stage == "restarted");

    if (o.metrics == 0)
        checks.push(fail("takes over", "no metric of the device has the connection as its preferred source"));
    else checks.push(before.some(u => u.value) && o.captured > 0
        ? pass("takes over", `In_Use went true and ${o.captured} values came from the capture`)
        : fail("takes over", before.some(u => u.value)
            ? "In_Use went true but no value came"
            : "In_Use never went true while the stream ran"));

    checks.push(o.deaths == 0 && o.births == 0
        ? pass("stays alive", "no DDEATH and no DBIRTH after the stream stopped")
        : fail("stays alive", `${o.deaths} DDEATH and ${o.births} DBIRTH after the stream stopped`));

    const back = stopped.some(u => !u.value);
    checks.push(back
        ? pass("returns", "In_Use went false once the stream stopped")
        : fail("returns", "In_Use did not go false after the stream stopped"));

    checks.push(o.nulls == 0
        ? pass("no nulls", "no metric with a preferred source was null")
        : fail("no nulls", `${o.nulls} null values`));

    if (!back) checks.push(skip("ordinary delivers", "the metrics never returned"));
    else checks.push(o.after_return > 0
        ? pass("ordinary delivers", `${o.after_return} values from the ordinary source after the return`)
        : fail("ordinary delivers", "no value from the ordinary source after the return"));

    checks.push(restarted.some(u => u.value)
        ? pass("takes over again", "In_Use went true when the stream started again")
        : fail("takes over again", "In_Use stayed false after the stream started again"));

    checks.push(o.out_of_order == 0
        ? pass("in order", "every value was later than the one before it")
        : fail("in order", `${o.out_of_order} values were not later than the one before them`));

    checks.push(!o.connection_alert
        ? pass("no connection alert", "the preferred-only connection has no connection alert")
        : fail("no connection alert", "the device has a connection alert for the preferred connection"));

    const faults = o.faults.filter(f => f != "None");
    checks.push(faults.length == 0
        ? pass("no fault", "Fault stayed None")
        : fail("no fault", `Fault was ${[...new Set(faults)].join(", ")}`));

    return { key, checks };
}

/* Judge the scenario. known holds "<key> <check>" for failures to
 * expect, where key is "<node>/<device> (preferred <id>)". */
export function judge_preferred_devices (scenario: string, obs: PreferredObservation[],
    started: number, seconds: number, known: Set<string> = new Set()): ScenarioResult
{
    const devices = obs.map(judge_preferred)
        .map(d => ({ ...d, checks: d.checks.map(c =>
            c.outcome == "fail" && known.has(`${d.key} ${c.check}`)
                ? { ...c, outcome: "known" as Outcome } : c) }));
    return {
        scenario, seconds,
        started: new Date(started).toISOString(),
        devices,
        passed: devices.length > 0
            && devices.every(d => d.checks.every(c => c.outcome != "fail")),
    };
}

/* The derived-metrics scenario: devices with rules, their results on
 * the wire and in each consumer. See derived.ts for the rules and
 * docs/design/2026-12-01-derived-metrics-design.md for what they must
 * do. */

/* A rule device as the scenario finds it in its Edge Agent config. */
export interface RuleDevice {
    /* <node>/<device>. */
    key:        string,
    /* Each derived metric: its kind and group, the metric it scales
     * if it scales one metric input, and whether it scales a direct
     * read instead. */
    metrics:    { name: string, kind: string, group?: string, input?: string,
        scale?: number, direct?: boolean }[],
}

/* What the cluster showed for one rule device. */
export interface DerivedObservation {
    key:        string,
    /* Births of the device, and for each derived metric in the latest
     * one whether it had derived true and a derivedRev of 12 hex
     * digits. */
    births:     number,
    birth:      { [name: string]: { derived: boolean, rev: boolean } },
    /* Values that were not null, per derived metric. */
    values:     { [name: string]: number },
    /* Scaled results compared with their input at the same timestamp. */
    scaled:     { agree: number, differ: number },
    /* The direct read result compared with the metric input result at
     * the same timestamp. */
    direct:     { agree: number, differ: number },
    /* Group members, the timestamps any of them was published at, and
     * how many of those had every member. */
    group:      { members: number, stamps: number, whole: number },
    /* Boolean values of the state rules. */
    states:     number,
    /* The Directory's record, UNS messages per derived metric, i3X's
     * newest Good timestamp (ms) per derived metric, and the
     * historian's values per derived metric. */
    directory?: { online: boolean } | null,
    uns:        { [name: string]: number },
    i3x?:       { [name: string]: number | undefined } | null,
    history?:   { [name: string]: number },
}

export const DERIVED_CHECKS = [
    "born", "birth properties", "values", "scale", "direct read", "group", "state",
    "directory", "uns", "i3x", "historian",
] as const;

/* Read a rule device's derived metrics from its Sparkplug output. */
export function observe_derived (messages: Captured[], dev: RuleDevice): DerivedObservation {
    const [, device] = dev.key.split("/");
    const out = decode(messages.filter(m => m.device === undefined || m.device == device));
    const births = out.births.get(`DBIRTH ${device}`) ?? [];
    const birth = births[births.length - 1] ?? [];
    const props = (m: Metric) => {
        try { return JSON.parse(m.props ?? "{}") ?? {}; }
        catch { return {}; }
    };
    const series = (name: string) => out.data.get(`${device}/${name}`) ?? [];
    const good = (name: string) => series(name).filter(m => m.value != "null");
    const at = (name: string) => new Map(good(name).map(m => [m.ts_ns, Number(m.value)]));
    const close = (a: number, b: number) =>
        Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

    const obs: DerivedObservation = {
        key: dev.key, births: out.counts.get(`DBIRTH ${device}`) ?? 0,
        birth: {}, values: {}, scaled: { agree: 0, differ: 0 },
        direct: { agree: 0, differ: 0 }, group: { members: 0, stamps: 0, whole: 0 },
        states: 0, uns: {},
    };

    for (const m of dev.metrics) {
        const b = birth.find(x => x.name == m.name);
        if (b) {
            const p = props(b);
            obs.birth[m.name] = {
                derived: p.derived?.value === true,
                rev: /^[0-9a-f]{12}$/.test(String(p.derivedRev?.value ?? "")),
            };
        }
        /* A result that does not change after the birth is sent only
         * in the birth, by report by exception, so a value there
         * counts. */
        const born = b && b.value != "null" && b.value != null ? [b] : [];
        obs.values[m.name] = born.length + good(m.name).length;
        if (m.kind == "Formula")
            obs.states += [...born, ...good(m.name)]
                .filter(x => x.value == "true" || x.value == "false").length;
        if (m.input && m.scale !== undefined) {
            const input = at(m.input);
            for (const [ts, v] of at(m.name)) {
                const x = input.get(ts);
                if (x === undefined) continue;
                if (close(v, x * m.scale)) obs.scaled.agree++;
                else obs.scaled.differ++;
            }
        }
    }

    /* The direct read result against the metric input result with the
     * same scale. */
    const direct = dev.metrics.find(m => m.direct);
    const metric = direct && dev.metrics.find(m => m.input && !m.group && m.scale == direct.scale);
    if (metric && direct) {
        const a = at(metric.name);
        for (const [ts, v] of at(direct.name)) {
            const x = a.get(ts);
            if (x === undefined) continue;
            if (close(v, x)) obs.direct.agree++;
            else obs.direct.differ++;
        }
    }

    /* A group is published whole: each timestamp of any member has a
     * value for every member. */
    const groups = new Map<string, string[]>();
    for (const m of dev.metrics)
        if (m.group) groups.set(m.group, [...groups.get(m.group) ?? [], m.name]);
    for (const members of groups.values()) {
        obs.group.members += members.length;
        const stamps = new Map<bigint, number>();
        for (const n of members)
            for (const ts of new Set(series(n).map(x => x.ts_ns)))
                stamps.set(ts, (stamps.get(ts) ?? 0) + 1);
        obs.group.stamps += stamps.size;
        obs.group.whole += [...stamps.values()].filter(c => c == members.length).length;
    }
    return obs;
}

/* Judge one rule device. started is when the scenario began, in ms. */
export function judge_derived (o: DerivedObservation, dev: RuleDevice, started: number): DeviceResult {
    const checks: CheckResult[] = [];
    const names = dev.metrics.map(m => m.name);
    const total = (x: { agree: number, differ: number }) => x.agree + x.differ;
    const sum = (x: { [k: string]: number }) => Object.values(x).reduce((a, b) => a + b, 0);

    checks.push(o.births > 0
        ? pass("born", `${o.births} DBIRTH`)
        : fail("born", "no DBIRTH in the recording"));

    const missing = names.filter(n => !o.birth[n]);
    const unmarked = names.filter(n => o.birth[n] && !(o.birth[n].derived && o.birth[n].rev));
    if (!o.births) checks.push(skip("birth properties", "not born"));
    else if (missing.length)
        checks.push(fail("birth properties", `not in the birth: ${missing.join(", ")}`));
    else checks.push(unmarked.length
        ? fail("birth properties", `no derived and derivedRev: ${unmarked.join(", ")}`)
        : pass("birth properties", `${names.length} metrics with derived and derivedRev`));

    const valueless = names.filter(n => !o.values[n]);
    checks.push(valueless.length
        ? fail("values", `no value: ${valueless.join(", ")}`)
        : pass("values", `each of ${names.length} metrics got values`));

    if (!dev.metrics.some(m => m.input)) checks.push(skip("scale", "no scaled metric input"));
    else if (!total(o.scaled)) checks.push(fail("scale", "no result at the timestamp of its input"));
    else checks.push(o.scaled.differ
        ? fail("scale", `${o.scaled.differ} of ${total(o.scaled)} results are not the input times the scale`)
        : pass("scale", `${o.scaled.agree} results match their input`));

    if (!dev.metrics.some(m => m.direct)) checks.push(skip("direct read", "no direct read"));
    else if (!total(o.direct))
        checks.push(fail("direct read", "no direct read result at the timestamp of the metric input's"));
    else checks.push(o.direct.differ
        ? fail("direct read", `${o.direct.differ} of ${total(o.direct)} direct read results differ`)
        : pass("direct read", `${o.direct.agree} direct read results agree with the metric input's`));

    if (!o.group.members) checks.push(skip("group", "no group"));
    else if (!o.group.stamps) checks.push(fail("group", "no group member was published"));
    else checks.push(o.group.whole == o.group.stamps
        ? pass("group", `${o.group.stamps} sets, each whole with one timestamp`)
        : fail("group", `${o.group.stamps - o.group.whole} of ${o.group.stamps} sets were not whole`));

    if (!dev.metrics.some(m => m.kind == "Formula")) checks.push(skip("state", "no state rule"));
    else checks.push(o.states > 0
        ? pass("state", `${o.states} Boolean values`)
        : fail("state", "no Boolean value"));

    if (!o.directory) checks.push(fail("directory", "the Directory has no record of the device"));
    else checks.push(o.directory.online ? pass("directory", "online")
        : fail("directory", "the Directory has the device offline"));

    const valued = names.filter(n => o.values[n]);
    const quiet = valued.filter(n => !o.uns[n]);
    if (!valued.length) checks.push(skip("uns", "no values to publish"));
    else checks.push(quiet.length
        ? fail("uns", `no UNS message for ${quiet.join(", ")}`)
        : pass("uns", `${sum(o.uns)} messages`));

    if (!valued.length) checks.push(skip("i3x", "no values to read"));
    else if (!o.i3x)
        checks.push(skip("i3x", "i3X has no object (no schema or no ISA-95 placement)"));
    else {
        const stale = valued.filter(n => !((o.i3x![n] ?? 0) >= started));
        checks.push(stale.length
            ? fail("i3x", `no Good value from the scenario for ${stale.join(", ")}`)
            : pass("i3x", "a Good value from the scenario for each"));
    }

    if (checks.find(c => c.check == "i3x")?.outcome != "pass")
        checks.push(skip("historian", "i3X has no value for the metrics"));
    else {
        const none = valued.filter(n => !(o.history?.[n] ?? 0));
        checks.push(none.length
            ? fail("historian", `no values from the scenario for ${none.join(", ")}`)
            : pass("historian", `${sum(o.history ?? {})} values`));
    }
    return { key: o.key, checks };
}

/* Judge every rule device of the scenario. */
export function judge_derived_devices (scenario: string, obs: DerivedObservation[],
    devices: RuleDevice[], started: number, seconds: number,
    known: Set<string> = new Set()): ScenarioResult
{
    const results = obs.map(o => judge_derived(o, devices.find(d => d.key == o.key)!, started))
        .map(d => ({ ...d, checks: d.checks.map(c =>
            c.outcome == "fail" && known.has(`${d.key} ${c.check}`)
                ? { ...c, outcome: "known" as Outcome } : c) }))
        .sort((a, b) => a.key.localeCompare(b.key));
    return {
        scenario, seconds,
        started: new Date(started).toISOString(),
        devices: results,
        passed: results.length > 0
            && results.every(d => d.checks.every(c => c.outcome != "fail")),
    };
}

/* Whether a rule device has shown enough on the wire to judge: born,
 * a value for each derived metric, and a whole set of each group. */
export function derived_ready (o: DerivedObservation, dev: RuleDevice): boolean {
    return o.births > 0 && dev.metrics.every(m => (o.values[m.name] ?? 0) > 0)
        && (o.group.members == 0 || o.group.whole > 0);
}

/* The scenario's view of each rule in a device's config. */
export function rule_device (key: string, metrics: { name: string, rule: any }[]): RuleDevice {
    return {
        key,
        metrics: metrics.map(({ name, rule }) => {
            const inputs = Object.values(rule?.Inputs ?? {}) as any[];
            const one = inputs.length == 1 ? inputs[0] : undefined;
            const scale = typeof rule?.Scale == "number" ? rule.Scale : 1;
            return {
                name, kind: String(rule?.Kind),
                ...(typeof rule?.Group == "string" ? { group: rule.Group } : {}),
                ...(rule?.Kind == "Scale" && typeof one?.Metric == "string"
                    ? { input: one.Metric, scale } : {}),
                ...(rule?.Kind == "Scale" && typeof one?.Address == "string"
                    ? { direct: true, scale } : {}),
            };
        }),
    };
}

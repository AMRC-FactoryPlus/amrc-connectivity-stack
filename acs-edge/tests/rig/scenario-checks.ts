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

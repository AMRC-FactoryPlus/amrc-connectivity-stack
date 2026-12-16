/*
 * ACS Edge Agent
 * Cluster rig scenarios: the checks each device must pass, and the report
 * Copyright 2026 University of Sheffield
 *
 * scenario.ts gathers what the cluster shows for each rig device and
 * hands it here, so the checks run without a cluster in the tests.
 */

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
    for (const check of CHECKS) {
        const n = (o: Outcome) => r.devices.filter(d =>
            d.checks.find(c => c.check == check)?.outcome == o).length;
        const k = n("known") ? `, ${n("known")} known` : "";
        lines.push(`  ${check.padEnd(10)} ${n("pass")} pass, ${n("fail")} fail${k}, ${n("skip")} skipped`);
    }
    const failures = r.devices.flatMap(d => d.checks
        .filter(c => c.outcome == "fail" || c.outcome == "known")
        .map(c => `  ${c.outcome == "fail" ? "FAIL" : "KNOWN"} ${d.key} ${c.check}: ${c.detail}`));
    if (r.devices.length == 0) lines.push("  FAIL no rig devices were found");
    lines.push(...failures);
    lines.push(r.passed ? "PASS" : "FAIL");
    return lines.join("\n");
}

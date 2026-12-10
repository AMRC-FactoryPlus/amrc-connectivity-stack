/*
 * ACS Edge Agent
 * Cluster rig scenarios: the checks pass a device the whole stack
 * shows, and fail each way a device can go missing
 * Copyright 2026 University of Sheffield
 */

import type { DeviceSummary } from "./summary";
import { judge, judge_device, Observation, report } from "./scenario-checks";

const STARTED = Date.UTC(2026, 11, 10, 12, 0, 0);

function summary (over: Partial<DeviceSummary> = {}): DeviceSummary {
    return {
        node: "Rig_A", device: "Dev", connection: "c", protocol: "OPC UA",
        births: 1, deaths: 0, ddata: 60, ddata_per_s: 1, longest_gap_s: 1.2,
        born: true,
        metrics: { Temp: { type: "Double", values: 60, distinct: 40 } as any },
        read: ["Temp"],
        ...over,
    };
}

/* A device that the whole stack shows. */
function good (over: Partial<Observation> = {}): Observation {
    return {
        key: "Rig_A/Dev", summary: summary(), uuid: "u-1",
        directory: { online: true, node_id: "Rig_A", device_id: "Dev" },
        uns: 60, i3x: { newest_good: STARTED + 290_000 }, history: 300,
        ...over,
    };
}

const outcomes = (o: Observation) => Object.fromEntries(
    judge_device(o, STARTED).checks.map(c => [c.check, c.outcome]));

test("a device the whole stack shows passes every check", () => {
    expect(outcomes(good())).toEqual({
        born: "pass", values: "pass", directory: "pass",
        uns: "pass", i3x: "pass", historian: "pass",
    });
});

test.each<[string, Partial<Observation>, { [c: string]: string }]>([
    ["never born", { summary: summary({ born: false, births: 0 }) },
        { born: "fail", values: "skip", uns: "skip", i3x: "skip", historian: "skip" }],
    ["born with no values", { summary: summary({ metrics: { Temp: { type: "Double", values: 0, distinct: 0 } as any } }) },
        { values: "fail", uns: "skip", i3x: "skip", historian: "skip" }],
    ["not in the Directory", { directory: null }, { directory: "fail", uns: "skip" }],
    ["offline in the Directory", { directory: { online: false, node_id: "Rig_A", device_id: "Dev" } },
        { directory: "fail" }],
    ["at another address in the Directory", { directory: { online: true, node_id: "Rig_B", device_id: "Dev" } },
        { directory: "fail" }],
    ["missing from the UNS", { uns: 0 }, { uns: "fail" }],
    ["not an i3X object", { i3x: null }, { i3x: "skip", historian: "skip" }],
    ["with no Good value in i3X", { i3x: {} }, { i3x: "fail", historian: "skip" }],
    ["with only an old value in i3X", { i3x: { newest_good: STARTED - 1 } },
        { i3x: "fail", historian: "skip" }],
    ["missing from the historian", { history: 0 }, { historian: "fail" }],
])("a device %s fails or skips that check", (_, over, want) => {
    expect(outcomes(good(over))).toMatchObject(want);
});

test("a device that reads nothing skips the value checks but is still checked in the Directory", () => {
    expect(outcomes(good({ summary: summary({ read: [], metrics: {} }) }))).toEqual({
        born: "pass", values: "skip", directory: "pass",
        uns: "skip", i3x: "skip", historian: "skip",
    });
});

test("a device the Directory does not know fails that check once, and skips the rest", () => {
    expect(outcomes(good({ uuid: undefined, directory: null }))).toEqual({
        born: "pass", values: "pass", directory: "fail",
        uns: "skip", i3x: "skip", historian: "skip",
    });
});

test("a scenario passes only with devices and no failure, and reports each failure", () => {
    const ok = judge("baseline", [good()], STARTED, 300);
    expect(ok.passed).toBe(true);
    expect(report(ok)).toMatch(/PASS$/);

    const bad = judge("baseline", [good(), good({ key: "Rig_A/Other", uns: 0 })], STARTED, 300);
    expect(bad.passed).toBe(false);
    const text = report(bad);
    expect(text).toContain("FAIL Rig_A/Other uns: no UNS message named the device");
    expect(text).toContain("uns        1 pass, 1 fail, 0 skipped");
    expect(text).toMatch(/FAIL$/);

    const none = judge("baseline", [], STARTED, 300);
    expect(none.passed).toBe(false);
    expect(report(none)).toContain("no rig devices were found");
});

test("a known failure is reported but does not fail the scenario", () => {
    const r = judge("baseline", [good({ uns: 0 })], STARTED, 300, new Set(["Rig_A/Dev uns"]));
    expect(r.passed).toBe(true);
    const text = report(r);
    expect(text).toContain("uns        0 pass, 0 fail, 1 known, 0 skipped");
    expect(text).toContain("KNOWN Rig_A/Dev uns: no UNS message named the device");
    expect(judge("baseline", [good({ uns: 0 })], STARTED, 300, new Set(["Rig_A/Dev i3x"])).passed)
        .toBe(false);
});

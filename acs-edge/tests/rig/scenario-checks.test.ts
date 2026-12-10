/*
 * ACS Edge Agent
 * Cluster rig scenarios: the checks pass a device the whole stack
 * shows, and fail each way a device can go missing
 * Copyright 2026 University of Sheffield
 */

import * as sparkplug from "sparkplug-payload";

import type { Captured } from "../golden/capture";
import type { DeviceSummary } from "./summary";
import {
    judge, judge_device, judge_outage, judge_outages, Observation, observe_outage,
    OutageObservation, report,
} from "./scenario-checks";

const SpB = sparkplug.get("spBv1.0")!;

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

describe("two connections", () => {
    /* An outage that went as the design says. */
    const fine = (over: Partial<OutageObservation> = {}): OutageObservation => ({
        key: "Rig_A/Dev", connection: "opcua-1",
        deaths: 0, births: 0, stopped_metrics: 2, nulled: 2,
        alert: [true, false], others: 30, recovered: 4,
        ...over,
    });
    const outage = (o: OutageObservation) => Object.fromEntries(
        judge_outage(o).checks.map(c => [c.check, c.outcome]));

    test("an outage that went as designed passes every check", () => {
        expect(outage(fine())).toEqual({
            "stays alive": "pass", "nulls": "pass", "alert raised": "pass",
            "others deliver": "pass", "recovers": "pass", "alert cleared": "pass",
        });
        expect(judge_outage(fine()).key).toBe("Rig_A/Dev (opcua-1 stopped)");
    });

    test.each<[string, Partial<OutageObservation>, { [c: string]: string }]>([
        ["the device died", { deaths: 1 }, { "stays alive": "fail" }],
        ["the device was born again", { births: 1 }, { "stays alive": "fail" }],
        ["some metrics were not nulled", { nulled: 1 }, { nulls: "fail" }],
        ["nothing reads through the connection", { stopped_metrics: 0, nulled: 0 },
            { nulls: "fail" }],
        ["the alert was never raised", { alert: [false] },
            { "alert raised": "fail", "alert cleared": "skip" }],
        ["the other connection went quiet", { others: 0 }, { "others deliver": "fail" }],
        ["the connection never came back", { recovered: 0 }, { recovers: "fail" }],
        ["the alert stayed raised", { alert: [false, true] }, { "alert cleared": "fail" }],
    ])("an outage where %s fails that check", (_, over, want) => {
        expect(outage(fine(over))).toMatchObject(want);
    });

    test("the scenario passes only with outages and no failure, and the report names its checks", () => {
        const ok = judge_outages("two-connections",
            [fine(), fine({ connection: "opcua-2" })], STARTED, 200);
        expect(ok.passed).toBe(true);
        expect(report(ok)).toContain("alert cleared  2 pass, 0 fail, 0 skipped");

        const bad = judge_outages("two-connections", [fine({ deaths: 1 })], STARTED, 200);
        expect(bad.passed).toBe(false);
        expect(report(bad)).toContain(
            "FAIL Rig_A/Dev (opcua-1 stopped) stays alive: 1 DDEATH and 0 DBIRTH");

        expect(judge_outages("two-connections", [], STARTED, 200).passed).toBe(false);
        expect(judge_outages("two-connections", [fine({ deaths: 1 })], STARTED, 200,
            new Set(["Rig_A/Dev (opcua-1 stopped) stays alive"])).passed).toBe(true);
    });

    /* A recording of a device on two connections, A and B, with A
     * stopped at 10 s and started again at 20 s. */
    const A = "11111111-1111-4111-8111-111111111111";
    const B = "22222222-2222-4222-8222-222222222222";
    const ACTIVE = "Alerts/Connection/conn-a/Active";
    const msg = (kind: string, at: number, metrics: any[]): Captured => ({
        kind: kind as any, device: kind == "NBIRTH" ? undefined : "Dev", at,
        bytes: SpB.encodePayload({ timestamp: at, metrics }),
    });
    const on = (uuid: string) => ({ connection: { type: "UUID", value: uuid } });
    const birth = (at: number) => msg("DBIRTH", at, [
        { name: "TempA", alias: 1, type: "Double", value: 1, properties: on(A) },
        { name: "TempB", alias: 2, type: "Double", value: 1, properties: on(B) },
        { name: ACTIVE, alias: 3, type: "Boolean", value: false },
    ]);
    const data = (at: number, alias: number, type: string, value: any) =>
        msg("DDATA", at, [value === null
            ? { alias, type, value: null, isNull: true }
            : { alias, type, value }]);
    const stage = {
        key: "Rig_A/Dev", connection: "opcua-1", uuid: A, driver_id: "conn-a",
        stopped: 10_000, restarted: 20_000, ended: 30_000,
    };

    test("an outage is read from the device's Sparkplug output", () => {
        const messages = [
            msg("NBIRTH", 0, []), birth(0),
            data(5_000, 1, "Double", 2), data(5_000, 2, "Double", 2),
            data(11_000, 1, "Double", null), data(11_000, 3, "Boolean", true),
            data(12_000, 2, "Double", 3), data(13_000, 2, "Double", 4),
            data(21_000, 1, "Double", 5), data(21_000, 3, "Boolean", false),
        ];
        const o = observe_outage(messages, stage);
        expect(o).toEqual({
            key: "Rig_A/Dev", connection: "opcua-1",
            deaths: 0, births: 0, stopped_metrics: 1, nulled: 1,
            alert: [true, false], others: 2, recovered: 1,
        });
        expect(judge_outage(o).checks.every(c => c.outcome == "pass")).toBe(true);
    });

    test("a death and rebirth during the outage are counted, and values before it are not", () => {
        const messages = [
            msg("NBIRTH", 0, []), birth(0),
            data(5_000, 1, "Double", 2),
            msg("DDEATH", 11_000, []), birth(19_000),
        ];
        const o = observe_outage(messages, stage);
        expect(o).toMatchObject({
            deaths: 1, births: 1, nulled: 0, alert: [], others: 0, recovered: 0,
        });
        expect(outage(o)).toMatchObject({
            "stays alive": "fail", "nulls": "fail", "alert raised": "fail",
        });
    });
});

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
    DERIVED_CHECKS, DerivedObservation, derived_ready, judge, judge_derived,
    judge_derived_devices, judge_device, judge_outage, judge_outages, judge_preferred,
    judge_preferred_devices, Observation, observe_derived, observe_outage,
    observe_preferred, OutageObservation, PREFERRED_CHECKS, PreferredObservation,
    report, rule_device,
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

describe("the derived-metrics scenario", () => {
    const J = (i: number) => `Derived_Joint_${i}`;
    const dev = rule_device("Rig_A/Dev", [
        { name: "Derived_Scaled", rule: { Kind: "Scale", Inputs: { x: { Metric: "Speed" } }, Scale: 2 } },
        { name: "Derived_Direct_Scaled", rule: { Kind: "Scale", Scale: 2,
            Inputs: { x: { Address: "s", Type: "Double" } } } },
        { name: "Derived_State", rule: { Kind: "Formula", Formula: "a > 0 and b > 0",
            Inputs: { a: { Metric: "Speed" }, b: { Metric: "Load" } } } },
        ...[1, 2].map(i => ({ name: J(i), rule: { Kind: "Scale", Group: "Joints",
            Inputs: { r: { Metric: `Rad_${i}` } }, Scale: 10, Trigger: { On: "Change", Wait: 200 } } })),
    ]);

    test("reads each rule's kind, input, scale and group from the config", () => {
        expect(dev.metrics).toEqual([
            { name: "Derived_Scaled", kind: "Scale", input: "Speed", scale: 2 },
            { name: "Derived_Direct_Scaled", kind: "Scale", direct: true, scale: 2 },
            { name: "Derived_State", kind: "Formula" },
            { name: J(1), kind: "Scale", group: "Joints", input: "Rad_1", scale: 10 },
            { name: J(2), kind: "Scale", group: "Joints", input: "Rad_2", scale: 10 },
        ]);
    });

    const msg = (kind: string, at: number, metrics: any[]): Captured => ({
        kind: kind as any, device: kind == "NBIRTH" ? undefined : "Dev", at,
        bytes: SpB.encodePayload({ timestamp: at, metrics }),
    });
    const marked = { derived: { type: "Boolean", value: true },
        derivedRev: { type: "String", value: "0123456789ab" } };
    const NAMES = ["Speed", "Load", "Rad_1", "Rad_2",
        "Derived_Scaled", "Derived_Direct_Scaled", "Derived_State", J(1), J(2)];
    const alias = (n: string) => NAMES.indexOf(n) + 1;
    const birth = (props = marked) => msg("DBIRTH", 0, NAMES.map(n => ({
        name: n, alias: alias(n), value: null, isNull: true,
        type: n == "Derived_State" ? "Boolean" : "Double",
        ...(n.startsWith("Derived_") ? { properties: props } : {}),
    })));
    const data = (at: number, values: [string, any][]) => msg("DDATA", at, values.map(([n, v]) => ({
        alias: alias(n), value: v, timestamp: at,
        type: n == "Derived_State" ? "Boolean" : "Double",
    })));
    /* A device whose rules all did what they should. */
    const fine = () => [
        msg("NBIRTH", 0, []), birth(),
        data(1_000, [["Speed", 3], ["Load", 1], ["Derived_Scaled", 6],
            ["Derived_Direct_Scaled", 6], ["Derived_State", true]]),
        data(2_000, [["Rad_1", 1], ["Rad_2", 2]]),
        data(2_200, [[J(1), 10], [J(2), 20]]),
    ];
    const consumers = (o: DerivedObservation): DerivedObservation => ({
        ...o, directory: { online: true },
        uns: Object.fromEntries(dev.metrics.map(m => [m.name, 1])),
        i3x: Object.fromEntries(dev.metrics.map(m => [m.name, STARTED + 1])),
        history: Object.fromEntries(dev.metrics.map(m => [m.name, 3])),
    });
    const outcomes = (o: DerivedObservation) => Object.fromEntries(
        judge_derived(o, dev, STARTED).checks.map(c => [c.check, c.outcome]));

    test("a device whose rules worked passes every check", () => {
        const o = observe_derived(fine(), dev);
        expect(derived_ready(o, dev)).toBe(true);
        expect(o).toMatchObject({
            births: 1, scaled: { agree: 1, differ: 0 }, direct: { agree: 1, differ: 0 },
            group: { members: 2, stamps: 1, whole: 1 }, states: 1,
        });
        expect(outcomes(consumers(o))).toEqual(Object.fromEntries(
            DERIVED_CHECKS.map(c => [c, "pass"])));
    });

    test("a state that was already true at the birth counts, though no DDATA carries it", () => {
        /* resume calculates the state for the birth, and report by
         * exception sends nothing more while the inputs stay above
         * zero. */
        const born = msg("DBIRTH", 0, NAMES.map(n => ({
            name: n, alias: alias(n),
            ...(n == "Derived_State" ? { value: true } : { value: null, isNull: true }),
            type: n == "Derived_State" ? "Boolean" : "Double",
            ...(n.startsWith("Derived_") ? { properties: marked } : {}),
        })));
        const o = observe_derived([msg("NBIRTH", 0, []), born,
            data(1_000, [["Speed", 3], ["Load", 1], ["Derived_Scaled", 6], ["Derived_Direct_Scaled", 6]]),
            ...fine().slice(3)], dev);
        expect(o.values.Derived_State).toBe(1);
        expect(o.states).toBe(1);
        expect(outcomes(consumers(o))).toMatchObject({ values: "pass", state: "pass" });
    });

    test.each<[string, () => Captured[], (o: DerivedObservation) => DerivedObservation,
        { [c: string]: string }]>([
        ["never born", () => fine().filter(m => m.kind != "DBIRTH"), o => o,
            { born: "fail", "birth properties": "skip" }],
        ["born without the properties", () => [msg("NBIRTH", 0, []), birth({} as any), ...fine().slice(2)],
            o => o, { "birth properties": "fail" }],
        ["a rule with no value", () => fine().filter(m => m.at != 2_200), o => o,
            { values: "fail", group: "fail" }],
        ["a wrong scaled value", () => [...fine(), data(3_000, [["Speed", 4], ["Derived_Scaled", 9]])],
            o => o, { scale: "fail", "direct read": "pass" }],
        ["a direct read that disagrees", () => [...fine(),
            data(3_000, [["Speed", 4], ["Derived_Scaled", 8], ["Derived_Direct_Scaled", 7]])],
            o => o, { scale: "pass", "direct read": "fail" }],
        ["a group published in two parts", () => [...fine(), data(4_000, [[J(1), 11]]),
            data(4_100, [[J(2), 21]])], o => o, { group: "fail" }],
        ["offline in the Directory", fine, o => ({ ...o, directory: { online: false } }),
            { directory: "fail" }],
        ["no UNS message for one", fine, o => ({ ...o, uns: { ...o.uns, Derived_State: 0 } }),
            { uns: "fail" }],
        ["no i3X object", fine, o => ({ ...o, i3x: null }), { i3x: "skip", historian: "skip" }],
        ["an i3X value from before the scenario", fine,
            o => ({ ...o, i3x: { ...o.i3x, Derived_Scaled: STARTED - 1 } }),
            { i3x: "fail", historian: "skip" }],
        ["no history for one", fine, o => ({ ...o, history: { ...o.history, [J(2)]: 0 } }),
            { historian: "fail" }],
    ])("%s fails that check", (_, messages, change, want) => {
        const o = change(consumers(observe_derived(messages(), dev)));
        expect(outcomes(o)).toMatchObject(want);
    });

    test("the scenario passes only with rule devices and no failure", () => {
        const o = consumers(observe_derived(fine(), dev));
        expect(judge_derived_devices("derived-metrics", [o], [dev], STARTED, 30).passed).toBe(true);
        expect(judge_derived_devices("derived-metrics", [], [dev], STARTED, 30).passed).toBe(false);
        const bad = { ...o, directory: null };
        expect(judge_derived_devices("derived-metrics", [bad], [dev], STARTED, 30).passed).toBe(false);
        expect(judge_derived_devices("derived-metrics", [bad], [dev], STARTED, 30,
            new Set(["Rig_A/Dev directory"])).passed).toBe(true);
        expect(report(judge_derived_devices("derived-metrics", [o], [dev], STARTED, 30)))
            .toContain("direct read");
    });
});

describe("the preferred-source scenario", () => {
    /* A recording of a device whose Angle has its preferred source on
     * the stream S: the stream runs from 1 s, is stopped at 10 s and
     * started again at 20 s. */
    const S = "33333333-3333-4333-8333-333333333333";
    const C = "44444444-4444-4444-8444-444444444444";
    const IN_USE = "Preferred_Source/stream/In_Use";
    const FAULT = "Preferred_Source/stream/Fault";
    const NS = 1_000_000n;
    const msg = (kind: string, at: number, metrics: any[]): Captured => ({
        kind: kind as any, device: kind == "NBIRTH" ? undefined : "Dev", at,
        bytes: SpB.encodePayload({ timestamp: at, metrics }),
    });
    const birth = (at: number, extra: any[] = []) => msg("DBIRTH", at, [
        { name: "Angle", alias: 1, type: "Double", value: 1, properties: {
            connection: { type: "String", value: C },
            preferredConnection: { type: "String", value: S },
            preferredAddress: { type: "String", value: "q" },
            preferredPath: { type: "String", value: "$.q[0]" },
        } },
        { name: "Speed", alias: 2, type: "Double", value: 1 },
        { name: IN_USE, alias: 3, type: "Boolean", value: false },
        { name: FAULT, alias: 4, type: "String", value: "None" },
        ...extra,
    ]);
    /* A DDATA with metrics by alias, each [alias, type, value, ts ms]. */
    const data = (at: number, ...ms: [number, string, any, number?][]) =>
        msg("DDATA", at, ms.map(([alias, type, value, ts]) => ({
            alias, type, timestamp: ts ?? at,
            ...(value === null ? { value: null, isNull: true } : { value }),
        })));
    const stage = {
        key: "Rig_A/Dev", connection: "mqtt-1", uuid: S, driver_id: "stream",
        started: 0, stopped: 10_000, restarted: 20_000, ended: 30_000,
    };
    const good = () => [
        msg("NBIRTH", 0, []), birth(0),
        data(1_000, [3, "Boolean", true], [1, "Double", 10]),
        data(1_001, [1, "Double", 11]),
        data(10_600, [1, "Double", 12, 10_100], [3, "Boolean", false, 1_001]),
        data(11_000, [1, "Double", 13]),
        data(21_000, [3, "Boolean", true], [1, "Double", 20]),
    ];
    const checks = (o: PreferredObservation) => Object.fromEntries(
        judge_preferred(o).checks.map(c => [c.check, c.outcome]));

    test("a capture, a return and a second capture pass every check", () => {
        const o = observe_preferred(good(), stage);
        expect(o).toEqual({
            key: "Rig_A/Dev", connection: "mqtt-1", deaths: 0, births: 0, metrics: 1,
            in_use: [
                { value: true, stage: "before" },
                { value: false, stage: "stopped" },
                { value: true, stage: "restarted" },
            ],
            captured: 2, after_return: 1, nulls: 0, out_of_order: 0, faults: [],
            connection_alert: false,
        });
        expect(Object.values(checks(o)).every(c => c == "pass")).toBe(true);
        expect(Object.keys(checks(o))).toEqual([...PREFERRED_CHECKS]);
    });

    test("a value at a time not later than the one before is out of order", () => {
        const messages = [...good(), data(22_000, [1, "Double", 21, 10_000])];
        const o = observe_preferred(messages, { ...stage, ended: 30_000 });
        expect(o.out_of_order).toBe(1);
        expect(checks(o)["in order"]).toBe("fail");
    });

    test("a null, a death and a fault each fail their check", () => {
        const messages = [
            ...good().slice(0, 4),
            data(10_100, [1, "Double", null]),
            msg("DDEATH", 10_200, []),
            birth(10_300, [{ name: "Alerts/Connection/stream/Active", alias: 9,
                type: "Boolean", value: false }]),
            data(10_400, [4, "String", "Driver"]),
        ];
        const o = observe_preferred(messages, stage);
        expect(checks(o)).toMatchObject({
            "takes over": "pass", "stays alive": "fail", "returns": "fail",
            "no nulls": "fail", "ordinary delivers": "skip", "takes over again": "fail",
            "no connection alert": "fail", "no fault": "fail",
        });
    });

    test("a device with no preferred source on the connection fails at once", () => {
        const o = observe_preferred([msg("NBIRTH", 0, []), msg("DBIRTH", 0, [
            { name: "Speed", alias: 2, type: "Double", value: 1 }])], stage);
        expect(o.metrics).toBe(0);
        expect(judge_preferred(o).checks[0]).toMatchObject({ check: "takes over", outcome: "fail" });
    });

    test("the scenario passes only with no failure, and takes known failures", () => {
        const o = observe_preferred(good(), stage);
        expect(judge_preferred_devices("preferred-source", [o], 0, 30).passed).toBe(true);
        const bad = { ...o, nulls: 2 };
        expect(judge_preferred_devices("preferred-source", [bad], 0, 30).passed).toBe(false);
        expect(judge_preferred_devices("preferred-source", [bad], 0, 30,
            new Set(["Rig_A/Dev (preferred mqtt-1) no nulls"])).passed).toBe(true);
        expect(judge_preferred_devices("preferred-source", [], 0, 30).passed).toBe(false);
    });
});

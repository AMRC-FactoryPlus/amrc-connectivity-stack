/*
 * ACS Edge Agent
 * Showcase demo: each walkthrough judge against a recording it must
 * pass and one it must fail
 * Copyright 2026 University of Sheffield
 */

import Long from "long";
import * as sparkplug from "sparkplug-payload";

import { uuid_v5 } from "./acs";
import {
    CNC, CONNECTION_ALERT, Ctx, DEVICES, Decoder, ENERGY, HALL, I3X_NAMESPACE, JUDGES,
    Judge, Msg, Observed, OVEN, PARTS_10MIN, PREFERRED_ALERT, ROBOT, SAFETY, State,
    dew_point, element_id, energy_expected, report, time_up, verdict,
} from "./demo-checks";
import { demo_ids, read_cell4 } from "./demo/cell4";
import * as model from "./demo/model";

const SpB = sparkplug.get("spBv1.0")!;
const spec = read_cell4();
const ids = demo_ids(spec);
const conn = ids.connections;

/* A moment on a 10 minute boundary, so cycles, batches, minutes and
 * 10 s steps all start here. */
const T0 = 3_000_000 * 600_000;

const NODE: Record<string, string> = {
    Robot_R1: "Demo_Cell4_Edge", CNC_M1: "Demo_Cell4_Edge", Oven_H1: "Demo_Cell4_Edge",
    Safety_PLC: "Demo_Cell4_Edge", Energy_Cell4: "Demo_Utilities_Edge",
    Hall_Environment: "Demo_Utilities_Edge",
};

/* A metric with its own timestamp or properties. */
const m = (value: any, ts?: number, props: Record<string, any> = {}) => ({ $: value, ts, props });

class Rec {
    msgs: Msg[] = []

    add (kind: Msg["kind"], at: number, who: { node: string, device?: string },
        metrics: Record<string, any> = {})
    {
        this.msgs.push({ kind, at, ...who, metrics: Object.entries(metrics).map(([name, v]) =>
            v && typeof v == "object" && "$" in v
                ? { name, value: v.$, ts: v.ts ?? at, props: v.props }
                : { name, value: v, ts: at, props: {} }) });
        return this;
    }

    birth (at: number, device: string, metrics: Record<string, any> = {}) {
        return this.add("DBIRTH", at, { node: NODE[device], device }, metrics);
    }

    data (at: number, device: string, metrics: Record<string, any>) {
        return this.add("DDATA", at, { node: NODE[device], device }, metrics);
    }

    death (at: number, device: string) {
        return this.add("DDEATH", at, { node: NODE[device], device });
    }

    node (kind: "NBIRTH" | "NDEATH", at: number, node: string, metrics: Record<string, any> = {}) {
        return this.add(kind, at, { node }, metrics);
    }

    o (extra: Partial<Observed> = {}): Observed {
        return { ...extra, msgs: [...this.msgs].sort((a, b) => a.at - b.at) };
    }
}

const ctx = (now: number, t: Record<string, number>): Ctx => ({ now, t, conn, spec });

function judged (id: string, o: Observed, c: Ctx, want: State) {
    const v = verdict(id, JUDGES[id](o, c));
    if (v.state != want) console.log(report(v));
    expect(v.state).toBe(want);
}

const JOINTS = [1, 2, 3, 4, 5, 6].map(n => `Axes/${n}/Position_rad`);
const DEGREES = [1, 2, 3, 4, 5, 6].map(n => `Axes/${n}/Position_deg`);
const STATUS = ["Status/Word", "Status/Running", "Status/Homed", "Status/Fault", "Status/Program",
    "Motion/TCP_Speed_mm_s"];
const all = (names: string[], v: any) => Object.fromEntries(names.map(n => [n, v]));

describe("the Sparkplug decoder", () => {
    test("names DDATA metrics from the birth's aliases, with plain values and properties", () => {
        const at = T0;
        const birth = SpB.encodePayload({
            timestamp: at,
            metrics: [
                { name: "Cell/Guard_Closed", alias: 1, type: "Boolean", value: true, timestamp: at,
                    properties: { connection: { type: "String", value: conn["Cell4-PLC"] } } },
                { name: "Production/Loads", alias: 2, type: "UInt64", value: Long.fromNumber(7), timestamp: at },
            ],
        } as any);
        const data = SpB.encodePayload({
            timestamp: at + 1000,
            metrics: [
                { alias: 1, type: "Boolean", value: null, isNull: true, timestamp: at + 900 },
                { alias: 2, type: "UInt64", value: Long.fromNumber(8), timestamp: at + 950 },
            ],
        } as any);
        const d = new Decoder();
        const b = d.add({ kind: "DBIRTH", node: "N", device: ROBOT, at, bytes: birth });
        const x = d.add({ kind: "DDATA", node: "N", device: ROBOT, at: at + 1000, bytes: data });
        expect(b.metrics[0].props.connection).toBe(conn["Cell4-PLC"]);
        expect(b.metrics[1].value).toBe(7);
        expect(x.metrics.map(v => [v.name, v.value, v.ts])).toEqual([
            ["Cell/Guard_Closed", null, at + 900],
            ["Production/Loads", 8, at + 950],
        ]);
    });

    test("reads an Edge Agent's nanosecond timestamps as milliseconds", () => {
        const ns = (ms: number) => Long.fromString(`${ms}123456`, true);
        const birth = SpB.encodePayload({
            timestamp: ns(T0),
            metrics: [
                { name: "Cell/Guard_Closed", alias: 1, type: "Boolean", value: true, timestamp: ns(T0 + 5) },
                { name: "Production/Loads", alias: 2, type: "UInt64", value: Long.fromNumber(7) },
            ],
        } as any);
        const b = new Decoder().add({ kind: "DBIRTH", node: "N", device: ROBOT, at: T0, bytes: birth });
        expect(b.metrics.map(v => v.ts)).toEqual([T0 + 5, T0]);
    });

    test("makes i3X element ids one segment at a time", () => {
        const dev = ids.devices[ROBOT];
        const a = uuid_v5(`${dev}:Alerts`, I3X_NAMESPACE);
        expect(element_id(dev, "Alerts/Connection")).toBe(uuid_v5(`${a}:Connection`, I3X_NAMESPACE));
    });

    test("fails what is still waiting at the time limit", () => {
        const v = time_up(verdict("x", [{ name: "a", state: "wait", detail: "d" },
            { name: "b", state: "pass", detail: "d" }]));
        expect(v.state).toBe("fail");
        expect(v.items[0].detail).toMatch(/^not seen in time/);
    });
});

/* A read metric of each device, for births with values. */
const read_of = (d: string) => Object.entries(spec.devices.find(x => x.name == d)!.metrics)
    .find(([, x]) => x.Derived === undefined && x.Value === undefined)![0];

describe("baseline", () => {
    const S = T0;
    const rec = () => {
        const r = new Rec();
        for (const n of ["Demo_Cell4_Edge", "Demo_Utilities_Edge"])
            r.node("NBIRTH", S, n, { Config_Format: 2, Derived_Metrics: 1, Preferred_Sources: 1 });
        for (const d of DEVICES) r.birth(S + 100, d, { [read_of(d)]: 1 });
        return r;
    };
    const extra = (grant: boolean): Partial<Observed> => ({
        online: DEVICES.map(device => ({ at: S + 200, device, online: true })),
        uns: Object.fromEntries(DEVICES.map(d => [d, 3])),
        i3x: Object.fromEntries(DEVICES.map(d => [d, { newest: S + 1000, history: 4 }])),
        history: { [PARTS_10MIN]: [{ ts: S, value: 5 }] },
        grants: { Demo_Cell4_Edge: grant, Demo_Utilities_Edge: true },
    });

    test("passes with every source showing every device", () =>
        judged("baseline", rec().o(extra(true)), ctx(S + 2000, { start: S }), "pass"));
    test("fails without the reload grant", () =>
        judged("baseline", rec().o(extra(false)), ctx(S + 2000, { start: S }), "fail"));
    test("fails on an agent without the features", () => {
        const r = rec().node("NBIRTH", S + 10, "Demo_Utilities_Edge", { Config_Format: 1 });
        judged("baseline", r.o(extra(true)), ctx(S + 2000, { start: S }), "fail");
    });
});

describe("B. Multiple connections", () => {
    const S = T0 + 10_000;
    const alerts = (c: string) => Object.fromEntries(["Active", "A", "B", "C"]
        .map(k => [`Alerts/Connection/${c}/${k}`, false]));
    const robot_birth = (extra: Record<string, any> = {}) => ({
        "Cell/Guard_Closed": m(true, undefined, { connection: conn["Cell4-PLC"] }),
        "Axes/1/Position_rad": m(0.1, undefined, { connection: conn["R1-Controller"] }),
        ...alerts("R1-Controller"), ...alerts("Cell4-PLC"), ...extra,
    });

    test("B1 passes on the loaded births", () => {
        const r = new Rec().birth(S, ROBOT, robot_birth()).birth(S, SAFETY, { "Safety/Guard_Closed": true });
        judged("B1", r.o(), ctx(S + 1000, {}), "pass");
    });
    test("B1 fails with an alert for the preferred-only connection", () => {
        const r = new Rec().birth(S, ROBOT, robot_birth({ "Alerts/Connection/R1-Stream/Active": false }))
            .birth(S, SAFETY, { "Safety/Guard_Closed": true });
        judged("B1", r.o(), ctx(S + 1000, {}), "fail");
    });

    const b3 = () => new Rec()
        .death(S + 5000, SAFETY)
        .data(S + 3000, ROBOT, { "Cell/Guard_Closed": null, "Alerts/Connection/Cell4-PLC/Active": true })
        .data(S + 3500, ROBOT, { "Safety/Cell_Safe": null })
        .birth(S + 65_000, SAFETY)
        .data(S + 70_000, ROBOT, { "Cell/Guard_Closed": true, "Alerts/Connection/Cell4-PLC/Active": false });
    const b3_extra: Partial<Observed> = {
        alerts: [{ at: S + 10_000, type: CONNECTION_ALERT, devices: [ROBOT] }],
        history: { [`${ROBOT}/Alerts/Connection/Cell4-PLC/Active`]: [{ ts: S, value: true }, { ts: S + 70_000, value: false }] },
    };
    const b3_t = { start: S, end: S + 60_000 };

    test("B3 passes when the robot rides out the drop", () =>
        judged("B3", b3().o(b3_extra), ctx(S + 110_000, b3_t), "pass"));
    test("B3 waits during the drop", () =>
        judged("B3", b3().o(b3_extra), ctx(S + 30_000, b3_t), "wait"));
    test("B3 fails when the robot dies", () =>
        judged("B3", b3().death(S + 20_000, ROBOT).o(b3_extra), ctx(S + 110_000, b3_t), "fail"));

    const b4_t = { plc_start: S, plc_end: S + 120_000, r1_start: S + 10_000, r1_end: S + 40_000 };
    const b4 = (guard: any) => new Rec()
        .death(S + 15_000, ROBOT)
        .birth(S + 50_000, ROBOT, { "Cell/Guard_Closed": guard, "Alerts/Connection/Cell4-PLC/Active": true })
        .data(S + 130_000, ROBOT, { "Alerts/Connection/Cell4-PLC/Active": false });
    test("B4 passes when the robot is reborn on its controller", () =>
        judged("B4", b4(null).o(), ctx(S + 200_000, b4_t), "pass"));
    test("B4 fails when the rebirth has a guard value", () =>
        judged("B4", b4(true).o(), ctx(S + 200_000, b4_t), "fail"));

    const b5_t = { start: S, end: S + 45_000 };
    const b5 = (parts: number) => new Rec()
        .death(S + 3000, CNC)
        .birth(S + 50_000, CNC, { "Health/Vibration_mm_s": 2.1, "Program/Number": 1042,
            "Preferred_Source/M1-Sensors/In_Use": false, "Program/Parts_Made": 10 })
        .data(S + 52_000, CNC, { "Preferred_Source/M1-Sensors/In_Use": true })
        .data(S + 120_000, CNC, { "Program/Parts_Made": parts });
    const b5_extra = { online: [{ at: S + 10_000, device: CNC, online: false }] };
    test("B5 passes when the CNC dies and comes back with stored readings", () =>
        judged("B5", b5(11).o(b5_extra), ctx(S + 130_000, b5_t), "pass"));
    test("B5 fails when Parts_Made steps back after the restart", () =>
        judged("B5", b5(3).o(b5_extra), ctx(S + 130_000, b5_t), "fail"));

    const b6_t = { start: S, end: S + 40_000 };
    const b6 = () => new Rec()
        .data(S + 2000, CNC, { "Alerts/Connection/M1-Sensors/Active": true,
            "Preferred_Source/M1-Sensors/In_Use": false, "Health/Vibration_mm_s": null,
            "Health/Vibration_High": null })
        .data(S + 3000, CNC, { "Spindle/Speed_rpm": 7999 })
        .data(S + 45_000, CNC, { "Preferred_Source/M1-Sensors/In_Use": true, "Health/Vibration_mm_s": 2 });
    test("B6 passes with one null each and no speed null", () =>
        judged("B6", b6().o(), ctx(S + 60_000, b6_t), "pass"));
    test("B6 fails with a second vibration null", () =>
        judged("B6", b6().data(S + 20_000, CNC, { "Health/Vibration_mm_s": null }).o(),
            ctx(S + 60_000, b6_t), "fail"));
});

describe("C. Derived metrics", () => {
    test("C2 passes on 120 s cycles and a full 10 minute window", () => {
        const S = T0;
        const r = new Rec()
            .birth(S - 1000, CNC, { "Program/Parts_Made": 100 })
            .data(S + 90_100, CNC, { "Program/Parts_Made": m(101, S + 90_000),
                "Quality/Load_At_Part_pct": m(55, S + 90_000), "Production/Cycle_Time_s": 120.1 })
            .data(S + 90_200, CNC, { "Production/Cut_Time_s": 90 })
            .data(S + 210_100, CNC, { "Program/Parts_Made": m(102, S + 210_000),
                "Quality/Load_At_Part_pct": m(60, S + 210_000), "Production/Cycle_Time_s": 119.9 })
            .data(S + 210_200, CNC, { "Production/Cut_Time_s": 90.5 });
        const o = (n: number) => r.o({ history: { [PARTS_10MIN]: [{ ts: S, value: n }] }, events: [] });
        judged("C2", o(5), ctx(S + 320_000, { start: S }), "pass");
        judged("C2", o(4), ctx(S + 320_000, { start: S }), "fail");
    });

    test("C2 ignores a birth's repeat of the window in the historian", () => {
        const S = T0;
        const r = new Rec()
            .birth(S - 1000, CNC, { "Program/Parts_Made": 100 })
            .data(S + 90_100, CNC, { "Program/Parts_Made": m(101, S + 90_000),
                "Quality/Load_At_Part_pct": m(55, S + 90_000), "Production/Cycle_Time_s": 120.1 })
            .data(S + 90_200, CNC, { "Production/Cut_Time_s": 90 })
            .data(S + 210_100, CNC, { "Program/Parts_Made": m(102, S + 210_000),
                "Quality/Load_At_Part_pct": m(60, S + 210_000), "Production/Cycle_Time_s": 119.9 })
            .data(S + 210_200, CNC, { "Production/Cut_Time_s": 90.5 });
        const history = { [PARTS_10MIN]: [{ ts: S, value: 5 }, { ts: S + 130_741, value: 5 }] };
        judged("C2", r.o({ history, events: [] }), ctx(S + 320_000, { start: S }), "pass");
    });

    test("C2 fails on a long cycle", () => {
        const S = T0;
        const r = new Rec().data(S + 1000, CNC, { "Production/Cycle_Time_s": 125 });
        judged("C2", r.o(), ctx(S + 2000, { start: S }), "fail");
    });

    /* Running true in each move and false outside it, over two cycles. */
    const c3 = (moves: boolean) => {
        const S = T0 + 10_000;
        const r = new Rec()
            .birth(S - 5000, CNC, { "Production/Alarm_Count": 3 })
            .birth(S - 5000, OVEN, { "Door/Open": false })
            .birth(S - 5000, ROBOT, { "Status/Running": m(false, T0 + 1000) })
            .data(S + 1500, SAFETY, { "Stack_Light/Colour": "Red" })
            .data(S + 2000, CNC, { "Program/Mode": "Alarm", "Production/Alarm_Count": 4 })
            .data(S + 25_000, CNC, { "Program/Mode": "In cycle" })
            .data(S + 25_000, SAFETY, { "Stack_Light/Colour": "Green" })
            .data(S + 30_000, OVEN, { "Door/Open": true })
            .data(S + 31_000, OVEN, { "Door/State": "Open" });
        if (moves)
            for (const b of [T0, T0 + 120_000])
                r.data(b + 92_600, ROBOT, { "Status/Running": m(true, b + 92_500) })
                    .data(b + 118_600, ROBOT, { "Status/Running": m(false, b + 118_500) });
        return judged("C3", r.o(), ctx(T0 + 310_000, { start: S, end: S + 20_000 }), moves ? "pass" : "fail");
    };
    test("C3 passes when Running follows the moves", () => c3(true));
    test("C3 fails when Running is always false", () => c3(false));

    const c4 = (drop?: string) => {
        const S = T0;
        const r = new Rec();
        for (let k = 0; k < 3; k++) {
            const ts = S + 1000 * (k + 1);
            r.data(ts + 10, ROBOT, Object.fromEntries(JOINTS.map(j => [j, m(0.5 + k, ts)])));
            r.data(ts + 70, ROBOT, Object.fromEntries(DEGREES.filter(d => d != drop)
                .map(d => [d, m((0.5 + k) * 57.29577951308232, ts + 50)])));
            r.data(ts + 80, OVEN, { "Temperature/Mean_C": 180, "Temperature/Spread_C": 4, "Temperature/Uniform": true });
        }
        return r.o();
    };
    test("C4 passes on whole groups", () => judged("C4", c4(), ctx(T0 + 10_000, { start: T0 }), "pass"));
    test("C4 fails on a missing group member", () =>
        judged("C4", c4("Axes/3/Position_deg"), ctx(T0 + 10_000, { start: T0 }), "fail"));

    const c5 = (skew: number) => {
        const S = T0;
        const r = new Rec().data(S + 5000, HALL, { "Climate/Temp_C": 21, "Climate/RH_pct": 50 });
        for (let k = 1; k <= 30; k++)
            r.data(S + 10_000 * k + 30, HALL,
                { "Climate/Dew_Point_C": m(dew_point(21, 50), S + 10_000 * k + (k == 7 ? skew : 0)) });
        return r.o();
    };
    test("C5 passes on the boundary with the formula's values", () =>
        judged("C5", c5(0), ctx(T0 + 310_000, { start: T0 }), "pass"));
    test("C5 fails when a result is stamped off the boundary", () =>
        judged("C5", c5(19), ctx(T0 + 310_000, { start: T0 }), "fail"));

    test("C6 replays the Energy windows", () => {
        const w = T0 + 120_000;
        const e = energy_expected(spec, w);
        for (const v of Object.values(e)) expect(typeof v).toBe("number");
        expect(e["Meter/Readings_1min"]).toBeGreaterThanOrEqual(11);
    });

    const c6 = (scale: number) => {
        const S = T0;
        const r = new Rec().birth(S - 200_000, ENERGY);
        for (let k = 1; k <= 3; k++) {
            const w = S + 60_000 * k;
            const e = energy_expected(spec, w);
            r.data(w + 100, ENERGY, {
                "Power/Mean_1min_kW": m(e["Power/Mean_1min_kW"]! * scale, w),
                "Power/Peak_1min_kW": m(e["Power/Peak_1min_kW"], w),
                "Power/Demand_1min_kW": m(e["Power/Demand_1min_kW"], w),
                "Meter/Readings_1min": m(12, w),
            });
        }
        const wo = S + 300_000;
        r.data(wo - 70_000, OVEN, { "Zones/1/Temp_C": m(177.5, wo - 70_000) });
        r.data(wo - 30_000, OVEN, { "Zones/1/Temp_C": m(178, wo - 30_000),
            "Zones/2/Temp_C": m(180, wo - 30_000), "Zones/3/Temp_C": m(182, wo - 30_000) });
        r.data(wo + 100, OVEN, { "Temperature/Coldest_Min_1min_C": m(177.5, wo) });
        return judged("C6", r.o(), ctx(S + 400_000, { start: S }), scale == 1 ? "pass" : "fail");
    };
    test("C6 passes when the windows match the replay", () => c6(1));
    test("C6 fails when the mean is 2 % off", () => c6(1.02));

    const c7 = (co2: boolean) => {
        const S = T0;
        const r = new Rec()
            .data(S + 20_000, HALL, { "Climate/Dew_Point_C": null })
            .data(S + 70_000, HALL, { "Climate/Dew_Point_C": 9.5 });
        const history = {
            [`${HALL}/Climate/Dew_Point_C`]: [{ ts: S - 10_000, value: 9.4 }, { ts: S + 80_000, value: 9.5 }],
            [`${HALL}/Air/CO2_ppm`]: co2 ? [{ ts: S + 30_000, value: 500 }] : [],
        };
        return judged("C7", r.o({ history }), ctx(S + 90_000, { start: S, end: S + 60_000 }),
            co2 ? "pass" : "fail");
    };
    test("C7 passes on a null, a gap and a return", () => c7(true));
    test("C7 fails when the gap has no CO2 inside it", () => c7(false));

    const c8 = (rev: string) => {
        const S = T0;
        const r = new Rec()
            .birth(S + 20_000, OVEN, { "Temperature/Control_Zone_F": m(212, S + 20_000, { derived: true, derivedRev: rev }),
                "Zones/2/Temp_C": 100 })
            .data(S + 22_000, OVEN, { "Zones/2/Temp_C": 100.2,
                "Temperature/Control_Zone_F": m(100.2 * 1.8 + 32, S + 22_000), "Display/Control_Zone_C": 100 });
        return judged("C8", r.o(), ctx(S + 30_000, { start: S }), rev.length == 12 ? "pass" : "fail");
    };
    test("C8 passes on the new rules", () => c8("0123456789ab"));
    test("C8 fails without a derivedRev", () => c8("x"));

    /* The rule sees zone 2 readings inside its 0.2 deadband, which are
     * not published, so a result may follow a reading the checker
     * never saw. One further off than the deadband is wrong. */
    const c8_formula = (raw: number) => {
        const S = T0;
        const r = new Rec()
            .birth(S + 20_000, OVEN, { "Temperature/Control_Zone_F": m(212, S + 20_000,
                { derived: true, derivedRev: "0123456789ab" }), "Zones/2/Temp_C": 100 })
            .data(S + 22_000, OVEN, { "Temperature/Control_Zone_F": m(raw * 1.8 + 32, S + 22_000),
                "Display/Control_Zone_C": Math.round(raw) });
        return judged("C8", r.o(), ctx(S + 30_000, { start: S }),
            Math.abs(raw - 100) <= 0.2 ? "pass" : "fail");
    };
    test("C8 passes on a result from a reading inside the deadband", () => c8_formula(100.15));
    test("C8 fails on a result further off than the deadband", () => c8_formula(100.4));

    const c9 = (nbirth: boolean) => {
        const S = T0, rl = S + 10_000;
        const r = new Rec()
            .birth(S - 2000, OVEN, { "Door/Open": false, "Door/Openings": 2 })
            .birth(S - 1000, ROBOT, { "Production/Loads": 5 });
        for (const d of [ROBOT, CNC, OVEN, SAFETY]) r.death(rl, d).birth(rl + 3000, d);
        r.data(rl + 3000, ROBOT, { "Production/Loads": 5 })
            .data(rl + 20_000, OVEN, { "Door/Open": true, "Door/Openings": 3 })
            .data(rl + 65_000, CNC, { "Production/In_Cycle_5min_pct": null });
        for (const ts of [S - 60_000, S, S + 60_000, S + 120_000])
            r.data(ts + 100, ENERGY, { "Power/Mean_1min_kW": m(4, ts) });
        if (nbirth) r.node("NBIRTH", rl + 5000, "Demo_Utilities_Edge");
        return judged("C9", r.o(), ctx(rl + 70_000, { start: S }), nbirth ? "fail" : "pass");
    };
    test("C9 passes on one reload of the cell node", () => c9(false));
    test("C9 fails when the utilities node is reborn", () => c9(true));

    /* A save 2 minutes before had already lost the window before, so
     * the CNC is born with a null and the cut window publishes nothing. */
    const c9_twice = (born: number | null) => {
        const S = T0, rl = S + 10_000, W = "Production/In_Cycle_5min_pct";
        const cut = (Math.floor(rl / 300_000) + 1) * 300_000;
        const r = new Rec()
            .birth(S - 2000, OVEN, { "Door/Open": false, "Door/Openings": 2 })
            .birth(S - 1000, ROBOT, { "Production/Loads": 5 });
        for (const d of [ROBOT, CNC, OVEN, SAFETY])
            r.death(rl, d).birth(rl + 3000, d, d == CNC ? { [W]: born } : {});
        r.data(rl + 3000, ROBOT, { "Production/Loads": 5 })
            .data(rl + 20_000, OVEN, { "Door/Open": true, "Door/Openings": 3 })
            .data(cut + 300_100, CNC, { [W]: m(79.2, cut + 300_000) });
        for (let ts = S - 60_000; ts <= cut + 300_000; ts += 60_000)
            r.data(ts + 100, ENERGY, { "Power/Mean_1min_kW": m(4, ts) });
        return judged("C9", r.o(), ctx(cut + 310_000, { start: S }), born === null ? "pass" : "fail");
    };
    test("C9 passes when the window was already null", () => c9_twice(null));
    test("C9 fails when the cut window never went null", () => c9_twice(70.4));

    const c10 = (healed: boolean) => {
        const B = T0, H = B + 30_000, I = B + 60_000;
        const oven = spec.devices.find(d => d.name == OVEN)!;
        const reads = Object.entries(oven.metrics).filter(([, x]) => x.Derived === undefined)
            .map(([p]) => p);
        const r = new Rec()
            .birth(B + 5000, OVEN, { ...all(reads, 1), "Batch/Broken": null })
            .birth(H + 5000, OVEN, { ...all(reads, 1), ...(healed ? {} : { "Batch/Broken": null }) })
            .data(I + 45_000, OVEN, { "Zones/1/Temp_C": 178, "Zones/3/Temp_C": 182 })
            .data(I + 45_100, OVEN, { "Temperature/Spare_C": 4 });
        const cfg = (spare: boolean) => ({ devices: [{ deviceId: OVEN,
            tags: [{ Name: "Temperature/Spare_C",
                ...(spare ? { derived: { Kind: "Formula" } } : {}) }] }] });
        const configs = [
            { at: I + 1000, node: "Demo_Cell4_Edge", config: cfg(false) },
            { at: I + 40_000, node: "Demo_Cell4_Edge", config: cfg(true) },
        ];
        return judged("C10", r.o({ configs }), ctx(I + 60_000, { break: B, heal: H, inject: I }),
            healed ? "pass" : "fail");
    };
    /* The Oven is polled, so its DBIRTH can come before a reading. */
    const c10_late = (arrives: boolean) => {
        const B = T0, H = B + 30_000;
        const oven = spec.devices.find(d => d.name == OVEN)!;
        const reads = Object.entries(oven.metrics).filter(([, x]) => x.Derived === undefined)
            .map(([p]) => p);
        const r = new Rec()
            .birth(B + 5000, OVEN, { ...all(reads, null), "Batch/Broken": null });
        if (arrives) r.data(B + 7000, OVEN, all(reads, 1));
        r.birth(H + 5000, OVEN, all(reads, 1));
        const item = JUDGES.C10(r.o({}), ctx(H + 10_000, { break: B, heal: H }))
            .find(i => i.name == "broken rule null")!;
        expect(item.state).toBe(arrives ? "pass" : "fail");
    };
    test("C10 takes a first reading that follows the birth", () => c10_late(true));
    test("C10 fails when the readings never come while the rule is broken", () => c10_late(false));
    test("C10 passes on break, heal, inject and save", () => c10(true));
    test("C10 fails when heal leaves the broken rule", () => c10(false));
});

describe("D. Preferred source", () => {
    const IN_USE = "Preferred_Source/R1-Stream/In_Use";
    const FAULT = "Preferred_Source/R1-Stream/Fault";

    const d2 = (ripple: boolean, tail: "none" | "backfill" | "stream" = "none") => {
        const S = T0 + 92_000;
        const r = new Rec().data(S + 100, ROBOT, { [IN_USE]: m(true, S + 50), [FAULT]: "None" });
        let last = 0;
        for (let ts = S + 50; ts < S + 15_000; ts += 50) {
            const v = model.joints_smooth(ts)[5] + (ripple ? model.j6_ripple(ts) : 0);
            r.data(ts + 100, ROBOT, { "Axes/6/Position_rad": m(v, ts) });
            last = ts;
        }
        r.data(S + 17_000, ROBOT, { [IN_USE]: m(false, last) })
            .data(S + 16_100, ROBOT, { "Axes/1/Position_rad": m(0.3, S + 16_000) });
        if (tail == "backfill")
            r.data(S + 16_100, ROBOT, { "Axes/6/Position_rad": m(0.3, S + 16_000) });
        if (tail == "stream")
            for (let ts = last + 50; ts < last + 1000; ts += 50)
                r.data(S + 16_200, ROBOT, { "Axes/6/Position_rad": m(0.3, ts) });
        const pass = ripple && tail != "stream";
        return judged("D2", r.o(), ctx(S + 25_000, { start: S, end: S + 15_000 }), pass ? "pass" : "fail");
    };
    test("D2 passes on a 20 Hz capture with the ripple", () => d2(true));
    test("D2 passes when the controller's backfill arrives before In_Use false", () => d2(true, "backfill"));
    test("D2 fails when the stream carries on after In_Use false", () => d2(true, "stream"));
    test("D2 fails when J6 has no ripple", () => d2(false));

    const d3 = (dies: boolean) => {
        const S = T0, D = S + 5000;
        const r = new Rec()
            .data(S + 500, ROBOT, { [IN_USE]: true })
            .data(D + 2000, ROBOT, { "Alerts/Connection/R1-Controller/Active": true, ...all(STATUS, null) })
            .data(D + 3000, ROBOT, all(JOINTS, 0.2))
            .data(S + 31_000, ROBOT, { [IN_USE]: false })
            .data(S + 31_500, ROBOT, all(JOINTS, null))
            .data(D + 42_000, ROBOT, all(JOINTS, 0.1));
        if (dies) r.death(S + 10_000, ROBOT);
        return judged("D3", r.o(), ctx(D + 55_000, { start: S, down_start: D, down_end: D + 40_000 }),
            dies ? "fail" : "pass");
    };
    test("D3 passes when the joints carry on and go null once", () => d3(false));
    test("D3 fails when the robot dies", () => d3(true));

    const d4 = (leak: boolean) => {
        const F = T0, C = F + 1000, T = C + 25_000;
        const r = new Rec().data(C + 500, ROBOT, { [IN_USE]: true });
        for (let ts = C + 500; ts < C + 10_000; ts += 50)
            r.data(ts + 50, ROBOT, { "Axes/1/Position_rad": m(0.4, ts) });
        r.data(C + 12_000, ROBOT, { [IN_USE]: false })
            .data(T + 1000, ROBOT, { "Axes/1/Position_rad": 0.5 });
        if (leak) r.data(C + 20_000, ROBOT, { "Axes/1/Position_rad": 0.45 });
        return judged("D4", r.o(), ctx(T + 5000, { freeze: F, cap_start: C, cap_end: C + 10_000, thaw: T }),
            leak ? "fail" : "pass");
    };
    test("D4 passes when the frozen controller is quiet", () => d4(false));
    test("D4 fails on a controller value while frozen", () => d4(true));

    test("D5 Clock passes and fails", () => {
        const S = T0;
        const t = { start: S, clean_start: S + 40_000, clean_end: S + 50_000 };
        const r = new Rec()
            .data(S + 2000, ROBOT, { [FAULT]: "Clock", [IN_USE]: false })
            .data(S + 45_000, ROBOT, { [FAULT]: "None" });
        const alerts = [{ at: S + 5000, type: PREFERRED_ALERT, devices: [ROBOT] }];
        judged("D5-clock", r.o({ alerts }), ctx(S + 60_000, t), "pass");
        r.data(S + 10_000, ROBOT, { [IN_USE]: true });
        judged("D5-clock", r.o({ alerts }), ctx(S + 60_000, t), "fail");
    });

    test("D5 Disagreement passes and fails", () => {
        const S = T0;
        const t = { start: S, end: S + 30_000, clean_start: S + 60_000, clean_end: S + 75_000 };
        const r = new Rec()
            .data(S + 1000, ROBOT, { [IN_USE]: true, [FAULT]: "None" })
            .data(S + 5000, ROBOT, { [FAULT]: "Disagreement" })
            .data(S + 65_000, ROBOT, { [FAULT]: "None" });
        judged("D5-disagreement", r.o(), ctx(S + 90_000, t), "pass");
        r.data(S + 40_000, ROBOT, { [FAULT]: "None" });
        judged("D5-disagreement", r.o(), ctx(S + 90_000, t), "fail");
    });

    test("D5 Timeout passes and fails", () => {
        const S = T0;
        const t = { start: S, end: S + 70_000 };
        const r = new Rec()
            .data(S + 30_000, ROBOT, { [FAULT]: "Timeout" })
            .data(S + 100_000, ROBOT, { [FAULT]: "None" });
        judged("D5-timeout", r.o(), ctx(S + 150_000, t), "pass");
        judged("D5-timeout", new Rec().o(), ctx(S + 70_000, t), "fail");
    });

    test("D5 Driver passes and fails", () => {
        const S = T0, H = S + 80_000;
        const r = (dead: boolean) => {
            const x = new Rec().birth(S + 10_000, ROBOT)
                .data(S + 20_000, ROBOT, { [FAULT]: "Driver" })
                .data(H + 20_000, ROBOT, { [FAULT]: "None" });
            if (dead) x.death(S + 15_000, ROBOT);
            return x.o();
        };
        judged("D5-driver", r(false), ctx(H + 30_000, { start: S, heal: H }), "pass");
        judged("D5-driver", r(true), ctx(H + 30_000, { start: S, heal: H }), "fail");
    });

    const d6 = (rate: number) => {
        const P = T0, C = P + 30_000, E = C + 10_000, U = E + 30_000;
        const stream = conn["R1-Stream"];
        const r = new Rec()
            .birth(P + 5000, ROBOT, { "Axes/1/Position_rad": 0.1 })
            .birth(U + 5000, ROBOT, { [IN_USE]: false });
        for (let ts = C; ts < E; ts += 1000 / rate)
            r.data(ts + 10, ROBOT, { "Axes/1/Position_rad": m(0.1 + ts / 1e12, ts) });
        const o = r.o({
            infos: [{ at: P, device: ROBOT, info: { preferredPaused: [stream] } }],
            status: [{ at: C - 1000, id: "mqtt-1", delivered: 100 }, { at: E + 1000, id: "mqtt-1", delivered: 400 }],
            history: { [`${ROBOT}/${IN_USE}`]: [{ ts: P - 5000, value: true }] },
        });
        return judged("D6", o, ctx(U + 10_000, { pause: P, cap_start: C, cap_end: E, unpause: U }),
            rate <= 1 ? "pass" : "fail");
    };
    test("D6 passes when the paused stream is ignored", () => d6(1));
    test("D6 fails when the joints follow the stream", () => d6(20));
});

describe("E. Disable and enable", () => {
    const e = (reborn: boolean) => {
        const O = T0, N = O + 100_000;
        const r = new Rec()
            .death(O + 3000, ROBOT)
            .birth(O + 2000, SAFETY)
            .data(O + 50_000, SAFETY, { "Stack_Light/Bits": 2 })
            .birth(N + 5000, ROBOT);
        if (reborn) r.birth(O + 30_000, ROBOT);
        const o = r.o({
            online: [{ at: O + 5000, device: ROBOT, online: false }],
            status: [{ at: O + 1000, id: "mqtt-2", delivered: 10 }, { at: O + 60_000, id: "mqtt-2", delivered: 20 }],
        });
        return judged("E", o, ctx(N + 10_000, { off: O, on: N }), reborn ? "fail" : "pass");
    };
    test("E passes when the robot stays dead until it is enabled", () => e(false));
    test("E fails when the disabled robot is reborn", () => e(true));
});

describe("F. The gateway swap", () => {
    const f1 = (number: any) => {
        const S = T0;
        const cnc = spec.devices.find(d => d.name == CNC)!;
        const controller = Object.entries(cnc.metrics)
            .filter(([, x]) => x.Derived === undefined && x.Value === undefined && x.Connection === undefined)
            .map(([p]) => p);
        const r = new Rec()
            .birth(S - 5000, ROBOT, { "Production/Loads": 17 })
            .node("NDEATH", S + 10_000, "Demo_Cell4_Edge")
            .node("NBIRTH", S + 60_000, "Demo_Cell4_Edge")
            .birth(S + 70_000, ROBOT, { "Production/Loads": 0 })
            .birth(S + 80_000, CNC, { ...all(controller, 1), "Program/Number": number });
        const o = r.o({ deployments: [{ at: S + 1000, node: "Demo_Cell4_Edge",
            deployment: { values: { drivers: { "Cell4-PLC-B": {} } } } }] });
        return judged("F1", o, ctx(S + 90_000, { start: S }), number === 1042 ? "pass" : "fail");
    };
    test("F1 passes on the pod restart", () => f1(1042));
    test("F1 fails when the CNC is born without its controller", () => f1(null));

    /* The controller's values come after the birth, once its driver
     * has subscribed. */
    const f1_after = (delay: number) => {
        const S = T0;
        const cnc = spec.devices.find(d => d.name == CNC)!;
        const controller = Object.entries(cnc.metrics)
            .filter(([, x]) => x.Derived === undefined && x.Value === undefined && x.Connection === undefined)
            .map(([p]) => p);
        const r = new Rec()
            .birth(S - 5000, ROBOT, { "Production/Loads": 17 })
            .node("NDEATH", S + 10_000, "Demo_Cell4_Edge")
            .node("NBIRTH", S + 60_000, "Demo_Cell4_Edge")
            .birth(S + 70_000, ROBOT, { "Production/Loads": 0 })
            .birth(S + 80_000, CNC, all(controller, null))
            .data(S + 80_000 + delay, CNC, { ...all(controller, 1), "Program/Number": 1042 });
        const o = r.o({ deployments: [{ at: S + 1000, node: "Demo_Cell4_Edge",
            deployment: { values: { drivers: { "Cell4-PLC-B": {} } } } }] });
        return judged("F1", o, ctx(S + 100_000, { start: S }), delay <= 5000 ? "pass" : "fail");
    };
    test("F1 passes when the controller's values follow the birth", () => f1_after(70));
    test("F1 fails when they take longer than 5 s", () => f1_after(9000));

    const f2 = (dies: boolean) => {
        const D = T0 + 100_000;
        const b = conn["Cell4-PLC-B"];
        const r = new Rec()
            .birth(T0, ROBOT, { "Cell/Guard_Closed": m(true, undefined, { connection: b }) })
            .data(D + 3000, CNC, { "Alerts/Connection/Cell4-PLC/Active": true });
        if (dies) r.death(D + 5000, SAFETY);
        const o = r.o({ infos: [
            { at: T0, device: SAFETY, info: { connection: b } },
            { at: T0, device: ROBOT, info: { connection: conn["R1-Controller"], connections: [b, conn["R1-Stream"]] } },
        ] });
        return judged("F2", o, ctx(D + 61_000, { drop_start: D, drop_end: D + 60_000 }), dies ? "fail" : "pass");
    };
    test("F2 passes when only the CNC sees the old PLC drop", () => f2(false));
    test("F2 fails when Safety_PLC dies", () => f2(true));
});

describe("every judge", () => {
    test("has a test above", () => {
        const tested = ["baseline", "B1", "B3", "B4", "B5", "B6", "C2", "C3", "C4", "C5", "C6", "C7",
            "C8", "C9", "C10", "D2", "D3", "D4", "D5-clock", "D5-disagreement", "D5-timeout",
            "D5-driver", "D6", "E", "F1", "F2"];
        expect(Object.keys(JUDGES).sort()).toEqual(tested.sort());
    });

    test("waits while a step has no moments yet", () => {
        const j: Judge = JUDGES["B3"];
        expect(() => j(new Rec().o(), ctx(T0, {}))).toThrow(/no time start/);
    });
});

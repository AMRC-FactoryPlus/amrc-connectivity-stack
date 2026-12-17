/*
 * ACS Edge Agent
 * Showcase demo: the gate on cell4.json. Every device passes the
 * Admin's save checks, the Edge Agent configs fit, and the library
 * gives the texts the walkthrough shows
 * Copyright 2026 University of Sheffield
 */

import fs from "fs";

import {
    engine_options, fit_result, replay, validate_device,
} from "@amrc-factoryplus/derived-metrics";

import {
    Cell4, SPLIT_DRIVER_DEFS, agent_connections, agent_devices, cell4_file,
    demo_ids, device_connection_names, device_information, find_device,
    read_cell4, vocabulary_nodes, with_edit,
} from "./cell4";
import {
    build_node_config, check_demo_device, device_spec, preferred_context, shared_lib,
} from "./loader-lib";

const lib = shared_lib(__filename);
const spec = read_cell4();
const ids = demo_ids(spec);
const DEVICES = spec.devices.map(d => d.name);

/* The node configs the loader writes for a demo. */
function node_configs (s: Cell4) {
    const sids = demo_ids(s);
    const records = check_demo_device(lib, s, sids, SPLIT_DRIVER_DEFS, s.devices[0].name).records;
    const vocab = lib.isa95_vocabulary(vocabulary_nodes(s, sids));
    return Object.fromEntries(s.agents.map(a => [a.name, build_node_config(lib, {
        devices: agent_devices(s, a.name).map(d => ({
            uuid:       sids.devices[d.name],
            name:       d.name,
            info:       device_information(d, sids, ""),
            placement:  { node: sids.isa95[d.placement] },
        })),
        records, vocab,
    })]));
}

/* The checks of one device after an edit. */
const edited = (edit: string) => {
    const s = with_edit(spec, edit);
    const device = s.edits[edit].device ?? s.devices[0].name;
    return { s, ...check_demo_device(lib, s, demo_ids(s), SPLIT_DRIVER_DEFS, device) };
};
const messages = (issues: any[]) => issues.map(i => i.message);

/* Replay samples into one rule of a device. */
function replay_rule (s: Cell4, device: string, metric: string, events: any[]) {
    const sids = demo_ids(s);
    const { info, records } = check_demo_device(lib, s, sids, SPLIT_DRIVER_DEFS, device);
    const { rules, sources } = engine_options(device_spec(lib, info, records));
    return replay({ [metric]: rules[metric] }, events, { sources })
        .filter(r => r.metric == metric);
}

describe("cell4.json", () => {
    test("has the demo's agents, connections and devices", () => {
        expect(spec.agents.map(a => a.name)).toEqual(["Demo_Cell4_Edge", "Demo_Utilities_Edge"]);
        expect(spec.connections.length).toBe(9);
        expect(DEVICES).toEqual(["Robot_R1", "CNC_M1", "Oven_H1", "Safety_PLC",
            "Energy_Cell4", "Hall_Environment"]);
        for (const a of spec.agents) expect(a.limits).toEqual({ cpu: "250m", memory: "384Mi" });
    });

    test("names each connection so the name is its driver id", () => {
        for (const c of spec.connections) {
            expect(c.name).toMatch(/^[A-Za-z0-9-]+$/);
            expect(spec.drivers[c.driver]).toBeDefined();
            expect(spec.agents.some(a => a.name == c.agent)).toBe(true);
        }
        expect(new Set(spec.connections.map(c => c.name)).size).toBe(spec.connections.length);
    });

    test("puts each device's connections on its own node", () => {
        for (const d of spec.devices)
            for (const name of device_connection_names(d))
                expect(agent_connections(spec, d.agent).map(c => c.name)).toContain(name);
    });

    test("names no cluster object by UUID except the split DriverDefs", () => {
        const text = fs.readFileSync(cell4_file(), "utf8");
        const uuids = new Set(text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g));
        expect([...uuids].sort()).toEqual([...Object.values(spec.drivers),
            "00000000-0000-4000-8000-00000000dead"].sort());
        expect(text).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    });

    test("places Energy_Cell4 under Cell 4 although the utilities node reads it", () => {
        const { config } = node_configs(spec).Demo_Utilities_Edge;
        const energy = config.devices.find((d: any) => d.deviceId == "Energy_Cell4");
        const level = (l: string) => energy.tags
            .find((t: any) => t.Name == `Device_Information/ISA95_Hierarchy/${l}`)?.value;
        expect(["Enterprise", "Site", "Area", "Work Center", "Work Unit"].map(level))
            .toEqual(["Demo Precision Engineering", "Riverside Works", "Machining Hall",
                "Cell 4", "Cell Supply"]);
    });
});

describe("the gate", () => {
    test.each(DEVICES)("%s passes every save check with no warning", name => {
        const r = check_demo_device(lib, spec, ids, SPLIT_DRIVER_DEFS, name);
        expect(r.problems).toEqual([]);
        expect(r.rule_problems).toEqual([]);
        expect(r.rule_warnings).toEqual([]);
        expect(r.preferred).toEqual([]);
    });

    test("each node's Edge Agent config is under 50 kB and builds with no warning", () => {
        for (const [, { config, warnings }] of Object.entries(node_configs(spec))) {
            expect(warnings).toEqual([]);
            expect(Buffer.byteLength(JSON.stringify(config))).toBeLessThan(50_000);
        }
    });

    test("the cell node runs six connections, without Cell4-PLC-B until the finale", () => {
        const configs = node_configs(spec);
        const names = (n: string) => configs[n].config.connections.map((c: any) => c.name).sort();
        expect(names("Demo_Cell4_Edge")).toEqual(["Cell4-PLC", "H1-Controller", "M1-Controller",
            "M1-Sensors", "R1-Controller", "R1-Stream"]);
        expect(names("Demo_Utilities_Edge")).toEqual(["Cell4-Energy", "Hall-Env"]);
        const records = check_demo_device(lib, spec, ids, SPLIT_DRIVER_DEFS, "Robot_R1").records;
        expect(Object.keys(lib.config_driver_values(configs.Demo_Cell4_Edge.config,
            { connections: records })).sort()).toEqual(names("Demo_Cell4_Edge"));
        const stream = configs.Demo_Cell4_Edge.config.connections
            .find((c: any) => c.name == "R1-Stream");
        expect(stream).toMatchObject({ connType: "Driver", polled: false, preferredTimeout: 2000 });
        expect(lib.driver_id(stream)).toBe("R1-Stream");
    });

    test("a joint's tag is the one the design gives", () => {
        const { config } = node_configs(spec).Demo_Cell4_Edge;
        const robot = config.devices.find((d: any) => d.deviceId == "Robot_R1");
        expect(robot).toMatchObject({
            connection:     ids.connections["R1-Controller"],
            connections:    [ids.connections["Cell4-PLC"], ids.connections["R1-Stream"]],
        });
        expect(robot.requiredConnections).toBeUndefined();
        const tag = (n: string) => robot.tags.find((t: any) => t.Name == n);
        expect(tag("Axes/1/Position_rad")).toEqual({
            Name: "Axes/1/Position_rad", type: "Double", method: "GET", recordToDB: true,
            address: "ns=2;s=R1.J1.Pos", engUnit: "rad", engLow: -3.2, engHigh: 3.2,
            preferredConnection: ids.connections["R1-Stream"],
            preferredAddress: "cell4/r1/joints", preferredPath: "$.q[0]",
        });
        expect(tag("Cell/Guard_Closed")).toMatchObject({
            connection: ids.connections["Cell4-PLC"], address: "cell4/plc/state",
            path: "$.guard_closed" });
        expect(tag("Axes/1/Position_deg").derived).toEqual(
            find_device(spec, "Robot_R1").metrics["Axes/1/Position_deg"].Derived);

        const cnc = config.devices.find((d: any) => d.deviceId == "CNC_M1");
        expect(cnc.requiredConnections).toEqual([ids.connections["M1-Controller"]]);
        const plc = config.devices.find((d: any) => d.deviceId == "Safety_PLC");
        expect(plc.connections).toBeUndefined();
        expect(plc.tags.some((t: any) => t.connection)).toBe(false);
    });
});

describe("the texts the walkthrough asserts", () => {
    test("C8: the two saved rules have no problem and no warning", () => {
        const r = edited("C8 save");
        expect(r.problems).toEqual([]);
        expect(r.rule_problems).toEqual([]);
        expect(r.rule_warnings).toEqual([]);
    });

    test("C8: an integer Scale with no Round is warned of", () => {
        const r = edited("C8 no Round");
        expect(r.problems).toEqual([]);
        expect(r.rule_warnings).toEqual([expect.objectContaining({
            metric: "Display/Control_Zone_C",
            message: "a result with a fraction is null for an integer type: set Round to true",
        })]);
    });

    test("C8: 40000 does not fit an Int16", () => {
        expect(fit_result(40000, "Int16")).toMatchObject({ reason: "it is outside the range of Int16" });
        /* A null is published only after a value, so the first sample
         * fits. */
        const out = replay_rule(with_edit(spec, "C8 save"), "Oven_H1", "Display/Control_Zone_C", [
            { t: 1000, input: "Zones/2/Temp_C", value: 40.4 },
            { t: 3000, input: "Zones/2/Temp_C", value: 40000 },
        ]);
        expect(out.map(r => r.value)).toEqual([40, null]);
        expect(out[1].reason).toContain("it is outside the range of Int16");
    });

    test("C8: the scratch rule is clean, and gives no value at 0 rpm", () => {
        const r = edited("C8 scratch");
        expect(r.problems).toEqual([]);
        expect(r.rule_problems).toEqual([]);
        expect(r.rule_warnings).toEqual([]);
        const out = replay_rule(r.s, "CNC_M1", "Scratch/Load_Per_rpm", [
            { t: 1000, input: "Spindle/Load_pct", value: 55 },
            { t: 1000, input: "Spindle/Speed_rpm", value: 5500 },
            { at: 2000 },
            { t: 3000, input: "Spindle/Speed_rpm", value: 0 },
            { at: 4000 },
        ]);
        expect(out.map(r => r.value)).toEqual([0.01, null]);
        expect(out[1].reason).toBe("the calculation gave no value");
    });

    test("C8: ^ is refused", () => {
        const r = edited("C8 caret");
        expect(messages(r.rule_problems).join("\n"))
            .toContain("^ is not part of the language: use pow(x, y)");
        expect(messages(r.problems).join("\n"))
            .toContain("^ is not part of the language: use pow(x, y)");
    });

    test("C8: a rule with two inputs and no Trigger is refused", () => {
        const r = edited("C8 no Trigger");
        expect(r.rule_problems).toEqual([expect.objectContaining({
            metric: "Temperature/Spare_C", field: "Trigger",
            message: "a rule with more than one input must have a Trigger that says when it is calculated",
        })]);
    });

    test("C8: a rule of static inputs is warned of", () => {
        const r = edited("C8 static");
        expect(r.problems).toEqual([]);
        expect(r.rule_warnings).toEqual([expect.objectContaining({
            metric: "Temperature/Spare_C",
            message: "every input is static, so the rule is calculated only when the device is born",
        })]);
    });

    test("C8: a Map with no Default gives null for a code it lacks", () => {
        const r = edited("C8 no Default");
        expect(r.problems).toEqual([]);
        const codes = [
            { t: 1000, input: "Program/Mode_Code", value: 20 },
            { t: 2000, input: "Program/Mode_Code", value: 60 },
        ];
        expect(replay_rule(r.s, "CNC_M1", "Program/Mode", codes).map(o => o.value))
            .toEqual(["In cycle", null]);
        expect(replay_rule(spec, "CNC_M1", "Program/Mode", codes).map(o => o.value))
            .toEqual(["In cycle", "Unknown"]);
    });

    test("C8: a Pose member with another Wait is refused", () => {
        const r = edited("C8 group");
        expect(messages(r.rule_problems)).toContain(
            "the members of group Pose must agree on Trigger and Stale_After, and this one differs from Axes/1/Position_deg");
    });

    test("C10: the injected rule has no problem and no warning", () => {
        const r = edited("C10 inject");
        expect(r.problems).toEqual([]);
        expect(r.rule_problems).toEqual([]);
        expect(r.rule_warnings).toEqual([]);
    });

    test("B8: a connection that does not exist is refused", () => {
        const r = edited("B8 missing connection");
        expect(messages(r.problems)).toEqual([
            "Connection 00000000-0000-4000-8000-00000000dead does not exist"]);
    });

    test("D1: a 500 ms preferred timeout warns once for each preferred metric", () => {
        const r = edited("D1 short timeout");
        const robot = check_demo_device(lib, r.s, demo_ids(r.s), SPLIT_DRIVER_DEFS, "Robot_R1");
        expect(robot.preferred.map((w: any) => w.metric).sort()).toEqual([
            "Axes/1/Position_rad", "Axes/2/Position_rad", "Axes/3/Position_rad",
            "Axes/4/Position_rad", "Axes/5/Position_rad", "Axes/6/Position_rad",
            "Gripper/Closed"]);
        for (const w of robot.preferred)
            expect(w.message).toContain("the preferred timeout of R1-Stream (500 ms) is shorter than the poll interval of R1-Controller (1000 ms), so a capture can end before any ordinary reading arrives");
        /* The CNC's preferred source is on M1-Sensors, so it has none. */
        expect(check_demo_device(lib, r.s, demo_ids(r.s), SPLIT_DRIVER_DEFS, "CNC_M1").preferred)
            .toEqual([]);
    });

    test("the gate's own check finds a broken device", () => {
        const s = with_edit(spec, "C8 no Trigger");
        const info = device_information(find_device(s, "Oven_H1"), demo_ids(s), "");
        const records = check_demo_device(lib, s, demo_ids(s), SPLIT_DRIVER_DEFS, "Oven_H1").records;
        expect(validate_device(device_spec(lib, info, records)).problems.length).toBe(1);
        expect(lib.preferred_warnings(info, preferred_context(records))).toEqual([]);
    });
});

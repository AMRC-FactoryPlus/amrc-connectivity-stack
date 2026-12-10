/*
 * ACS Edge Agent
 * Cluster rig: the derived metrics `load --derived` gives rig devices
 * Copyright 2026 University of Sheffield
 */

import fs from "fs";
import path from "path";

import { validate_device } from "@amrc-factoryplus/derived-metrics";

import { App, conn_uuid, device_uuid, node_uuid } from "./acs";
import {
    add_derived_tags, config_tags, DEGREES, derived_plan, derived_rules,
    numeric_reads, origin_map_entries, rule_devices,
} from "./derived";
import { fake_fplus } from "./fake-acs";
import { make_rig } from "./make-rig";
import { load } from "./objects";
import { Rig } from "./rig";

const EXAMPLES = path.join(__dirname, "examples");

function example_rig (): Rig {
    const sources = fs.readdirSync(EXAMPLES).sort().map(f => ({
        file: path.join(EXAMPLES, f),
        ...JSON.parse(fs.readFileSync(path.join(EXAMPLES, f), "utf8")),
    }));
    return make_rig(sources, {
        prefix: "Rig", namespace: "acs-rig", image: "i",
        seed: 1, duration_ms: 10_000, mqtt_interval_ms: 1000,
    });
}

const tag = (Name: string, type: string, address = "a", path?: string) =>
    ({ Name, type, method: "GET", address, ...(path ? { path } : {}), recordToDB: true });

describe("derived_rules", () => {
    const tags = [
        tag("Mode", "String"), tag("On", "Boolean"),
        ...[1, 2, 3, 4, 5, 6].map(i => tag(`M${i}`, i % 2 ? "DoubleLE" : "Int32", `addr${i}`, `$.v${i}`)),
    ];

    it("takes only numeric read metrics, whatever their byte order", () => {
        expect(numeric_reads(tags).map(t => t.Name)).toEqual(["M1", "M2", "M3", "M4", "M5", "M6"]);
    });

    it("gives a device with six numeric metrics every rule", () => {
        expect(derived_rules(tags).map(m => m.name)).toEqual([
            "Derived_Scaled", "Derived_Direct_Scaled", "Derived_State",
            ...[1, 2, 3, 4, 5, 6].map(i => `Derived_Joint_${i}`),
        ]);
    });

    it("reads the same reading through a metric input and a direct read", () => {
        const [scaled, direct] = derived_rules(tags);
        expect(scaled.rule.Inputs).toEqual({ x: { Metric: "M1" } });
        expect(direct.rule.Inputs).toEqual({ x: { Address: "addr1", Path: "$.v1", Type: "DoubleLE" } });
    });

    it("turns radians into degrees for the joints, in one group", () => {
        const joints = derived_rules(tags).filter(m => m.rule.Group);
        expect(joints).toHaveLength(6);
        expect(joints.every(m => m.rule.Scale == DEGREES && m.rule.Group == "Joints")).toBe(true);
    });

    it("gives fewer rules to a device with fewer numeric metrics", () => {
        expect(derived_rules([tag("A", "Float")]).map(m => m.name))
            .toEqual(["Derived_Scaled", "Derived_Direct_Scaled"]);
        expect(derived_rules([tag("A", "String")])).toEqual([]);
    });

    it("keeps the empty address a UDP device reads", () => {
        const [, direct] = derived_rules([tag("A", "Double", "", "$.x")]);
        expect(direct.rule.Inputs.x.Address).toBe("");
    });

    /* The rules are checked by the library the Edge Agent and the
     * Admin UI use, with the device's metrics as its context. */
    it("gives rules the rule library accepts", () => {
        const rules = derived_rules(tags);
        const metrics: any = Object.fromEntries(tags.map(t => [t.Name,
            { type: t.type, connection: "c" }]));
        for (const m of rules) metrics[m.name] = { type: m.type, derived: m.rule };
        const check = validate_device({
            metrics, connections: { c: { polled: false, name: "c" } }, first_connection: "c",
        });
        expect(check.problems).toEqual([]);
    });
});

describe("derived_plan", () => {
    it("picks the pushed and the polled device with the most numeric metrics", () => {
        const plan = derived_plan(example_rig());
        expect(plan.map(d => [d.connection.protocol, d.device])).toEqual([
            ["MQTT", "Device_1"], ["REST", "Device_1"],
        ]);
        expect(plan[0].metrics.some(m => m.rule.Group == "Joints")).toBe(true);
    });
});

describe("the rules in an Edge Agent config", () => {
    const rules = derived_rules([tag("A", "Double"), tag("B", "Double")]);
    const form1 = () => ({ deviceConnections: [{ devices: [{ deviceId: "D", tags: [tag("A", "Double")] }] }] });
    const form2 = () => ({ version: 2, devices: [{ deviceId: "D", tags: [tag("A", "Double")] }] });

    it.each([["form 1", form1], ["form 2", form2]])("are added to a device in %s, and found again", (_, make) => {
        const config: any = make();
        expect(add_derived_tags(config, "D", rules)).toBe(1);
        expect(rule_devices(config)).toEqual([{ device: "D", metrics: rules }]);
    });

    it("replace the ones added before", () => {
        const config: any = form2();
        add_derived_tags(config, "D", rules);
        add_derived_tags(config, "D", rules.slice(0, 1));
        expect(config.devices[0].tags.map((t: any) => t.Name)).toEqual(["A", "Derived_Scaled"]);
    });

    it("are written as apply_device writes them, and as the editor saves them", () => {
        expect(config_tags(rules)[0]).toEqual({ Name: "Derived_Scaled", type: "Double",
            method: "GET", recordToDB: true, derived: rules[0].rule });
        expect(origin_map_entries(rules).Derived_Scaled).toEqual({
            Sparkplug_Type: "Double", Method: "GET", Record_To_Historian: true,
            Derived: JSON.stringify(rules[0].rule),
        });
    });
});

describe("load --derived", () => {
    beforeEach(() => { jest.spyOn(console, "log").mockImplementation(() => {}); });
    afterEach(() => jest.restoreAllMocks());

    async function cluster () {
        const fplus = fake_fplus();
        await fplus.ConfigDB.put_config("bdb13634-0b3d-4e38-a065-9d88c12ee78d",
            "c0000000-0000-4000-8000-000000000001", { namespace: "edge" });
        await fplus.ConfigDB.put_config(App.ServiceConfig, "619eecab-742d-4824-8b97-bcae472e5c04",
            { helm: { agent: "c0000000-0000-4000-8000-000000000002" } });
        return fplus;
    }

    it("puts the rules in the origin map and the Edge Agent config of the planned devices", async () => {
        const rig = example_rig();
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        await load(rig, { dry: false, derived: true }, fplus);

        for (const d of derived_plan(rig)) {
            const info = await cdb.get_config(App.DeviceInformation,
                device_uuid(rig, d.connection, d.device));
            expect(Object.keys(info.originMap).filter(k => k.startsWith("Derived_")))
                .toEqual(d.metrics.map(m => m.name));
            const config = await cdb.get_config(App.EdgeAgentConfig, node_uuid(rig, d.connection.node));
            expect(rule_devices(config)).toEqual([{ device: d.device, metrics: d.metrics }]);
        }
    });

    it("adds nothing without the flag", async () => {
        const rig = example_rig();
        const fplus = await cluster();
        await load(rig, { dry: false }, fplus);
        for (const n of rig.nodes)
            expect(rule_devices(await fplus.ConfigDB.get_config(App.EdgeAgentConfig,
                node_uuid(rig, n.name)))).toEqual([]);
    });

    it("adds the rules to a config the upgrade has rewritten, and runs again cleanly", async () => {
        const rig = example_rig();
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        await load(rig, { dry: false }, fplus);
        const [d] = derived_plan(rig);
        const nuuid = node_uuid(rig, d.connection.node);
        /* The upgrade's form 2 config, with a split driver entry. */
        const old = await cdb.get_config(App.EdgeAgentConfig, nuuid);
        const devices = old.deviceConnections.flatMap((c: any) => c.devices);
        await cdb.put_config(App.EdgeAgentConfig, nuuid, {
            version: 2, connections: [{ connType: "Driver" }], devices,
            deviceConnections: [{ connType: "Driver" }],
        });
        await load(rig, { dry: false, derived: true }, fplus);
        await load(rig, { dry: false, derived: true }, fplus);
        const config = await cdb.get_config(App.EdgeAgentConfig, nuuid);
        expect(config.connections).toEqual([{ connType: "Driver" }]);
        expect(rule_devices(config)).toEqual([{ device: d.device, metrics: d.metrics }]);
    });
    it("leaves a form 2 config as it is, apart from the rules", async () => {
        const rig = example_rig();
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        await load(rig, { dry: false }, fplus);
        const [d] = derived_plan(rig);
        const nuuid = node_uuid(rig, d.connection.node);
        /* A form 2 config has no deviceConnections at all. */
        const old = await cdb.get_config(App.EdgeAgentConfig, nuuid);
        const form2 = {
            version: 2, sparkplug: old.sparkplug,
            connections: [{ uuid: "c-1", connType: "Driver" }],
            devices: old.deviceConnections.flatMap((c: any) => c.devices),
        };
        await cdb.put_config(App.EdgeAgentConfig, nuuid, form2);
        await load(rig, { dry: false, derived: true }, fplus);
        const config = await cdb.get_config(App.EdgeAgentConfig, nuuid);
        expect(config.deviceConnections).toBeUndefined();
        expect(config.connections).toEqual(form2.connections);
        expect(rule_devices(config)).toEqual([{ device: d.device, metrics: d.metrics }]);
    });

    it("adds the rules to the origin map of a device whose connection has moved", async () => {
        const rig = example_rig();
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        await load(rig, { dry: false }, fplus);
        const [d] = derived_plan(rig);
        const cuuid = conn_uuid(rig, d.connection);
        const cconf = await cdb.get_config(App.ConnectionConfiguration, cuuid);
        await cdb.put_config(App.ConnectionConfiguration, cuuid,
            { ...cconf, driver: "d0000000-0000-4000-8000-00000000000d" });
        const duuid = device_uuid(rig, d.connection, d.device);
        const before = await cdb.get_config(App.DeviceInformation, duuid);
        await load(rig, { dry: false, derived: true }, fplus);
        const info = await cdb.get_config(App.DeviceInformation, duuid);
        expect(Object.keys(info.originMap).filter(k => k.startsWith("Derived_")))
            .toEqual(d.metrics.map(m => m.name));
        expect(info.connection).toBe(before.connection);
        expect((await cdb.get_config(App.ConnectionConfiguration, cuuid)).driver)
            .toBe("d0000000-0000-4000-8000-00000000000d");
    });
});

/*
 * Factory+ NodeJS Utilities
 * Tests for the Edge Agent config forms, the conversion and the checks
 * Copyright 2026 University of Sheffield AMRC
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    CONFIG_FORM, active_connections, check_device, config_form,
    connection_entries, device_connection_list, device_entries, device_tags,
    drop_connection_paths, is_read_metric, is_read_tag, metric_connection,
    origin_map_metrics, tag_connection, to_form_2,
} from "../lib/edge-config.js";
import {
    apply_connection, apply_device, config_driver_values, origin_map_tags,
    placement_tags, prune_connections,
} from "../lib/edge-config-apply.js";
import { find_device_entries, patch_isa95 } from "../lib/isa95.js";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)),
    "fixtures", "edge-config");

/* The fixture pairs, shared with acs-edge/tests/lib/edge-config.test.ts. */
const fixtures = fs.readdirSync(FIXTURES)
    .filter(f => f.endsWith(".json"))
    .sort()
    .map(f => ({ file: f, ...JSON.parse(fs.readFileSync(path.join(FIXTURES, f), "utf8")) }));

const C1 = "c0000000-0000-4000-8000-000000000001";
const C2 = "c0000000-0000-4000-8000-000000000002";
const C3 = "c0000000-0000-4000-8000-000000000003";
const NODE = "a0000000-0000-4000-8000-000000000001";
const OTHER_NODE = "a0000000-0000-4000-8000-000000000002";
const DEVICE = "d0000000-0000-4000-8000-000000000001";

describe("to_form_2 on the fixture pairs", () => {
    for (const fx of fixtures) {
        test(`${fx.file}: ${fx.description}`, () => {
            const before = structuredClone(fx.old);
            const { config, converted, problems } = to_form_2(fx.old);

            assert.deepEqual(fx.old, before, "the config given is not changed");
            assert.deepEqual(problems.map(p => p.kind), fx.problems);

            if (fx.form2 === "same") {
                assert.equal(converted, false);
                assert.equal(config, fx.old);
            }
            else if (fx.form2 === null) {
                assert.equal(converted, false);
                assert.equal(config, fx.old);
                assert.equal(config_form(config), 1);
            }
            else {
                assert.equal(converted, true);
                assert.deepEqual(config, fx.form2);
                assert.equal(JSON.stringify(config), JSON.stringify(fx.form2),
                    "the keys come out in the fixture's order");
            }
        });

        test(`${fx.file}: converting twice changes nothing`, () => {
            const once = to_form_2(fx.old).config;
            const twice = to_form_2(once);
            assert.equal(twice.converted, false);
            assert.equal(twice.config, once);
        });
    }

    test("every problem has a message", () => {
        for (const fx of fixtures)
            for (const p of to_form_2(fx.old).problems)
                assert.match(p.message, /\w/);
    });

    test("polled comes from the function given, only when it says", () => {
        const fx = fixtures.find(f => f.file == "two-connections.json");
        const { config } = to_form_2(fx.old, {
            polled: e => e.uuid == C1 ? true : e.uuid == C2 ? false : undefined,
        });
        assert.deepEqual(config.connections.map(c => c.polled), [true, false, undefined]);
        assert.ok(!("polled" in config.connections[2]));
    });

    test("an entry whose connection has no ConfigDB entry leaves the config in form 1", () => {
        const fx = fixtures.find(f => f.file == "two-connections.json");
        const { config, converted, problems } = to_form_2(fx.old, { known: u => u != C2 });
        assert.equal(converted, false);
        assert.equal(config, fx.old);
        assert.deepEqual(problems.map(p => [p.kind, p.uuid]), [["unknown-connection", C2]]);
    });

    test("a device's own connection keys from before are not trusted", () => {
        const { config } = to_form_2({ deviceConnections: [{
            uuid: C1, devices: [{ deviceId: "d", connection: C2, connections: [C3],
                requiredConnections: [C3], tags: [] }],
        }] });
        assert.deepEqual(config.devices, [{ deviceId: "d", tags: [], connection: C1 }]);
    });

    test("a version 1 config is form 1, and loses its version", () => {
        assert.equal(config_form({ version: 1, deviceConnections: [] }), 1);
        assert.deepEqual(to_form_2({ version: 1, deviceConnections: [] }).config,
            { version: 2, connections: [], devices: [] });
    });

    test("null and non-objects are returned as they are", () => {
        assert.equal(to_form_2(null).config, null);
        assert.equal(to_form_2(undefined).config, undefined);
    });
});

describe("config_form", () => {
    test("no version is form 1", () => assert.equal(config_form({ deviceConnections: [] }), 1));
    test("version 2 is form 2", () => assert.equal(config_form({ version: 2 }), 2));
    test("a later version is that version", () => assert.equal(config_form({ version: 3 }), 3));
    test("a version that is not a number is form 1", () =>
        assert.equal(config_form({ version: "2" }), 1));
    test("this release writes form 2", () => assert.equal(CONFIG_FORM, 2));
});

describe("connection_entries, device_entries and device_tags", () => {
    const form1 = fixtures.find(f => f.file == "two-connections.json").old;
    const form2 = fixtures.find(f => f.file == "two-connections.json").form2;

    test("read either form", () => {
        for (const config of [form1, form2]) {
            assert.deepEqual(connection_entries(config).map(c => c.uuid), [C1, C2, C3]);
            assert.deepEqual(device_entries(config).map(d => d.deviceId), ["Robot_1", "Cell_1"]);
        }
    });

    test("return the config's own entries", () => {
        const config = structuredClone(form2);
        connection_entries(config)[0].name = "changed";
        device_entries(config)[0].deviceId = "changed";
        assert.equal(config.connections[0].name, "changed");
        assert.equal(config.devices[0].deviceId, "changed");
    });

    test("give each tag the connection it reads through", () => {
        for (const config of [form1, form2]) {
            const [robot, cell] = device_entries(config);
            assert.deepEqual(device_tags(config, robot).map(t => t.connection?.uuid), [C1]);
            assert.deepEqual(device_tags(config, cell).map(t => t.connection?.uuid), [C2]);
        }
    });

    test("a tag on a further connection reads through it", () => {
        const config = fixtures.find(f => f.file == "already-form-2.json").old;
        const [robot] = device_entries(config);
        assert.deepEqual(device_tags(config, robot).map(t => t.connection?.uuid), [C1, C2]);
        assert.deepEqual(active_connections(robot), [C1, C2]);
    });

    test("a static tag and a tag on an unknown connection have none", () => {
        const config = { version: 2, connections: [{ uuid: C1 }], devices: [{
            deviceId: "d", connection: C1, tags: [
                { Name: "s", value: 1 },
                { Name: "x", address: "a", connection: C3 },
            ],
        }] };
        assert.deepEqual(device_tags(config, config.devices[0]).map(t => t.connection), [undefined, undefined]);
    });

    test("missing or broken lists read as empty", () => {
        assert.deepEqual(connection_entries({}), []);
        assert.deepEqual(device_entries({ version: 2 }), []);
        assert.deepEqual(device_entries({ deviceConnections: [null, { devices: "x" }] }), []);
        assert.deepEqual(connection_entries(null), []);
    });
});

describe("device connections and tags", () => {
    test("device_connection_list puts the first connection first, once each", () => {
        assert.deepEqual(device_connection_list({ connection: C1, connections: [C2, C1, C3] }), [C1, C2, C3]);
        assert.deepEqual(device_connection_list({ connection: null, connections: [C2] }), [C2]);
        assert.deepEqual(device_connection_list({}), []);
    });

    test("tag_connection falls back to the first connection", () => {
        assert.equal(tag_connection({ connection: C1 }, { address: "a" }), C1);
        assert.equal(tag_connection({ connection: C1 }, { address: "a", connection: C2 }), C2);
        assert.equal(tag_connection({ connection: C1 }, { address: "a", connection: "" }), C1);
    });

    test("is_read_tag: an address or a path, and no rule", () => {
        assert.equal(is_read_tag({ address: "a" }), true);
        assert.equal(is_read_tag({ path: "$.x" }), true);
        assert.equal(is_read_tag({ value: 1 }), false);
        assert.equal(is_read_tag({ address: "" }), true, "the UDP address");
        assert.equal(is_read_tag({ path: "" }), false);
        assert.equal(is_read_tag({ address: "a", derived: { Kind: "Scale" } }), false);
    });

    test("a device that reads nothing has no active connections", () => {
        assert.deepEqual(active_connections({ connection: C1, connections: [C2], tags: [] }), []);
    });

    test("drop_connection_paths removes paths of one connection only", () => {
        const config = { version: 2, connections: [], devices: [{
            deviceId: "d", connection: C1, tags: [
                { Name: "a", address: "x", path: "p" },
                { Name: "b", address: "x", path: "p", connection: C2 },
            ],
        }] };
        assert.equal(drop_connection_paths(config, C2), 1);
        assert.deepEqual(config.devices[0].tags.map(t => t.path), ["p", undefined]);
    });
});

describe("origin maps", () => {
    const origin = {
        Schema_UUID: "50000000-0000-4000-8000-000000000001",
        Instance_UUID: DEVICE,
        Axes: { 1: { Angle: { Sparkplug_Type: "Double", Address: "ns=2;s=J1", Record_To_Historian: true } } },
        Cell: { Door: { Sparkplug_Type: "Boolean", Address: "ns=3;s=Door", Connection: C2 } },
        Serial: { Sparkplug_Type: "String", Value: "SN" },
        Rule: { Sparkplug_Type: "Double", Derived: "{\"Kind\":\"Scale\"}" },
    };

    test("origin_map_metrics finds every metric with its path", () => {
        assert.deepEqual(origin_map_metrics(origin).map(m => m.path),
            ["Axes/1/Angle", "Cell/Door", "Serial", "Rule"]);
    });

    test("is_read_metric", () => {
        assert.deepEqual(origin_map_metrics(origin).map(m => is_read_metric(m.metric)),
            [true, true, false, false]);
    });

    test("metric_connection", () => {
        const info = { connection: C1 };
        assert.equal(metric_connection(info, origin.Axes[1].Angle), C1);
        assert.equal(metric_connection(info, origin.Cell.Door), C2);
        assert.equal(metric_connection({}, origin.Axes[1].Angle), null);
    });

    test("origin_map_tags gives a connection only off the first connection", () => {
        const tags = origin_map_tags(origin, C1);
        assert.deepEqual(tags.map(t => [t.Name, t.connection]), [
            ["Schema_UUID", undefined],
            ["Instance_UUID", undefined],
            ["Axes/1/Angle", undefined],
            ["Cell/Door", C2],
            ["Serial", undefined],
            ["Rule", undefined],
        ]);
    });

    test("a Connection naming the first connection gives no key", () => {
        const tags = origin_map_tags({ M: { Sparkplug_Type: "Int32", Address: "a", Connection: C1 } }, C1);
        assert.deepEqual(tags, [{ Name: "M", type: "Int32", method: "GET",
            recordToDB: false, address: "a" }]);
    });
});

describe("check_device", () => {
    const context = { connections: [
        { uuid: C1, name: "Controller", node: NODE },
        { uuid: C2, name: "PLC", node: NODE },
        { uuid: C3, name: "Elsewhere", node: OTHER_NODE },
    ] };
    const metric = (extra = {}) => ({ Sparkplug_Type: "Int32", Address: "a", ...extra });

    test("a device with one connection", () => {
        assert.deepEqual(check_device({ node: NODE, connection: C1,
            originMap: { A: metric() } }, context), []);
    });

    test("a device with several connections", () => {
        assert.deepEqual(check_device({ node: NODE, connection: C1, connections: [C2],
            requiredConnections: [C2],
            originMap: { A: metric(), B: metric({ Connection: C2 }) } }, context), []);
    });

    test("a metric on a connection the device does not list", () => {
        const problems = check_device({ node: NODE, connection: C1,
            originMap: { G: { B: metric({ Connection: C2 }) } } }, context);
        assert.deepEqual(problems.map(p => [p.metric, p.connection]), [["G/B", C2]]);
        assert.match(problems[0].message, /PLC/);
    });

    test("a read metric with no connection at all", () => {
        const problems = check_device({ node: NODE, connection: null,
            originMap: { A: metric(), S: { Sparkplug_Type: "Int32", Value: 1 } } }, context);
        assert.deepEqual(problems.map(p => p.metric), ["A"]);
    });

    test("a device with no connection and nothing mapped is fine", () => {
        assert.deepEqual(check_device({ node: NODE, connection: null,
            originMap: { S: { Sparkplug_Type: "Int32", Value: 1 } } }, context), []);
    });

    test("a connection on another node", () => {
        const problems = check_device({ node: NODE, connection: C1, connections: [C3],
            originMap: {} }, context);
        assert.deepEqual(problems.map(p => p.connection), [C3]);
        assert.match(problems[0].message, /another node/);
    });

    test("a connection that does not exist", () => {
        const problems = check_device({ node: NODE, connection: "nope", originMap: {} }, context);
        assert.deepEqual(problems.map(p => p.connection), ["nope"]);
    });

    test("a required connection the device does not list", () => {
        const problems = check_device({ node: NODE, connection: C1,
            requiredConnections: [C2], originMap: {} }, context);
        assert.deepEqual(problems.map(p => p.connection), [C2]);
    });

    test("the rule check is run and its problems added", () => {
        const seen = [];
        const problems = check_device({ node: NODE, connection: C1, originMap: {} }, context, {
            check_rules: (d, c) => {
                seen.push([d.connection, c.connections.length]);
                return [{ metric: "R", message: "bad rule" }];
            },
        });
        assert.deepEqual(seen, [[C1, 3]]);
        assert.deepEqual(problems, [{ metric: "R", message: "bad rule" }]);
    });
});

describe("apply_device, apply_connection and prune_connections", () => {
    const SPLIT = { image: { repository: "edge-opcua" }, polled: false, pollInterval: true,
        metricPaths: false };
    const REST = { image: { repository: "edge-rest" }, polled: true };
    const record = (uuid, name, driver, extra = {}) => ({
        uuid, name, driver,
        config: { pollInt: 500, source: { payloadFormat: "JSON" }, config: { endpoint: name }, ...extra },
    });
    const context = { connections: [
        record(C1, "Controller", SPLIT),
        record(C2, "PLC bus", REST),
    ] };
    const info = (extra = {}) => ({
        node: NODE, connection: C1, schema: "50000000-0000-4000-8000-000000000001",
        originMap: {
            Schema_UUID: "50000000-0000-4000-8000-000000000001",
            Instance_UUID: DEVICE,
            J1: { Sparkplug_Type: "Double", Address: "ns=2;s=J1", Path: "unit" },
            Door: { Sparkplug_Type: "Boolean", Address: "door", Path: "$.v", Connection: C2 },
        },
        ...extra,
    });
    const empty = () => ({ version: 2, sparkplug: { asyncPubMode: true }, connections: [], devices: [] });

    test("a device with one connection gets the tags it always had", () => {
        const config = empty();
        const { entry } = apply_device(config, { uuid: DEVICE, name: "Robot_1",
            info: { ...info(), originMap: { ...info().originMap, Door: undefined } } }, context);
        assert.deepEqual(entry.tags.map(t => Object.keys(t).includes("connection")), [false, false, false]);
        assert.equal(entry.connection, C1);
        assert.ok(!("connections" in entry));
        assert.ok(!("payloadFormat" in entry));
        assert.deepEqual(config.connections.map(c => c.uuid), [C1]);
    });

    test("a device with two connections adds both entries", () => {
        const config = empty();
        const { entry } = apply_device(config, { uuid: DEVICE, name: "Robot_1",
            info: info({ connections: [C2], requiredConnections: [C1] }) }, context);
        assert.deepEqual(entry.connections, [C2]);
        assert.deepEqual(entry.requiredConnections, [C1]);
        assert.deepEqual(config.connections.map(c => [c.uuid, c.polled]), [[C1, false], [C2, true]]);
        /* The OPC UA driver takes no paths; REST does. */
        const byName = Object.fromEntries(entry.tags.map(t => [t.Name, t]));
        assert.equal(byName.J1.path, undefined);
        assert.equal(byName.Door.path, "$.v");
        assert.equal(byName.Door.connection, C2);
        /* "PLC bus" can't be a driver id. */
        assert.match(config.connections[1].driverId, /^plc-bus-c0000000$/);
    });

    test("keeps the keys central data does not hold", () => {
        const config = empty();
        config.devices.push({ deviceId: "Robot_1", pubInterval: 100, templates: [{ name: "T" }],
            payloadFormat: "JSON", futureKey: 1,
            tags: [{ Name: "Instance_UUID", value: DEVICE }] });
        const { entry } = apply_device(config, { uuid: DEVICE, name: "Robot_1", info: info() }, context);
        assert.equal(entry.pubInterval, 100);
        assert.deepEqual(entry.templates, [{ name: "T" }]);
        assert.equal(entry.futureKey, 1);
        assert.ok(!("payloadFormat" in entry));
        assert.equal(config.devices.length, 1);
    });

    test("marks a disabled device, and drops the mark when it is enabled again", () => {
        const config = empty();
        const off = apply_device(config, { uuid: DEVICE, name: "Robot_1",
            info: info({ enabled: false }) }, context).entry;
        assert.equal(off.enabled, false);
        const on = apply_device(config, { uuid: DEVICE, name: "Robot_1",
            info: info({ enabled: true }) }, context).entry;
        assert.ok(!("enabled" in on));
        assert.equal(config.devices.length, 1);
    });

    test("finds a renamed device by its instance UUID", () => {
        const config = empty();
        config.devices.push({ deviceId: "Old_Name", pubInterval: 7,
            tags: [{ Name: "Instance_UUID", value: DEVICE }] });
        apply_device(config, { uuid: DEVICE, name: "New_Name", info: info() }, context);
        assert.deepEqual(config.devices.map(d => [d.deviceId, d.pubInterval]), [["New_Name", 7]]);
    });

    test("removes another entry with the same device id", () => {
        const config = empty();
        config.devices.push({ deviceId: "Robot_1", tags: [] }, { deviceId: "Other", tags: [] });
        apply_device(config, { uuid: DEVICE, name: "Robot_1", info: info() }, context);
        apply_device(config, { uuid: DEVICE, name: "Robot_1", info: info() }, context);
        assert.deepEqual(config.devices.map(d => d.deviceId), ["Robot_1", "Other"]);
    });

    test("a required connection the device does not list is not written", () => {
        const config = empty();
        const { entry } = apply_device(config, { uuid: DEVICE, name: "R",
            info: info({ requiredConnections: [C3] }) }, context);
        assert.ok(!("requiredConnections" in entry));
    });

    test("an unknown connection is a warning, not an entry", () => {
        const config = empty();
        const { warnings } = apply_device(config, { uuid: DEVICE, name: "R",
            info: info({ connections: [C3] }) }, context);
        assert.equal(warnings.length, 1);
        assert.deepEqual(config.connections.map(c => c.uuid), [C1]);
    });

    test("a device with no connection and no origin map", () => {
        const config = empty();
        const { entry } = apply_device(config, { uuid: DEVICE, name: "R",
            info: { node: NODE, connection: null, schema: "s" } }, context);
        assert.equal(entry.connection, null);
        assert.deepEqual(entry.tags.map(t => t.Name), ["Schema_UUID"]);
        assert.deepEqual(config.connections, []);
    });

    test("refuses a form 1 config", () => {
        assert.throws(() => apply_device({ deviceConnections: [] }, { info: info() }, context), /form 1/);
        assert.throws(() => apply_connection({ deviceConnections: [] }, context.connections[0]), /form 1/);
    });

    test("apply_connection keeps the name, driver id and unknown keys", () => {
        const config = empty();
        config.connections.push({ uuid: C2, name: "Kept", driverId: "kept-id", delimiter: ";",
            futureKey: true, connType: "Driver", DriverDetails: {} });
        const entry = apply_connection(config, record(C2, "PLC bus", REST, { pollInt: 900 }), context);
        assert.deepEqual(entry, {
            uuid: C2, name: "Kept", driverId: "kept-id", delimiter: ";", futureKey: true,
            connType: "Driver", DriverDetails: { endpoint: "PLC bus" },
            pollInt: 900, payloadFormat: "JSON", polled: true,
        });
    });

    test("apply_connection leaves another connection's driver id alone", () => {
        const config = empty();
        config.connections.push({ uuid: C3, name: "Has.Dot", driverId: "has-dot-c0000000",
            connType: "Driver" });
        apply_connection(config, context.connections[0], context);
        assert.equal(config.connections[0].driverId, "has-dot-c0000000");
    });

    test("prune_connections removes what no device lists", () => {
        const config = empty();
        apply_device(config, { uuid: DEVICE, name: "R", info: info({ connections: [C2] }) }, context);
        config.connections.push({ uuid: C3, name: "spare" });
        const removed = prune_connections(config);
        assert.deepEqual(removed.map(c => c.uuid), [C3]);
        assert.deepEqual(config.connections.map(c => c.uuid), [C1, C2]);
        assert.deepEqual(prune_connections(config, [C1]), []);
    });

    test("config_driver_values gives each container its driver id", () => {
        const config = empty();
        apply_device(config, { uuid: DEVICE, name: "R", info: info({ connections: [C2] }) }, context);
        const values = config_driver_values(config, context);
        assert.deepEqual(Object.keys(values), ["Controller", "plc-bus-c0000000"]);
        assert.deepEqual(values.Controller, { image: SPLIT.image });
    });

    test("placement_tags renders a placement and keeps the old one on failure", () => {
        const existing = [{ Name: "Device_Information/ISA95_Hierarchy/Enterprise", value: "X" }];
        const failed = placement_tags([], { node: "nope" }, { nodes: new Map(), parents: new Map() },
            DEVICE, existing);
        assert.ok(failed.error);
        assert.deepEqual(failed.tags, existing);
        assert.deepEqual(placement_tags([{ Name: "A" }], null, null, DEVICE, existing).tags, [{ Name: "A" }]);
    });
});

/* Section 5.3 of docs/design/2026-12-01-derived-metrics-design.md. */
describe("apply_device with derived metrics", () => {
    const OPCUA = { image: { repository: "edge-opcua" }, metricPaths: false };
    const REST = { image: { repository: "edge-rest" }, polled: true };
    const UDP = { image: { repository: "edge-udp" } };
    const record = (uuid, name, driver) => ({
        uuid, name, driver,
        config: { pollInt: 500, source: { payloadFormat: "JSON" }, config: {} },
    });
    const context = { connections: [
        record(C1, "Controller", OPCUA),
        record(C2, "PLC", REST),
        record(C3, "Datagrams", UDP),
    ] };
    const empty = () => ({ version: 2, sparkplug: {}, connections: [], devices: [] });
    const SCALE = {
        Kind: "Scale",
        Inputs: { x: { Address: "ns=2;s=R1.J1.Position", Path: "value", Type: "DoubleLE" } },
        Scale: 57.29577951308232, Group: "Joints",
        Trigger: { On: "Change", Wait: 20 },
    };
    const FORMULA = {
        Kind: "Formula",
        Inputs: {
            moving: { Metric: "Status/Is_Moving" },
            door: { Address: "door", Path: "$.v", Type: "Boolean", Connection: C2 },
            pulse: { Address: "", Type: "UInt8", Connection: C3 },
        },
        Formula: "moving and not door and pulse > 0",
        Trigger: { On: "Change", Wait: 20 },
    };
    const info = (originMap, extra = {}) => ({
        node: NODE, connection: C1, connections: [C2, C3], schema: "s",
        originMap: { Schema_UUID: "s", Instance_UUID: DEVICE, ...originMap },
        ...extra,
    });
    const tag = (entry, name) => entry.tags.find(t => t.Name == name);

    test("writes the rule on the tag exactly as stored", () => {
        const stored = JSON.stringify(FORMULA);
        const { entry } = apply_device(empty(), { uuid: DEVICE, name: "R", info: info({
            Status: {
                Is_Moving: { Sparkplug_Type: "Boolean", Address: "moving", Path: "$.v" },
                Running: { Sparkplug_Type: "Boolean", Derived: stored },
            },
        }) }, context);
        const t = tag(entry, "Status/Running");
        assert.deepEqual(t, { Name: "Status/Running", type: "Boolean", method: "GET",
            recordToDB: false, derived: FORMULA });
        /* The rule's keys keep their order and spelling. */
        assert.equal(JSON.stringify(t.derived), stored);
    });

    test("a derived tag carries no address, path, value or connection", () => {
        const { entry } = apply_device(empty(), { uuid: DEVICE, name: "R", info: info({
            A: { Sparkplug_Type: "Double", Address: "old", Path: "old", Value: 3,
                Connection: C2, Derived: JSON.stringify(SCALE) },
        }) }, context);
        const t = tag(entry, "A");
        for (const k of ["address", "path", "value", "connection"])
            assert.ok(!(k in t), k);
        assert.ok(t.derived);
    });

    test("a null Derived is no rule", () => {
        const { entry } = apply_device(empty(), { uuid: DEVICE, name: "R", info: info({
            A: { Sparkplug_Type: "Double", Address: "a", Path: "$.v", Derived: null },
        }) }, context);
        assert.deepEqual(tag(entry, "A").address, "a");
        assert.ok(!("derived" in tag(entry, "A")));
    });

    test("a rule that is not a JSON object is copied as the string stored", () => {
        const { entry } = apply_device(empty(), { uuid: DEVICE, name: "R", info: info({
            A: { Sparkplug_Type: "Double", Derived: "{not json" },
        }) }, context);
        assert.equal(tag(entry, "A").derived, "{not json");
    });

    test("removes Path from a direct read whose connection's driver takes no paths", () => {
        const { entry } = apply_device(empty(), { uuid: DEVICE, name: "R", info: info({
            J1: { Sparkplug_Type: "Double", Derived: JSON.stringify(SCALE) },
            Status: {
                Is_Moving: { Sparkplug_Type: "Boolean", Address: "moving", Path: "$.v", Connection: C2 },
                Running: { Sparkplug_Type: "Boolean", Derived: JSON.stringify(FORMULA) },
            },
        }) }, context);
        /* x uses the first connection, OPC UA, which takes no paths. */
        assert.ok(!("Path" in tag(entry, "J1").derived.Inputs.x));
        /* door is on the REST connection, which does. */
        assert.equal(tag(entry, "Status/Running").derived.Inputs.door.Path, "$.v");
    });

    test("keeps the empty address of a UDP direct read", () => {
        const { entry } = apply_device(empty(), { uuid: DEVICE, name: "R", info: info({
            Running: { Sparkplug_Type: "Boolean", Derived: JSON.stringify(FORMULA) },
        }) }, context);
        assert.equal(tag(entry, "Running").derived.Inputs.pulse.Address, "");
        assert.equal(tag(entry, "Running").derived.Inputs.pulse.Connection, C3);
    });

    test("a rule edited twice is written as the second edit", () => {
        const config = empty();
        const first = { ...SCALE, Offset: 1 };
        const second = { ...SCALE };
        apply_device(config, { uuid: DEVICE, name: "R",
            info: info({ J1: { Sparkplug_Type: "Double", Derived: JSON.stringify(first) } }) }, context);
        const { entry } = apply_device(config, { uuid: DEVICE, name: "R",
            info: info({ J1: { Sparkplug_Type: "Double", Derived: JSON.stringify(second) } }) }, context);
        assert.ok(!("Offset" in tag(entry, "J1").derived));
    });

    test("a direct read counts as a use of its connection", () => {
        const { entry } = apply_device(empty(), { uuid: DEVICE, name: "R", info: info({
            Running: { Sparkplug_Type: "Boolean", Derived: JSON.stringify(FORMULA) },
        }) }, context);
        /* Running reads through C2 and C3 only, by its direct reads. */
        assert.deepEqual(active_connections(entry), [C2, C3]);
    });

    test("drop_connection_paths removes the Path of the connection's direct reads", () => {
        const config = empty();
        apply_device(config, { uuid: DEVICE, name: "R", info: info({
            Running: { Sparkplug_Type: "Boolean", Derived: JSON.stringify(FORMULA) },
        }) }, context);
        assert.equal(drop_connection_paths(config, C2), 1);
        assert.ok(!("Path" in config.devices[0].tags.find(t => t.Name == "Running").derived.Inputs.door));
    });

    test("is_read_tag and is_read_metric are false for a derived metric", () => {
        assert.equal(is_read_tag({ address: "a", method: "GET", derived: SCALE }), false);
        assert.equal(is_read_metric({ Sparkplug_Type: "Double", Address: "a",
            Derived: JSON.stringify(SCALE) }), false);
    });
});

describe("check_device with a rule check", () => {
    const context = { connections: [
        { uuid: C1, name: "Controller", node: NODE },
        { uuid: C2, name: "PLC", node: NODE },
    ] };
    /* A stand-in for the rule library's check, which the shared
     * library does not import. It refuses a rule whose Kind is
     * "Broken". */
    const check_rules = device => origin_map_metrics(device.originMap)
        .filter(({ metric }) => typeof metric.Derived == "string"
            && JSON.parse(metric.Derived).Kind == "Broken")
        .map(({ path }) => ({ metric: path, message: `${path}: the rule has a problem` }));
    const device = (kind) => ({ node: NODE, connection: C1, originMap: {
        A: { Sparkplug_Type: "Int32", Address: "a" },
        D: { Sparkplug_Type: "Int32", Derived: JSON.stringify({ Kind: kind }) },
    } });

    test("a faulty rule stops the save of its own device", () => {
        assert.deepEqual(check_device(device("Broken"), context, { check_rules }).map(p => p.metric), ["D"]);
    });

    test("another device of the node saves", () => {
        assert.deepEqual(check_device(device("Scale"), context, { check_rules }), []);
    });

    test("a derived metric with a stale Address is not checked as a read", () => {
        const d = { node: NODE, connection: null, originMap: {
            D: { Sparkplug_Type: "Int32", Address: "left", Derived: JSON.stringify({ Kind: "Scale" }) },
        } };
        assert.deepEqual(check_device(d, context), []);
    });
});

describe("placement on form 2", () => {
    test("find_device_entries and patch_isa95 find a device at devices[]", () => {
        const config = { version: 2, connections: [], devices: [
            { deviceId: "d", tags: [{ Name: "Instance_UUID", value: DEVICE }] },
        ] };
        assert.equal(find_device_entries(config, DEVICE).length, 1);
        const { found, changed } = patch_isa95(config, DEVICE, null);
        assert.equal(found, 1);
        assert.equal(changed, false);
    });
});

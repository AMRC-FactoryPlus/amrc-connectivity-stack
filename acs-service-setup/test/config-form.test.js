/*
 * ACS service setup
 * Tests for the conversion of Edge Agent configs to form 2, and for
 * each existing step on a config in form 2
 * Copyright 2026 University of Sheffield AMRC
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { UUIDs } from "@amrc-factoryplus/service-client";

import { ConvertConfigForm } from "../lib/config-form.js";
import { DumpLoader } from "../lib/dumps.js";
import { EdgeScoutFixup } from "../lib/edge-scout.js";
import { migrate_edge_agent_config } from "../lib/manager-devices.js";
import { RetiredDriverCheck } from "../lib/retired-drivers.js";
import { MigrateSplitDrivers } from "../lib/split-drivers.js";
import { ACS, Edge } from "../lib/uuids.js";

import { FakeCDB } from "./fake-cdb.js";

const { App } = UUIDs;
const { Driver } = ACS;

function load_dump (file) {
    const loader = new DumpLoader({
        dumps: [], acs_config: {}, local: s => s, log: () => {},
    });
    return loader.parse_yaml(
        fs.readFileSync(new URL(`../dumps/${file}`, import.meta.url), "utf8"), file);
}

/* The DriverDefs as edge.yaml loads them. */
const DEFS = load_dump("edge.yaml")
    .find(d => d.configs?.[Edge.App.DriverDef]).configs[Edge.App.DriverDef];

const AGENT = "aaaaaaaa-0000-4000-8000-000000000001";
const OPCUA = "cccccccc-0000-4000-8000-000000000001";
const MODBUS = "cccccccc-0000-4000-8000-000000000004";
const OTHER = "cccccccc-0000-4000-8000-000000000009";

const OPCUA_DETAILS = { endpoint: "opc.tcp://opc-server:4840", securityMode: "None",
    securityPolicy: "None", useCredentials: false };
const MODBUS_DETAILS = { host: "plc", port: 502, protocol: "tcp" };

const cconf = (driver, config, payloadFormat) => ({
    driver, edgeAgent: AGENT, config, deployment: {},
    source: { payloadFormat },
    topology: { cluster: "cluster-uuid", hostname: "edge-1" },
});

const tag = (Name, address, path, extra = {}) => ({
    Name, type: "Double", method: "GET", address, path, recordToDB: true, ...extra,
});

/* A form 1 config: an OPC UA connection on its split driver and a
 * Modbus one, each with a device, and keys no one names. */
function form_1 () {
    return {
        sparkplug: { asyncPubMode: true },
        laterKey: { kept: true },
        deviceConnections: [
            { uuid: OPCUA, name: "OPC", connType: "Driver", DriverDetails: OPCUA_DETAILS,
                pollInt: 1000, payloadFormat: "JSON", laterEntryKey: 1,
                devices: [{ deviceId: "Robot", templates: [], pubInterval: 0,
                    payloadFormat: "JSON", tags: [tag("Speed", "ns=2;s=x", "")] }] },
            { uuid: MODBUS, name: "PLC", connType: "Driver", DriverDetails: MODBUS_DETAILS,
                pollInt: 2000, payloadFormat: "Buffer",
                devices: [{ deviceId: "Cell", templates: [], pubInterval: 0,
                    tags: [tag("Door", "1,1", "0")] }] },
        ],
    };
}

function site (config = form_1()) {
    const cdb = new FakeCDB();
    for (const [uuid, def] of Object.entries(DEFS))
        cdb.set(App.DriverDefinition, uuid, def);
    cdb.set(App.ConnectionConfiguration, OPCUA,
        cconf(Driver.OPCUASplit, OPCUA_DETAILS, "JSON"));
    cdb.set(App.ConnectionConfiguration, MODBUS,
        cconf(Driver.Modbus, MODBUS_DETAILS, "Buffer"));
    cdb.set(App.EdgeAgentConfig, AGENT, config);
    cdb.set(Edge.App.Deployment, AGENT, {
        cluster: "cluster-uuid", hostname: "edge-1", chart: "chart-uuid", name: "agent",
        values: { name: "agent", uuid: AGENT, drivers: {
            OPC: { image: { repository: "edge-opcua" } },
            PLC: { image: { repository: "edge-modbus" } },
        } },
    });
    return cdb;
}

function convert (cdb, settings) {
    const lines = [];
    const log = (...args) => lines.push(args.join(" "));
    return new ConvertConfigForm({ fplus: { ConfigDB: cdb }, settings, log })
        .run().then(count => ({ count, lines }));
}

const config_of = cdb => cdb.get(App.EdgeAgentConfig, AGENT);
const config_writes = cdb => cdb.writes.filter(w => w.app == App.EdgeAgentConfig);

describe("the polled DriverDefs", () => {
    /* `polled` must match whether the driver answers the Edge Agent's
     * poll, because the rule engine relies on it. The dump replaces
     * each DriverDef whole at every service-setup run, before the
     * conversion runs, so a site picks up a change here at upgrade. */
    test("only drivers that answer a poll are marked polled", () => {
        assert.equal(DEFS[Driver.OPCUASplit].polled, false);
        assert.equal(DEFS[Driver.OPCUASplit].pollInterval, true);
        assert.equal(DEFS[Driver.MQTTSplit].polled, false);
        assert.equal(DEFS[Driver.UDPSplit].polled, false);
        assert.equal(DEFS[Driver.RESTSplit].polled, true);
        assert.equal(DEFS[Driver.Modbus].polled, true);
    });
});

describe("the conversion to form 2", () => {
    test("converts a form 1 config, with polled from each driver's DriverDef", async () => {
        const cdb = site();
        const { count } = await convert(cdb);
        assert.equal(count.converted, 1);

        const got = config_of(cdb);
        assert.equal(got.version, 2);
        assert.equal(got.deviceConnections, undefined);
        assert.deepEqual(got.laterKey, { kept: true });
        /* edge-opcua ignores polls, so its DriverDef says not polled. */
        assert.deepEqual(got.connections.map(c => [c.uuid, c.polled]),
            [[OPCUA, false], [MODBUS, true]]);
        assert.equal(got.connections[0].laterEntryKey, 1);
        assert.deepEqual(got.devices.map(d => [d.deviceId, d.connection]),
            [["Robot", OPCUA], ["Cell", MODBUS]]);
        assert.equal(got.devices[0].payloadFormat, undefined);
        assert.deepEqual(got.devices[1].tags, [tag("Door", "1,1", "0")]);
    });

    test("changes nothing on a second run", async () => {
        const cdb = site();
        await convert(cdb);
        const writes = cdb.writes.length;
        const { count } = await convert(cdb);
        assert.equal(count.converted, 0);
        assert.equal(count.unchanged, 1);
        assert.equal(cdb.writes.length, writes);
    });

    test("with hold set, converts nothing and logs an error counting the configs", async () => {
        const cdb = site();
        const { count, lines } = await convert(cdb, { hold: true });
        assert.equal(count.held, 1);
        assert.deepEqual(config_writes(cdb), []);
        assert.equal(config_of(cdb).deviceConnections.length, 2);
        assert.ok(lines.some(l => l.startsWith("ERROR:") && l.includes("configForm.hold")));
    });

    test("with dryRun set, logs what it would convert and writes nothing", async () => {
        const cdb = site();
        const { count, lines } = await convert(cdb, { dryRun: true });
        assert.equal(count.converted, 1);
        assert.deepEqual(cdb.writes, []);
        assert.ok(lines.some(l => l.includes("would be converted")));
    });

    test("leaves a config whose connection has no ConnectionConfiguration in form 1", async () => {
        const config = form_1();
        config.deviceConnections[1].uuid = OTHER;
        const cdb = site(config);
        const { count, lines } = await convert(cdb);
        assert.equal(count.problems, 1);
        assert.deepEqual(config_writes(cdb), []);
        assert.ok(lines.some(l => l.startsWith("ERROR:") && l.includes(OTHER)));
    });

    test("keeps the later of a device under two connections, and says so", async () => {
        const config = form_1();
        config.deviceConnections[1].devices[0].deviceId = "Robot";
        const cdb = site(config);
        const { lines } = await convert(cdb);
        assert.deepEqual(config_of(cdb).devices.map(d => [d.deviceId, d.connection]),
            [["Robot", MODBUS]]);
        assert.ok(lines.some(l => l.includes("Device Robot is under connections")));
    });

    test("converts a config saved during the run as saved", async () => {
        const cdb = site();
        cdb.stale.push([App.EdgeAgentConfig, AGENT]);
        const { count } = await convert(cdb);
        assert.equal(count.converted, 1);
        assert.equal(config_of(cdb).version, 2);
    });

    test("leaves a form 2 config alone", async () => {
        const cdb = site();
        await convert(cdb);
        const before = config_of(cdb);
        cdb.writes.length = 0;
        await convert(cdb);
        assert.deepEqual(config_of(cdb), before);
        assert.deepEqual(cdb.writes, []);
    });
});

describe("the alert type and the config schema", () => {
    test("the device connection alert type is loaded", () => {
        const objs = load_dump("alerts.yaml")[0].objects[Edge.Class.Alert];
        assert.equal(objs[Edge.Alert.Agent.DeviceConnection]?.name,
            "Edge Agent: Device connection down");
        assert.equal(Edge.Alert.Agent.DeviceConnection, "5cdbe46b-b955-425c-89aa-d557003c5978");
    });

    test("the Edge Agent config schema refuses a config with both forms' keys", () => {
        const schema = load_dump("edge.yaml")
            .find(d => d.configs?.[App.ConfigSchema]?.[App.EdgeAgentConfig])
            .configs[App.ConfigSchema][App.EdgeAgentConfig];
        assert.deepEqual(schema.not, { required: ["version", "deviceConnections"] });
    });
});

/* Each step that runs before the conversion on an upgrade also runs on
 * every later upgrade, so on a config already in form 2. */
describe("each existing step on a form 2 config", () => {
    async function form_2_site () {
        const cdb = site();
        await convert(cdb);
        cdb.writes.length = 0;
        return cdb;
    }

    test("registering connections skips it", async () => {
        const cdb = await form_2_site();
        cdb.class_members = async () => [];
        const before = config_of(cdb);
        await migrate_edge_agent_config({
            fplus: { ConfigDB: cdb, debug: { bound: () => () => {} } },
        });
        assert.deepEqual(config_of(cdb), before);
        assert.deepEqual(config_writes(cdb), []);
    });

    test("the split driver move moves a built-in entry and drops the paths that read through it", async () => {
        const cdb = await form_2_site();
        const config = config_of(cdb);
        /* Put the OPC UA connection back on its built-in driver, with a
         * metric path, and give the Modbus device a tag on it too. */
        Object.assign(config.connections[0], { connType: "OPC UA",
            OPCUAConnDetails: OPCUA_DETAILS, payloadFormat: "Defined by Protocol" });
        delete config.connections[0].DriverDetails;
        config.devices[0].tags = [tag("Speed", "ns=2;s=x", "mm")];
        config.devices[1].connections = [OPCUA];
        config.devices[1].tags.push(tag("Temp", "ns=2;s=t", "deg", { connection: OPCUA }));
        cdb.set(App.EdgeAgentConfig, AGENT, config);
        cdb.set(App.ConnectionConfiguration, OPCUA,
            cconf(Driver.OPCUA, OPCUA_DETAILS, "Defined by Protocol"));
        const deployment = cdb.get(Edge.App.Deployment, AGENT);
        delete deployment.values.drivers.OPC;
        cdb.set(Edge.App.Deployment, AGENT, deployment);

        await new MigrateSplitDrivers({ fplus: { ConfigDB: cdb }, log: () => {} }).run();

        const got = config_of(cdb);
        assert.equal(got.version, 2);
        assert.equal(got.deviceConnections, undefined);
        assert.equal(got.connections[0].connType, "Driver");
        assert.equal(got.connections[0].payloadFormat, "JSON");
        assert.equal(got.devices[0].tags[0].path, undefined);
        assert.equal(got.devices[1].tags[1].path, undefined);
        /* The Modbus tag reads through Modbus, which keeps paths. */
        assert.equal(got.devices[1].tags[0].path, "0");
        assert.ok("OPC" in cdb.get(Edge.App.Deployment, AGENT).values.drivers);
    });

    test("the retired driver check reads its connections", async () => {
        const cdb = await form_2_site();
        const config = config_of(cdb);
        config.connections[1].connType = "S7";
        cdb.set(App.EdgeAgentConfig, AGENT, config);
        cdb.set(App.ConnectionConfiguration, MODBUS, cconf(Driver.Modbus, MODBUS_DETAILS, "Buffer"));
        const lines = [];
        const check = new RetiredDriverCheck({
            fplus: { ConfigDB: cdb }, log: (...a) => lines.push(a.join(" ")),
        });
        check.hide_driver = async () => false;
        const { warned } = await check.run();
        assert.deepEqual(warned, [MODBUS]);
    });

    test("the Edge Scout clean-up strips old scout keys from its connections", async () => {
        const cdb = await form_2_site();
        const config = config_of(cdb);
        config.connections[0].scout = { old: true };
        cdb.set(App.EdgeAgentConfig, AGENT, config);
        const fixup = new EdgeScoutFixup({ fplus: { ConfigDB: cdb }, log: () => {} });
        const changed = await fixup.strip_agent_configs();
        assert.deepEqual(changed, [AGENT]);
        const got = config_of(cdb);
        assert.equal(got.connections[0].scout, undefined);
        assert.equal(got.version, 2);
        assert.equal(got.deviceConnections, undefined);
    });
});

/*
 * ACS service setup
 * Tests for the repair of Edge Agent configs saved without a metric's
 * preferred source, and for its alert type
 * Copyright 2026 University of Sheffield AMRC
 *
 * See section 12 of docs/design/2026-12-10-preferred-source-design.md.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { UUIDs } from "@amrc-factoryplus/service-client";

import { DumpLoader } from "../lib/dumps.js";
import { RepairPreferredKeys } from "../lib/preferred-source.js";
import { Edge } from "../lib/uuids.js";

import { FakeCDB } from "./fake-cdb.js";

const { App } = UUIDs;

const AGENT = "aaaaaaaa-0000-4000-8000-000000000001";
const CTL = "cccccccc-0000-4000-8000-000000000001";
const STREAM = "cccccccc-0000-4000-8000-000000000002";
const OPCUA_STREAM = "cccccccc-0000-4000-8000-000000000003";
const DEVICE = "dddddddd-0000-4000-8000-000000000001";
const OTHER = "dddddddd-0000-4000-8000-000000000002";
const DRIVER_MQTT = "eeeeeeee-0000-4000-8000-000000000001";
const DRIVER_OPCUA = "eeeeeeee-0000-4000-8000-000000000002";

const angle = (extra = {}) => ({
    Sparkplug_Type: "Double", Address: "j1", Path: "$.v",
    Preferred_Connection: STREAM, Preferred_Address: "q", Preferred_Path: "$.q[0]",
    ...extra,
});
const info = (originMap, extra = {}) => ({
    connection: CTL, connections: [STREAM, OPCUA_STREAM],
    originMap: { Schema_UUID: "s", Instance_UUID: DEVICE, ...originMap },
    ...extra,
});
const tag = (Name, extra = {}) => ({
    Name, type: "Double", method: "GET", address: "j1", path: "$.v", recordToDB: false, ...extra,
});
const device = (deviceId, uuid, tags) => ({
    deviceId, connection: CTL, connections: [STREAM, OPCUA_STREAM],
    tags: [{ Name: "Instance_UUID", type: "UUID", method: "GET", value: uuid, recordToDB: true },
        { Name: "ISA95_Hierarchy/Site", type: "String", method: "GET", value: "Kept" },
        ...tags],
});

/* A form 2 config whose device was saved from a page loaded before
 * the upgrade: its tag has no preferred keys, while the origin map
 * has them. */
function site (tags = [tag("Angle")], originMap = { Angle: angle() }) {
    const cdb = new FakeCDB();
    cdb.set(App.EdgeAgentConfig, AGENT, {
        version: 2, sparkplug: {}, connections: [{ uuid: CTL }, { uuid: STREAM }],
        devices: [device("Robot", DEVICE, tags),
            device("Other", OTHER, [tag("Speed")])],
    });
    cdb.set(App.DeviceInformation, DEVICE, info(originMap));
    cdb.set(App.DeviceInformation, OTHER, info({ Speed: { Sparkplug_Type: "Double", Address: "s" } }));
    cdb.set(App.ConnectionConfiguration, STREAM, { driver: DRIVER_MQTT });
    cdb.set(App.ConnectionConfiguration, OPCUA_STREAM, { driver: DRIVER_OPCUA });
    cdb.set(App.DriverDefinition, DRIVER_MQTT, { image: { repository: "edge-mqtt" } });
    cdb.set(App.DriverDefinition, DRIVER_OPCUA, { image: { repository: "edge-opcua" },
        metricPaths: false });
    return cdb;
}

const run = cdb => new RepairPreferredKeys({ fplus: { ConfigDB: cdb }, log: () => {} }).run();
const tags_of = (cdb, name) => cdb.get(App.EdgeAgentConfig, AGENT).devices
    .find(d => d.deviceId == name).tags;

describe("the preferred source repair", () => {
    test("puts the keys back on a tag saved without them, and nothing else", async () => {
        const cdb = site();
        const before = tags_of(cdb, "Robot");
        const count = await run(cdb);
        assert.deepEqual(count, { repaired: 1, unchanged: 0, failed: 0 });
        const after = tags_of(cdb, "Robot");
        assert.deepEqual(after.find(t => t.Name == "Angle"), {
            ...before.find(t => t.Name == "Angle"),
            preferredConnection: STREAM, preferredAddress: "q", preferredPath: "$.q[0]",
        });
        /* The ISA-95 tag and the other device are as they were. */
        assert.deepEqual(after.filter(t => t.Name != "Angle"), before.filter(t => t.Name != "Angle"));
        assert.deepEqual(tags_of(cdb, "Other"), [...tags_of(site(), "Other")]);
    });

    test("drops a preferred path the connection's driver can't take", async () => {
        const cdb = site([tag("Angle")], { Angle: angle({ Preferred_Connection: OPCUA_STREAM,
            Preferred_Address: "ns=2;s=J1" }) });
        await run(cdb);
        const t = tags_of(cdb, "Robot").find(t => t.Name == "Angle");
        assert.equal(t.preferredAddress, "ns=2;s=J1");
        assert.ok(!("preferredPath" in t));
    });

    test("writes nothing when every config is right", async () => {
        const cdb = site();
        await run(cdb);
        cdb.writes.length = 0;
        const count = await run(cdb);
        assert.deepEqual(count, { repaired: 0, unchanged: 1, failed: 0 });
        assert.deepEqual(cdb.writes, []);
    });

    test("leaves a device with no preferred source alone", async () => {
        const cdb = site([tag("Angle")], { Angle: { Sparkplug_Type: "Double", Address: "j1" } });
        assert.deepEqual(await run(cdb), { repaired: 0, unchanged: 1, failed: 0 });
        assert.deepEqual(cdb.writes, []);
    });

    test("repairs a config saved again while it works", async () => {
        const cdb = site();
        cdb.stale.push([App.EdgeAgentConfig, AGENT]);
        assert.deepEqual(await run(cdb), { repaired: 1, unchanged: 0, failed: 0 });
        assert.equal(tags_of(cdb, "Robot").find(t => t.Name == "Angle").preferredConnection, STREAM);
    });

    test("leaves a form 1 config to the conversion", async () => {
        const cdb = site();
        cdb.set(App.EdgeAgentConfig, AGENT, { deviceConnections: [] });
        assert.deepEqual(await run(cdb), { repaired: 0, unchanged: 1, failed: 0 });
    });
});

describe("the preferred source alert type", () => {
    test("is loaded, with the UUID the Edge Agent publishes", () => {
        const loader = new DumpLoader({ dumps: [], acs_config: {}, local: s => s, log: () => {} });
        const dump = loader.parse_yaml(fs.readFileSync(
            new URL("../dumps/alerts.yaml", import.meta.url), "utf8"), "alerts.yaml");
        const objs = dump[0].objects[Edge.Class.Alert];
        assert.equal(objs[Edge.Alert.Agent.PreferredSource]?.name,
            "Edge Agent: Preferred source fault");
        assert.equal(Edge.Alert.Agent.PreferredSource, "8d758a85-0795-45fc-a4ff-143d44db7a71");
    });
});

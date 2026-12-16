/*
 * Factory+ NodeJS Utilities
 * Tests for preferred sources in the Edge Agent config and the checks
 * Copyright 2026 University of Sheffield AMRC
 *
 * See section 15 of docs/design/2026-12-10-preferred-source-design.md.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
    PREFERRED_TIMEOUT, active_connections, check_device,
    check_preferred_timeout, device_tags, drop_connection_paths,
    metric_preferred, origin_map_preferred, preferred_connections,
    preferred_only_connections, preferred_warnings, tag_preferred,
} from "../lib/edge-config.js";
import {
    apply_connection, apply_device, lacks_preferred_keys, origin_map_tags,
} from "../lib/edge-config-apply.js";

const C1 = "c0000000-0000-4000-8000-000000000001";
const C2 = "c0000000-0000-4000-8000-000000000002";
const C3 = "c0000000-0000-4000-8000-000000000003";
const NODE = "a0000000-0000-4000-8000-000000000001";
const DEVICE = "d0000000-0000-4000-8000-000000000001";

const OPCUA = { image: { repository: "edge-opcua" }, metricPaths: false };
const MQTT = { image: { repository: "edge-mqtt" } };
const UDP = { image: { repository: "edge-udp" } };
const record = (uuid, name, driver, extra = {}) => ({
    uuid, name, driver,
    config: { pollInt: 100, source: { payloadFormat: "JSON" }, config: {}, ...extra },
});
const context = { connections: [
    record(C1, "Controller", OPCUA),
    record(C2, "Stream", MQTT, { preferredTimeout: 500 }),
    record(C3, "Datagrams", UDP),
] };
const empty = () => ({ version: 2, sparkplug: {}, connections: [], devices: [] });

/* The robot of section 4: a joint angle from the controller, with the
 * stream as its preferred source. */
const angle = (extra = {}) => ({
    Sparkplug_Type: "Double", Eng_Unit: "deg", Address: "ns=2;s=J1.Angle",
    Record_To_Historian: true,
    Preferred_Connection: C2, Preferred_Address: "", Preferred_Path: "$.q[0]",
    ...extra,
});
const info = (originMap, extra = {}) => ({
    node: NODE, connection: C1, connections: [C2], schema: "s",
    originMap: { Schema_UUID: "s", Instance_UUID: DEVICE, ...originMap },
    ...extra,
});
const tag = (entry, name) => entry.tags.find(t => t.Name == name);

describe("metric_preferred and tag_preferred", () => {
    test("an address or a path makes a preferred source", () => {
        assert.deepEqual(metric_preferred(angle()), { connection: C2, address: "", path: "$.q[0]" });
        assert.deepEqual(metric_preferred(angle({ Preferred_Address: "topic", Preferred_Path: null })),
            { connection: C2, address: "topic", path: "" });
    });

    test("an empty address and no path is no preferred source", () => {
        assert.equal(metric_preferred(angle({ Preferred_Path: "" })), null);
        assert.equal(metric_preferred({ Sparkplug_Type: "Double", Address: "a" }), null);
    });

    test("the connection has no default", () => {
        assert.equal(metric_preferred(angle({ Preferred_Connection: undefined })).connection, null);
    });

    test("tag_preferred reads the same keys on a tag", () => {
        const t = { Name: "A", type: "Double", method: "GET", address: "a",
            preferredConnection: C2, preferredAddress: "x", preferredPath: "$.v" };
        assert.deepEqual(tag_preferred(t), { connection: C2, address: "x", path: "$.v" });
        assert.equal(tag_preferred({ ...t, address: undefined }), null);
        assert.equal(tag_preferred({ ...t, derived: {} }), null);
    });
});

describe("origin_map_tags with preferred sources", () => {
    test("copies the three keys to the tag", () => {
        const [, , t] = origin_map_tags({ Schema_UUID: "s", Instance_UUID: DEVICE,
            Axes: { Actual: angle() } }, C1);
        assert.deepEqual(t, {
            Name: "Axes/Actual", type: "Double", method: "GET", recordToDB: true,
            address: "ns=2;s=J1.Angle", engUnit: "deg",
            preferredConnection: C2, preferredAddress: "", preferredPath: "$.q[0]",
        });
    });

    test("a metric with no preferred source gets no new key", () => {
        const plain = { Sparkplug_Type: "Double", Address: "a", Record_To_Historian: true };
        const tags = origin_map_tags({ A: plain }, C1);
        assert.deepEqual(tags, [{ Name: "A", type: "Double", method: "GET",
            recordToDB: true, address: "a" }]);
    });

    test("explicit nulls remove the preferred source", () => {
        const tags = origin_map_tags({ A: angle({ Preferred_Connection: null,
            Preferred_Address: null, Preferred_Path: null }) }, C1);
        assert.ok(!Object.keys(tags[0]).some(k => k.startsWith("preferred")));
    });

    test("a derived or static metric carries no preferred source", () => {
        const tags = origin_map_tags({
            D: angle({ Derived: JSON.stringify({ Kind: "Scale" }) }),
            S: angle({ Address: undefined, Value: 3 }),
        }, C1);
        for (const t of tags)
            assert.ok(!Object.keys(t).some(k => k.startsWith("preferred")), t.Name);
    });
});

describe("apply_device and apply_connection with preferred sources", () => {
    test("writes the keys, and drops a preferred path the driver can't take", () => {
        const config = empty();
        const { entry } = apply_device(config, { uuid: DEVICE, name: "Robot_1", info: info({
            A: angle(),
            B: angle({ Address: "b", Connection: C2, Preferred_Connection: C1,
                Preferred_Address: "ns=2;s=B", Preferred_Path: "value" }),
        }) }, context);
        assert.equal(tag(entry, "A").preferredPath, "$.q[0]");
        /* OPC UA takes no paths, on either source. */
        assert.equal(tag(entry, "B").preferredPath, undefined);
        assert.equal(tag(entry, "B").preferredAddress, "ns=2;s=B");
    });

    test("changing and removing a preferred source", () => {
        const config = empty();
        apply_device(config, { uuid: DEVICE, name: "R", info: info({ A: angle() }) }, context);
        let { entry } = apply_device(config, { uuid: DEVICE, name: "R",
            info: info({ A: angle({ Preferred_Path: "$.q[1]" }) }) }, context);
        assert.equal(tag(entry, "A").preferredPath, "$.q[1]");
        ({ entry } = apply_device(config, { uuid: DEVICE, name: "R",
            info: info({ A: angle({ Preferred_Connection: null, Preferred_Address: null,
                Preferred_Path: null }) }) }, context));
        assert.ok(!Object.keys(tag(entry, "A")).some(k => k.startsWith("preferred")));
    });

    test("a device with no preferred source gives the same entry as before", () => {
        const plain = { Sparkplug_Type: "Double", Address: "ns=2;s=J1.Angle" };
        const config = empty();
        const { entry } = apply_device(config, { uuid: DEVICE, name: "R",
            info: info({ A: plain }, { connections: [] }) }, context);
        assert.ok(!("preferredPaused" in entry));
        assert.ok(!entry.tags.some(t => Object.keys(t).some(k => k.startsWith("preferred"))));
        assert.ok(!config.connections.some(c => "preferredTimeout" in c));
    });

    test("preferredPaused is copied, filtered to the device's connections", () => {
        const { entry } = apply_device(empty(), { uuid: DEVICE, name: "R",
            info: info({ A: angle() }, { preferredPaused: [C2, C3, C2] }) }, context);
        assert.deepEqual(entry.preferredPaused, [C2]);
        const again = apply_device(empty(), { uuid: DEVICE, name: "R",
            info: info({ A: angle() }, { preferredPaused: [] }) }, context);
        assert.ok(!("preferredPaused" in again.entry));
    });

    test("an unpaused device loses the list it had", () => {
        const config = empty();
        apply_device(config, { uuid: DEVICE, name: "R",
            info: info({ A: angle() }, { preferredPaused: [C2] }) }, context);
        const { entry } = apply_device(config, { uuid: DEVICE, name: "R",
            info: info({ A: angle() }) }, context);
        assert.ok(!("preferredPaused" in entry));
    });

    test("apply_connection copies preferredTimeout, and removes it when unset", () => {
        const config = empty();
        apply_device(config, { uuid: DEVICE, name: "R", info: info({ A: angle() }) }, context);
        const stream = config.connections.find(c => c.uuid == C2);
        assert.equal(stream.preferredTimeout, 500);
        assert.ok(!("preferredTimeout" in config.connections.find(c => c.uuid == C1)));
        apply_connection(config, record(C2, "Stream", MQTT), context);
        assert.ok(!("preferredTimeout" in stream));
    });

    test("drop_connection_paths drops preferred paths of that connection", () => {
        const config = empty();
        apply_device(config, { uuid: DEVICE, name: "R", info: info({ A: angle() }) }, context);
        assert.equal(drop_connection_paths(config, C2), 1);
        assert.equal(tag(config.devices[0], "A").preferredPath, undefined);
    });

    test("lacks_preferred_keys finds an entry saved without them", () => {
        const config = empty();
        const i = info({ A: angle() });
        const { entry } = apply_device(config, { uuid: DEVICE, name: "R", info: i }, context);
        assert.equal(lacks_preferred_keys(entry, i), false);
        delete tag(entry, "A").preferredConnection;
        assert.equal(lacks_preferred_keys(entry, i), true);
        assert.equal(lacks_preferred_keys(entry, info({ A: { Sparkplug_Type: "Double", Address: "a" } })), false);
    });
});

describe("the connections a device uses for preferred sources", () => {
    const device = {
        connection: C1, connections: [C2, C3],
        tags: [
            { Name: "A", type: "Double", method: "GET", address: "a",
                preferredConnection: C2, preferredAddress: "", preferredPath: "$.q[0]" },
            { Name: "B", type: "Double", method: "GET", address: "b", connection: C3,
                preferredConnection: C3, preferredAddress: "b2" },
        ],
    };

    test("a preferred-only connection is not active", () => {
        assert.deepEqual(active_connections(device), [C1, C3]);
        assert.deepEqual(preferred_connections(device), [C2, C3]);
        assert.deepEqual(preferred_only_connections(device), [C2]);
    });

    test("device_tags gives each tag its preferred connection entry", () => {
        const config = { version: 2, connections: [{ uuid: C1 }, { uuid: C2 }, { uuid: C3 }],
            devices: [device] };
        const out = device_tags(config, device);
        assert.deepEqual(out.map(t => [t.connection?.uuid, t.preferred?.uuid]),
            [[C1, C2], [C3, C3]]);
    });

    test("origin_map_preferred counts a direct read as a use", () => {
        const rule = JSON.stringify({ Kind: "Scale", Inputs: { x: { Address: "q", Connection: C2 } } });
        assert.deepEqual(origin_map_preferred(info({ A: angle() })), { preferred: [C2], only: [C2] });
        assert.deepEqual(origin_map_preferred(info({ A: angle(),
            R: { Sparkplug_Type: "Double", Derived: rule } })), { preferred: [C2], only: [] });
    });
});

describe("check_device with preferred sources", () => {
    const ctx = { connections: [
        { uuid: C1, name: "Controller", node: NODE },
        { uuid: C2, name: "Stream", node: NODE },
        { uuid: C3, name: "Datagrams", node: NODE },
    ] };
    const check = (originMap, extra = {}) => check_device(info(originMap, extra), ctx);

    test("a good preferred source", () => {
        assert.deepEqual(check({ A: angle() }), []);
    });

    test("needs an ordinary source, and no rule and no static value", () => {
        const problems = check({
            NoAddr: angle({ Address: undefined }),
            Rule: angle({ Derived: JSON.stringify({ Kind: "Scale" }) }),
            Static: angle({ Value: 3 }),
        });
        assert.deepEqual(problems.map(p => p.metric).sort(), ["NoAddr", "Rule", "Static"]);
    });

    test("the connection must be present and one of the device's", () => {
        const problems = check({
            None: angle({ Preferred_Connection: undefined }),
            Other: angle({ Preferred_Connection: C3 }),
        });
        assert.deepEqual(problems.map(p => p.metric), ["None", "Other"]);
        assert.match(problems[1].message, /Datagrams/);
    });

    test("the two sources must differ", () => {
        const problems = check({
            Same: angle({ Connection: C2, Address: "t", Path: "$.v",
                Preferred_Address: "t", Preferred_Path: "$.v" }),
            OneConnTwoTopics: angle({ Connection: C2, Address: "slow", Path: "$.v",
                Preferred_Address: "fast", Preferred_Path: "$.v" }),
        });
        assert.deepEqual(problems.map(p => p.metric), ["Same"]);
    });

    test("preferredPaused holds only the device's connections", () => {
        assert.deepEqual(check({ A: angle() }, { preferredPaused: [C2] }), []);
        const problems = check({ A: angle() }, { preferredPaused: [C3] });
        assert.deepEqual(problems.map(p => p.connection), [C3]);
        assert.equal(check({ A: angle() }, { preferredPaused: C2 }).length, 1);
    });

    test("a preferred-only connection can't be required", () => {
        const problems = check({ A: angle() }, { requiredConnections: [C2] });
        assert.deepEqual(problems.map(p => p.connection), [C2]);
        /* Once it also carries an ordinary source it may be. */
        assert.deepEqual(check({ A: angle(), B: { Sparkplug_Type: "Double",
            Address: "b", Connection: C2 } }, { requiredConnections: [C2] }), []);
    });

    test("no metric may be under Preferred_Source/", () => {
        const problems = check({ Preferred_Source: { x: { In_Use: {
            Sparkplug_Type: "Boolean", Address: "x" } } } });
        assert.deepEqual(problems.map(p => p.metric), ["Preferred_Source/x/In_Use"]);
    });
});

describe("check_preferred_timeout", () => {
    test("absent is the default", () => {
        assert.equal(check_preferred_timeout(undefined), null);
        assert.equal(PREFERRED_TIMEOUT.default, 1000);
    });
    test("a whole number from 100 to 60000", () => {
        for (const v of [100, 1000, 60000])
            assert.equal(check_preferred_timeout(v), null, v);
        for (const v of [99, 60001, 500.5, "500"])
            assert.match(check_preferred_timeout(v), /100 to 60000/, String(v));
    });
});

describe("preferred_warnings", () => {
    const ctx = (extra = {}) => ({ connections: [
        { uuid: C1, name: "Controller", pollInt: 100 },
        { uuid: C2, name: "Stream", preferredTimeout: 500, payloadFormat: "JSON", ...extra },
    ] });

    test("nothing for a good set-up", () => {
        assert.deepEqual(preferred_warnings(info({ A: angle() }), ctx(), { capable: true }), []);
    });

    test("nothing for a device with no preferred source", () => {
        assert.deepEqual(preferred_warnings(info({ A: { Sparkplug_Type: "Double",
            Address: "a" } }), ctx(), { capable: false }), []);
    });

    test("an Edge Agent without the capability", () => {
        const w = preferred_warnings(info({ A: angle() }), ctx(), { capable: false });
        assert.equal(w.length, 1);
        assert.match(w[0].message, /does not support preferred sources/);
    });

    test("a timeout shorter than the ordinary poll interval", () => {
        const w = preferred_warnings(info({ A: angle() }), { connections: [
            { uuid: C1, name: "Controller", pollInt: 250 },
            { uuid: C2, name: "Stream", preferredTimeout: 200 },
        ] });
        assert.deepEqual(w.map(x => x.metric), ["A"]);
        assert.match(w[0].message, /200 ms.*250 ms/);
    });

    test("a binary preferred connection, once per connection", () => {
        const w = preferred_warnings(info({ A: angle(), B: angle() }), ctx({ payloadFormat: "Buffer" }));
        assert.deepEqual(w.map(x => x.connection), [C2]);
    });

    test("a short Stale_After on a rule with the metric as an input", () => {
        const rule = s => JSON.stringify({ Kind: "Formula", Inputs: { a: { Metric: "A" } },
            Formula: "a", Stale_After: s, Trigger: { On: "All" } });
        const w = preferred_warnings(info({ A: angle(),
            Short: { Sparkplug_Type: "Double", Derived: rule(600) },
            Long: { Sparkplug_Type: "Double", Derived: rule(601) } }), ctx());
        assert.deepEqual(w.map(x => x.metric), ["Short"]);
    });
});

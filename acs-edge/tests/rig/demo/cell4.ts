/*
 * ACS Edge Agent
 * Showcase demo: Cell 4 as data, with types and the ConfigDB objects
 * it becomes
 * Copyright 2026 University of Sheffield
 *
 * cell4.json holds every connection, device, metric, rule and schema
 * slot of the demo, by name. Connections are named, never given by
 * UUID: `demo_ids` mints every UUID as a v5 UUID of a fixed namespace
 * and the object's name, so a second load finds the objects the first
 * made. The builders here turn the data into the ConfigDB entries the
 * Admin UI writes, and call no service: the loader (../load-demo.ts)
 * writes them, and the gate (cell4.test.ts) checks them.
 */

import fs from "fs";
import path from "path";

import { uuid_v5 } from "../acs.js";

/* A metric as cell4.json gives it: the origin map keys the Admin
 * saves, with `Connection` and `Preferred_Connection` as connection
 * names and `Derived` as the rule object. */
export interface DemoMetric {
    Sparkplug_Type:         string,
    Address?:               string,
    Path?:                  string,
    Connection?:            string,
    Value?:                 unknown,
    Eng_Unit?:              string,
    Eng_Low?:               number,
    Eng_High?:              number,
    Deadband?:              number,
    Preferred_Connection?:  string,
    Preferred_Address?:     string,
    Preferred_Path?:        string,
    Derived?:               Record<string, unknown>,
}

export interface DemoAgent {
    name:       string,
    limits:     { cpu: string, memory: string },
}

export interface DemoConnection {
    name:               string,
    agent:              string,
    /* A key of `drivers`. */
    driver:             string,
    /* Only for a driver that takes a poll interval: the Admin offers
     * the field, and saves it, for no other. */
    pollInt?:           number,
    preferredTimeout?:  number,
    /* The mock in the demo-plant pod that serves it. */
    mock:               string,
    config:             Record<string, unknown>,
}

export interface DemoDevice {
    name:                   string,
    agent:                  string,
    /* The name of its ISA-95 Work Unit. */
    placement:              string,
    schema:                 string,
    connection:             string,
    connections:            string[],
    requiredConnections:    string[],
    metrics:                Record<string, DemoMetric>,
    /* Schema slots with no metric yet, by path, with their type. */
    spare:                  Record<string, string>,
}

export interface Isa95Node {
    level:      string,
    name:       string,
    children?:  Isa95Node[],
}

/* A change to the loaded state, for the lint checks of the walkthrough:
 * metrics put on a device, connection UUIDs added to a device's list,
 * or a connection's preferred timeout. */
export interface DemoEdit {
    device?:            string,
    metrics?:           Record<string, DemoMetric>,
    connections?:       string[],
    connection?:        string,
    preferredTimeout?:  number,
}

export interface Cell4 {
    namespace:      string,
    host:           string,
    /* The split DriverDef UUIDs, by protocol. */
    drivers:        Record<string, string>,
    agents:         DemoAgent[],
    connections:    DemoConnection[],
    isa95:          Isa95Node,
    devices:        DemoDevice[],
    edits:          Record<string, DemoEdit>,
}

/* The prefix of every Edge Agent and schema the demo makes. */
export const DEMO_PREFIX = "Demo_";

/* The namespace of the demo's UUIDs. */
const DEMO_NAMESPACE = "4b0f3c55-1e8a-4d6b-9f27-6c3a1d9e0b74";

/* From lib/js-service-client/lib/uuids.js and
 * acs-admin/src/lib/schema/constants.js. */
export const METRIC_SCHEMA = "b16275f1-e443-4c41-a482-fcbdfbd20769";
export const SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";
export const SCHEMA_SOURCE = "acs-admin";

/* The keys of the three split DriverDefs that the config builders read,
 * as acs-service-setup/dumps/edge.yaml has them, for tests. The loader
 * reads the cluster's own. */
export const SPLIT_DRIVER_DEFS: Record<string, any> = {
    "d4d50f58-8af7-4690-8eac-9817b991eecf": {
        polled: false, pollInterval: true, metricPaths: false,
        image: { repository: "edge-opcua" }, stateDir: "/var/lib/edge-driver",
    },
    "540ae6a1-16c5-43d2-be9e-0bf0a628641e": {
        polled: false, image: { repository: "edge-mqtt" },
    },
    "5ede3d8d-7a45-47e4-9ee3-c4be844e40b2": {
        polled: true, image: { repository: "edge-rest" },
    },
};

/* The file beside this one. An ES module has no __dirname, and there
 * the file is found from the command's own path, as the image lays
 * out the build. */
export function cell4_file (): string {
    const dir = typeof __dirname == "string" ? __dirname
        : path.join(path.dirname(process.argv[1] ?? "."), "demo");
    return path.join(dir, "cell4.json");
}

export function read_cell4 (file?: string): Cell4 {
    return JSON.parse(fs.readFileSync(file ?? cell4_file(), "utf8"));
}

export function find_device (spec: Cell4, name: string): DemoDevice {
    const d = spec.devices.find(d => d.name == name);
    if (!d) throw new Error(`The demo has no device ${name}`);
    return d;
}

export function find_connection (spec: Cell4, name: string): DemoConnection {
    const c = spec.connections.find(c => c.name == name);
    if (!c) throw new Error(`The demo has no connection ${name}`);
    return c;
}

export const agent_connections = (spec: Cell4, agent: string) =>
    spec.connections.filter(c => c.agent == agent);
export const agent_devices = (spec: Cell4, agent: string) =>
    spec.devices.filter(d => d.agent == agent);

/* Every connection a device lists, first one first. */
export const device_connection_names = (d: DemoDevice) =>
    [d.connection, ...d.connections.filter(c => c != d.connection)];

/* Every ISA-95 node, children before their parent, so each node's
 * children exist when it is written. */
export function isa95_nodes (spec: Cell4): Isa95Node[] {
    const out: Isa95Node[] = [];
    const walk = (n: Isa95Node) => {
        for (const c of n.children ?? []) walk(c);
        out.push(n);
    };
    walk(spec.isa95);
    return out;
}

export interface DemoIds {
    agents:         Record<string, string>,
    connections:    Record<string, string>,
    devices:        Record<string, string>,
    schemas:        Record<string, string>,
    isa95:          Record<string, string>,
}

export const demo_uuid = (kind: string, name: string) =>
    uuid_v5(`${kind}\0${name}`, DEMO_NAMESPACE);

/* The UUID of every object the demo makes, by name. */
export function demo_ids (spec: Cell4): DemoIds {
    const map = (kind: string, names: string[]) =>
        Object.fromEntries(names.map(n => [n, demo_uuid(kind, n)]));
    return {
        agents:         map("agent", spec.agents.map(a => a.name)),
        connections:    map("connection", spec.connections.map(c => c.name)),
        devices:        map("device", spec.devices.map(d => d.name)),
        schemas:        map("schema", [...new Set(spec.devices.map(d => d.schema))]),
        isa95:          map("isa95", isa95_nodes(spec).map(n => n.name)),
    };
}

/* A connection's UUID from its name. A name the demo does not have is
 * taken to be a UUID already, as an edit's injected one is. */
function conn_id (ids: DemoIds, name: string) {
    return ids.connections[name] ?? name;
}

/* An origin map metric as the Admin saves it. */
export function origin_map_metric (m: DemoMetric, d: DemoDevice, ids: DemoIds) {
    const leaf: Record<string, unknown> = {
        Sparkplug_Type:         m.Sparkplug_Type,
        Method:                 "GET",
        Record_To_Historian:    m.Value === undefined,
    };
    if (m.Eng_Unit !== undefined) leaf.Eng_Unit = m.Eng_Unit;
    if (m.Eng_Low !== undefined) leaf.Eng_Low = m.Eng_Low;
    if (m.Eng_High !== undefined) leaf.Eng_High = m.Eng_High;
    if (m.Deadband !== undefined) leaf.Deadband = m.Deadband;
    if (m.Derived !== undefined) {
        leaf.Derived = JSON.stringify(m.Derived);
        return leaf;
    }
    if (m.Value !== undefined) {
        leaf.Value = m.Value;
        return leaf;
    }
    if (m.Address !== undefined) leaf.Address = m.Address;
    if (m.Path !== undefined) leaf.Path = m.Path;
    if (m.Connection !== undefined && m.Connection != d.connection)
        leaf.Connection = conn_id(ids, m.Connection);
    if (m.Preferred_Connection !== undefined) {
        leaf.Preferred_Connection = conn_id(ids, m.Preferred_Connection);
        leaf.Preferred_Address = m.Preferred_Address ?? "";
        leaf.Preferred_Path = m.Preferred_Path ?? "";
    }
    return leaf;
}

/* A device's origin map: one object per path segment, with the
 * device's schema and its own UUID at the top. */
export function origin_map (d: DemoDevice, ids: DemoIds) {
    const om: Record<string, any> = {
        Schema_UUID:    ids.schemas[d.schema],
        Instance_UUID:  ids.devices[d.name],
    };
    for (const [p, m] of Object.entries(d.metrics)) {
        const parts = p.split("/");
        let o = om;
        for (const s of parts.slice(0, -1)) o = (o[s] ??= {});
        o[parts[parts.length - 1]] = origin_map_metric(m, d, ids);
    }
    return om;
}

/* A device's Device Information, as the Admin has it after the device
 * is created, its connections added and its origin map saved. */
export function device_information (d: DemoDevice, ids: DemoIds, createdAt: string) {
    const info: Record<string, unknown> = {
        sparkplugName:  d.name,
        schema:         ids.schemas[d.schema],
        connection:     conn_id(ids, d.connection),
    };
    const further = d.connections.filter(c => c != d.connection);
    if (further.length) info.connections = further.map(c => conn_id(ids, c));
    if (d.requiredConnections.length)
        info.requiredConnections = d.requiredConnections.map(c => conn_id(ids, c));
    Object.assign(info, {
        node:       ids.agents[d.agent],
        originMap:  origin_map(d, ids),
        enabled:    true,
        createdAt,
    });
    return info;
}

/* A connection's ConnectionConfiguration, in the Admin's form. */
export function connection_configuration (spec: Cell4, c: DemoConnection, ids: DemoIds,
    cluster: string, createdAt: string)
{
    const driver = spec.drivers[c.driver];
    if (!driver) throw new Error(`Connection ${c.name} names driver ${c.driver}, which the demo does not have`);
    return {
        createdAt,
        config:     c.config,
        deployment: {},
        driver,
        edgeAgent:  ids.agents[c.agent],
        ...(c.pollInt !== undefined ? { pollInt: c.pollInt } : {}),
        ...(c.preferredTimeout !== undefined ? { preferredTimeout: c.preferredTimeout } : {}),
        source:     { payloadFormat: "JSON" },
        topology:   { cluster, hostname: null },
    };
}

/* Connection records as the shared config builders take them:
 * `{ uuid, name, node, config, driver }`, with `driver` the
 * DriverDefinition. */
export function connection_records (spec: Cell4, ids: DemoIds,
    driverdefs: Record<string, any>, cluster: string, createdAt = "")
{
    return spec.connections.map(c => ({
        uuid:   ids.connections[c.name],
        name:   c.name,
        node:   ids.agents[c.agent],
        config: connection_configuration(spec, c, ids, cluster, createdAt),
        driver: driverdefs[spec.drivers[c.driver]],
    }));
}

/* The schema slot of a metric, as the schema composer's newMetric
 * makes it. */
const metric_slot = (type: string) => ({
    allOf: [
        { $ref: `urn:uuid:${METRIC_SCHEMA}` },
        { properties: { Sparkplug_Type: { enum: [type] } } },
    ],
});

/* A device's local schema body, as publishNew writes it: `$id` and
 * `Schema_UUID` agree, and every metric and spare slot has a slot. */
export function schema_body (d: DemoDevice, uuid: string) {
    const props: Record<string, any> = {
        Schema_UUID:    { const: uuid },
        Instance_UUID:  {
            description:
                "The unique identifier for this object. (A UUID specified by RFC4122).",
            type:   "string",
            format: "uuid",
        },
    };
    const slots: [string, string][] = [
        ...Object.entries(d.metrics).map(([p, m]) => [p, m.Sparkplug_Type] as [string, string]),
        ...Object.entries(d.spare),
    ];
    for (const [p, type] of slots) {
        const parts = p.split("/");
        let o = props;
        for (const s of parts.slice(0, -1)) {
            o[s] ??= { type: "object", properties: {} };
            o = o[s].properties;
        }
        o[parts[parts.length - 1]] = metric_slot(type);
    }
    return {
        $id:        `urn:uuid:${uuid}`,
        $schema:    SCHEMA_DIALECT,
        title:      d.schema,
        topLevel:   true,
        type:       "object",
        properties: props,
        required:   ["Schema_UUID", "Instance_UUID"],
    };
}

export function schema_information (name: string, at: string) {
    return { name, version: 1, source: SCHEMA_SOURCE, created: at, modified: at };
}

/* The ISA-95 vocabulary nodes as the shared library's
 * `isa95_vocabulary` takes them, children before their parent. */
export function vocabulary_nodes (spec: Cell4, ids: DemoIds) {
    return isa95_nodes(spec).map(n => ({
        uuid:       ids.isa95[n.name],
        name:       n.name,
        level:      n.level,
        aliases:    [] as string[],
        children:   (n.children ?? []).map(c => ids.isa95[c.name]),
    }));
}

/* The demo with an edit made, for a lint check. */
export function with_edit (spec: Cell4, name: string): Cell4 {
    const edit = spec.edits[name];
    if (!edit) throw new Error(`The demo has no edit ${name}`);
    const out: Cell4 = JSON.parse(JSON.stringify(spec));
    if (edit.device) {
        const d = find_device(out, edit.device);
        Object.assign(d.metrics, JSON.parse(JSON.stringify(edit.metrics ?? {})));
        d.connections.push(...(edit.connections ?? []));
    }
    if (edit.connection) {
        const c = find_connection(out, edit.connection);
        if (edit.preferredTimeout !== undefined) c.preferredTimeout = edit.preferredTimeout;
    }
    return out;
}

/*
 * ACS Edge Agent
 * Showcase demo: the loader and remover against a fake ConfigDB
 * Copyright 2026 University of Sheffield
 */

import fs from "fs";
import os from "os";
import path from "path";

import { App, Class, Service } from "./acs";
import { FakeConfigDB, FakeFetch } from "./fake-acs";
import { SPLIT_DRIVER_DEFS, demo_ids, read_cell4 } from "./demo/cell4";
import { shared_lib } from "./demo/loader-lib";
import { DemoApp, DemoClass, LevelClass, load_demo, remove_demo } from "./demo/loader-objects";

const CLUSTER = "c0000000-0000-4000-8000-000000000001";
const CHART = "c0000000-0000-4000-8000-000000000002";
const OTHER = "c0000000-0000-4000-8000-000000000003";
const SCOUT = "c0000000-0000-4000-8000-000000000004";
const SCOUT_RESULT = "c0000000-0000-4000-8000-000000000005";

const lib = shared_lib(__filename);
const spec = read_cell4();
const ids = demo_ids(spec);

/* A JSON value with its object keys in the order Postgres jsonb keeps
 * them: shorter keys first, then by bytes. */
function jsonb (v: any): any {
    if (Array.isArray(v)) return v.map(jsonb);
    if (v === null || typeof v != "object") return v;
    const keys = Object.keys(v).sort((a, b) =>
        a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(keys.map(k => [k, jsonb(v[k])]));
}

/* A ConfigDB that stores JSON as jsonb does, knows who owns each
 * object, searches Registration by owner, and will not delete an
 * object that owns another, as the real one will not. */
class OwningConfigDB extends FakeConfigDB {
    owners: Map<string, string> = new Map()

    async put_config (app: string, obj: string, json: any) {
        await super.put_config(app, obj, jsonb(JSON.parse(JSON.stringify(json))));
    }

    async search (opts: { app: string, query: Record<string, string> }) {
        if (opts.app != DemoApp.Registration) throw new Error(`No search of ${opts.app}`);
        return [...this.owners].filter(([, o]) => o == opts.query.owner).map(([u]) => u);
    }

    async delete_object (obj: string) {
        if ([...this.owners].some(([u, o]) => o == obj && this.objects.has(u)))
            throw Object.assign(new Error(`${obj} owns other objects`), { status: 409 });
        await super.delete_object(obj);
        this.owners.delete(obj);
    }
}

const SECOND = "7d0e3c1a-5b1f-4c55-9a55-2f1d1f0c9a10";

/* A cluster with one edge cluster, the Manager's chart, the split
 * DriverDefs, and one Edge Agent that isn't the demo's. */
async function cluster () {
    const cdb = new OwningConfigDB();
    const fplus = { ConfigDB: cdb, Fetch: new FakeFetch(), debug: { bound: () => () => {} } };
    await cdb.put_config(App.EdgeClusterConfiguration, CLUSTER, { namespace: "edge" });
    await cdb.put_config(App.ServiceConfig, Service.Manager, { helm: { agent: CHART } });
    for (const [uuid, def] of Object.entries(SPLIT_DRIVER_DEFS))
        await cdb.put_config(DemoApp.DriverDefinition, uuid, def);
    await cdb.create_object(Class.EdgeAgent, OTHER);
    await cdb.put_config(App.Info, OTHER, { name: "Other" });
    await cdb.put_config(App.EdgeAgentDeployment, OTHER, { name: "Other", cluster: CLUSTER });
    await cdb.put_config(App.EdgeAgentConfig, OTHER, { version: 2, connections: [], devices: [] });
    cdb.writes = 0;
    return fplus;
}

/* Every config, for comparing two loads. */
const snapshot = (cdb: FakeConfigDB) =>
    JSON.stringify([...cdb.configs].map(([a, m]) => [a, [...m].sort()]).sort());

const quiet = () => jest.spyOn(console, "log").mockImplementation(() => {});
const load = (fplus: any, opts: any = {}) =>
    load_demo(spec, { dry: false, ...opts }, fplus, lib);

describe("load-demo", () => {
    beforeEach(() => { quiet(); });
    afterEach(() => jest.restoreAllMocks());

    test("a dry run writes nothing", async () => {
        const fplus = await cluster();
        const out = await load_demo(spec, { dry: true }, fplus, lib);
        expect(out.writes).toBeGreaterThan(0);
        expect(fplus.ConfigDB.writes).toBe(0);
    });

    test("creates every object of the demo with its class", async () => {
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        await load(fplus);
        const has = (map: Record<string, string>, klass: string) => {
            for (const [name, uuid] of Object.entries(map)) {
                expect([name, cdb.objects.get(uuid)]).toEqual([name, klass]);
            }
        };
        has(ids.agents, Class.EdgeAgent);
        has(ids.connections, Class.EdgeAgentConnection);
        has(ids.devices, Class.Device);
        has(ids.schemas, DemoClass.Schema);
        expect(Object.keys(ids.isa95).length).toBe(11);
        expect(cdb.objects.get(ids.isa95["Demo Precision Engineering"])).toBe(LevelClass.Enterprise);
        expect(cdb.objects.get(ids.isa95["Climate Hub"])).toBe(LevelClass["Work Unit"]);
        expect(await cdb.get_config(DemoApp.ISA95Vocabulary, ids.isa95["Cell 4"])).toEqual({
            aliases: [],
            children: ["Robot R1", "Machine M1", "Oven H1", "Cell Safety", "Cell Supply"]
                .map(n => ids.isa95[n]),
        });
    });

    test("writes each schema as publishNew does, with $id and Schema_UUID agreeing", async () => {
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        await load(fplus);
        for (const [name, uuid] of Object.entries(ids.schemas)) {
            const body = await cdb.get_config(DemoApp.Schema, uuid);
            expect(body.$id).toBe(`urn:uuid:${body.properties.Schema_UUID.const}`);
            expect(body.properties.Schema_UUID.const).toBe(uuid);
            expect(await cdb.get_config(App.Info, uuid)).toEqual({ name: `${name} (v1)` });
            expect(await cdb.get_config(DemoApp.SchemaInformation, uuid))
                .toMatchObject({ name, version: 1, source: "acs-admin" });
        }
        /* The spare slots are there for the walkthrough to fill. */
        const oven = await cdb.get_config(DemoApp.Schema, ids.schemas.Demo_Batch_Oven);
        expect(oven.properties.Display.properties.Control_Zone_C.allOf[1])
            .toEqual({ properties: { Sparkplug_Type: { enum: ["Int16"] } } });
        expect(oven.properties.Temperature.properties.Spare_C).toBeDefined();
    });

    test("writes connections and devices as the Admin does", async () => {
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        await load(fplus);

        const stream = ids.connections["R1-Stream"];
        expect(await cdb.get_config(App.Info, stream)).toEqual({ name: "R1-Stream", k8s_name: "r1-stream" });
        expect(await cdb.get_config(App.ConnectionConfiguration, stream)).toEqual({
            createdAt:  expect.any(String),
            config:     { host: "demo-plant.acs-demo.svc.cluster.local", port: 1883,
                protocol: "mqtt", cleanSession: true, keepAlive: 60, useSSL: false },
            deployment: {},
            driver:     spec.drivers.MQTT,
            edgeAgent:  ids.agents.Demo_Cell4_Edge,
            preferredTimeout: 2000,
            source:     { payloadFormat: "JSON" },
            topology:   { cluster: CLUSTER, hostname: null },
        });

        /* The Admin saves a poll interval only for a driver that takes
         * one, as the OPC UA and REST drivers do and MQTT does not. */
        for (const c of spec.connections) {
            const def = SPLIT_DRIVER_DEFS[spec.drivers[c.driver]];
            const takes = def.polled === true || def.pollInterval === true;
            const cconf = await cdb.get_config(App.ConnectionConfiguration, ids.connections[c.name]);
            expect([c.name, cconf.pollInt]).toEqual([c.name, takes ? expect.any(Number) : undefined]);
        }

        const robot = await cdb.get_config(App.DeviceInformation, ids.devices.Robot_R1);
        expect(robot).toMatchObject({
            sparkplugName:  "Robot_R1",
            schema:         ids.schemas.Demo_Six_Axis_Robot,
            connection:     ids.connections["R1-Controller"],
            connections:    [ids.connections["Cell4-PLC"], ids.connections["R1-Stream"]],
            node:           ids.agents.Demo_Cell4_Edge,
            enabled:        true,
        });
        expect(robot.requiredConnections).toBeUndefined();
        expect(robot.originMap.Instance_UUID).toBe(ids.devices.Robot_R1);
        expect(robot.originMap.Cell.Guard_Closed).toEqual({
            Sparkplug_Type: "Boolean", Method: "GET", Record_To_Historian: true,
            Address: "cell4/plc/state", Path: "$.guard_closed",
            Connection: ids.connections["Cell4-PLC"],
        });
        expect(JSON.parse(robot.originMap.Status.Running.Derived))
            .toEqual({ Kind: "Bit", Inputs: { w: { Metric: "Status/Word" } }, Bit: 0 });

        const cnc = await cdb.get_config(App.DeviceInformation, ids.devices.CNC_M1);
        expect(cnc.requiredConnections).toEqual([ids.connections["M1-Controller"]]);
        expect(cnc.originMap.Settings.Vibration_Limit_mm_s)
            .toEqual({ Sparkplug_Type: "Double", Method: "GET", Record_To_Historian: false, Value: 4.5 });
        const plc = await cdb.get_config(App.DeviceInformation, ids.devices.Safety_PLC);
        expect(plc.connections).toBeUndefined();

        for (const d of spec.devices) {
            expect(await cdb.get_config(App.ISA95Placement, ids.devices[d.name]))
                .toEqual({ node: ids.isa95[d.placement] });
            expect(await cdb.get_config(App.Info, ids.devices[d.name])).toEqual({ name: d.name });
        }
    });

    test("writes each node's form 2 config and its deployment", async () => {
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        await load(fplus);

        for (const a of spec.agents) {
            const node = ids.agents[a.name];
            const config = await cdb.get_config(App.EdgeAgentConfig, node);
            expect(config.version).toBe(2);
            const names = config.connections.map((c: any) => c.name).sort();
            expect(await cdb.get_config(App.EdgeAgentDeployment, node)).toEqual({
                createdAt:  expect.any(String),
                name:       a.name,
                cluster:    CLUSTER,
                chart:      CHART,
                values:     {
                    limits:     { cpu: "250m", memory: "384Mi" },
                    drivers:    Object.fromEntries(names.map((n: string) =>
                        [n, expect.objectContaining({ image: expect.any(Object) })])),
                },
            });
        }
        const cell = await cdb.get_config(App.EdgeAgentConfig, ids.agents.Demo_Cell4_Edge);
        expect(cell.connections.length).toBe(6);
        expect(cell.connections.some((c: any) => c.name == "Cell4-PLC-B")).toBe(false);
        expect(await cdb.get_config(App.ConnectionConfiguration, ids.connections["Cell4-PLC-B"]))
            .toBeDefined();
        expect(cell.devices.map((d: any) => d.deviceId))
            .toEqual(["Robot_R1", "CNC_M1", "Oven_H1", "Safety_PLC"]);
        const robot = cell.devices.find((d: any) => d.deviceId == "Robot_R1");
        expect(robot.tags.find((t: any) => t.Name == "Device_Information/ISA95_Hierarchy/Work Unit").value)
            .toBe("Robot R1");
        const util = await cdb.get_config(App.EdgeAgentConfig, ids.agents.Demo_Utilities_Edge);
        expect(util.devices.map((d: any) => d.deviceId)).toEqual(["Energy_Cell4", "Hall_Environment"]);
    });

    test("records every UUID in the state file", async () => {
        const fplus = await cluster();
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "load-demo-"));
        try {
            const file = path.join(dir, "state.json");
            await load(fplus, { state: file });
            expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ cluster: CLUSTER, ...ids });
        }
        finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });

    test("a second load writes nothing and leaves the same state, with or without --reset", async () => {
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        await load(fplus);
        const before = snapshot(cdb);
        const objects = cdb.objects.size;

        const again = await load(fplus);
        expect(again.writes).toBe(0);
        expect(again.kept).toEqual([]);
        expect(snapshot(cdb)).toBe(before);

        await load(fplus, { reset: true });
        expect(snapshot(cdb)).toBe(before);
        expect(cdb.objects.size).toBe(objects);
    });

    test("keeps a device the presenter changed, and --reset restores it", async () => {
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        await load(fplus);
        const before = snapshot(cdb);

        const robot = ids.devices.Robot_R1;
        const info = await cdb.get_config(App.DeviceInformation, robot);
        await cdb.put_config(App.DeviceInformation, robot, { ...info, enabled: false });
        const out = await load(fplus);
        expect(out.kept).toEqual(["the Device Information of device Robot_R1"]);
        const cell = await cdb.get_config(App.EdgeAgentConfig, ids.agents.Demo_Cell4_Edge);
        expect(cell.devices.find((d: any) => d.deviceId == "Robot_R1").enabled).toBe(false);

        await load(fplus, { reset: true });
        expect(snapshot(cdb)).toBe(before);
    });

    test("refuses a cluster without the split DriverDefs", async () => {
        const fplus = await cluster();
        await fplus.ConfigDB.delete_config(DemoApp.DriverDefinition, spec.drivers["OPC UA"]);
        await expect(load(fplus)).rejects.toThrow(/OPC UA split driver/);
    });
});

describe("load-demo --remove", () => {
    beforeEach(() => { quiet(); });
    afterEach(() => jest.restoreAllMocks());

    test("deletes everything the loader made and nothing else", async () => {
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        const before = new Set(cdb.objects.keys());
        await load(fplus);

        /* An Edge Scout result the cell agent made, which it owns. */
        await cdb.create_object("scout-result-class", SCOUT_RESULT);
        cdb.owners.set(SCOUT_RESULT, ids.agents.Demo_Cell4_Edge);

        const writes = cdb.writes;
        const dry = await remove_demo(spec, { dry: true }, fplus);
        expect(dry.deletions).toBeGreaterThan(0);
        expect(cdb.writes).toBe(writes);

        await remove_demo(spec, { dry: false }, fplus);
        expect(new Set(cdb.objects.keys())).toEqual(before);
        for (const [, m] of cdb.configs)
            for (const obj of m.keys())
                expect([OTHER, CLUSTER, Service.Manager, ...Object.values(spec.drivers)]).toContain(obj);
        expect(await cdb.get_config(App.EdgeAgentDeployment, OTHER))
            .toEqual({ name: "Other", cluster: CLUSTER });

        /* A second remove has nothing left to do and does not fail. */
        await remove_demo(spec, { dry: false }, fplus);
    });

    test("finds an agent by its Demo_ deployment name, with its connections and devices", async () => {
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        const OLD = "c0000000-0000-4000-8000-0000000000a1";
        const CONN = "c0000000-0000-4000-8000-0000000000a2";
        const DEV = "c0000000-0000-4000-8000-0000000000a3";
        await cdb.create_object(Class.EdgeAgent, OLD);
        await cdb.put_config(App.Info, OLD, { name: "Demo_Old_Edge" });
        await cdb.put_config(App.EdgeAgentDeployment, OLD, { name: "Demo_Old_Edge", cluster: CLUSTER });
        await cdb.create_object(Class.EdgeAgentConnection, CONN);
        await cdb.put_config(App.ConnectionConfiguration, CONN, { edgeAgent: OLD });
        await cdb.create_object(Class.Device, DEV);
        await cdb.put_config(App.DeviceInformation, DEV, { node: OLD, connection: CONN });
        await cdb.create_object(Class.Device, SCOUT);
        cdb.owners.set(SCOUT, OLD);

        await remove_demo(spec, { dry: false }, fplus);
        for (const u of [OLD, CONN, DEV, SCOUT]) {
            expect(cdb.objects.has(u)).toBe(false);
            expect(cdb.of(u)).toEqual([]);
        }
        expect(cdb.objects.has(OTHER)).toBe(true);
    });

    test("a reset finds the cluster the demo is on", async () => {
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        await cdb.put_config(App.EdgeClusterConfiguration, SECOND, { namespace: "edge" });
        await expect(load(fplus)).rejects.toThrow("choose one with --cluster");
        await load(fplus, { cluster: SECOND });
        await load(fplus, { reset: true });
        for (const a of Object.values(demo_ids(spec).agents))
            expect((await cdb.get_config(App.EdgeAgentDeployment, a)).cluster).toBe(SECOND);
    });

    test("the fake refuses to delete an owner, as ConfigDB does", async () => {
        const fplus = await cluster();
        const cdb = fplus.ConfigDB;
        await cdb.create_object("x", SCOUT_RESULT);
        cdb.owners.set(SCOUT_RESULT, OTHER);
        await cdb.delete_config(App.Info, OTHER);
        await cdb.delete_config(App.EdgeAgentDeployment, OTHER);
        await cdb.delete_config(App.EdgeAgentConfig, OTHER);
        await expect(cdb.delete_object(OTHER)).rejects.toMatchObject({ status: 409 });
    });
});

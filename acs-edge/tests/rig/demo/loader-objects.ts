/*
 * ACS Edge Agent
 * Showcase demo: create and delete the demo's ACS objects
 * Copyright 2026 University of Sheffield
 *
 * `load_demo()` and `remove_demo()` take a service client, so a test
 * can run them against a ConfigDB of its own. ../load-demo.ts is their
 * command, and its header says what each writes.
 */

import fs from "fs";

import { App, Class, Service, Writer, find_cluster, k8s_name, service_client } from "../acs.js";
import {
    Cell4, DEMO_PREFIX, agent_devices, connection_configuration, connection_records,
    demo_ids, device_information, schema_body, schema_information,
    vocabulary_nodes,
} from "./cell4.js";
import { SharedLib, build_node_config, check_rules, same_json, shared_lib } from "./loader-lib.js";

/* From lib/js-service-client/lib/uuids.js. */
export const DemoApp = {
    DriverDefinition:   "454e5bec-de4a-11ef-bfea-4bc400f636a5",
    ISA95Vocabulary:    "11096075-acc6-4eae-b682-9b27d776384d",
    Registration:       "cb40bed5-49ad-4443-a7f5-08c75009da8f",
    Schema:             "b16e85fb-53c2-49f9-8d83-cdf6763304ba",
    SchemaInformation:  "32093857-9d29-470e-a897-d2b56d5aa978",
};
export const DemoClass = {
    Schema:             "83ee28d4-023e-4c2c-ab86-12c24e86372c",
};
export const LevelClass: Record<string, string> = {
    "Enterprise":       "2980293e-4a82-49a3-b121-9a8fa109d0a8",
    "Site":             "70a948a7-7d99-400c-896a-ae63ab4362e0",
    "Area":             "d0ac7371-41d6-45b2-8a42-781f8d4c8d54",
    "Work Center":      "b0633e7c-e0c1-4350-9f86-72b83e3e9cb0",
    "Work Unit":        "00074ce8-2142-40a6-aff3-1057a83ddad2",
};

export interface DemoOpts {
    cluster?:   string,
    dry:        boolean,
    reset?:     boolean,
    state?:     string,
}

const same = same_json;
const now = () => new Date().toISOString();

/* The writes of one load, each made only when the stored value is not
 * already the one wanted. */
class Loader {
    cdb:    any
    w:      Writer
    reset:  boolean
    kept:   string[] = []

    constructor (cdb: any, w: Writer, reset: boolean) {
        this.cdb = cdb;
        this.w = w;
        this.reset = reset;
    }

    /* The value stored now, or undefined. */
    async have (app: string, obj: string) {
        const v = await this.cdb.get_config(app, obj);
        return v === null ? undefined : v;
    }

    /* Write a config unless it holds the value already. One that holds
     * another value is kept, unless this is a reset. Returns the value
     * the config holds after the load, as ConfigDB gives it back: jsonb
     * does not keep the order of an object's keys, and the order of an
     * origin map's keys is the order of the device's tags, so the Edge
     * Agent config is built from what was stored, as the Admin builds
     * it. */
    async put (app: string, obj: string, want: any, what: string, have?: any) {
        if (have === undefined) have = await this.have(app, obj);
        if (have !== undefined) {
            if (same(have, want)) return have;
            if (!this.reset) {
                this.kept.push(what);
                return have;
            }
        }
        await this.w.do(`${have === undefined ? "write" : "rewrite"} ${what}`, () =>
            this.cdb.put_config(app, obj, want));
        return this.w.dry ? want : await this.have(app, obj) ?? want;
    }

    /* Make an object unless its Info shows it is there. */
    async object (klass: string, obj: string, what: string) {
        if (!this.reset && await this.have(App.Info, obj) !== undefined) return;
        await this.w.do(`create ${what} ${obj}`, () => this.cdb.create_object(klass, obj));
    }
}

async function driver_defs (cdb: any, spec: Cell4) {
    const out: Record<string, any> = {};
    for (const [proto, uuid] of Object.entries(spec.drivers)) {
        const def = await cdb.get_config(DemoApp.DriverDefinition, uuid);
        if (!def) throw new Error(`The ${proto} split driver ${uuid} has no DriverDefinition: is the cluster on ACS 7?`);
        out[uuid] = def;
    }
    return out;
}

/* The edge cluster the demo's Edge Agents are deployed to, if any. */
async function loaded_on (cdb: any, agents: string[]): Promise<string | undefined> {
    const deps = await Promise.all(agents.map(a => cdb.get_config(App.EdgeAgentDeployment, a)));
    return deps.find(d => d?.cluster)?.cluster;
}

export async function load_demo (spec: Cell4, opts: DemoOpts, client?: any, lib?: SharedLib) {
    const fplus = client ?? await service_client();
    const shared = lib ?? shared_lib();
    const cdb = fplus.ConfigDB;
    const w = new Writer(opts.dry);
    const L = new Loader(cdb, w, !!opts.reset);
    const ids = demo_ids(spec);

    /* A demo that is already loaded stays on its cluster. */
    const cluster = await find_cluster(cdb, opts.cluster ?? await loaded_on(cdb, Object.values(ids.agents)));
    const manager = await cdb.get_config(App.ServiceConfig, Service.Manager);
    const chart = manager?.helm?.agent;
    if (!chart) throw new Error("The Manager's service config has no helm.agent chart");
    const defs = await driver_defs(cdb, spec);
    console.log("Edge cluster %s, Edge Agent chart %s%s", cluster.uuid, chart,
        opts.reset ? ", resetting every object" : "");

    /* 1. The ISA-95 vocabulary. A node keeps any child someone else
     * has added under it. */
    const nodes = vocabulary_nodes(spec, ids);
    console.log("\nISA-95 vocabulary: %d nodes", nodes.length);
    for (const n of nodes) {
        const what = `${n.level} ${n.name}`;
        await L.object(LevelClass[n.level], n.uuid, what);
        await L.put(App.Info, n.uuid, { name: n.name }, `the name of ${what}`);
        const have = await L.have(DemoApp.ISA95Vocabulary, n.uuid);
        const extra = (have?.children ?? []).filter((c: string) => !n.children.includes(c));
        await L.put(DemoApp.ISA95Vocabulary, n.uuid,
            { aliases: have?.aliases ?? [], children: [...n.children, ...extra] },
            `the children of ${what}`, have);
    }

    /* 2. A local schema per device type. */
    console.log("\nSchemas: %d", Object.keys(ids.schemas).length);
    for (const d of spec.devices) {
        const uuid = ids.schemas[d.schema];
        const what = `schema ${d.schema}`;
        await L.object(DemoClass.Schema, uuid, what);
        await L.put(App.Info, uuid, { name: `${d.schema} (v1)` }, `the name of ${what}`);
        const info = await L.have(DemoApp.SchemaInformation, uuid);
        const at = info?.created ?? now();
        await L.put(DemoApp.SchemaInformation, uuid,
            { ...schema_information(d.schema, at), modified: info?.modified ?? at },
            `the information of ${what}`, info);
        await L.put(DemoApp.Schema, uuid, schema_body(d, uuid), `the body of ${what}`);
    }

    /* 3. The Edge Agents. */
    console.log("\nEdge Agents: %d", spec.agents.length);
    for (const a of spec.agents) {
        await L.object(Class.EdgeAgent, ids.agents[a.name], `Edge Agent ${a.name}`);
        await L.put(App.Info, ids.agents[a.name], { name: a.name }, `the name of ${a.name}`);
    }

    /* 4. The connections. */
    console.log("\nConnections: %d", spec.connections.length);
    for (const c of spec.connections) {
        const uuid = ids.connections[c.name];
        const what = `connection ${c.name}`;
        await L.object(Class.EdgeAgentConnection, uuid, what);
        await L.put(App.Info, uuid, { name: c.name, k8s_name: k8s_name(c.name) },
            `the name of ${what}`);
        const have = await L.have(App.ConnectionConfiguration, uuid);
        await L.put(App.ConnectionConfiguration, uuid,
            connection_configuration(spec, c, ids, cluster.uuid, have?.createdAt ?? now()),
            `the configuration of ${what}`, have);
    }
    /* The connections as they are stored after the load. */
    const records = await Promise.all(connection_records(spec, ids, defs, cluster.uuid)
        .map(async r => ({ ...r, config: await L.have(App.ConnectionConfiguration, r.uuid) ?? r.config })));

    /* 5. The devices. */
    console.log("\nDevices: %d", spec.devices.length);
    const stored: Record<string, { info: any, placement: any }> = {};
    for (const d of spec.devices) {
        const uuid = ids.devices[d.name];
        const what = `device ${d.name}`;
        const have = await L.have(App.DeviceInformation, uuid);
        const want = device_information(d, ids, have?.createdAt ?? now());
        const problems = shared.check_device(want, { connections: records },
            { check_rules: check_rules(shared) });
        if (problems.length)
            throw new Error(`The demo's ${d.name} would be refused: `
                + problems.map(p => p.message).join(". "));

        await L.object(Class.Device, uuid, what);
        await L.put(App.Info, uuid, { name: d.name }, `the name of ${what}`);
        /* The placement goes in first, so the device is on the UNS
         * from its first Edge Agent config. */
        const placement = await L.put(App.ISA95Placement, uuid,
            { node: ids.isa95[d.placement] }, `the placement of ${what}`);
        const info = await L.put(App.DeviceInformation, uuid, want,
            `the Device Information of ${what}`, have);
        stored[d.name] = { info, placement };
    }

    /* 6 and 7. Each node's Edge Agent config, from the devices as they
     * are stored, then its deployment. */
    const vocab = shared.isa95_vocabulary(nodes);
    for (const a of spec.agents) {
        const node = ids.agents[a.name];
        const current = opts.reset ? undefined : await L.have(App.EdgeAgentConfig, node);
        const { config, warnings } = build_node_config(shared, {
            base: current,
            devices: agent_devices(spec, a.name).map(d => ({
                uuid: ids.devices[d.name], name: d.name, ...stored[d.name] })),
            records, vocab,
        });
        for (const m of warnings) console.log("Warning: %s", m);
        console.log("\n%s: %d devices on %d connections, %d bytes of config",
            a.name, config.devices.length, config.connections.length,
            JSON.stringify(config).length);
        if (!same(current, config))
            await w.do(`write the Edge Agent config of ${a.name}`, () =>
                cdb.put_config(App.EdgeAgentConfig, node, config));

        const dep = await L.have(App.EdgeAgentDeployment, node);
        const drivers = shared.config_driver_values(config, { connections: records });
        const base = opts.reset || !dep ? {} : dep;
        const want = {
            ...base,
            createdAt:  dep?.createdAt ?? now(),
            name:       a.name,
            cluster:    cluster.uuid,
            chart:      opts.reset ? chart : dep?.chart ?? chart,
            values:     { ...(base.values ?? {}), limits: a.limits, drivers },
        };
        if (!same(dep, want))
            await w.do(`${dep ? "update" : "write"} the deployment of ${a.name} on cluster ${cluster.uuid}, `
                + `with drivers ${Object.keys(drivers).join(", ")} and limits ${a.limits.cpu} CPU and ${a.limits.memory} memory`,
            () => cdb.put_config(App.EdgeAgentDeployment, node, want));
    }

    if (L.kept.length) {
        console.log("\nLeft as they are, because they differ from the demo (rerun with --reset to restore them):");
        for (const k of L.kept) console.log("  %s", k);
    }
    const state = { cluster: cluster.uuid, ...ids };
    if (opts.state && !opts.dry) {
        fs.writeFileSync(opts.state, JSON.stringify(state, null, 4) + "\n");
        console.log("\nWrote the demo's UUIDs to %s", opts.state);
    }
    console.log("\n%d writes %s", w.writes,
        opts.dry ? "would be made (dry run: rerun with --yes)" : "made");
    return { writes: w.writes, kept: L.kept, state };
}

async function gone (fn: () => Promise<any>) {
    try { await fn(); }
    catch (e: any) {
        if (e?.status != 404) throw e;
    }
}

/* The objects a principal owns, newest first. Only a ConfigDB client
 * that can search is asked. */
async function owned (cdb: any, owner: string): Promise<string[]> {
    if (typeof cdb.search != "function") return [];
    const found = await cdb.search({
        app: DemoApp.Registration, query: { owner }, cache: "no-cache" });
    return (found as string[]).filter(u => u != owner).reverse();
}

export async function remove_demo (spec: Cell4, opts: { dry: boolean }, client?: any) {
    const fplus = client ?? await service_client();
    const cdb = fplus.ConfigDB;
    const w = new Writer(opts.dry);
    const ids = demo_ids(spec);

    /* The agents: the demo's own, and any deployment named as one. */
    const deployments: Map<string, any> = await cdb.get_all_configs(App.EdgeAgentDeployment);
    const agents = new Map(Object.entries(ids.agents).map(([n, u]) => [u, n]));
    for (const [uuid, dep] of deployments)
        if (typeof dep?.name == "string" && dep.name.startsWith(DEMO_PREFIX))
            agents.set(uuid, dep.name);

    const cconfs: Map<string, any> = await cdb.get_all_configs(App.ConnectionConfiguration);
    const devinfo: Map<string, any> = await cdb.get_all_configs(App.DeviceInformation);
    const conns = new Set(Object.values(ids.connections));
    for (const [u, c] of cconfs) if (agents.has(c?.edgeAgent)) conns.add(u);
    const devices = new Set(Object.values(ids.devices));
    for (const [u, d] of devinfo)
        if (agents.has(d?.node) || conns.has(d?.connection)) devices.add(u);
    console.log("%d Edge Agents, %d connections, %d devices",
        agents.size, conns.size, devices.size);

    for (const [uuid, name] of agents)
        if (deployments.has(uuid))
            await w.do(`undeploy ${name} (${uuid})`, () =>
                gone(() => cdb.delete_config(App.EdgeAgentDeployment, uuid)));

    for (const [uuid, name] of agents)
        for (const obj of await owned(cdb, uuid))
            await w.do(`delete ${obj}, which ${name} owns`, () =>
                gone(() => cdb.delete_object(obj)));

    for (const [uuid, name] of agents)
        await w.do(`delete the Edge Agent config of ${name}`, () =>
            gone(() => cdb.delete_config(App.EdgeAgentConfig, uuid)));

    const drop = async (uuid: string, apps: string[]) => {
        for (const app of apps) await gone(() => cdb.delete_config(app, uuid));
        await gone(() => cdb.delete_object(uuid));
    };

    for (const uuid of devices)
        await w.do(`delete device ${devinfo.get(uuid)?.sparkplugName ?? uuid} (${uuid})`, () =>
            drop(uuid, [App.DeviceInformation, App.ISA95Placement, App.Info]));

    for (const uuid of conns)
        await w.do(`delete connection ${uuid}`, () =>
            drop(uuid, [App.ConnectionConfiguration, App.Info]));

    for (const [uuid, name] of agents)
        await w.do(`delete Edge Agent ${name} (${uuid})`, () =>
            drop(uuid, [App.SparkplugAddress, App.Info]));

    for (const [name, uuid] of Object.entries(ids.schemas))
        await w.do(`delete schema ${name} (${uuid})`, () =>
            drop(uuid, [DemoApp.Schema, DemoApp.SchemaInformation, App.Info]));

    /* Parents before children, so no node is left listing one that has
     * gone. */
    for (const n of [...vocabulary_nodes(spec, ids)].reverse())
        await w.do(`delete ${n.level} ${n.name} (${n.uuid})`, () =>
            drop(n.uuid, [DemoApp.ISA95Vocabulary, App.Info]));

    console.log("\n%d deletions %s", w.writes,
        opts.dry ? "would be made (dry run: rerun with --yes)" : "made");
    return { deletions: w.writes };
}

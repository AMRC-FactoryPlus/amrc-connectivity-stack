/*
 * ACS Edge Agent
 * Showcase demo: run the walkthrough's actions and checks
 * Copyright 2026 University of Sheffield
 *
 *   demo do <action> [args...]
 *   demo check <id>[,<id>...] [--no-act] [--timeout <s>]
 *   demo walk [--from <id>]
 *   demo list
 *   demo park | unpark
 *   demo reset
 *
 * `do` takes one action of section 3.3 of the demo design: a mock
 * outage or tweak through the demo plant's control API, a plant event,
 * a ConfigDB write that breaks or heals something, or a reload through
 * Command Escalation. `demo do` with no action lists them. An action
 * that stops a mock starts it again in a `finally`.
 *
 * `check` runs one step of the walkthrough (section 4): it listens to
 * both demo Edge Agents, asks them to rebirth so it knows every metric,
 * takes the step's action, prints what the presenter must do in the
 * Admin for a step with a save, and then polls the step's judges
 * (demo-checks.ts) until every item passes. The step's time limit only
 * bounds a failure. --no-act checks without taking the action. It
 * exits 1 if an item failed.
 *
 * `walk` runs every step in order and prints the steps that are only
 * shown in the Admin, waiting for Enter after each. `park` and `unpark`
 * turn every demo device off and on, to save historian space between
 * sessions. `reset` writes back the loaded state, as `load-demo
 * --reset --yes` does, which undoes the walkthrough's saves.
 *
 * Configuration comes from the environment, or the options that name
 * the same thing:
 *
 *   DIRECTORY_URL, SERVICE_USERNAME, SERVICE_PASSWORD   the service login
 *   DEMO_CONTROL_URL  or --control <url>   the plant's control API,
 *                     default http://localhost:9000 (port-forwarded)
 *   DEMO_STATE        or --state <file>    the state file load-demo wrote;
 *                     without one the UUIDs are worked out from the names
 *   MQTT_URL          or --mqtt-url <url>  a broker to listen on directly,
 *                     in place of the service client's
 *   --spec <cell4.json>                    the demo's definition
 */

import fs from "fs";
import readline from "readline";

import { App, service_client } from "./acs.js";
import {
    CELL, CNC, CO2, CONNECTION_ALERT, Ctx, DEVICES, DEW, ENERGY, HALL, Item, JUDGES,
    Observed, OVEN, PARTS_10MIN, PREFERRED_ALERT, ROBOT, SAFETY, UTILITIES, Verdict,
    report, robot_enabled, time_up, verdict,
} from "./demo-checks.js";
import {
    Cell4, DemoIds, connection_records, demo_ids, find_connection, find_device,
    origin_map_metric, read_cell4, vocabulary_nodes, with_edit,
} from "./demo/cell4.js";
import { SharedLib, build_node_config, same_json, shared_lib } from "./demo/loader-lib.js";
import { DemoApp, load_demo } from "./demo/loader-objects.js";
import * as model from "./demo/model.js";
import {
    Control, Listener, active_alerts, can_reload, directory_online, i3x_device, i3x_element, i3x_history,
    listen_uns, rebirth, reload, sleep_until, until,
} from "./scenario-io.js";

type Args = { [k: string]: string | boolean };
type Times = Record<string, number | undefined>;

const DEAD = "00000000-0000-4000-8000-00000000dead";
const BROKEN_TAG = {
    Name: "Batch/Broken", type: "Double", method: "GET", recordToDB: false,
    derived: { Kind: "Avg", Inputs: { x: { Metric: "Zones/2/Temp_C" } } },
};
const DEVICE_NODE: Record<string, string> = {
    [ROBOT]: CELL, [CNC]: CELL, [OVEN]: CELL, [SAFETY]: CELL, [ENERGY]: UTILITIES, [HALL]: UTILITIES,
};

function parse_args (argv: string[]) {
    const pos: string[] = [];
    const args: Args = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a == "--no-act") args["no-act"] = true;
        else if (a.startsWith("--")) {
            if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
            args[a.slice(2)] = argv[++i];
        }
        else pos.push(a);
    }
    return { pos, args };
}

/* What the demo is and where to reach it. */
export class Demo {
    spec:       Cell4
    ids:        DemoIds & { cluster?: string }
    control:    Control
    mqtt_url?:  string
    #fplus?:    any
    #lib?:      SharedLib

    constructor (args: Args) {
        this.spec = read_cell4(args.spec as string | undefined);
        const state = (args.state ?? process.env.DEMO_STATE) as string | undefined;
        this.ids = state ? JSON.parse(fs.readFileSync(state, "utf8")) : demo_ids(this.spec);
        this.control = new Control((args.control ?? process.env.DEMO_CONTROL_URL
            ?? "http://localhost:9000") as string);
        this.mqtt_url = (args["mqtt-url"] ?? process.env.MQTT_URL) as string | undefined;
    }

    async fplus () {
        return this.#fplus ??= await service_client();
    }

    lib () {
        return this.#lib ??= shared_lib();
    }

    node (name: string) {
        const u = this.ids.agents[name];
        if (!u) throw new Error(`No Edge Agent ${name} in the demo state`);
        return u;
    }

    device (name: string) {
        const u = this.ids.devices[name];
        if (!u) throw new Error(`No device ${name} in the demo state`);
        return u;
    }

    async cdb () {
        return (await this.fplus()).ConfigDB;
    }

    /* The connection records as they are stored, and the vocabulary,
     * for the config builders. */
    async context () {
        const cdb = await this.cdb();
        const defs: Record<string, any> = {};
        for (const uuid of Object.values(this.spec.drivers))
            defs[uuid] = await cdb.get_config(DemoApp.DriverDefinition, uuid);
        const records = await Promise.all(connection_records(this.spec, this.ids, defs,
            this.ids.cluster ?? "").map(async r => ({
            ...r, config: await cdb.get_config(App.ConnectionConfiguration, r.uuid) ?? r.config })));
        const vocab = this.lib().isa95_vocabulary(vocabulary_nodes(this.spec, this.ids));
        return { records, vocab };
    }

    /* A device as the config builders take it, as it is stored. */
    async stored_device (name: string) {
        const cdb = await this.cdb();
        const uuid = this.device(name);
        return {
            uuid, name,
            info:       await cdb.get_config(App.DeviceInformation, uuid),
            placement:  await cdb.get_config(App.ISA95Placement, uuid),
        };
    }

    /* Apply some devices to their node's stored config and write it, as
     * the Admin's save does. */
    async apply (node: string, names: string[]) {
        const cdb = await this.cdb();
        const uuid = this.node(node);
        const { records, vocab } = await this.context();
        const base = await cdb.get_config(App.EdgeAgentConfig, uuid);
        const devices = await Promise.all(names.map(n => this.stored_device(n)));
        const { config, warnings } = build_node_config(this.lib(), { base, devices, records, vocab });
        for (const w of warnings) console.log("Warning: %s", w);
        await cdb.put_config(App.EdgeAgentConfig, uuid, config);
        console.log("Wrote the Edge Agent config of %s", node);
    }

    async put_info (name: string, info: any) {
        await (await this.cdb()).put_config(App.DeviceInformation, this.device(name), info);
        console.log("Wrote the Device Information of %s", name);
    }
}

const now = () => Date.now();
const num = (s: string | undefined, dflt: number, what: string) => {
    const n = s === undefined ? dflt : Number(s);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${what} must be a positive number`);
    return n;
};
const say = (fmt: string, ...a: any[]) => console.log(`[${new Date().toISOString()}] ${fmt}`, ...a);

/* The actions of section 3.3. Each returns the moments it took, on
 * this machine's clock. */
interface Action {
    usage:  string,
    run:    (d: Demo, args: string[], opts: Args) => Promise<Times>,
}

/* A mock outage that ends by itself. */
const drop = (id: string): Action["run"] => async (d, [s]) => {
    const secs = num(s, 30, "seconds");
    const start = now();
    await d.control.drop(id, secs);
    say("Dropped %s for %d s", id, secs);
    return { start, end: start + secs * 1000 };
};

const plant_event = (event: string): Action["run"] => async (d, [s]) => {
    const secs = num(s, 20, "seconds");
    const start = now();
    await d.control.event(event, secs);
    say("Plant event %s for %d s", event, secs);
    return { start, end: start + secs * 1000 };
};

export const ACTIONS: Record<string, Action> = {
    "capture": {
        usage: "capture <s> [--offset rad] [--skew ms]: a stream capture from the next robot move",
        run: async (d, [s], opts) => {
            const secs = num(s, 10, "seconds");
            await d.control.status();
            /* The next move starts at cycle second 92. */
            const into = model.cycle_s(now()) * 1000;
            const wait = (model.MOVE_FROM_S * 1000 - into + model.CYCLE_MS) % model.CYCLE_MS;
            if (wait > 1000) {
                say("Waiting %d s for the robot's next move", Math.round(wait / 1000));
                await sleep_until(now() + wait);
            }
            const body: any = { capture: { seconds: secs } };
            if (opts.offset !== undefined) body.offset = Number(opts.offset);
            if (opts.skew !== undefined) body.skew_ms = Number(opts.skew);
            const start = now();
            await d.control.tweak("mqtt-1", body);
            say("Capture of %d s started %s", secs, JSON.stringify(body));
            return { start, end: start + secs * 1000 };
        },
    },
    "flicker": {
        usage: "flicker <on_ms> <off_ms> <s>: the stream on and off",
        run: async (d, [on, off, s]) => {
            const secs = num(s, 60, "seconds");
            const start = now();
            await d.control.tweak("mqtt-1", { flicker: {
                on_ms: num(on, 1000, "on_ms"), off_ms: num(off, 3000, "off_ms"), seconds: secs } });
            say("Flicker for %d s", secs);
            return { start, end: start + secs * 1000 };
        },
    },
    "plc-down": { usage: "plc-down <s>: drop Cell4-PLC", run: drop("mqtt-2") },
    "r1-controller-down": { usage: "r1-controller-down <s>: drop R1-Controller", run: drop("opcua-1") },
    "m1-sensors-down": { usage: "m1-sensors-down <s>: drop M1-Sensors", run: drop("mqtt-3") },
    "m1-controller-down": {
        usage: "m1-controller-down <s>: stop M1-Controller's server, and start it again",
        run: async (d, [s]) => {
            const secs = num(s, 45, "seconds");
            const start = now();
            try {
                await d.control.mock("opcua-2", "stop");
                say("Stopped opcua-2 for %d s", secs);
                await sleep_until(start + secs * 1000);
            }
            finally {
                await d.control.mock("opcua-2", "start");
                say("Started opcua-2");
            }
            return { start, end: now() };
        },
    },
    "r1-controller-freeze": {
        usage: "r1-controller-freeze: hold every R1-Controller value",
        run: async d => {
            const at = now();
            await d.control.mock("opcua-1", "freeze");
            say("Froze opcua-1");
            return { freeze: at };
        },
    },
    "thaw": {
        usage: "thaw: R1-Controller follows the plant again",
        run: async d => {
            const at = now();
            await d.control.mock("opcua-1", "thaw");
            say("Thawed opcua-1");
            return { thaw: at };
        },
    },
    "env-climate-fail": {
        usage: "env-climate-fail <s>: Hall-Env's /climate answers 500",
        run: async (d, [s]) => {
            const secs = num(s, 60, "seconds");
            const start = now();
            await d.control.tweak("rest-2", { fail: { path: "/climate", status: 500, seconds: secs } });
            say("/climate fails for %d s", secs);
            return { start, end: start + secs * 1000 };
        },
    },
    "cnc-alarm": { usage: "cnc-alarm [s]: M1 in alarm", run: plant_event("cnc_alarm") },
    "estop": { usage: "estop [s]: the cell's e-stop", run: plant_event("estop") },
    "guard-open": { usage: "guard-open [s]: the cell guard opens", run: plant_event("guard_open") },
    "oven-fault": { usage: "oven-fault [s]: the oven faults", run: plant_event("oven_fault") },
    "break-rule": {
        usage: "break-rule: put a rule the agent cannot run into Oven_H1's config entry",
        run: async d => {
            const cdb = await d.cdb();
            const node = d.node(CELL);
            const cfg = await cdb.get_config(App.EdgeAgentConfig, node);
            const e = (cfg?.devices ?? []).find((x: any) => x?.deviceId == OVEN);
            if (!e) throw new Error(`${OVEN} has no entry in the ${CELL} config`);
            e.tags = [...(e.tags ?? []).filter((t: any) => t?.Name != BROKEN_TAG.Name), BROKEN_TAG];
            const at = now();
            await cdb.put_config(App.EdgeAgentConfig, node, cfg);
            say("Added %s to %s's config entry", BROKEN_TAG.Name, OVEN);
            return { break: at };
        },
    },
    "heal": {
        usage: "heal: undo break-rule, inject missing-connection and stream-misconfigure",
        run: async d => {
            const cdb = await d.cdb();
            const at = now();
            const cfg = await cdb.get_config(App.EdgeAgentConfig, d.node(CELL));
            const e = (cfg?.devices ?? []).find((x: any) => x?.deviceId == OVEN);
            if (e?.tags?.some((t: any) => t?.Name == BROKEN_TAG.Name)) await d.apply(CELL, [OVEN]);

            const sp = await d.stored_device(SAFETY);
            if (sp.info?.connections?.includes(DEAD)) {
                const info = { ...sp.info, connections: sp.info.connections.filter((c: string) => c != DEAD) };
                if (!info.connections.length) delete info.connections;
                await d.put_info(SAFETY, info);
            }

            const want = find_connection(d.spec, "R1-Stream");
            const uuid = d.ids.connections["R1-Stream"];
            const cconf = await cdb.get_config(App.ConnectionConfiguration, uuid);
            if (cconf && !same_json(cconf.config, want.config)) {
                await cdb.put_config(App.ConnectionConfiguration, uuid, { ...cconf, config: want.config });
                say("Restored R1-Stream's configuration");
                await apply_connection(d, "R1-Stream");
            }
            say("Healed");
            return { heal: at };
        },
    },
    "inject": {
        usage: "inject not-deployed | missing-connection: a Device Information the config does not match",
        run: async (d, [what]) => {
            const at = now();
            if (what == "not-deployed") {
                const s = with_edit(d.spec, "C10 inject");
                const dev = find_device(s, OVEN);
                const m = dev.metrics["Temperature/Spare_C"];
                if (!m) throw new Error("The C10 inject edit has no Temperature/Spare_C");
                const { info } = await d.stored_device(OVEN);
                info.originMap.Temperature ??= {};
                info.originMap.Temperature.Spare_C = origin_map_metric(m, dev, d.ids);
                await d.put_info(OVEN, info);
            }
            else if (what == "missing-connection") {
                const { info } = await d.stored_device(SAFETY);
                const dead = (d.spec.edits["B8 missing connection"]?.connections ?? [])
                    .find(c => !d.ids.connections[c]) ?? DEAD;
                info.connections = [...new Set([...(info.connections ?? []), dead])];
                await d.put_info(SAFETY, info);
            }
            else throw new Error("inject not-deployed or inject missing-connection");
            return { inject: at };
        },
    },
    "stream-misconfigure": {
        usage: "stream-misconfigure: give R1-Stream a port its driver refuses",
        run: async d => {
            const cdb = await d.cdb();
            const uuid = d.ids.connections["R1-Stream"];
            const cconf = await cdb.get_config(App.ConnectionConfiguration, uuid);
            if (!cconf) throw new Error("R1-Stream has no ConnectionConfiguration");
            const at = now();
            await cdb.put_config(App.ConnectionConfiguration, uuid,
                { ...cconf, config: { ...cconf.config, port: 70000 } });
            say("Set R1-Stream's port to 70000");
            await apply_connection(d, "R1-Stream");
            return { start: at };
        },
    },
    "park": { usage: "park: turn every demo device off", run: d => set_enabled(d, false) },
    "unpark": { usage: "unpark: turn every demo device on", run: d => set_enabled(d, true) },
    "save": {
        usage: "save <device>: rebuild a device's node config from its Device Information, as the Admin's Save does",
        run: async (d, [name]) => save_info(d, name, {}),
    },
    "touch": {
        usage: "touch on|off: set or clear Eng_High on the Oven's Zones/1/Temp_C and Save, a change that only reloads the cell",
        run: async (d, [state]) => {
            if (state != "on" && state != "off") throw new Error("touch on|off");
            const { info } = await d.stored_device(OVEN);
            const leaf = info?.originMap?.Zones?.["1"]?.Temp_C;
            if (!leaf) throw new Error("Oven_H1 has no Zones/1/Temp_C in its origin map");
            if (state == "on") leaf.Eng_High = 400;
            else delete leaf.Eng_High;
            return save_info(d, OVEN, { originMap: info.originMap });
        },
    },
    "publishing": {
        usage: "publishing <device> on|off: the device page's Publishing switch",
        run: async (d, [name, state]) => {
            if (state != "on" && state != "off") throw new Error("publishing <device> on|off");
            return save_info(d, name, { enabled: state == "on" });
        },
    },
    "preferred-pause": {
        usage: "preferred-pause <device> <connection> on|off: the Connections panel's Preferred switch, then Save",
        run: async (d, [name, conn, state]) => {
            if (state != "on" && state != "off") throw new Error("preferred-pause <device> <connection> on|off");
            const uuid = d.ids.connections[conn];
            if (!uuid) throw new Error(`No connection ${conn}`);
            const { info } = await d.stored_device(name);
            const now_paused = (info?.preferredPaused ?? []).filter((u: string) => u != uuid);
            if (state == "on") now_paused.push(uuid);
            return save_info(d, name, { preferredPaused: now_paused.length ? now_paused : null });
        },
    },
    "reset-faults": {
        usage: "reset-faults: reload the cell Edge Agent's config through Command Escalation",
        run: async d => {
            const at = now();
            await reload(await d.fplus(), d.node(CELL));
            say("Asked %s to reload its config", CELL);
            return { reset: at };
        },
    },
};

/* Write one connection's stored configuration into its node's config. */
async function apply_connection (d: Demo, name: string) {
    const cdb = await d.cdb();
    const c = find_connection(d.spec, name);
    const node = d.node(c.agent);
    const { records } = await d.context();
    const record = records.find(r => r.name == name);
    const cfg = await cdb.get_config(App.EdgeAgentConfig, node);
    d.lib().apply_connection(cfg, record, { connections: records });
    await cdb.put_config(App.EdgeAgentConfig, node, cfg);
    say("Wrote %s into the config of %s", name, c.agent);
}

/* Patch one device's Device Information and rebuild its node's config,
 * as the Admin's saveDeviceInformation does. A null removes the key. */
async function save_info (d: Demo, name: string, patch: Record<string, any>): Promise<Times> {
    const node = DEVICE_NODE[name];
    if (!node) throw new Error(`No demo device ${name}`);
    const { info } = await d.stored_device(name);
    if (!info) throw new Error(`${name} has no Device Information: is the demo loaded?`);
    const next = { ...info, ...patch };
    for (const [k, v] of Object.entries(patch)) if (v === null) delete next[k];
    const at = now();
    if (Object.keys(patch).length) await d.put_info(name, next);
    await d.apply(node, [name]);
    return { save: at };
}

async function set_enabled (d: Demo, enabled: boolean): Promise<Times> {
    const at = now();
    for (const name of DEVICES) {
        const { info } = await d.stored_device(name);
        if (!info) throw new Error(`${name} has no Device Information: is the demo loaded?`);
        if (info.enabled !== enabled) await d.put_info(name, { ...info, enabled });
    }
    for (const a of d.spec.agents)
        await d.apply(a.name, DEVICES.filter(n => DEVICE_NODE[n] == a.name));
    say("Every demo device is %s", enabled ? "on" : "off");
    return { at };
}

async function do_action (d: Demo, name: string, args: string[], opts: Args = {}) {
    const a = ACTIONS[name];
    if (!a) throw new Error(`No action ${name}`);
    return a.run(d, args, opts);
}

/* What a step samples while it is checked. */
interface Sources {
    online?:        boolean,
    alerts?:        string[],
    status?:        boolean,
    configs?:       boolean,
    infos?:         string[],
    deployments?:   boolean,
    /* "<device>/<metric>" keys, read over the step's interval. */
    history?:       string[],
    devices?:       boolean,
    grants?:        boolean,
    events?:        boolean,
}

/* A recording of both demo nodes, with samples of the services. */
class Session {
    d:          Demo
    listener!:  Listener
    uns?:       { counts: Map<string, number>, stop: () => Promise<void> }
    samples:    Omit<Observed, "msgs"> = {}
    last_slow = 0

    constructor (d: Demo) {
        this.d = d;
    }

    /* Listen, ask both nodes to rebirth so every alias is known, and
     * wait for every device's birth. */
    async open () {
        const fplus = await this.d.fplus();
        this.listener = await Listener.start(fplus, [CELL, UTILITIES], this.d.mqtt_url);
        const asked = now();
        for (const n of [CELL, UTILITIES]) {
            try { await rebirth(fplus, this.d.node(n)); }
            catch (e: any) { say("Rebirth of %s failed: %s", n, e.message ?? e); }
        }
        const born = await until(() => DEVICES.every(dev =>
            this.listener.msgs.some(m => m.kind == "DBIRTH" && m.device == dev && m.at >= asked)), now() + 60_000);
        say(born ? "Every demo device has been born" : "Not every demo device was born within 60 s");
    }

    async close () {
        await this.listener?.stop();
        await this.uns?.stop();
    }

    observed (from: number): Observed {
        return { ...this.samples, msgs: this.listener.msgs.filter(m => m.at >= from - 900_000) };
    }

    push<K extends keyof Omit<Observed, "msgs">> (key: K, ...items: any[]) {
        const list = (this.samples[key] ??= [] as any) as any[];
        list.push(...items);
    }

    /* Sample what a step reads. ConfigDB, the Directory and the mocks
     * every call, i3X at most every 10 s. */
    async sample (src: Sources, from: number) {
        const fplus = await this.d.fplus();
        const at = now();
        const ids = this.d.ids;
        if (src.online)
            for (const dev of DEVICES) {
                const online = await directory_online(fplus, ids.devices[dev]);
                if (online !== undefined) this.push("online", { at, device: dev, online });
            }
        const name_of = (u: string) => Object.keys(ids.devices).find(k => ids.devices[k] == u) ?? u;
        for (const type of src.alerts ?? [])
            this.push("alerts", { at, type, devices: (await active_alerts(fplus, type)).map(name_of) });
        if (src.status)
            this.push("status", ...(await this.d.control.status())
                .map(s => ({ at, id: s.id, delivered: s.delivered })));
        if (src.configs)
            for (const node of [CELL, UTILITIES])
                this.push("configs", { at, node, config:
                    await fplus.ConfigDB.get_config(App.EdgeAgentConfig, ids.agents[node]) });
        for (const dev of src.infos ?? [])
            this.push("infos", { at, device: dev, info:
                await fplus.ConfigDB.get_config(App.DeviceInformation, ids.devices[dev]) });
        if (src.deployments)
            for (const node of [CELL, UTILITIES])
                this.push("deployments", { at, node, deployment:
                    await fplus.ConfigDB.get_config(App.EdgeAgentDeployment, ids.agents[node]) });
        if (src.grants && !this.samples.grants) {
            const grants: Record<string, boolean> = {};
            for (const node of [CELL, UTILITIES]) grants[node] = await can_reload(fplus, ids.agents[node]);
            this.samples.grants = grants;
        }
        if (src.devices && !this.uns) this.uns = await listen_uns(fplus, this.d.mqtt_url);
        if (src.devices && this.uns)
            this.samples.uns = Object.fromEntries(DEVICES.map(dev =>
                [dev, this.uns!.counts.get(ids.devices[dev]) ?? 0]));
        if (src.events) {
            const m = await this.d.control.model();
            this.samples.events = (m?.events ?? []).map((e: any) => ({
                event: e.event, start: Date.parse(e.start), end: Date.parse(e.end) }));
        }

        if (at - this.last_slow < 10_000) return;
        this.last_slow = at;
        if (src.history?.length) {
            const keys: Record<string, string> = {};
            for (const k of src.history) {
                const [dev, ...path] = k.split("/");
                const id = await i3x_element(fplus, ids.devices[dev], path.join("/"));
                if (id) keys[k] = id;
            }
            Object.assign(this.samples.history ??= {}, await i3x_history(fplus, keys, from, at));
        }
        if (src.devices) {
            const i3x: Record<string, { newest?: number, history: number }> = {};
            for (const dev of DEVICES) i3x[dev] = await i3x_device(fplus, ids.devices[dev], at - 300_000, at);
            this.samples.i3x = i3x;
        }
    }
}

/* One step of the walkthrough. */
interface Step {
    id:         string,
    about:      string,
    judges:     string[],
    /* Seconds from the step's start to its time limit. */
    timeout:    number,
    sources?:   Sources,
    /* What the presenter does in the Admin. */
    prompt?:    string,
    /* How far back the step's i3X history reads go, in seconds. */
    lookback?:  number,
    act?:       (s: Session, t: Times) => Promise<unknown>,
}

const run = (s: Session, _t: Times, name: string, args: string[] = [], opts: Args = {}) =>
    do_action(s.d, name, args, opts);

/* Wait for something in the recording, up to a limit. */
const seen = (s: Session, from: number, pred: (o: Observed) => boolean, secs: number) =>
    until(() => pred(s.observed(from)), now() + secs * 1000);

export const STEPS: Step[] = [
    {
        /* Parts_10min first publishes when its first 10 minute window
         * closes, which after a node reload is 10 minutes away. */
        id: "baseline", timeout: 720, lookback: 660,
        about: "Both nodes born with the new features, all 6 devices live in the Directory, the UNS and i3X, and a Parts_10min result",
        sources: { online: true, devices: true, grants: true, history: [PARTS_10MIN] },
        judges: ["baseline"],
    },
    {
        id: "B1", timeout: 60, judges: ["B1"],
        about: "Robot_R1 reads through three connections, and Safety_PLC through one",
        prompt: "Open Robot_R1: R1-Controller 9 metrics, Cell4-PLC 1, R1-Stream \"0 metrics · 7 preferred\". Then open Safety_PLC.",
    },
    {
        id: "B3", timeout: 180, judges: ["B3"],
        about: "plc-down 60: Safety_PLC dies, Robot_R1 stays live with its alert",
        sources: { alerts: [CONNECTION_ALERT], history: [`${ROBOT}/Alerts/Connection/Cell4-PLC/Active`] },
        act: async (s, t) => Object.assign(t, await run(s, t, "plc-down", ["60"])),
    },
    {
        id: "B4", timeout: 220, judges: ["B4"],
        about: "plc-down 120, then r1-controller-down 30: Robot_R1 dies and is reborn on R1-Controller",
        act: async (s, t) => {
            const p = await run(s, t, "plc-down", ["120"]);
            Object.assign(t, { plc_start: p.start, plc_end: p.end });
            await sleep_until(p.start! + 10_000);
            const r = await run(s, t, "r1-controller-down", ["30"]);
            Object.assign(t, { r1_start: r.start, r1_end: r.end });
        },
    },
    {
        id: "B5", timeout: 180, judges: ["B5"], sources: { online: true },
        about: "m1-controller-down 45: CNC_M1 dies on its required connection, then comes back with stored readings",
        prompt: "On CNC_M1, show the Required switch on M1-Controller.",
        act: async (s, t) => Object.assign(t, await run(s, t, "m1-controller-down", ["45"])),
    },
    {
        id: "B6", timeout: 120, judges: ["B6"],
        about: "m1-sensors-down 40: the alert and the return to the controller's spindle speed, with no null",
        act: async (s, t) => Object.assign(t, await run(s, t, "m1-sensors-down", ["40"])),
    },
    {
        id: "B7", timeout: 0, judges: [],
        about: "Add an existing connection (UI only; TODO: automate the DBIRTH and reload checks)",
        prompt: "On CNC_M1 press + and choose Cell4-PLC, press Add, map Cell/Guard_Closed to cell4/plc/state $.guard_closed and Save. Press + again, choose Cell4-PLC-B, read the warning and Cancel.",
    },
    {
        id: "B8", timeout: 0, judges: [],
        about: "Delete refusal and the missing-connection row (UI only; run `demo do inject missing-connection` and `demo do heal`)",
        prompt: "Delete Cell4-PLC on the node page and read the refusal. Then run `demo do inject missing-connection`, open Safety_PLC, and run `demo do heal`.",
    },
    {
        id: "C2", timeout: 420, judges: ["C2"], lookback: 660,
        about: "5 minutes of cycles: cycle and cut times, one part every 120 s, load at part, 5 parts per 10 minutes",
        sources: { history: [PARTS_10MIN], events: true },
    },
    {
        id: "C3", timeout: 720, judges: ["C3"], sources: { events: true },
        about: "cnc-alarm 20: the mode map, the alarm count, the stack light, Running in each move, and the oven door",
        act: async (s, t) => Object.assign(t, await run(s, t, "cnc-alarm", ["20"])),
    },
    {
        id: "C4", timeout: 300, judges: ["C4"],
        about: "Groups: the pose and the zones are always published whole",
    },
    {
        id: "C5", timeout: 420, judges: ["C5"],
        about: "The dew point on every 10 s boundary, matching its formula",
    },
    {
        id: "C6", timeout: 720, judges: ["C6"],
        about: "The Energy windows against the rule library's replay of the meter, and the coldest zone in the soak",
    },
    {
        id: "C7", timeout: 180, judges: ["C7"], lookback: 60,
        sources: { history: [`${HALL}/${DEW}`, `${HALL}/${CO2}`] },
        about: "env-climate-fail 60: the dew point goes null and leaves a gap in i3X, and comes back",
        act: async (s, t) => Object.assign(t, await run(s, t, "env-climate-fail", ["60"])),
    },
    {
        id: "C8", timeout: 600, judges: ["C8", "C9"], sources: { configs: true },
        about: "Live authoring on the Oven, one save, and what the reload does (C9)",
        prompt: "On Oven_H1, make Temperature/Control_Zone_F a Scale rule with the °C to °F preset on Zones/2/Temp_C, make Display/Control_Zone_C a Scale rule on Zones/2/Temp_C with Round on, and Save once. Then the Test panel steps of C8.",
    },
    {
        id: "C9", timeout: 600, judges: ["C9"],
        about: "What a reload does: windows lost, counts carried, the other node untouched",
        prompt: "Save any cell device (C8's save does this).",
    },
    {
        id: "C10", timeout: 900, judges: ["C10"], sources: { configs: true },
        about: "break-rule and heal, then inject not-deployed and the presenter's save",
        prompt: "When the banner \"Not in the Edge Agent config: Temperature/Spare_C\" shows on Oven_H1, Save the Oven.",
        act: async (s, t) => {
            Object.assign(t, await run(s, t, "break-rule"));
            /* Heal only once both of the Oven's polled addresses have
             * given a value, or the broken rule had no time to spoil
             * them. */
            await seen(s, t.break!, o => {
                const born = o.msgs.find(m => m.kind == "DBIRTH" && m.device == OVEN
                    && m.at >= t.break! && m.metrics.some(v => v.name == "Batch/Broken"));
                return !!born && ["Zones/1/Temp_C", "Recipe/Setpoint_C"].every(name =>
                    o.msgs.some(m => m.device == OVEN && m.at >= born.at
                        && m.metrics.some(v => v.name == name && v.value !== null)));
            }, 120);
            Object.assign(t, await run(s, t, "heal"));
            await seen(s, t.heal!, o => o.msgs.some(m => m.kind == "DBIRTH" && m.device == OVEN
                && m.at >= t.heal!), 120);
            Object.assign(t, await run(s, t, "inject", ["not-deployed"]));
        },
    },
    {
        id: "D2", timeout: 240, judges: ["D2"],
        about: "capture 15: take-over at 20 Hz with the wrist ripple, the return and the backfill",
        act: async (s, t) => Object.assign(t, await run(s, t, "capture", ["15"])),
    },
    {
        id: "D3", timeout: 300, judges: ["D3"],
        about: "capture 30 with r1-controller-down 40 at +5 s: the joints carry on, then one null each",
        act: async (s, t) => {
            const c = await run(s, t, "capture", ["30"]);
            t.start = c.start;
            await sleep_until(c.start! + 5000);
            const r = await run(s, t, "r1-controller-down", ["40"]);
            Object.assign(t, { down_start: r.start, down_end: r.end });
        },
    },
    {
        id: "D4", timeout: 300, judges: ["D4"],
        about: "R1-Controller frozen through a capture 10: quiet during the wait, values at once after the thaw",
        act: async (s, t) => {
            Object.assign(t, await run(s, t, "r1-controller-freeze"));
            let thawed = false;
            try {
                const c = await run(s, t, "capture", ["10"]);
                Object.assign(t, { cap_start: c.start, cap_end: c.end });
                await sleep_until(c.end! + 15_000);
                Object.assign(t, await run(s, t, "thaw"));
                thawed = true;
            }
            finally {
                if (!thawed) await run(s, t, "thaw");
            }
        },
    },
    {
        id: "D5-clock", timeout: 360, judges: ["D5-clock"], sources: { alerts: [PREFERRED_ALERT] },
        about: "capture 20 with a 10 s skew: Fault Clock and its alert, then None after a clean capture",
        act: async (s, t) => {
            Object.assign(t, await run(s, t, "capture", ["20"], { skew: "10000" }));
            await sleep_until(t.end! + 5000);
            const c = await run(s, t, "capture", ["10"]);
            Object.assign(t, { clean_start: c.start, clean_end: c.end });
        },
    },
    {
        id: "D5-disagreement", timeout: 480, judges: ["D5-disagreement"],
        about: "capture 30 offset 0.6 rad: Fault Disagreement while in use, kept after the capture, cleared by a clean one",
        act: async (s, t) => {
            Object.assign(t, await run(s, t, "capture", ["30"], { offset: "0.6" }));
            await sleep_until(t.end! + 5000);
            const c = await run(s, t, "capture", ["15"]);
            Object.assign(t, { clean_start: c.start, clean_end: c.end });
            await sleep_until(c.end! + 5000);
            const fault = s.observed(t.start!).msgs.filter(m => m.device == ROBOT)
                .flatMap(m => m.metrics.filter(v => v.name == "Preferred_Source/R1-Stream/Fault"))
                .map(v => v.value);
            if (fault[fault.length - 1] != "None") Object.assign(t, await run(s, t, "reset-faults"));
        },
    },
    {
        id: "D5-timeout", timeout: 240, judges: ["D5-timeout"],
        about: "flicker 1000 3000 70: Fault Timeout, then None after the flicker",
        act: async (s, t) => Object.assign(t, await run(s, t, "flicker", ["1000", "3000", "70"])),
    },
    {
        id: "D5-driver", timeout: 360, judges: ["D5-driver"],
        about: "stream-misconfigure: Fault Driver with the robot online, then None after heal",
        act: async (s, t) => {
            Object.assign(t, await run(s, t, "stream-misconfigure"));
            await seen(s, t.start!, o => o.msgs.some(m => m.device == ROBOT && m.at >= t.start!
                && m.metrics.some(v => v.name == "Preferred_Source/R1-Stream/Fault" && v.value == "Driver")), 120);
            Object.assign(t, await run(s, t, "heal"));
        },
    },
    {
        id: "D6", timeout: 900, judges: ["D6"], lookback: 0,
        sources: { infos: [ROBOT], status: true, history: [`${ROBOT}/Preferred_Source/R1-Stream/In_Use`] },
        about: "Pause the preferred source: no take-over during a capture, then unpause",
        prompt: "On Robot_R1 turn the R1-Stream Preferred switch off and Save. The checker then runs capture 10 and asks for the switch back on.",
        act: async (s, t) => {
            const stream = s.d.ids.connections["R1-Stream"];
            const paused = (o: Observed) => (o.infos ?? []).filter(i => i.device == ROBOT)
                .slice(-1)[0]?.info?.preferredPaused?.includes(stream) === true;
            await seen(s, now(), paused, 600);
            t.pause = (s.samples.infos ?? []).find(i => i.device == ROBOT
                && i.info?.preferredPaused?.includes(stream))?.at;
            await seen(s, t.pause!, o => o.msgs.some(m => m.kind == "DBIRTH" && m.device == ROBOT
                && m.at >= t.pause!), 120);
            const c = await run(s, t, "capture", ["10"]);
            Object.assign(t, { cap_start: c.start, cap_end: c.end });
            await sleep_until(c.end! + 2000);
            say("Now turn the R1-Stream Preferred switch back on and Save.");
            await seen(s, c.end!, o => !paused(o), 600);
            t.unpause = now();
        },
    },
    {
        id: "E", timeout: 600, judges: ["E"], sources: { configs: true, online: true, status: true },
        about: "Publishing off on Robot_R1: it dies and stays dead, Safety_PLC carries on, then Publishing on",
        prompt: "Set Publishing to Off on Robot_R1 and Save. Show the dataset rail and Live Activity. The checker says when to set it back On.",
        act: async (s, t) => {
            const cfg = (o: Observed) => (o.configs ?? []).filter(c => c.node == CELL).slice(-1)[0];
            await seen(s, now(), o => robot_enabled(cfg(o)?.config) === false, 600);
            t.off = cfg(s.observed(now()))?.at;
            await seen(s, t.off!, o => o.msgs.some(m => m.kind == "DDEATH" && m.device == ROBOT
                && m.at >= t.off! - 5000), 60);
            await sleep_until(now() + 62_000);
            say("Now set Publishing back to On on Robot_R1 and Save.");
            await seen(s, now(), o => robot_enabled(cfg(o)?.config) === true, 600);
            t.on = cfg(s.observed(now()))?.at;
        },
    },
    {
        id: "F1", timeout: 600, judges: ["F1"], sources: { deployments: true },
        about: "Add Cell4-PLC-B to Safety_PLC: the cell pod restarts, counts reset, CNC_M1 waits for its controller",
        prompt: "On Safety_PLC press +, choose Cell4-PLC-B, read the pod-restart warning and confirm.",
    },
    {
        id: "F2", timeout: 900, judges: ["F2"], sources: { infos: [SAFETY, ROBOT] },
        about: "Move metrics to Cell4-PLC-B on Safety_PLC and Robot_R1, then plc-down 60 touches only CNC_M1",
        prompt: "On Safety_PLC, Move metrics from Cell4-PLC to Cell4-PLC-B and Save. Do the same on Robot_R1. The checker then runs plc-down 60.",
        act: async (s, t) => {
            const b = s.d.ids.connections["Cell4-PLC-B"];
            await seen(s, now(), o => o.msgs.some(m => m.kind == "DBIRTH" && m.device == ROBOT
                && m.metrics.some(v => v.name == "Cell/Guard_Closed" && v.props.connection == b)), 900);
            const p = await run(s, t, "plc-down", ["60"]);
            Object.assign(t, { drop_start: p.start, drop_end: p.end });
        },
    },
];

/* The steps shown only in the Admin, which `walk` prints. */
const UI_STEPS: { id: string, before: string, text: string }[] = [
    { id: "A", before: "B1", text: "A1 to A3: the Demo_Cell4_Edge node page (Cell4-PLC on 2 devices, Cell4-PLC-B on 0), the Visualiser, and the Explorer down to Robot R1." },
    { id: "B2", before: "B3", text: "B2: on Robot_R1 change Cell/Guard_Closed's connection to R1-Controller, see \"Change connection?\", Cancel and leave without saving." },
    { id: "B9", before: "C2", text: "B9: the Robot CSV download, the bad-connection upload, the scan chooser, and Set as preferred source during a `demo do capture 30`." },
    { id: "C1", before: "C2", text: "C1: the rule editor tour on CNC_M1 and Robot_R1." },
    { id: "D1", before: "D2", text: "D1: the Not in use marker, the Preferred source block, and Preferred timeout 2000 on R1-Stream." },
];

function step_ctx (d: Demo, t: Times): Ctx {
    return { now: now(), t, conn: d.ids.connections, spec: d.spec };
}

function judge_all (s: Session, step: Step, t: Times, from: number): Verdict {
    const o = s.observed(from);
    const c = step_ctx(s.d, t);
    const items: Item[] = [];
    for (const id of step.judges) {
        try {
            items.push(...JUDGES[id](o, c).map(i => ({ ...i, name: step.judges.length > 1 ? `${id} ${i.name}` : i.name })));
        }
        catch (e: any) {
            items.push({ name: id, state: "wait", detail: String(e?.message ?? e) });
        }
    }
    return verdict(step.id, items);
}

/* Run one step: its action alongside polling its judges until every
 * item passes. Returns the verdict. */
async function run_step (s: Session, step: Step, opts: { act: boolean, timeout?: number }): Promise<Verdict> {
    const t: Times = { start: now() };
    const from = t.start! - (step.lookback ?? 0) * 1000;
    const limit = t.start! + (opts.timeout ?? step.timeout) * 1000;
    say("%s: %s", step.id, step.about);
    if (step.prompt) console.log("\n  PRESENTER: %s\n", step.prompt);

    let acting = true;
    let failed: any;
    const action = (opts.act && step.act ? step.act(s, t) : Promise.resolve())
        .catch(e => { failed = e; })
        .finally(() => { acting = false; });

    let v = judge_all(s, step, t, from);
    let shown = "";
    let last_print = 0;
    for (;;) {
        if (step.sources) {
            try { await s.sample(step.sources, from); }
            catch (e: any) { say("Sampling failed: %s", e.message ?? e); }
        }
        v = judge_all(s, step, t, from);
        const waiting = v.items.filter(i => i.state == "wait").map(i => i.name).join(", ");
        if (waiting != shown || now() - last_print > 30_000) {
            if (waiting) say("%s waiting on: %s", step.id, waiting);
            shown = waiting;
            last_print = now();
        }
        if (!acting && (v.state == "pass" || v.state == "fail")) break;
        if (now() >= limit && !acting) {
            v = time_up(v);
            break;
        }
        await new Promise(r => setTimeout(r, 1000));
    }
    await action;
    if (failed) v.items.push({ name: "action", state: "fail", detail: String(failed?.message ?? failed) });
    v = verdict(v.id, v.items);
    console.log("\n%s\n", report(v));
    return v;
}

async function press_enter (text: string) {
    console.log("\n  PRESENTER: %s", text);
    if (!process.stdin.isTTY) return;
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    await new Promise<void>(r => rl.question("  Press Enter when done. ", () => r()));
    rl.close();
}

async function check (d: Demo, ids: string[], args: Args) {
    const steps = ids.flatMap(id => {
        if (id == "D5") return STEPS.filter(s => s.id.startsWith("D5-"));
        if (id == "F") return STEPS.filter(s => s.id == "F1" || s.id == "F2");
        const step = STEPS.find(s => s.id == id);
        if (!step) throw new Error(`No step ${id}; see \`demo list\``);
        return [step];
    });
    const s = new Session(d);
    await s.open();
    const out: Verdict[] = [];
    try {
        for (const step of steps) {
            if (!step.judges.length) {
                await press_enter(step.prompt ?? step.about);
                continue;
            }
            out.push(await run_step(s, step, {
                act: !args["no-act"],
                timeout: args.timeout !== undefined ? Number(args.timeout) : undefined,
            }));
        }
    }
    finally {
        await s.close();
    }
    return out;
}

async function walk (d: Demo, args: Args) {
    const from = args.from as string | undefined;
    let started = !from;
    const order: string[] = [];
    for (const step of STEPS) {
        if (step.id == "C9") continue;
        for (const ui of UI_STEPS.filter(u => u.before == step.id)) order.push(`ui:${ui.id}`);
        order.push(step.id);
    }
    const s = new Session(d);
    await s.open();
    const out: Verdict[] = [];
    try {
        for (const id of order) {
            if (!started && (id == from || id == `ui:${from}`)) started = true;
            if (!started) continue;
            if (id.startsWith("ui:")) {
                await press_enter(UI_STEPS.find(u => `ui:${u.id}` == id)!.text);
                continue;
            }
            const step = STEPS.find(x => x.id == id)!;
            if (!step.judges.length) {
                await press_enter(step.prompt ?? step.about);
                continue;
            }
            out.push(await run_step(s, step, { act: true }));
        }
    }
    finally {
        await s.close();
    }
    console.log("Walk: %s", out.map(v => `${v.id} ${v.state}`).join(", "));
    return out;
}

function usage () {
    console.error([
        "Usage: demo do <action> [args...]",
        "       demo check <id>[,<id>...] [--no-act] [--timeout s]",
        "       demo walk [--from id]",
        "       demo list | park | unpark | reset",
        "Options: --control url, --state file, --mqtt-url url, --spec cell4.json",
        "Actions:",
        ...Object.values(ACTIONS).map(a => `  ${a.usage}`),
    ].join("\n"));
}

async function main () {
    let parsed;
    try { parsed = parse_args(process.argv.slice(2)); }
    catch (e: any) {
        console.error(e.message);
        usage();
        process.exit(2);
    }
    const { pos, args } = parsed;
    const [cmd, ...rest] = pos;
    if (!cmd || !["do", "check", "walk", "list", "park", "unpark", "reset"].includes(cmd)) {
        usage();
        process.exit(2);
    }
    if (cmd == "list") {
        for (const s of STEPS) console.log("%s  %s", s.id.padEnd(16), s.about);
        process.exit(0);
    }
    const d = new Demo(args);
    let failed = false;
    if (cmd == "do") {
        if (!rest.length) {
            usage();
            process.exit(2);
        }
        const times = await do_action(d, rest[0], rest.slice(1), args);
        console.log(JSON.stringify(Object.fromEntries(Object.entries(times)
            .map(([k, v]) => [k, v === undefined ? null : new Date(v).toISOString()]))));
    }
    else if (cmd == "park" || cmd == "unpark") await do_action(d, cmd, []);
    else if (cmd == "reset")
        await load_demo(d.spec, { reset: true, dry: false, cluster: d.ids.cluster,
            state: (args.state ?? process.env.DEMO_STATE) as string | undefined });
    else if (cmd == "check") {
        if (!rest.length) {
            usage();
            process.exit(2);
        }
        const out = await check(d, rest.flatMap(r => r.split(",")), args);
        failed = out.some(v => v.state != "pass");
    }
    else if (cmd == "walk") {
        const out = await walk(d, args);
        failed = out.some(v => v.state != "pass");
    }
    process.exit(failed ? 1 : 0);
}

if (process.argv[1]?.match(/demo-run\.[jt]s$/))
    main().catch(e => {
        console.error(e?.message ?? e);
        process.exit(1);
    });

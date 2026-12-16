/*
 * ACS Edge Agent
 * Cluster rig scenarios: run one, and check what the cluster shows
 * Copyright 2026 University of Sheffield
 *
 *   scenario list
 *   scenario run <name> --rig <rig.json> [--timeout <s>] [--out <file.json>]
 *       [--known <file>]
 *   scenario run two-connections --rig <rig.json> --device <node>/<device>
 *       [--control <url>] [--outage <s>] [--timeout <s>] [--out <file.json>]
 *       [--known <file>]
 *   scenario run derived-metrics --rig <rig.json> [--timeout <s>]
 *       [--out <file.json>] [--known <file>]
 *   scenario run preferred-source --rig <rig.json> --device <node>/<device>
 *       [--control <url>] [--outage <s>] [--timeout <s>] [--out <file.json>]
 *       [--known <file>]
 *
 * A scenario asks the rig to rebirth and records its Sparkplug output,
 * as `check record --rebirth` does, and listens to the UNS at the same
 * time. It stops recording as soon as every device has been born with
 * values, and never waits on a fixed timer. Then, for each rig device, it checks that the device was born
 * and its read metrics got values, that the Directory has it online,
 * that the UNS carried its values, that i3X reads a Good value from
 * the scenario, and that the historian holds values from the scenario
 * (read through i3X). It prints a count per check and each failure,
 * and exits 1 if any check failed. i3X leaves out a device with no
 * schema or no ISA-95 placement, so those devices skip the i3X and
 * historian checks.
 *
 * --known names a file of failures to expect, one "<node>/<device>
 * <check>" a line (for example a device the rig's mocks cannot feed).
 * They are reported as KNOWN and do not fail the scenario.
 *
 * Devices are matched to the Directory by node and device id, and the
 * Directory's UUID for a device is its ConfigDB UUID, which the UNS
 * and i3X use too.
 *
 * It connects as a service client (DIRECTORY_URL, SERVICE_USERNAME,
 * SERVICE_PASSWORD). It only reads, except for the rebirth request.
 *
 * `two-connections` checks one device that reads through two rig OPC
 * UA connections (docs/design/2026-12-01-multiple-connections-
 * design.md, section 8). Give the device its second connection in the
 * Admin first: add the second rig OPC UA connection on the same node
 * to it, and map at least one metric through it. The scenario stops
 * each connection's mock in turn through the mocks' control API
 * (run-mocks.ts, --control, port-forwarded from the rig's namespace),
 * waits up to --outage seconds (60) with it stopped, then starts it
 * again. For each outage it checks that the device stayed alive, that
 * the stopped connection's metrics were published as null and its
 * alert went true, that the other connection kept delivering, and
 * that after the restart the metrics got values and the alert went
 * false. This scenario stops and starts mocks, so it changes the rig
 * while it runs, and leaves every mock running at the end.
 *
 * `derived-metrics` checks the devices that have derived metrics
 * (docs/design/2026-12-01-derived-metrics-design.md). Give the rig its
 * rules first with `load --rig <rig.json> --derived --yes`, which adds
 * them to a pushed device and a polled device (derived.ts). The
 * scenario finds the rule devices in each rig node's Edge Agent
 * config, asks the rig to rebirth, and records until each is born with
 * a value for every derived metric and a whole set of each group. It
 * checks that each derived metric is in the birth with the derived
 * and derivedRev properties and gets values, that a scaled result is
 * its input times the scale at the input's timestamp, that a direct
 * read of a metric's address gives the same result as the metric, that
 * a group is always published whole with one timestamp, and that a
 * state rule gives Booleans. Then it checks the Directory has the
 * device online, and that the UNS, i3X and the historian (through i3X)
 * carry each derived metric, looking again until they do or the time
 * is up. It only reads, except for the rebirth request.
 *
 * `preferred-source` checks one device whose metrics have a preferred
 * source on a second rig connection that only pushes, such as an MQTT
 * or UDP mock (docs/design/2026-12-10-preferred-source-design.md).
 * Give the device its preferred source in the Admin first: add the
 * second rig connection on the same node to the device, and press "Add
 * preferred source" on at least one metric with an ordinary address,
 * mapping it to an address of that connection. The scenario asks the
 * rig to rebirth and waits until the device takes its values from the
 * preferred source (In_Use true). Then it stops that connection's mock
 * through the mocks' control API, waits until the metrics return to
 * their ordinary source (In_Use false), waits up to --outage seconds
 * (60) for ordinary values, and starts the mock again. It checks that
 * the device took over with values from the stream, stayed alive with
 * no null, returned, got ordinary values after the return, took over
 * again once the stream was back, never published a value with a time
 * before the one before it, has no connection alert for the stream and
 * no fault. It stops and starts a mock, and leaves it running.
 */

import fs from "fs";

import { ServiceClient, UUIDs } from "@amrc-factoryplus/service-client";

import type { Captured } from "../golden/capture.js";
import { conn_uuid, node_uuid, uuid_v5 } from "./acs.js";
import { rule_devices } from "./derived.js";
import { parse_topic, rebirth, record } from "./check.js";
import { CONTROL_PORT, read_rig, Rig, RigConnection } from "./rig.js";
import {
    derived_ready, judge, judge_derived_devices, judge_outages, observe_derived,
    judge_preferred_devices, observe_outage, observe_preferred, Observation,
    OutageObservation, OutageStage, PreferredStage, report, rule_device,
    RuleDevice, ScenarioResult,
} from "./scenario-checks.js";

/* What the rig does while a scenario records. Each scenario after
 * `baseline` changes something on the rig and says what it expects. */
const SCENARIOS: { [name: string]: { about: string } } = {
    baseline: {
        about: "The rig as it is: every device publishes, and the Directory, the UNS, i3X and the historian show it.",
    },
    "two-connections": {
        about: "One device on two OPC UA mocks, each stopped in turn: the device stays alive, the stopped connection's metrics go null and its alert is raised, and both clear when it returns.",
    },
    "derived-metrics": {
        about: "The devices `load --derived` gave rules: each derived metric is born marked as derived, gets correct values, a group arrives whole, and the Directory, the UNS, i3X and the historian carry them.",
    },
    "preferred-source": {
        about: "One device with a preferred source on a second mock, stopped and started again: the device takes its values from the stream, returns to its ordinary source with no null and no death, takes over again, and every value is later than the one before.",
    },
};

/* The namespace acs-i3x makes a metric's element id in, from its
 * parent's id and its name (acs-i3x/lib/object-tree.ts). */
const I3X_UUID_NAMESPACE = "11ad7b32-1d32-4c4a-b0c9-fa049208939a";

const I3X = (UUIDs as any).Service.i3x as string;

type Args = { [k: string]: string };

function parse_args (argv: string[]) {
    const pos: string[] = [];
    const args: Args = {};
    for (let i = 0; i < argv.length; i++) {
        if (argv[i].startsWith("--")) args[argv[i].slice(2)] = argv[++i];
        else pos.push(argv[i]);
    }
    return { pos, args };
}

/* Count UNS messages by the InstanceUUID user property, and by topic. */
async function listen_uns (fplus: any) {
    const counts = new Map<string, number>();
    const topics = new Map<string, number>();
    const client = await fplus.MQTT.mqtt_client({});
    client.on("message", (topic: string, _p: Buffer, packet: any) => {
        topics.set(topic, (topics.get(topic) ?? 0) + 1);
        const uuid = packet?.properties?.userProperties?.InstanceUUID;
        if (typeof uuid == "string")
            counts.set(uuid, (counts.get(uuid) ?? 0) + 1);
    });
    await new Promise<void>((resolve, reject) => {
        if (client.connected) return resolve();
        client.once("connect", () => resolve());
        client.once("error", reject);
    });
    await client.subscribeAsync("UNS/v1/#");
    return { counts, topics, stop: () => client.endAsync() };
}

/* The Directory's record of each device it knows, by <node>/<device>.
 * The device's UUID is its ConfigDB UUID. */
async function directory_devices (fplus: any) {
    const [st, uuids] = await fplus.Directory.fetch("v1/device");
    if (st != 200) throw new Error(`The Directory answered ${st} for its devices`);
    const infos: any[] = [];
    for (let i = 0; i < uuids.length; i += 20)
        infos.push(...await Promise.all(uuids.slice(i, i + 20)
            .map((u: string) => fplus.Directory.get_device_info(u))));
    const byKey = new Map<string, any>();
    for (const info of infos)
        if (info?.device_id) byKey.set(`${info.node_id}/${info.device_id}`, info);
    return byKey;
}

async function i3x (fplus: any, path: string, body: any) {
    const res = await fplus.Fetch.fetch({
        service: I3X, url: `v1/${path}`, method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    if (!res.ok && res.status != 206)
        throw new Error(`i3X ${path} answered ${res.status}`);
    return await res.json();
}

/* i3X's view of one device: its newest Good component value, and its
 * components' history over the scenario. */
async function i3x_view (fplus: any, uuid: string, start: string, end: string) {
    /* maxDepth 0 has no limit, so values nested in sub-objects count. */
    const v = await i3x(fplus, "objects/value", { elementIds: [uuid], maxDepth: 0 });
    const item = v.results?.[0];
    if (!item?.success) return { i3x: null };
    const value = item.result ?? item.hit ?? {};
    const comps: [string, any][] = Object.entries(value.components ?? {});
    const good = comps.map(([, c]) => c)
        .filter(c => c?.quality == "Good" && c.timestamp)
        .map(c => Date.parse(c.timestamp));
    const newest_good = good.length ? Math.max(...good) : undefined;
    if (comps.length == 0) return { i3x: { newest_good }, history: 0 };

    const h = await i3x(fplus, "objects/history", {
        elementIds: comps.map(([id]) => id), startTime: start, endTime: end,
    });
    const history = (h.results ?? []).reduce((n: number, r: any) =>
        n + (r.success ? r.result?.values?.length ?? 0 : 0), 0);
    return { i3x: { newest_good }, history };
}

/* Poll until check says done or the time is up, and say which. */
async function until (check: () => Promise<boolean>, limit: number) {
    for (;;) {
        if (await check()) return true;
        if (Date.now() >= limit) return false;
        await new Promise(r => setTimeout(r, 1000));
    }
}

/* Each stage of a scenario stops as soon as every device has passed it,
 * so a healthy rig finishes in seconds. --timeout bounds the whole run,
 * and only a device that fails waits that long. */
export async function run (name: string, rig: Rig, args: Args): Promise<ScenarioResult> {
    const scenario = SCENARIOS[name];
    if (!scenario) throw new Error(`No scenario called ${name}`);
    if (name == "two-connections") return run_two_connections(rig, args);
    if (name == "derived-metrics") return run_derived(rig, args);
    if (name == "preferred-source") return run_preferred(rig, args);
    const timeout = Number(args.timeout ?? 180) * 1000;
    if (!process.env.DIRECTORY_URL)
        throw new Error("Set DIRECTORY_URL, SERVICE_USERNAME and SERVICE_PASSWORD");
    const fplus = new ServiceClient({ env: process.env });
    const known = new Set(args.known
        ? fs.readFileSync(args.known, "utf8").split("\n").map(l => l.trim())
            .filter(l => l && !l.startsWith("#"))
        : []);
    const limit = Date.now() + timeout;

    console.log("Scenario %s: %s", name, scenario.about);
    const uns = await listen_uns(fplus);
    /* Record until every device is born and, unless that is a known
     * failure, has a value for each metric it reads. */
    const summary = await record(rig, { seconds: String(timeout / 1000), rebirth: true,
        label: name }, s => Object.entries(s.devices).every(([key, d]) =>
            d.born && (known.has(`${key} values`) || d.read.length == 0
                || d.read.some(m => (d.metrics[m]?.values ?? 0) > 0))));
    const started = Date.parse(summary.started);
    console.log("Recorded in %d s", Math.round(summary.seconds));

    const directory = await directory_devices(fplus);
    const obs = new Map<string, Observation>();
    for (const [key, s] of Object.entries(summary.devices)) {
        const info = directory.get(key);
        obs.set(key, { key, summary: s, uuid: info?.uuid, uns: 0, directory: info ?? null });
    }

    /* Look again at each device that still fails a check, until none
     * does. The UNS, i3X and the historian lag the Edge Agents. */
    const result = () => judge(name, [...obs.values()], started, summary.seconds, known);
    const failing = () => result().devices
        .filter(d => d.checks.some(c => c.outcome == "fail")).map(d => obs.get(d.key)!);
    await until(async () => {
        const todo = failing().filter(o => o.uuid);
        const start = new Date(started).toISOString();
        const end = new Date().toISOString();
        for (const o of todo) {
            o.uns = uns.counts.get(o.uuid!) ?? 0;
            o.directory = (await fplus.Directory.get_device_info(o.uuid)) ?? null;
            Object.assign(o, await i3x_view(fplus, o.uuid!, start, end));
        }
        return failing().length == 0;
    }, limit);
    await uns.stop();
    return result();
}

/* Ask the mocks' control API to stop or start one mock. */
async function mock (control: string, id: string, action: "stop" | "start") {
    const res = await fetch(`${control}/mocks/${encodeURIComponent(id)}/${action}`,
        { method: "POST" });
    if (!res.ok)
        throw new Error(`The mock control API answered ${res.status} to ${action} ${id}`);
    console.log("Mock %s: %s", id, action == "stop" ? "stopped" : "started");
}

/* Record every Sparkplug message of some rig nodes. */
async function listen_node (fplus: any, ...nodes: string[]) {
    const messages: Captured[] = [];
    const client = await fplus.MQTT.mqtt_client({});
    client.on("message", (topic: string, payload: Buffer) => {
        const t = parse_topic(topic);
        if (!t || !nodes.includes(t.node)) return;
        messages.push({ kind: t.type, device: t.device, at: Date.now(), bytes: payload });
    });
    await new Promise<void>((resolve, reject) => {
        if (client.connected) return resolve();
        client.once("connect", () => resolve());
        client.once("error", reject);
    });
    await client.subscribeAsync(nodes.flatMap(node =>
        [`spBv1.0/+/+/${node}`, `spBv1.0/+/+/${node}/+`]));
    return { messages, stop: () => client.endAsync() };
}

/* The two-connections scenario: see the header. */
async function run_two_connections (rig: Rig, args: Args): Promise<ScenarioResult> {
    if (!args.device?.includes("/"))
        throw new Error("two-connections needs --device <node>/<device>");
    if (!process.env.DIRECTORY_URL)
        throw new Error("Set DIRECTORY_URL, SERVICE_USERNAME and SERVICE_PASSWORD");
    const [node, device] = args.device.split("/");
    const control = args.control ?? `http://localhost:${CONTROL_PORT}`;
    const outage = Number(args.outage ?? 60) * 1000;
    const timeout = Number(args.timeout ?? 180) * 1000;
    const known = new Set(args.known
        ? fs.readFileSync(args.known, "utf8").split("\n").map(l => l.trim())
            .filter(l => l && !l.startsWith("#"))
        : []);
    const fplus = new ServiceClient({ env: process.env });

    /* The device's connections, from its node's Edge Agent config. */
    const config = await fplus.ConfigDB.get_config((UUIDs as any).App.EdgeAgentConfig,
        node_uuid(rig, node));
    const entries: any[] = config?.connections ?? config?.deviceConnections ?? [];
    const dev = (config?.devices ?? []).find((d: any) => d.deviceId == device);
    if (!dev) throw new Error(`${args.device} is not a form 2 device in its Edge Agent config`);
    const listed: string[] = [dev.connection, ...(dev.connections ?? [])];
    const conns = listed.map(uuid => {
        const c = rig.connections.find(c => c.node == node && conn_uuid(rig, c) == uuid);
        const entry = entries.find(e => e.uuid == uuid);
        return c && entry ? { c, uuid, driver_id: entry.driverId ?? entry.name } : undefined;
    }).filter((x): x is { c: RigConnection, uuid: string, driver_id: string } => !!x);
    if (conns.length != 2 || conns.some(x => x.c.protocol != "OPC UA"))
        throw new Error(`${args.device} must read through two rig OPC UA connections; `
            + `it lists ${listed.length}, ${conns.length} of them rig connections`);

    console.log("Scenario two-connections: %s on %s", args.device,
        conns.map(x => x.c.id).join(" and "));
    const rec = await listen_node(fplus, node);
    const started = Date.now();
    const stages: OutageStage[] = [];
    const watch = (stage: Partial<OutageStage>, from: number, to: number) =>
        observe_outage(rec.messages, { key: args.device, ...stage,
            stopped: from, restarted: to, ended: Date.now() } as OutageStage);

    try {
        await rebirth(fplus, rig);
        await until(async () => rec.messages.some(m =>
            m.kind == "DBIRTH" && m.device == device), Date.now() + timeout);

        for (const { c, uuid, driver_id } of conns) {
            const stage = { connection: c.id, uuid, driver_id };
            /* Taken before the request: the agent can publish the nulls
             * and the alert before the mock's answer arrives. */
            const stopped = Date.now();
            await mock(control, c.id, "stop");
            /* Down until its metrics are null, its alert is raised and
             * the other connection has delivered a value. A metric only
             * goes out when it changes, so the other connection's next
             * value can come some seconds after the alert. */
            await until(async () => {
                const o = watch(stage, stopped, Date.now());
                return o.nulled == o.stopped_metrics && o.alert.includes(true) && o.others > 0;
            }, stopped + outage);
            const restarted = Date.now();
            await mock(control, c.id, "start");
            /* Back until its metrics have values and the alert is clear. */
            await until(async () => {
                const o = watch(stage, stopped, restarted);
                return o.recovered > 0 && o.alert.lastIndexOf(false) > o.alert.indexOf(true);
            }, restarted + outage);
            stages.push({ key: args.device, ...stage, stopped, restarted, ended: Date.now() });
        }
    }
    finally {
        /* Leave every mock running, whatever failed. */
        for (const { c } of conns)
            await mock(control, c.id, "start").catch(() => {});
        await rec.stop();
    }

    const outages: OutageObservation[] = stages.map(s => observe_outage(rec.messages, s));
    return judge_outages("two-connections", outages, started,
        Math.round((Date.now() - started) / 1000), known);
}

/* The preferred-source scenario: see the header. */
async function run_preferred (rig: Rig, args: Args): Promise<ScenarioResult> {
    if (!args.device?.includes("/"))
        throw new Error("preferred-source needs --device <node>/<device>");
    if (!process.env.DIRECTORY_URL)
        throw new Error("Set DIRECTORY_URL, SERVICE_USERNAME and SERVICE_PASSWORD");
    const [node, device] = args.device.split("/");
    const control = args.control ?? `http://localhost:${CONTROL_PORT}`;
    const outage = Number(args.outage ?? 60) * 1000;
    const timeout = Number(args.timeout ?? 180) * 1000;
    const known = new Set(args.known
        ? fs.readFileSync(args.known, "utf8").split("\n").map(l => l.trim())
            .filter(l => l && !l.startsWith("#"))
        : []);
    const fplus = new ServiceClient({ env: process.env });

    /* The device's preferred connection, from its node's Edge Agent
     * config. */
    const config = await fplus.ConfigDB.get_config((UUIDs as any).App.EdgeAgentConfig,
        node_uuid(rig, node));
    const dev = (config?.devices ?? []).find((d: any) => d.deviceId == device);
    if (!dev) throw new Error(`${args.device} is not a form 2 device in its Edge Agent config`);
    const prefs = [...new Set<string>((dev.tags ?? [])
        .map((t: any) => t?.preferredConnection)
        .filter((u: any) => typeof u == "string"))];
    if (prefs.length != 1)
        throw new Error(`${args.device} must have preferred sources on one connection; `
            + `it has them on ${prefs.length}`);
    const uuid = prefs[0];
    const c = rig.connections.find(c => c.node == node && conn_uuid(rig, c) == uuid);
    const entry = (config?.connections ?? []).find((e: any) => e.uuid == uuid);
    if (!c || !entry)
        throw new Error(`${args.device}'s preferred connection ${uuid} is not a rig connection`);
    const driver_id = entry.driverId ?? entry.name;

    console.log("Scenario preferred-source: %s with its preferred source on %s",
        args.device, c.id);
    const rec = await listen_node(fplus, node);
    const started = Date.now();
    let stopped = Date.now(), restarted = Date.now();
    const stage = (): PreferredStage => ({ key: args.device, connection: c.id, uuid,
        driver_id, started, stopped, restarted, ended: Date.now() });
    const seen = () => observe_preferred(rec.messages, stage());

    try {
        await rebirth(fplus, rig);
        /* Running until the device has taken values from the stream. */
        await until(async () => rec.messages.some(m => m.kind == "DBIRTH" && m.device == device)
            && seen().in_use.some(u => u.value) && seen().captured > 0, started + timeout);

        stopped = restarted = Date.now();
        await mock(control, c.id, "stop");
        /* Stopped until the metrics have returned and the ordinary
         * source has delivered. A metric only goes out when it
         * changes, so that can take some seconds. */
        await until(async () => {
            const o = seen();
            return o.in_use.some(u => u.stage == "stopped" && !u.value) && o.after_return > 0;
        }, stopped + outage);

        restarted = Date.now();
        await mock(control, c.id, "start");
        /* Started until the stream is in use again. */
        await until(async () => seen().in_use.some(u => u.stage == "restarted" && u.value),
            restarted + outage);
    }
    finally {
        await mock(control, c.id, "start").catch(() => {});
        await rec.stop();
    }

    return judge_preferred_devices("preferred-source", [seen()], started,
        Math.round((Date.now() - started) / 1000), known);
}

/* The derived-metrics scenario: see the header. */
async function run_derived (rig: Rig, args: Args): Promise<ScenarioResult> {
    if (!process.env.DIRECTORY_URL)
        throw new Error("Set DIRECTORY_URL, SERVICE_USERNAME and SERVICE_PASSWORD");
    const timeout = Number(args.timeout ?? 180) * 1000;
    const known = new Set(args.known
        ? fs.readFileSync(args.known, "utf8").split("\n").map(l => l.trim())
            .filter(l => l && !l.startsWith("#"))
        : []);
    const fplus = new ServiceClient({ env: process.env });
    const limit = Date.now() + timeout;

    /* The rule devices, from each rig node's Edge Agent config. */
    const devices: RuleDevice[] = [];
    for (const n of rig.nodes) {
        const config = await fplus.ConfigDB.get_config((UUIDs as any).App.EdgeAgentConfig,
            node_uuid(rig, n.name));
        for (const d of rule_devices(config))
            devices.push(rule_device(`${n.name}/${d.device}`, d.metrics));
    }
    if (!devices.length)
        throw new Error("No rig device has derived metrics: run load --derived --yes first");
    console.log("Scenario derived-metrics: %s", devices.map(d => d.key).join(" and "));

    const nodes = [...new Set(devices.map(d => d.key.split("/")[0]))];
    const uns = await listen_uns(fplus);
    const rec = await listen_node(fplus, ...nodes);
    const started = Date.now();
    const observe = () => devices.map(d => observe_derived(rec.messages, d));
    try {
        await rebirth(fplus, rig);
        /* Record until each device has shown every derived metric. */
        await until(async () => observe().every((o, i) => derived_ready(o, devices[i])), limit);

        const directory = await directory_devices(fplus);
        const obs = observe();
        const result = () => judge_derived_devices("derived-metrics", obs, devices, started,
            Math.round((Date.now() - started) / 1000), known);
        /* The UNS, i3X and the historian lag the Edge Agents, so look
         * again until every device passes or the time is up. */
        await until(async () => {
            for (const [i, o] of obs.entries()) {
                const [, device] = o.key.split("/");
                const info = directory.get(o.key);
                o.directory = info ? await fplus.Directory.get_device_info(info.uuid) ?? null : null;
                const names = devices[i].metrics.map(m => m.name);
                o.uns = Object.fromEntries(names.map(n => [n, [...uns.topics]
                    .filter(([t]) => t.endsWith(`/Edge/${device}/${n}`))
                    .reduce((a, [, c]) => a + c, 0)]));
                if (info?.uuid) Object.assign(o, await i3x_derived(fplus, info.uuid, names,
                    new Date(started).toISOString(), new Date().toISOString()));
            }
            return result().devices.every(d => d.checks.every(c => c.outcome != "fail"));
        }, limit);
        return result();
    }
    finally {
        await rec.stop();
        await uns.stop();
    }
}

/* i3X's view of a device's derived metrics, which are at the top of
 * the device: the newest Good timestamp of each, and its history over
 * the scenario. */
async function i3x_derived (fplus: any, device: string, names: string[], start: string, end: string) {
    const ids = names.map(n => uuid_v5(`${device}:${n}`, I3X_UUID_NAMESPACE));
    const v = await i3x(fplus, "objects/value", { elementIds: ids, maxDepth: 1 });
    const results: any[] = v.results ?? [];
    if (!results.some(r => r?.success)) return { i3x: null };
    const newest: { [n: string]: number | undefined } = {};
    results.forEach((r, i) => {
        const value = r?.success ? r.result ?? r.hit : undefined;
        newest[names[i]] = value?.quality == "Good" && value.timestamp
            ? Date.parse(value.timestamp) : undefined;
    });
    const h = await i3x(fplus, "objects/history", { elementIds: ids, startTime: start, endTime: end });
    const history: { [n: string]: number } = {};
    (h.results ?? []).forEach((r: any, i: number) => {
        history[names[i]] = r?.success ? r.result?.values?.length ?? 0 : 0;
    });
    return { i3x: newest, history };
}

async function main () {
    const { pos, args } = parse_args(process.argv.slice(2));
    const [cmd, name] = pos;
    if (cmd == "list") {
        for (const [n, s] of Object.entries(SCENARIOS))
            console.log("%s: %s", n, s.about);
        process.exit(0);
    }
    if (cmd != "run" || !name || !args.rig) {
        console.error("Usage: scenario list\n"
            + "       scenario run <name> --rig <rig.json> [--timeout s] [--out file.json]"
            + " [--known file]\n"
            + "       scenario run two-connections --rig <rig.json> --device <node>/<device>"
            + " [--control url] [--outage s]\n"
            + "       scenario run derived-metrics --rig <rig.json> [--timeout s]\n"
            + "       scenario run preferred-source --rig <rig.json> --device <node>/<device>"
            + " [--control url] [--outage s]");
        process.exit(2);
    }
    const result = await run(name, read_rig(args.rig), args);
    if (args.out) fs.writeFileSync(args.out, JSON.stringify(result, null, 1) + "\n");
    console.log(report(result));
    process.exit(result.passed ? 0 : 1);
}

if (process.argv[1]?.match(/scenario\.[jt]s$/))
    await main();

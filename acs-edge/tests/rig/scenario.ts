/*
 * ACS Edge Agent
 * Cluster rig scenarios: run one, and check what the cluster shows
 * Copyright 2026 University of Sheffield
 *
 *   scenario list
 *   scenario run <name> --rig <rig.json> [--seconds <n>] [--out <file.json>]
 *
 * A scenario records the rig's Sparkplug output for a while, as
 * `check record --rebirth` does, and listens to the UNS at the same
 * time. Then, for each rig device, it checks that the device was born
 * and its read metrics got values, that the Directory has it online,
 * that the UNS carried its values, that i3X reads a Good value from
 * the scenario, and that the historian holds values from the scenario
 * (read through i3X). It prints a count per check and each failure,
 * and exits 1 if any check failed.
 *
 * It connects as a service client (DIRECTORY_URL, SERVICE_USERNAME,
 * SERVICE_PASSWORD). It only reads, except for the rebirth request.
 */

import fs from "fs";

import { ServiceClient, UUIDs } from "@amrc-factoryplus/service-client";

import { record } from "./check.js";
import { read_rig, Rig } from "./rig.js";
import { judge, Observation, report } from "./scenario-checks.js";

/* What the rig does while a scenario records. Each scenario after
 * `baseline` changes something on the rig and says what it expects. */
const SCENARIOS: { [name: string]: { about: string, seconds: number } } = {
    baseline: {
        about: "The rig as it is: every device publishes, and the Directory, the UNS, i3X and the historian show it.",
        seconds: 300,
    },
};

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

/* Count UNS messages by the InstanceUUID user property. */
async function listen_uns (fplus: any) {
    const counts = new Map<string, number>();
    const client = await fplus.MQTT.mqtt_client({});
    client.on("message", (_t: string, _p: Buffer, packet: any) => {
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
    return { counts, stop: () => client.endAsync() };
}

/* The ConfigDB UUID of each device, by <node>/<device>. */
async function device_uuids (fplus: any) {
    const addrs: Map<string, any> = await fplus.ConfigDB.get_all_configs(
        (UUIDs as any).App.SparkplugAddress);
    const uuids = new Map<string, string>();
    for (const [uuid, a] of addrs)
        if (a?.device_id) uuids.set(`${a.node_id}/${a.device_id}`, uuid);
    return uuids;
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
    const v = await i3x(fplus, "objects/value", { elementIds: [uuid], maxDepth: 1 });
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

export async function run (name: string, rig: Rig, args: Args) {
    const scenario = SCENARIOS[name];
    if (!scenario) throw new Error(`No scenario called ${name}`);
    const seconds = Number(args.seconds ?? scenario.seconds);
    if (!process.env.DIRECTORY_URL)
        throw new Error("Set DIRECTORY_URL, SERVICE_USERNAME and SERVICE_PASSWORD");
    const fplus = new ServiceClient({ env: process.env });

    console.log("Scenario %s: %s", name, scenario.about);
    const uns = await listen_uns(fplus);
    const summary = await record(rig, { seconds: String(seconds), rebirth: true,
        label: name });
    await uns.stop();
    const started = Date.parse(summary.started);
    const ended = started + summary.seconds * 1000;
    /* The historian writes in batches, so give it a moment. */
    await new Promise(r => setTimeout(r, 10_000));

    const uuids = await device_uuids(fplus);
    const start = new Date(started).toISOString();
    const end = new Date(ended + 10_000).toISOString();
    const obs: Observation[] = [];
    for (const [key, s] of Object.entries(summary.devices)) {
        const uuid = uuids.get(key);
        const o: Observation = { key, summary: s, uuid, uns: 0 };
        if (uuid) {
            o.uns = uns.counts.get(uuid) ?? 0;
            o.directory = (await fplus.Directory.get_device_info(uuid)) ?? null;
            Object.assign(o, await i3x_view(fplus, uuid, start, end));
        }
        obs.push(o);
    }
    return judge(name, obs, started, summary.seconds);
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
            + "       scenario run <name> --rig <rig.json> [--seconds n] [--out file.json]");
        process.exit(2);
    }
    const result = await run(name, read_rig(args.rig), args);
    if (args.out) fs.writeFileSync(args.out, JSON.stringify(result, null, 1) + "\n");
    console.log(report(result));
    process.exit(result.passed ? 0 : 1);
}

if (process.argv[1]?.match(/scenario\.[jt]s$/))
    await main();

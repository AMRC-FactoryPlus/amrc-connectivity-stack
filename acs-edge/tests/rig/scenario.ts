/*
 * ACS Edge Agent
 * Cluster rig scenarios: run one, and check what the cluster shows
 * Copyright 2026 University of Sheffield
 *
 *   scenario list
 *   scenario run <name> --rig <rig.json> [--timeout <s>] [--out <file.json>]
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
 */

import fs from "fs";

import { ServiceClient, UUIDs } from "@amrc-factoryplus/service-client";

import { record } from "./check.js";
import { read_rig, Rig } from "./rig.js";
import { judge, Observation, report } from "./scenario-checks.js";

/* What the rig does while a scenario records. Each scenario after
 * `baseline` changes something on the rig and says what it expects. */
const SCENARIOS: { [name: string]: { about: string } } = {
    baseline: {
        about: "The rig as it is: every device publishes, and the Directory, the UNS, i3X and the historian show it.",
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
export async function run (name: string, rig: Rig, args: Args) {
    const scenario = SCENARIOS[name];
    if (!scenario) throw new Error(`No scenario called ${name}`);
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
            + " [--known file]");
        process.exit(2);
    }
    const result = await run(name, read_rig(args.rig), args);
    if (args.out) fs.writeFileSync(args.out, JSON.stringify(result, null, 1) + "\n");
    console.log(report(result));
    process.exit(result.passed ? 0 : 1);
}

if (process.argv[1]?.match(/scenario\.[jt]s$/))
    await main();

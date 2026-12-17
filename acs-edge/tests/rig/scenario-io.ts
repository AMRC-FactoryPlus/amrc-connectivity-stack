/*
 * ACS Edge Agent
 * Cluster rig: reading what the cluster shows, and driving the mocks
 * Copyright 2026 University of Sheffield
 *
 * Shared by the demo runner (demo-run.ts): a Sparkplug listener that
 * decodes as messages arrive, a UNS counter, the Directory, i3X and
 * ConfigDB reads the checks use, the mocks' control API, and the
 * Command Escalation requests (rebirth, and the Edge Agent config
 * reload). Every wait polls until its condition holds, and its time
 * limit only bounds a failure.
 */

import { Address, UUIDs } from "@amrc-factoryplus/service-client";
import mqtt from "mqtt";

import { App } from "./acs.js";
import { parse_topic } from "./check.js";
import { Decoder, Msg, Raw, RELOAD_PERMISSION } from "./demo-checks.js";

/* Poll until check says done or the time limit passes, and say which. */
export async function until (check: () => Promise<boolean> | boolean, limit: number,
    every = 1000): Promise<boolean>
{
    for (;;) {
        if (await check()) return true;
        if (Date.now() >= limit) return false;
        await new Promise(r => setTimeout(r, every));
    }
}

/* Wait until a moment on the clock. The demo's actions are timed
 * against the plant, so this is real time. */
export function sleep_until (at: number) {
    const ms = at - Date.now();
    return ms > 0 ? new Promise(r => setTimeout(r, ms)) : Promise.resolve();
}

/* An MQTT client: straight to a broker when a URL is given, else the
 * service client's own. */
async function mqtt_client (fplus: any, url?: string): Promise<mqtt.MqttClient> {
    const client: mqtt.MqttClient = url
        ? mqtt.connect(url, { reconnectPeriod: 2000 })
        : await fplus.MQTT.mqtt_client({});
    await new Promise<void>((resolve, reject) => {
        if (client.connected) return resolve();
        client.once("connect", () => resolve());
        client.once("error", reject);
    });
    return client;
}

/* Every Sparkplug message of some Edge Agents, decoded as it arrives. */
export class Listener {
    msgs: Msg[] = []
    decoder = new Decoder()
    client?: mqtt.MqttClient
    errors = 0

    static async start (fplus: any, nodes: string[], url?: string) {
        const l = new Listener();
        const client = await mqtt_client(fplus, url);
        client.on("message", (topic: string, payload: Buffer) => {
            const t = parse_topic(topic);
            if (!t || !nodes.includes(t.node)) return;
            const raw: Raw = { kind: t.type as Raw["kind"], node: t.node, device: t.device, at: Date.now(), bytes: payload };
            try { l.msgs.push(l.decoder.add(raw)); }
            catch { l.errors++; }
        });
        await client.subscribeAsync(nodes.flatMap(n => [`spBv1.0/+/+/${n}`, `spBv1.0/+/+/${n}/+`]));
        l.client = client;
        return l;
    }

    async stop () {
        await this.client?.endAsync();
    }
}

/* UNS messages counted by the InstanceUUID user property. */
export async function listen_uns (fplus: any, url?: string) {
    const counts = new Map<string, number>();
    const client = await mqtt_client(fplus, url);
    client.on("message", (_t: string, _p: Buffer, packet: any) => {
        const uuid = packet?.properties?.userProperties?.InstanceUUID;
        if (typeof uuid == "string") counts.set(uuid, (counts.get(uuid) ?? 0) + 1);
    });
    await client.subscribeAsync("UNS/v1/#");
    return { counts, stop: () => client.endAsync() };
}

/* Whether the Directory has a device online. Undefined if it does not
 * know the device. */
export async function directory_online (fplus: any, uuid: string): Promise<boolean | undefined> {
    const info = await fplus.Directory.get_device_info(uuid);
    return info ? info.online === true : undefined;
}

/* The devices with an active alert of a type. */
export async function active_alerts (fplus: any, type: string): Promise<string[]> {
    const [st, rows] = await fplus.Directory.fetch(`v1/alert/type/${type}/active`);
    if (st != 200) throw new Error(`The Directory answered ${st} for alerts of type ${type}`);
    return (rows ?? []).map((r: any) => r.device);
}

const I3X = (UUIDs as any).Service.i3x as string;

export async function i3x (fplus: any, path: string, body: any) {
    const res = await fplus.Fetch.fetch({
        service: I3X, url: `v1/${path}`, method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    if (!res.ok && res.status != 206) throw new Error(`i3X ${path} answered ${res.status}`);
    return await res.json();
}

/* The elementId of a device's metric, found by name in i3X. i3X uses
 * any Instance_UUID the Edge Agent gave a branch (the alert branches
 * have them), so an id cannot be worked out from the path alone. */
const element_ids = new Map<string, string>();
export async function i3x_element (fplus: any, device: string, path: string) {
    const key = `${device}/${path}`;
    const known = element_ids.get(key);
    if (known) return known;
    let id = device;
    for (const name of path.split("/")) {
        const r = await i3x(fplus, "objects/related", { elementIds: [id] });
        const child = (r.results?.[0]?.result ?? []).find((k: any) =>
            k.sourceRelationship == "HasComponent" && k.object?.displayName == name);
        if (!child) return undefined;
        id = child.object.elementId;
    }
    element_ids.set(key, id);
    return id;
}

/* The history of some elements over a bounded interval, by key. Keep
 * the interval to the step's, so the historian is not asked for more
 * than the check needs. */
export async function i3x_history (fplus: any, ids: Record<string, string>,
    start: number, end: number)
{
    const keys = Object.keys(ids);
    const out: Record<string, { ts: number, value: any }[]> = {};
    if (!keys.length) return out;
    const h = await i3x(fplus, "objects/history", {
        elementIds: keys.map(k => ids[k]),
        startTime: new Date(start).toISOString(),
        endTime: new Date(end).toISOString(),
    });
    (h.results ?? []).forEach((r: any, i: number) => {
        const key = keys.find(k => ids[k] == r.elementId) ?? keys[i];
        if (!r.success || !key) return;
        out[key] = (r.result?.values ?? []).map((v: any) => ({
            ts: Date.parse(v.timestamp), value: v.value ?? null,
        }));
    });
    return out;
}

/* i3X's view of a device: its newest Good component value, and how
 * many values the historian gave for its components since start. */
export async function i3x_device (fplus: any, uuid: string, start: number, end: number) {
    const v = await i3x(fplus, "objects/value", { elementIds: [uuid], maxDepth: 0 });
    const item = v.results?.[0];
    if (!item?.success) return { history: 0 };
    const comps: [string, any][] = Object.entries((item.result ?? {}).components ?? {});
    const good = comps.map(([, c]) => c).filter(c => c?.quality == "Good" && c.timestamp)
        .map(c => Date.parse(c.timestamp));
    const newest = good.length ? Math.max(...good) : undefined;
    if (!comps.length) return { newest, history: 0 };
    const h = await i3x(fplus, "objects/history", {
        elementIds: comps.map(([id]) => id),
        startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString(),
    });
    const history = (h.results ?? []).reduce((n: number, r: any) =>
        n + (r.success ? r.result?.values?.length ?? 0 : 0), 0);
    return { newest, history };
}

/* The mocks' control API (run-mocks.ts). */
export class Control {
    url: string

    constructor (url: string) {
        this.url = url.replace(/\/$/, "");
    }

    async request (method: string, path: string, body?: any) {
        let res: Response;
        try {
            res = await fetch(`${this.url}${path}`, {
                method,
                headers: body === undefined ? {} : { "Content-Type": "application/json" },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
        }
        catch (e: any) {
            throw new Error(`Cannot reach the mock control API at ${this.url} (is port 9000 forwarded?): ${e?.cause?.message ?? e?.message ?? e}`);
        }
        const text = await res.text();
        if (!res.ok) throw new Error(`The mock control API answered ${res.status} to ${method} ${path}: ${text.trim()}`);
        return text ? JSON.parse(text) : undefined;
    }

    status (): Promise<{ id: string, delivered: number, running: boolean }[]> {
        return this.request("GET", "/status");
    }

    mock (id: string, action: string, query = "") {
        return this.request("POST", `/mocks/${encodeURIComponent(id)}/${action}${query}`);
    }

    drop (id: string, seconds: number) {
        return this.mock(id, "drop", `?seconds=${seconds}`);
    }

    tweak (id: string, body: any) {
        return this.request("POST", `/mocks/${encodeURIComponent(id)}/tweak`, body);
    }

    event (event: string, seconds: number) {
        return this.request("POST", "/model", { event, seconds });
    }

    model () {
        return this.request("GET", "/model");
    }
}

/* An Edge Agent's Sparkplug address, from ConfigDB. */
export async function node_address (fplus: any, node: string) {
    const a = await fplus.ConfigDB.get_config(App.SparkplugAddress, node);
    if (!a?.group_id || !a?.node_id) throw new Error(`Edge Agent ${node} has no Sparkplug address`);
    return new Address(a.group_id, a.node_id);
}

/* Ask an Edge Agent to rebirth, as the Admin's button does. */
export async function rebirth (fplus: any, node: string) {
    await fplus.CmdEsc.rebirth(await node_address(fplus, node));
}

/* Ask an Edge Agent to reload its config, through Command Escalation,
 * which needs ReloadEdgeAgentConfig on the node. */
export async function reload (fplus: any, node: string) {
    await fplus.CmdEsc.request_cmd({
        address: await node_address(fplus, node),
        name: "Node Control/Reload Edge Agent Config",
        type: "Boolean",
        value: true,
    });
}

/* Whether this client may reload a node. */
export async function can_reload (fplus: any, node: string): Promise<boolean> {
    const me = await fplus.Auth.whoami_uuid();
    return !!await fplus.Auth.check_acl(me, RELOAD_PERMISSION, node, true);
}

/*
 * ACS Edge Agent
 * The two forms of the Edge Agent config, and what the agent works out
 * from a config when it loads it
 * Copyright 2026 University of Sheffield
 *
 * Form 1 nests each device under its one connection. Form 2 has
 * `version: 2`, a list of connections and a list of devices, and a
 * device can read through several connections. The agent reads either
 * form: form 1 is converted in memory by the rules of
 * lib/js-service-client/lib/edge-config.js, which service-setup uses
 * to convert the stored configs. The rules are written twice because
 * these tests cannot load that ES module, and both are tested against
 * the fixture pairs in lib/js-service-client/test/fixtures/edge-config.
 *
 * The loader reads only the keys it knows, on the config, on a
 * connection, on a device and on a tag, so a config holding keys a
 * later release added gives the same births and data as one without.
 *
 * See docs/design/2026-12-01-multiple-connections-design.md.
 */

import { log } from "./helpers/log.js";
import { serialisationType, sparkplugDataType, sparkplugMetric } from "./helpers/typeHandler.js";
import { buildTagObject, PropInterner } from "../utils/FormatConfig.js";
import { PreferredSpec } from "./preferred.js";

/** The config form this release reads natively. */
export const CONFIG_FORM = 2;

/** 1 for a config with no version, otherwise its version. */
export function config_form (config: any): number {
    const v = config?.version;
    return Number.isInteger(v) && v >= 2 ? v : 1;
}

/** The key the agent knows a connection entry by: its UUID, or for an
 * entry without one its place in the list. Such an entry is only in
 * a config nobody converted, which service-setup reports, and the
 * agent still runs it. "#" can't start a UUID. */
export function connection_key (entry: any, index: number): string {
    return typeof entry?.uuid == "string" && entry.uuid != ""
        ? entry.uuid : `#${index}`;
}

/** Convert a form 1 config to form 2, in memory. The same rules as
 * to_form_2 in the shared library, except that an entry with no UUID
 * is converted too, keyed by its place, because the agent must run
 * whatever it is given. The later of two devices with one id is kept,
 * as the agent ran it. A config already in form 2 is returned as it
 * is. The config given is not changed. */
export function to_form_2 (config: any): { config: any, problems: string[] } {
    if (config == null || typeof config != "object" || config_form(config) >= 2)
        return { config, problems: [] };

    const problems: string[] = [];
    const entries: any[] = Array.isArray(config.deviceConnections)
        ? config.deviceConnections : [];
    const { deviceConnections, version, ...rest } = config;
    const connections: any[] = [];
    const placed: any[] = [];

    entries.forEach((entry, i) => {
        if (!entry || typeof entry != "object") return;
        const { devices, ...conn } = JSON.parse(JSON.stringify(entry));
        connections.push(conn);
        const key = connection_key(entry, i);
        for (const device of Array.isArray(devices) ? devices : []) {
            if (!device || typeof device != "object") continue;
            const { payloadFormat, connection, connections, requiredConnections,
                ...dev } = device;
            placed.push({ dev: { ...dev, connection: key }, from: entry.name ?? key });
        }
    });

    const last = new Map<any, number>();
    placed.forEach((p, i) => last.set(p.dev.deviceId, i));
    const devices: any[] = [];
    placed.forEach((p, i) => {
        if (last.get(p.dev.deviceId) != i) {
            problems.push(`Device ${p.dev.deviceId} is under more than one `
                + `connection. The one under ${placed[last.get(p.dev.deviceId)!].from} `
                + `runs and the one under ${p.from} is ignored.`);
            return;
        }
        devices.push(p.dev);
    });

    return { config: { version: CONFIG_FORM, ...rest, connections, devices }, problems };
}

/** A connection as the loader gives it to the translator. */
export interface LoadedConnection {
    key:    string,
    /* The connection's entry, as in the config. */
    entry:  any,
}

/** A device as the loader gives it to the translator. */
export interface LoadedDevice {
    deviceId:       string,
    pubInterval:    number,
    templates:      sparkplugMetric[],
    metrics:        sparkplugMetric[],
    /* The first connection's settings, for a device with one
     * connection and for Device Control/Polling Interval. */
    pollInt:        number,
    payloadFormat:  serialisationType,
    delimiter?:     string,
    /* The key of the first connection, or null when it is not in the
     * config. */
    connection:     string | null,
    /* Every connection of the device the config holds, first
     * connection first. */
    connections:    string[],
    /* The required connections among those. */
    required:       string[],
    /* The connections a read metric reads through, first connection
     * first. */
    active:         string[],
    /* For each metric, the key of the connection it reads through,
     * null for a read metric whose connection the config does not
     * hold, and undefined for a metric that reads nothing. */
    metricConnections: (string | null | undefined)[],
    /* The device's Instance_UUID, for the alert instance UUIDs. */
    instance?:      string,
    /* For each metric, its preferred source, if it has one and its
     * connection is not paused. Absent for a device with none. */
    preferred?:     (PreferredSpec | undefined)[],
}

export interface LoadedConfig {
    form:           number,
    connections:    LoadedConnection[],
    devices:        LoadedDevice[],
    problems:       string[],
    /* Whether the agent was given a config at all. A start with none,
     * as before a late secret, is not valid. */
    valid:          boolean,
}

/* Whether a tag reads a value through a connection, as the device's
 * metric index (Metrics in typeHandler.ts) decides: it has an address,
 * the empty string included, and its method reads. A derived tag
 * does not. */
function is_read_tag (tag: any): boolean {
    if (!tag || typeof tag != "object" || tag.derived != null) return false;
    return tag.address != null && /GET/.test(String(tag.method ?? ""));
}

/* The connections the direct reads of a derived tag's rule use: each
 * one's own Connection, or the device's first connection. */
function direct_read_connections (tag: any, first: unknown): string[] {
    let rule = tag?.derived;
    if (typeof rule == "string") {
        try { rule = JSON.parse(rule); }
        catch (e) { return []; }
    }
    const inputs = rule?.Inputs;
    if (!inputs || typeof inputs != "object") return [];
    const out: string[] = [];
    for (const def of Object.values(inputs) as any[]) {
        if (!def || typeof def != "object" || typeof def.Address != "string") continue;
        const k = typeof def.Connection == "string" && def.Connection != "" ? def.Connection : first;
        if (typeof k == "string" && k != "") out.push(k);
    }
    return out;
}

/* A tag's preferred source (section 6 of
 * docs/design/2026-12-10-preferred-source-design.md): a read tag with
 * a preferredAddress or a preferredPath that is not empty. The
 * connection has no default. */
function tag_preferred (tag: any): { connection: unknown, address: string, path: string } | null {
    if (!is_read_tag(tag)) return null;
    const address = typeof tag.preferredAddress == "string" ? tag.preferredAddress : "";
    const path = typeof tag.preferredPath == "string" ? tag.preferredPath : "";
    if (address == "" && path == "") return null;
    return { connection: tag.preferredConnection, address, path };
}

/** Work out what the agent runs from a config of either form: each
 * connection, and for each device its metrics, its connections, its
 * active connections and the connection of each read metric. A tag
 * naming a connection the config does not hold makes that metric
 * invalid: it is null, and the rest of the device runs. A repeated
 * device id is refused. */
export function load_config (raw: any): LoadedConfig {
    const form = config_form(raw);
    const { config, problems } = to_form_2(raw);
    const interner = new PropInterner();

    const conns: any[] = Array.isArray(config?.connections) ? config.connections : [];
    const connections: LoadedConnection[] = [];
    const by_key = new Map<string, any>();
    conns.forEach((entry, i) => {
        if (!entry || typeof entry != "object") return;
        const key = connection_key(entry, i);
        if (by_key.has(key)) {
            problems.push(`Connection ${key} is in the config twice; the second is ignored.`);
            return;
        }
        by_key.set(key, entry);
        connections.push({ key, entry });
    });

    const devices: LoadedDevice[] = [];
    const ids = new Set<string>();
    for (const d of Array.isArray(config?.devices) ? config.devices : []) {
        if (!d || typeof d != "object") continue;
        if (ids.has(d.deviceId)) {
            problems.push(`Device ${d.deviceId} is in the config twice; the second is ignored.`);
            continue;
        }
        ids.add(d.deviceId);
        /* A device an administrator has disabled is left out, so the
         * agent never reads it, births it or publishes its data. Its
         * connections stay, as other devices or a scan may use them. */
        if (d.enabled === false) {
            console.log(`Device ${d.deviceId} is disabled and will not publish.`);
            continue;
        }

        const listed: string[] = [];
        for (const k of [d.connection, ...(Array.isArray(d.connections) ? d.connections : [])])
            if (typeof k == "string" && k != "" && !listed.includes(k)) listed.push(k);
        const missing = listed.filter(k => !by_key.has(k));
        if (missing.length)
            problems.push(`Device ${d.deviceId} lists connections the config `
                + `does not hold: ${missing.join(", ")}.`);
        const known = listed.filter(k => by_key.has(k));
        if (!known.length) {
            problems.push(`Device ${d.deviceId} has no connection the config `
                + `holds, so it is not run.`);
            continue;
        }
        const first: string | null = by_key.has(d.connection) ? d.connection : null;
        const firstEntry = by_key.get(first ?? known[0]);

        /* false suppresses recording for every metric of the device. */
        const suppress = d.recordToHistorian === false;
        const tags: any[] = Array.isArray(d.tags) ? d.tags : [];
        const metricConnections: (string | null | undefined)[] = [];
        const used: string[] = [];
        const invalid: string[] = [];
        const paused: unknown[] = Array.isArray(d.preferredPaused) ? d.preferredPaused : [];
        const preferred: (PreferredSpec | undefined)[] = [];
        const badPreferred: string[] = [];
        const preferredKeys = new Set<string>();
        const metrics = tags.map(tag => {
            const metric = buildTagObject(tag, suppress, interner);
            /* A direct read of a rule counts as a use of its
             * connection (section 5.2 of the derived metrics design). */
            for (const k of direct_read_connections(tag, d.connection))
                if (known.includes(k) && !used.includes(k)) used.push(k);
            if (!is_read_tag(tag)) {
                metricConnections.push(undefined);
                return metric;
            }
            const k = typeof tag.connection == "string" && tag.connection != ""
                ? tag.connection : d.connection;
            if (typeof k == "string" && known.includes(k)) {
                metricConnections.push(k);
                if (!used.includes(k)) used.push(k);
                /* A preferred source on a connection the device does
                 * not have is ignored, and the metric reads its
                 * ordinary source. Its keys still go in the birth when
                 * its connection is paused, since the mapping stays. */
                const pref = tag_preferred(tag);
                if (pref) {
                    const pk = pref.connection;
                    if (typeof pk == "string" && known.includes(pk)) {
                        preferredKeys.add(pk);
                        const uuid = by_key.get(pk)?.uuid ?? pk;
                        metric.properties = interner.set({
                            ...metric.properties,
                            preferredConnection: interner.prop(uuid, sparkplugDataType.string),
                            preferredAddress: interner.prop(pref.address, sparkplugDataType.string),
                            preferredPath: interner.prop(pref.path, sparkplugDataType.string),
                        });
                        if (!paused.includes(pk))
                            preferred[metricConnections.length - 1] = {
                                key: pk, address: pref.address, path: pref.path };
                    }
                    else badPreferred.push(`${tag.Name} (${pk ?? "no connection"})`);
                }
            }
            else {
                metricConnections.push(null);
                invalid.push(`${tag.Name} (${k ?? "no connection"})`);
                metric.value = null;
                metric.isNull = true;
            }
            return metric;
        });
        if (invalid.length)
            problems.push(`Device ${d.deviceId}: these metrics read through a `
                + `connection the device does not have, and are null: `
                + `${invalid.join(", ")}.`);

        if (badPreferred.length)
            problems.push(`Device ${d.deviceId}: these metrics have a preferred `
                + `source on a connection the device does not have, so they read `
                + `their ordinary source only: ${badPreferred.join(", ")}.`);

        const active = known.filter(k => used.includes(k));

        /* A connection used only for preferred sources can't be
         * required (section 8.3 of the preferred source design). */
        const preferredOnly = new Set([...preferredKeys].filter(k => !active.includes(k)));
        const required = (Array.isArray(d.requiredConnections) ? d.requiredConnections : [])
            .filter((k: any) => known.includes(k));
        const notRequired = required.filter((k: string) => preferredOnly.has(k));
        if (notRequired.length)
            problems.push(`Device ${d.deviceId}: these connections are used only `
                + `for preferred sources, so they are not required: `
                + `${notRequired.join(", ")}.`);

        /* A birth says which connection each read metric is on only
         * for a device with more than one, so a device with one
         * connection publishes the birth it always did. */
        if (active.length > 1)
            metrics.forEach((m, i) => {
                const k = metricConnections[i];
                if (!k) return;
                const uuid = by_key.get(k)?.uuid ?? k;
                m.properties = interner.set({
                    ...m.properties,
                    connection: interner.prop(uuid, sparkplugDataType.string),
                });
            });

        const instance = tags.find(t => t?.Name == "Instance_UUID")?.value;
        devices.push({
            deviceId:       d.deviceId,
            pubInterval:    d.pubInterval,
            templates:      d.templates,
            metrics,
            pollInt:        firstEntry?.pollInt,
            payloadFormat:  firstEntry?.payloadFormat,
            delimiter:      firstEntry?.delimiter,
            connection:     first,
            connections:    known,
            required:       required.filter((k: string) => !preferredOnly.has(k)),
            active,
            metricConnections,
            instance:       typeof instance == "string" ? instance : undefined,
            ...(preferred.some(p => p) ? { preferred } : {}),
        });
    }

    for (const p of problems) log(`Config: ${p}`);
    return { form, connections, devices, problems,
        valid: raw != null && typeof raw == "object" };
}

/** The devices of a loaded config that list a connection, for the
 * message about a connection that was not started. */
export function devices_of (loaded: LoadedConfig, key: string): string[] {
    return loaded.devices
        .filter(d => d.connections.includes(key))
        .map(d => d.deviceId);
}

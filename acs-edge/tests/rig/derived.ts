/*
 * ACS Edge Agent
 * Cluster rig: the derived metrics `load --derived` gives rig devices
 * Copyright 2026 University of Sheffield
 *
 * The `derived-metrics` scenario needs devices with rules. These are
 * written as a site writes them: a `Derived` rule on a new metric in
 * the device's origin map, and the same rule as `derived` on a tag of
 * the device in its Edge Agent's config, which is what the Admin UI's
 * save builds from the origin map. Two devices get rules: the one on
 * a pushed connection (OPC UA, MQTT or UDP) with the most numeric read
 * metrics, and the one on a polled connection (REST) with the most.
 *
 * Each gets these metrics, all at the top of the device:
 *
 *  - Derived_Scaled: twice its first numeric metric, read as a metric
 *    input
 *  - Derived_Direct_Scaled: the same reading taken by a direct read of
 *    that metric's address and path, so one reading goes through both
 *    kinds of input and the two results must agree
 *  - Derived_State: true when its first two numeric metrics are both
 *    above zero, a state from several signals (a device with two or
 *    more)
 *  - Derived_Joint_1 to Derived_Joint_6: six numeric metrics in
 *    degrees, as the joint angles of a six-axis robot given in
 *    radians, in one group so the six are always published together
 *    with one timestamp (a device with six or more)
 */

import type { Rig, RigConnection } from "./rig.js";

/* The prefix of every metric the loader adds. A rerun replaces them. */
export const DERIVED_PREFIX = "Derived_";

export const SCALE = 2;
export const DEGREES = 180 / Math.PI;
export const JOINTS = 6;

const NUMERIC = new Set(["Int8", "Int16", "Int32", "Int64", "UInt8", "UInt16",
    "UInt32", "UInt64", "Float", "Double"]);

/* A tag's type without the byte order a buffer reading needs. */
const base = (type: string) => type.replace(/(LE|BE)$/, "");

/* A device's read metrics that hold a number. */
export function numeric_reads (tags: any[]): any[] {
    return tags.filter(t => typeof t?.Name == "string" && typeof t.type == "string"
        && NUMERIC.has(base(t.type)) && typeof t.address == "string"
        && /GET/i.test(String(t.method ?? "GET"))
        && !t.Name.startsWith(DERIVED_PREFIX) && t.derived == null);
}

/* One derived metric: its name, its Sparkplug type and its rule. */
export interface DerivedMetric {
    name:   string,
    type:   string,
    rule:   any,
}

/* The rules one device gets, from its tags. */
export function derived_rules (tags: any[]): DerivedMetric[] {
    const reads = numeric_reads(tags);
    if (!reads.length) return [];
    const [first, second] = reads;
    const out: DerivedMetric[] = [
        { name: `${DERIVED_PREFIX}Scaled`, type: "Double", rule: {
            Kind: "Scale", Inputs: { x: { Metric: first.Name } }, Scale: SCALE } },
        { name: `${DERIVED_PREFIX}Direct_Scaled`, type: "Double", rule: {
            Kind: "Scale", Scale: SCALE, Inputs: { x: {
                Address: first.address, Type: first.type,
                ...(typeof first.path == "string" && first.path != "" ? { Path: first.path } : {}),
            } } } },
    ];
    if (second)
        out.push({ name: `${DERIVED_PREFIX}State`, type: "Boolean", rule: {
            Kind: "Formula", Formula: "a > 0 and b > 0",
            Inputs: { a: { Metric: first.Name }, b: { Metric: second.Name } },
            Trigger: { On: "Change" } } });
    if (reads.length >= JOINTS)
        reads.slice(0, JOINTS).forEach((t, i) => out.push({
            name: `${DERIVED_PREFIX}Joint_${i + 1}`, type: "Double", rule: {
                Kind: "Scale", Inputs: { rad: { Metric: t.Name } }, Scale: DEGREES,
                Group: "Joints", Trigger: { On: "Change", Wait: 200 } } }));
    return out;
}

/* A rig device that gets rules. */
export interface DerivedDevice {
    connection: RigConnection,
    device:     string,
    metrics:    DerivedMetric[],
}

/* The devices that get rules: the pushed one and the polled one with
 * the most numeric read metrics. */
export function derived_plan (rig: Rig): DerivedDevice[] {
    const best = (polled: boolean) => {
        let pick: DerivedDevice | undefined;
        for (const c of rig.connections) {
            if ((c.protocol == "REST") != polled) continue;
            for (const d of c.connection.devices ?? []) {
                const n = numeric_reads(d.tags ?? []).length;
                if (n && (!pick || n > numeric_reads(tags_of(pick)).length))
                    pick = { connection: c, device: d.deviceId, metrics: derived_rules(d.tags ?? []) };
            }
        }
        return pick;
    };
    return [best(false), best(true)].filter((x): x is DerivedDevice => !!x);
}

function tags_of (d: DerivedDevice): any[] {
    return d.connection.connection.devices
        .find((x: any) => x.deviceId == d.device)?.tags ?? [];
}

/* The origin map entries of the rules, as the Admin UI's editor saves
 * a derived metric: its type, and the rule as JSON text. */
export function origin_map_entries (metrics: DerivedMetric[]): { [k: string]: any } {
    return Object.fromEntries(metrics.map(m => [m.name, {
        Sparkplug_Type:         m.type,
        Method:                 "GET",
        Record_To_Historian:    true,
        Derived:                JSON.stringify(m.rule),
    }]));
}

/* The Edge Agent config tags of the rules, as apply_device writes
 * them: no address, path or value. */
export function config_tags (metrics: DerivedMetric[]): any[] {
    return metrics.map(m => ({
        Name: m.name, type: m.type, method: "GET", recordToDB: true, derived: m.rule,
    }));
}

/* An Edge Agent config with the rules on the device, in either form.
 * Any metric the loader added before is replaced. Returns the number
 * of devices changed. */
export function add_derived_tags (config: any, device: string, metrics: DerivedMetric[]): number {
    const devices: any[] = config?.version >= 2
        ? config.devices ?? []
        : (config?.deviceConnections ?? []).flatMap((c: any) => c.devices ?? []);
    let n = 0;
    for (const d of devices) {
        if (d?.deviceId != device) continue;
        d.tags = [
            ...(d.tags ?? []).filter((t: any) => !String(t?.Name).startsWith(DERIVED_PREFIX)),
            ...config_tags(metrics),
        ];
        n++;
    }
    return n;
}

/* The rule devices of an Edge Agent config, as the scenario finds
 * them: each device with a tag that has a rule. */
export function rule_devices (config: any): { device: string, metrics: DerivedMetric[] }[] {
    const devices: any[] = config?.version >= 2
        ? config.devices ?? []
        : (config?.deviceConnections ?? []).flatMap((c: any) => c.devices ?? []);
    return devices.map(d => ({
        device: d.deviceId,
        metrics: (d.tags ?? []).filter((t: any) => t?.derived != null).map((t: any) => ({
            name: t.Name, type: t.type,
            rule: typeof t.derived == "string" ? JSON.parse(t.derived) : t.derived,
        })),
    })).filter(d => d.metrics.length);
}

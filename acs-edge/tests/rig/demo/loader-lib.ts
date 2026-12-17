/*
 * ACS Edge Agent
 * Showcase demo: the shared config builders and checks the Admin UI
 * uses, for the loader and the gate
 * Copyright 2026 University of Sheffield
 *
 * The service client is an ES module, which the CommonJS jest build
 * cannot import. Node's own require loads an ES module with no
 * top-level await, so the files are loaded through it, in jest and in
 * the image alike. In a checkout the files in lib/js-service-client
 * are used, so the gate checks the source as it is, and in the image
 * the installed package.
 */

import fs from "fs";
import path from "path";

import { validate_device } from "@amrc-factoryplus/derived-metrics";

import type { Cell4, DemoIds } from "./cell4.js";
import { connection_records, device_information, find_device } from "./cell4.js";

export interface SharedLib {
    apply_device:           (config: any, device: any, context?: any) => { entry: any, warnings: string[] },
    apply_connection:       (config: any, connection: any, context?: any) => any,
    prune_connections:      (config: any, keep?: string[]) => any[],
    config_driver_values:   (config: any, context?: any) => Record<string, any>,
    config_form:            (config: any) => number,
    check_device:           (device: any, context?: any, opts?: any) => any[],
    preferred_warnings:     (device: any, context?: any, opts?: any) => any[],
    origin_map_metrics:     (origin_map: any) => { path: string, metric: any }[],
    metric_preferred:       (metric: any) => { connection: string | null, address: string, path: string } | null,
    device_connection_list: (device: any) => string[],
    isa95_vocabulary:       (nodes: any[]) => any,
    driver_id:              (entry: any) => string,
}

const FILES = ["edge-config-apply.js", "edge-config.js", "edge-connection.js", "isa95.js"];

/* Whether two JSON values are equal. ConfigDB stores JSON as Postgres
 * jsonb, which does not keep the order of an object's keys, so a value
 * read back is compared key by key, never as text. */
export function same_json (a: any, b: any): boolean {
    if (a === b) return true;
    if (typeof a != "object" || typeof b != "object" || a === null || b === null)
        return false;
    if (Array.isArray(a) != Array.isArray(b)) return false;
    if (Array.isArray(a))
        return a.length == b.length && a.every((v, i) => same_json(v, b[i]));
    const ka = Object.keys(a).filter(k => a[k] !== undefined);
    const kb = Object.keys(b).filter(k => b[k] !== undefined);
    return ka.length == kb.length && ka.every(k => same_json(a[k], b[k]));
}

/* `from` is a file whose node_modules has the service client: a test
 * file in jest, the command itself in the image. */
export function shared_lib (from?: string): SharedLib {
    const mod = (process as any).getBuiltinModule?.("module");
    if (!mod) throw new Error("This needs Node 22.3 or later, for process.getBuiltinModule");
    const base = from ?? process.argv[1];
    const req = mod.createRequire(base);

    const pkg = path.dirname(req.resolve("@amrc-factoryplus/service-client/package.json"));
    const source = path.resolve(pkg, "../../../../lib/js-service-client/lib");
    const dir = FILES.every(f => fs.existsSync(path.join(source, f)))
        ? source : path.join(pkg, "lib");

    return Object.assign({}, ...FILES.map(f => req(path.join(dir, f))));
}

/* The rule library's description of a device, from Device Information
 * and connection records, as acs-admin/src/lib/derived-rules.js
 * `deviceSpec` makes it. */
export function device_spec (lib: SharedLib, info: any, records: any[]) {
    const metrics: Record<string, any> = {};
    for (const { path: p, metric } of lib.origin_map_metrics(info?.originMap)) {
        const m: Record<string, any> = { type: metric.Sparkplug_Type };
        if (metric.Derived !== undefined && metric.Derived !== null) m.derived = metric.Derived;
        else if (metric.Value !== undefined && metric.Value !== null) m.value = metric.Value;
        if (typeof metric.Connection == "string" && metric.Connection != "")
            m.connection = metric.Connection;
        const pref = m.derived === undefined && m.value === undefined
            ? lib.metric_preferred(metric) : null;
        if (pref?.connection) m.preferred = [pref.connection, pref.address, pref.path].join("\n");
        metrics[p] = m;
    }
    const list = lib.device_connection_list(info ?? {});
    const connections: Record<string, any> = {};
    for (const u of list) {
        const r = records.find(c => c.uuid == u);
        if (r) connections[u] = {
            polled:         r.driver?.polled === true,
            poll_interval:  Number(r.config?.pollInt) || 1000,
            name:           r.name,
        };
    }
    return { metrics, connections, first_connection: list[0] ?? null };
}

/* The rule check `check_device` takes, as the Admin's `checkRules`. */
export function check_rules (lib: SharedLib) {
    return (info: any, context: any = {}) => {
        const spec = device_spec(lib, info, context.connections ?? []);
        if (!Object.values(spec.metrics).some((m: any) => m.derived !== undefined)) return [];
        return validate_device(spec).problems.map(p => (p.metric
            ? { metric: p.metric, field: p.field, message: `${p.metric}: ${p.message}` }
            : { field: p.field, message: p.message }));
    };
}

/* The connections as `preferred_warnings` takes them. */
export const preferred_context = (records: any[]) => ({
    connections: records.map(r => ({
        uuid:               r.uuid,
        name:               r.name,
        pollInt:            r.config?.pollInt,
        preferredTimeout:   r.config?.preferredTimeout,
        payloadFormat:      r.config?.source?.payloadFormat,
    })),
});

/* Everything the save checks say about one device of the demo: the
 * Admin's refusal (`check_device` with every rule), the rule library's
 * own problems and warnings, and the preferred source warnings. */
export function check_demo_device (lib: SharedLib, spec: Cell4, ids: DemoIds,
    driverdefs: Record<string, any>, name: string)
{
    const records = connection_records(spec, ids, driverdefs, "");
    const info = device_information(find_device(spec, name), ids, "");
    const rules = validate_device(device_spec(lib, info, records));
    return {
        info,
        records,
        problems:   lib.check_device(info, { connections: records }, { check_rules: check_rules(lib) }),
        rule_problems:  rules.problems,
        rule_warnings:  rules.warnings,
        preferred:  lib.preferred_warnings(info, preferred_context(records)),
    };
}

/* A new, empty Edge Agent config in form 2, as the Admin's
 * `emptyConfig` makes it. */
export function empty_config () {
    return {
        $schema:        "https://raw.githubusercontent.com/AMRC-FactoryPlus/schemas/main/Edge_Agent_Config.json",
        version:        2,
        sparkplug:      { asyncPubMode: true },
        connections:    [] as any[],
        devices:        [] as any[],
    };
}

export interface ConfigDevice {
    uuid:       string,
    name:       string,
    info:       any,
    placement:  any,
}

/* A node's Edge Agent config with each of its devices applied, as the
 * Admin's save applies one: the device's entry from its Device
 * Information and placement, each connection it lists, and then the
 * entries of connections no device lists removed. `base` is the stored
 * config, whose keys the save keeps. A config not in form 2 is not
 * built on. */
export function build_node_config (lib: SharedLib, opts: {
    base?: any, devices: ConfigDevice[], records: any[], vocab: any,
}) {
    const config = opts.base && lib.config_form(opts.base) >= 2
        ? JSON.parse(JSON.stringify(opts.base)) : empty_config();
    const warnings: string[] = [];
    for (const d of opts.devices) {
        if (!lib.device_connection_list(d.info).length) {
            config.devices = config.devices.filter((e: any) => e?.deviceId != d.name);
            continue;
        }
        const out = lib.apply_device(config, d, { connections: opts.records, vocab: opts.vocab });
        warnings.push(...out.warnings);
        for (const u of lib.device_connection_list(d.info)) {
            const r = opts.records.find(c => c.uuid == u);
            if (r) lib.apply_connection(config, r, { connections: opts.records });
        }
    }
    lib.prune_connections(config);
    return { config, warnings };
}

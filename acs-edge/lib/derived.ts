/*
 * ACS Edge Agent
 * The derived metrics of one device: its rule engine, the direct reads
 * its rules make, and what it publishes
 * Copyright 2026 University of Sheffield
 *
 * See docs/design/2026-12-01-derived-metrics-design.md, section 13.2
 * in particular. A device with no rules has no DerivedMetrics.
 */

import Long from "long";

import {
    CONNECTION_DOWN, DeviceSpec, Engine, engine_options, input_id,
    interval_offset, parse_rule, Result, rule_revision, Snapshot,
} from "@amrc-factoryplus/derived-metrics";

import { Clock } from "./clock.js";
import { log } from "./helpers/log.js";
import {
    Metrics, sparkplugDataType, sparkplugMetric, sparkplugMetricProperties,
} from "./helpers/typeHandler.js";
import { buildTagObject, PropInterner } from "../utils/FormatConfig.js";

/* The Edge Agent's own metrics, the connection alert metrics and the
 * metrics of each preferred source, which can't be inputs (section
 * 5.2, and section 8 of the preferred source design). */
const RESERVED = ["Device Control/", "Alerts/Connection/", "Alerts/Preferred_Source/",
    "Preferred_Source/"];

/* Snapshots of each device's engine, by device name, carried across a
 * config reload inside the process (section 11). */
const snapshots = new Map<string, Snapshot>();
/* The devices whose snapshot a device has taken back since the last
 * prune. */
const claimed = new Set<string>();

/** Drop the snapshots no device took back. Called after a start that
 * loaded a valid config and built its devices, so that the start with
 * no devices before a late secret keeps them. */
export function prune_snapshots () {
    for (const name of [...snapshots.keys()])
        if (!claimed.has(name)) snapshots.delete(name);
    claimed.clear();
}

/** The snapshots held, for the tests. */
export function held_snapshots (): ReadonlyMap<string, Snapshot> {
    return snapshots;
}

/** A metric's preferred source as one string, from the properties the
 * config loader gives it, or undefined. The same string as the Admin
 * UI makes from the origin map, so both work out one revision. */
export function preferred_key (m: sparkplugMetric): string | undefined {
    const p = m.properties as any;
    const conn = p?.preferredConnection?.value;
    if (typeof conn != "string") return undefined;
    return [conn, p?.preferredAddress?.value ?? "", p?.preferredPath?.value ?? ""].join("\n");
}

/** One connection of the device, as the engine is told it. */
export interface DerivedSource {
    key:        string,
    polled?:    boolean,
    pollInt?:   number,
    name?:      string,
}

export interface DerivedOptions {
    device:     string,
    /* The device's metric store, holding its published metrics. The
     * direct reads are added to it. */
    metrics:    Metrics,
    /* The index in the store of the first of the config's metrics. */
    start:      number,
    /* How many of the config's metrics there are. */
    count:      number,
    /* The connection key of each of the config's metrics: a key, null
     * for a read metric whose connection is not in the config, or
     * undefined for a metric that reads nothing. */
    conns:      (string | null | undefined)[],
    /* The device's first connection. */
    first:      string,
    sources:    DerivedSource[],
    clock:      Clock,
    /* The Edge Agent's gather time, in ms, which Wait adds. */
    gather?:    number,
    /* Results that a timer produced, already in the store. */
    on_results: (metrics: sparkplugMetric[]) => void,
}

/* What a reading becomes before it goes to the engine. */
type Converted = { value: unknown } | { error: string };

const INTEGERS = new Set<string>([
    sparkplugDataType.int8, sparkplugDataType.int16, sparkplugDataType.int32,
    sparkplugDataType.int64, sparkplugDataType.uInt8, sparkplugDataType.uInt16,
    sparkplugDataType.uInt32, sparkplugDataType.uInt64,
]);
const NUMBERS = new Set<string>([
    ...INTEGERS, sparkplugDataType.float, sparkplugDataType.double,
    sparkplugDataType.dateTime,
]);
const STRINGS = new Set<string>([
    sparkplugDataType.string, sparkplugDataType.text, sparkplugDataType.uuid,
]);
const WIDE = new Set<string>([sparkplugDataType.int64, sparkplugDataType.uInt64]);

/** A reading as its declared type, by the rules the Sparkplug encoder
 * applies when it publishes the metric (section 7.1), so a rule sees an
 * input as every consumer does. undefined is no reading: a null, an
 * undefined or an empty string, which is published as a null. */
export function input_value (value: unknown, type: string): Converted | undefined {
    if (value === null || value === undefined || value === "") return undefined;
    if (Long.isLong(value)) value = BigInt((value as Long).toString());
    if (value instanceof Date) value = value.getTime();

    if (type == sparkplugDataType.boolean) {
        switch (typeof value) {
            case "boolean": return { value };
            case "number":
                return Number.isFinite(value) ? { value: value != 0 }
                    : { error: `${value} is not a Boolean` };
            case "bigint": return { value: value != 0n };
            case "string": {
                const s = value.trim().toLowerCase();
                if (s == "true") return { value: true };
                if (s == "false") return { value: false };
                return { error: `"${value}" is not a Boolean` };
            }
        }
        return { error: "the value is not a Boolean" };
    }
    if (NUMBERS.has(type)) {
        switch (typeof value) {
            case "number":
                return Number.isFinite(value) ? { value }
                    : { error: `${value} is not a finite number` };
            case "bigint":
                return { value: WIDE.has(type) ? value : Number(value) };
            case "boolean":
                return { value: value ? 1 : 0 };
            case "string": {
                const s = value.trim();
                if (WIDE.has(type) && /^-?\d+$/.test(s)) return { value: BigInt(s) };
                const n = s == "" ? NaN : Number(s);
                return Number.isFinite(n) ? { value: n }
                    : { error: `"${value}" is not a finite number` };
            }
        }
        return { error: "the value is not a number" };
    }
    if (STRINGS.has(type)) {
        if (typeof value == "object") return { error: "the value is not a string" };
        return { value: String(value) };
    }
    return { error: `a rule can't read a ${type}` };
}

/* A static value as the rule sees it, converted by its type as a
 * reading is. The origin map stores what was typed, often as text. */
function static_value (value: unknown, type: string): unknown {
    const c = input_value(value, type);
    return c && "value" in c ? c.value : value;
}

/* The key one unpublished metric reads by. */
function direct_key (conn: string, def: any, type: string) {
    return JSON.stringify([conn, def.Address, typeof def.Path == "string" ? def.Path : "", type]);
}

export class DerivedMetrics {
    engine: Engine
    #name: string
    #metrics: Metrics
    #clock: Clock
    #on_results: (metrics: sparkplugMetric[]) => void
    /* The engine inputs each metric's readings feed, by index. */
    #feeds: (string[] | undefined)[] = []
    /* The engine inputs read through each connection. */
    #onConn = new Map<string, string[]>()
    /* Each derived metric's index, by its name in the config. */
    #derived = new Map<string, number>()
    /* The indices of the derived metrics. */
    #isDerived = new Set<number>()
    /* Derived metrics whose rule can't run: null, with the reason. */
    #broken = new Map<string, string>()
    /* Writes to a derived metric already logged. */
    #refused = new Set<string>()
    #stopped = false

    /** The derived metrics of a device, or undefined for a device with
     * no rules, which then pays nothing. */
    static make (opts: DerivedOptions): DerivedMetrics | undefined {
        const arr = opts.metrics.array;
        for (let i = opts.start; i < opts.start + opts.count; i++)
            if (arr[i]?.derived != null) return new DerivedMetrics(opts);
        return undefined;
    }

    constructor (opts: DerivedOptions) {
        this.#name = opts.device;
        this.#metrics = opts.metrics;
        this.#clock = opts.clock;
        this.#on_results = opts.on_results;

        const arr = opts.metrics.array;
        const sources = new Map(opts.sources.map(s => [s.key, s]));
        const by_name = new Map<string, number>();
        const spec: DeviceSpec = {
            metrics: {},
            connections: Object.fromEntries(opts.sources.map(s => [s.key, {
                polled: !!s.polled, poll_interval: s.pollInt, name: s.name ?? s.key,
            }])),
            first_connection: sources.has(opts.first) ? opts.first : null,
        };

        /* The config's metrics, as the library describes a device. */
        for (let k = 0; k < opts.count; k++) {
            const i = opts.start + k;
            const m = arr[i];
            if (!m?.name) continue;
            by_name.set(m.name, i);
            if (m.derived != null) {
                this.#derived.set(m.name, i);
                this.#isDerived.add(i);
                spec.metrics[m.name] = { type: m.type, derived: m.derived };
                continue;
            }
            const conn = opts.conns[k];
            const read = m.properties?.address?.value != null
                && /GET/.test(String(m.properties?.method?.value ?? ""));
            if (read) {
                /* A read metric whose connection is not in the config
                 * has no source. */
                spec.metrics[m.name] = { type: m.type, connection: conn ?? "\0none" };
                const pref = preferred_key(m);
                if (pref) spec.metrics[m.name].preferred = pref;
            }
            else if (m.value !== undefined && m.value !== null)
                spec.metrics[m.name] = { type: m.type, value: static_value(m.value, m.type) };
            else
                spec.metrics[m.name] = { type: m.type, connection: conn ?? "\0none" };
        }

        /* A rule whose metric input the device can't give it does not
         * run (section 10). A direct read is decoded by one unpublished
         * metric on its connection, shared by the reads of the same
         * connection, address, path and type. */
        const invalid: [string, string][] = [];
        const direct = new Map<string, { index: number, ids: Set<string> }>();
        const interner = new PropInterner();
        const added: sparkplugMetric[] = [];
        const added_conns: string[] = [];
        const added_keys: string[] = [];
        for (const [metric] of this.#derived) {
            const parsed = parse_rule(spec.metrics[metric].derived);
            if (parsed.ok === false) continue;
            const inputs = parsed.rule.Inputs;
            if (!inputs || typeof inputs != "object") continue;
            for (const [iname, def] of Object.entries(inputs as Record<string, any>)) {
                if (!def || typeof def != "object") continue;
                if (typeof def.Metric == "string") {
                    const why = RESERVED.some(p => def.Metric.startsWith(p))
                        ? `${def.Metric} is one of the Edge Agent's own metrics and can't be an input`
                        : !(def.Metric in spec.metrics) ? `the device has no metric ${def.Metric}`
                        : spec.metrics[def.Metric].derived != null
                            ? `${def.Metric} is a derived metric, and a rule can't use one`
                        : undefined;
                    if (why && !this.#broken.has(metric))
                        this.#broken.set(metric, `the rule has a problem: Inputs.${iname}: ${why}`);
                    continue;
                }
                if (typeof def.Address != "string" || typeof def.Type != "string") continue;
                const id = input_id(def);
                const conn = typeof def.Connection == "string" && def.Connection != ""
                    ? def.Connection : opts.first;
                if (!sources.has(conn)) {
                    invalid.push([id, `its connection ${conn || "(none)"} is not in the Edge Agent config`]);
                    continue;
                }
                /* The type as written, byte order included: a little-endian
                 * and a big-endian read of one address are two readings. */
                const key = direct_key(conn, def, def.Type);
                let d = direct.get(key);
                if (!d) {
                    const tag = buildTagObject({
                        Name: id, type: def.Type, method: "GET", address: def.Address,
                        path: typeof def.Path == "string" ? def.Path : undefined,
                        recordToDB: false,
                    }, true, interner);
                    tag.unpublished = true;
                    d = { index: arr.length + added.length, ids: new Set() };
                    direct.set(key, d);
                    added.push(tag);
                    added_conns.push(conn);
                    added_keys.push(key);
                }
                d.ids.add(id);
            }
        }
        if (added.length) opts.metrics.add(added, added_conns);

        const { rules, sources: input_sources } = engine_options(spec);
        for (const name of this.#broken.keys()) delete rules[name];

        this.engine = new Engine({
            rules,
            sources: input_sources,
            clock: opts.clock,
            timers: opts.clock,
            name: this.#name,
            /* One line on the console for each null, with its reason
             * (section 10.1). */
            log: line => console.log(`Derived metrics: ${line}`),
            debug: line => log(`Derived metrics ${this.#name}: ${line}`),
            on_results: rs => {
                const ms = this.#apply(rs);
                if (ms.length) this.#on_results(ms);
            },
            gather: opts.gather,
            offset: interval_offset(this.#name),
            paused: true,
        });

        /* The engine inputs each metric feeds, and the connection each
         * is read through. */
        const feed = (index: number, id: string, conn: string | null | undefined) => {
            (this.#feeds[index] ??= []).push(id);
            if (conn) {
                const list = this.#onConn.get(conn) ?? [];
                if (!list.includes(id)) list.push(id);
                this.#onConn.set(conn, list);
            }
        };
        const used = new Set(this.engine.input_ids());
        for (const id of used) {
            const i = by_name.get(id);
            if (i === undefined || this.#isDerived.has(i)) continue;
            const conn = opts.conns[i - opts.start];
            feed(i, id, conn);
            /* A read metric whose connection is not in the config. */
            if (conn === null && spec.metrics[id]?.value === undefined)
                invalid.push([id, "its connection is not in the Edge Agent config"]);
        }
        added.forEach((_, k) => {
            const d = direct.get(added_keys[k])!;
            for (const id of d.ids)
                if (used.has(id)) feed(d.index, id, added_conns[k]);
        });

        /* Values and state from before a reload, before any birth. */
        const snap = snapshots.get(this.#name);
        if (snap) {
            this.engine.restore(snap);
            claimed.add(this.#name);
        }

        const now = opts.clock.now_ns();
        for (const [id, why] of invalid) this.engine.invalid(id, why, now);

        /* Each derived metric's own properties, with the two of section
         * 9. The shared property objects of read metrics must not
         * change. */
        for (const [name, i] of this.#derived) {
            const m = arr[i];
            const rev = this.engine.revision(name)
                ?? rule_revision(m.derived, {});
            m.properties = {
                ...(m.properties as sparkplugMetricProperties),
                derived: { type: sparkplugDataType.boolean, value: true },
                derivedRev: { type: sparkplugDataType.string, value: rev },
            };
        }
        for (const [name, why] of this.#broken)
            console.log(`Derived metrics: ${this.#name}: ${name} is null: ${why}`);
    }

    /** Whether a metric's readings go to the engine. */
    is_input (index: number): boolean {
        return this.#feeds[index] !== undefined;
    }

    /** Whether a metric is derived. */
    is_derived (index: number): boolean {
        return this.#isDerived.has(index);
    }

    /** Refuse a write to a derived metric, logged once per metric. */
    refuse_write (name: string) {
        if (this.#refused.has(name)) return;
        this.#refused.add(name);
        console.log(`${this.#name}: a write to ${name} is refused: it is a derived metric`);
    }

    /** One reading of a metric. A reading that produces no value is not
     * a sample. A reading that won't convert marks the inputs invalid. */
    sample (index: number, raw: unknown, ts: bigint, arrival: bigint,
        flags?: { simulated?: boolean, run_id?: string })
    {
        const ids = this.#feeds[index];
        if (!ids || this.#stopped) return;
        const c = input_value(raw, this.#metrics.array[index].type);
        if (c === undefined) return;
        if ("error" in c) return this.invalid(index, c.error, arrival);
        for (const id of ids) this.engine.sample(id, c.value, ts, arrival, flags);
    }

    /** A failed reading of a metric. */
    invalid (index: number, reason: string, arrival: bigint) {
        const ids = this.#feeds[index];
        if (!ids || this.#stopped) return;
        for (const id of ids) this.engine.invalid(id, reason, arrival);
    }

    /** Run what is due and return the results, written to the store,
     * for the device to publish. Never throws, so the read metrics of
     * the batch are always published. */
    end_batch (): sparkplugMetric[] {
        if (this.#stopped) return [];
        try {
            return this.#apply(this.engine.end_batch());
        }
        catch (e) {
            console.log(`Derived metrics: ${this.#name}: ${(e as Error).message}`);
            return [];
        }
    }

    /** A connection has gone down while the device stays alive: its
     * inputs are invalid, and the results are returned. */
    connection_down (key: string): sparkplugMetric[] {
        this.mark_down(key);
        return this.end_batch();
    }

    /** Mark the inputs on a connection that is down invalid, without
     * running anything, as at a birth. */
    mark_down (key: string) {
        if (this.#stopped) return;
        const now = this.#clock.now_ns();
        try {
            for (const id of this.#onConn.get(key) ?? [])
                this.engine.invalid(id, CONNECTION_DOWN, now);
        }
        catch (e) {
            console.log(`Derived metrics: ${this.#name}: ${(e as Error).message}`);
        }
    }

    /** The device has died. */
    pause () {
        if (this.#stopped) return;
        try { this.engine.pause(); }
        catch (e) { console.log(`Derived metrics: ${this.#name}: ${(e as Error).message}`); }
    }

    /** The device is about to be born: resume the engine, and put the
     * value of every derived metric for the birth in the store. A
     * rule that keeps no history is calculated again. One that keeps
     * history carries its last value, or null when an input is
     * missing, invalid or stale (section 8.3). */
    resume () {
        if (this.#stopped) return;
        try {
            this.#apply(this.engine.resume());
            const now = this.#clock.now();
            for (const [name, i] of this.#derived) {
                if (!this.engine.stateful(name)) continue;
                const v = this.#wire(i, this.engine.birth_value(name));
                this.#metrics.setValueByIndex(i, v, now);
            }
        }
        catch (e) {
            console.log(`Derived metrics: ${this.#name}: ${(e as Error).message}`);
        }
    }

    /** The device is stopping for a reload: keep the snapshot and stop
     * every timer, in one synchronous call. */
    stop () {
        if (this.#stopped) return;
        this.#stopped = true;
        try {
            snapshots.set(this.#name, this.engine.snapshot());
        }
        catch (e) {
            console.log(`Derived metrics: ${this.#name}: ${(e as Error).message}`);
        }
        this.engine.stop();
    }

    /* A result value in the form the encoder takes. */
    #wire (index: number, v: unknown) {
        if (v === null || v === undefined) return null;
        const type = this.#metrics.array[index].type;
        if (typeof v == "number" && WIDE.has(type))
            return Long.fromNumber(v, type == sparkplugDataType.uInt64);
        return v as any;
    }

    /* Write results to the store and return copies to publish. */
    #apply (results: Result[]): sparkplugMetric[] {
        const out: sparkplugMetric[] = [];
        for (const r of results) {
            const i = this.#derived.get(r.metric);
            if (i === undefined) continue;
            /* Whole milliseconds and nanoseconds: a fractional
             * millisecond timestamp can't be encoded. */
            const ms = Number(r.timestamp / 1_000_000n);
            const updated = {
                ...this.#metrics.setValueByIndex(i, this.#wire(i, r.value), ms, r.timestamp),
            };
            if (r.simulated)
                updated.properties = {
                    ...(updated.properties as sparkplugMetricProperties),
                    simulated: { type: sparkplugDataType.boolean, value: true },
                    ...(r.run_id ? { run_id: { type: sparkplugDataType.string, value: r.run_id } } : {}),
                };
            out.push(updated);
        }
        return out;
    }
}

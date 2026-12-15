/*
 * ACS Edge Agent
 * Preferred sources: a second source for a read metric, used whenever
 * it is publishing
 * Copyright 2026 University of Sheffield
 *
 * A read metric can name a preferred source: a second connection,
 * address and path for the same value. The metric takes its values
 * from the preferred source from the first preferred reading until the
 * connection's preferred timeout passes with no further reading, and
 * from its ordinary source the rest of the time. The ordinary readings
 * that arrive while the preferred source is in use are kept, and
 * published at their own times when the metric returns, so the stored
 * series has no gap and no held value.
 *
 * This file holds the choice of source, the kept readings, the time
 * order rule and the device's metrics for each preferred connection.
 * The device decodes each reading and hands it here; what is taken
 * goes back to the device's take(), which runs the rule engine and the
 * change test exactly as for any read metric.
 *
 * See docs/design/2026-12-10-preferred-source-design.md. Section
 * numbers below are from that document.
 */

import { v5 as uuidv5 } from "uuid";

import { Clock, TimerHandle } from "./clock.js";
import { log } from "./helpers/log.js";
import { Metrics, sparkplugDataType, sparkplugMetric } from "./helpers/typeHandler.js";
import * as UUIDs from "./uuids.js";

/** How far a payload's timestamp may be from the wall clock at its
 * arrival, in ms, for the reading to be in step (section 7.1). */
export const STEP_LIMIT_MS = 2000;
/** How often the return check runs while a preferred source is in use. */
export const CHECK_MS = 50;
/** The preferred timeout of a connection with none, and its limits. */
export const TIMEOUT = { default: 1000, min: 100, max: 60000 };
/** More than this many returns in RETURN_WINDOW_MS is a fault. */
export const RETURN_LIMIT = 10;
export const RETURN_WINDOW_MS = 60_000;
/** The disagreement check: readings in a row, and how far the
 * preferred range is widened, as a part of the metric's range. */
export const DISAGREE_RUN = 5;
export const DISAGREE_WIDEN = 0.05;

/** The driver statuses that are a fault on a preferred-only connection. */
const DRIVER_FAULTS = ["CONF", "AUTH", "ADDR"];

const NS_PER_MS = 1_000_000n;

/** The step limit, from PREFERRED_STEP_LIMIT_MS, or 2000 ms. */
export function step_limit (): number {
    const ms = Number.parseFloat(process.env.PREFERRED_STEP_LIMIT_MS ?? "");
    return ms >= 0 ? ms : STEP_LIMIT_MS;
}

/** A connection's preferred timeout in ms: its preferredTimeout when
 * that is a whole number in range, otherwise the default. */
export function preferred_timeout (value: unknown): number {
    return typeof value == "number" && Number.isInteger(value)
        && value >= TIMEOUT.min && value <= TIMEOUT.max ? value : TIMEOUT.default;
}

export type Fault = "None" | "Driver" | "Clock" | "Disagreement" | "Timeout";
type ConnState = "starting" | "up" | "down";

/** A metric's preferred source, as the config loader gives it. */
export interface PreferredSpec {
    key:        string,
    address:    string,
    path:       string,
}

/** One connection the device uses for preferred sources. */
export interface PreferredConnection {
    key:        string,
    uuid?:      string,
    driverId?:  string,
    timeout?:   unknown,
}

/** One good value from one source, as the device decoded it. */
export interface Reading {
    value:      any,
    /* Its time in ns: from the payload, or its arrival. */
    ts:         bigint,
    /* Whether the payload gave the time. */
    stamped:    boolean,
    /* When it arrived, in ns, on the agent's clock. */
    arrival:    bigint,
    /* The wall clock at its arrival, in ms. */
    wall:       number,
    sim?:       { simulated: boolean, run_id?: string },
}

/** What the device does for the preferred sources. */
export interface PreferredHost {
    /* Whether the device is alive. */
    alive (): boolean,
    /* The state of one of the device's connections. */
    state (key: string): ConnState,
    /* Run the rule engine and the change test on a reading, at time
     * ts, and push the metric to out if it is published. */
    take (index: number, r: Reading, ts: bigint, out: sparkplugMetric[]): void,
    /* Publish a metric as null, after its last published time. */
    null_metric (index: number, out: sparkplugMetric[]): void,
    /* Publish metrics changed outside a delivery. */
    publish (out: sparkplugMetric[]): void,
}

/* The preferred values taken between two ordinary readings. */
interface Window {
    min:    number,
    max:    number,
    states: Set<boolean>,
}

/* A metric with a preferred source. */
class PMetric {
    in_use = false
    /* When its last preferred reading arrived, on the agent's clock. */
    last_arrival = 0n
    kept: Reading[] = []
    /* Whether its newest ordinary reading was out of step. */
    ord_out_of_step = false
    win_prev: Window | null = null
    win_cur: Window | null = null
    agree_run = 0
    disagree_run = 0
    disagreeing = false

    constructor (
        readonly index: number,
        readonly conn: PConn,
        /* The ordinary connection. */
        readonly ord: string | null | undefined,
        readonly address: string,
        readonly path: string,
        /* The metric with the preferred address and path, which the
         * device decodes preferred payloads with. */
        readonly shadow: sparkplugMetric,
    ) {}
}

/* A connection the device uses for preferred sources. */
class PConn {
    using = new Set<PMetric>()
    metrics: PMetric[] = []
    /* The time of the newest preferred reading taken. */
    last_taken = 0n
    /* When each return of the last minute happened, in ms. */
    returns: number[] = []
    returns_timer: TimerHandle | null = null
    state: ConnState = "starting"
    /* Used for preferred sources only (section 8.3). */
    only = false
    driver_fault = false
    pref_out_of_step = false
    timeout_fault = false
    fault: Fault = "None"
    in_use_index = -1
    fault_index = -1
    active_index = -1

    constructor (
        readonly key: string,
        readonly name: string,
        readonly timeout: number,
    ) {}
}

export interface PreferredOptions {
    device:     string,
    /* The device's Instance_UUID, for the alert instance UUIDs. */
    instance:   string,
    metrics:    Metrics,
    /* The index in the store of the first of the config's metrics. */
    start:      number,
    /* Each config metric's preferred source, if it has one. */
    specs:      (PreferredSpec | undefined)[],
    /* Each config metric's ordinary connection. */
    conns:      (string | null | undefined)[],
    connections: PreferredConnection[],
    clock:      Clock,
    host:       PreferredHost,
    step_limit?: number,
}

export class PreferredSources {
    #name: string
    #metrics: Metrics
    #clock: Clock
    #host: PreferredHost
    #step_limit_ms: number
    #by_index = new Map<number, PMetric>()
    #conns = new Map<string, PConn>()
    /* Connection, then address, then the metrics on it. */
    #index = new Map<string, Map<string, PMetric[]>>()
    #timer: TimerHandle | null = null
    #looking: TimerHandle | null = null

    /** The preferred sources of a device, or undefined for a device
     * with none. */
    static make (opts: PreferredOptions): PreferredSources | undefined {
        return opts.specs.some(s => s) ? new PreferredSources(opts) : undefined;
    }

    constructor (opts: PreferredOptions) {
        this.#name = opts.device;
        this.#metrics = opts.metrics;
        this.#clock = opts.clock;
        this.#host = opts.host;
        this.#step_limit_ms = opts.step_limit ?? step_limit();

        const known = new Map(opts.connections.map(c => [c.key, c]));
        const arr = opts.metrics.array;
        opts.specs.forEach((spec, k) => {
            if (!spec) return;
            const c = known.get(spec.key);
            if (!c) return;
            const index = opts.start + k;
            const metric = arr[index];
            let pc = this.#conns.get(spec.key);
            if (!pc) {
                pc = new PConn(spec.key, c.driverId ?? spec.key, preferred_timeout(c.timeout));
                this.#conns.set(spec.key, pc);
            }
            const shadow: sparkplugMetric = {
                ...metric,
                properties: {
                    ...metric.properties!,
                    address: { value: spec.address, type: sparkplugDataType.string },
                    path: { value: spec.path, type: sparkplugDataType.string },
                },
            };
            const pm = new PMetric(index, pc, opts.conns[k], spec.address, spec.path, shadow);
            pc.metrics.push(pm);
            this.#by_index.set(index, pm);
            let by_addr = this.#index.get(spec.key);
            if (!by_addr) this.#index.set(spec.key, by_addr = new Map());
            const list = by_addr.get(spec.address);
            if (list) list.push(pm);
            else by_addr.set(spec.address, [pm]);
        });

        /* The "in use" metric, the fault and the alert of each
         * preferred connection (sections 8.2 and 8.5). */
        for (const pc of this.#conns.values()) {
            const c = known.get(pc.key)!;
            this.#add_metrics(pc, opts.instance, c.uuid ?? pc.key);
        }
    }

    #add_metrics (pc: PConn, device: string, uuid: string) {
        const now = this.#clock.now();
        const prefix = `Preferred_Source/${pc.name}`;
        const alert = `Alerts/Preferred_Source/${pc.name}`;
        /* Derived from the device, the connection and a fixed name, so
         * it can never be the connection alert's instance UUID. */
        const instance = uuidv5(
            [UUIDs.Special.V5Metric, device, uuid, "Preferred_Source"].join(":"),
            UUIDs.Special.FactoryPlus);
        const base = this.#metrics.length;
        this.#metrics.add([
            { name: `${prefix}/In_Use`, type: sparkplugDataType.boolean,
                value: false, timestamp: now },
            { name: `${prefix}/Fault`, type: sparkplugDataType.string,
                value: "None", timestamp: now },
            { name: `${alert}/Schema_UUID`, type: sparkplugDataType.uuid,
                value: UUIDs.Schema.Alert, timestamp: now },
            { name: `${alert}/Instance_UUID`, type: sparkplugDataType.uuid,
                value: instance, timestamp: now },
            { name: `${alert}/Type`, type: sparkplugDataType.uuid,
                value: UUIDs.Alert.PreferredSource, timestamp: now },
            { name: `${alert}/Active`, type: sparkplugDataType.boolean,
                value: false, timestamp: now },
        ]);
        pc.in_use_index = base;
        pc.fault_index = base + 1;
        pc.active_index = base + 5;
    }

    /** Whether the device uses a connection for preferred sources. */
    uses (key: string): boolean {
        return this.#conns.has(key);
    }

    /** The preferred addresses read through a connection. */
    addresses_on (key: string): string[] {
        return [...this.#index.get(key)?.keys() ?? []];
    }

    /** The metrics with a preferred source on a connection and address. */
    on (key: string, addr: string): PMetric[] | undefined {
        return this.#index.get(key)?.get(addr);
    }

    /** The metric with a preferred source at an index, if it has one. */
    of (index: number): PMetric | undefined {
        return this.#by_index.get(index);
    }

    /** Tell which connections are active, so that those used only for
     * preferred sources are known (section 8.3). */
    set_active (active: Set<string>) {
        for (const pc of this.#conns.values()) pc.only = !active.has(pc.key);
    }

    /** Whether a connection is used only for preferred sources. */
    is_only (key: string): boolean {
        return this.#conns.get(key)?.only ?? false;
    }

    /** The source each metric has in use, by metric name, for tests. */
    get in_use (): string[] {
        return [...this.#by_index.values()].filter(p => p.in_use)
            .map(p => this.#metrics.array[p.index].name!);
    }

    /* The time of a metric's last published value, in ns. */
    #last_ns (index: number): bigint {
        const m = this.#metrics.array[index];
        if (typeof m.timestampNs == "bigint") return m.timestampNs;
        return typeof m.timestamp == "number" ? BigInt(m.timestamp) * NS_PER_MS : 0n;
    }

    /* Whether a reading's own time is close enough to the wall clock at
     * its arrival (section 7.1). A reading stamped on arrival always
     * is. */
    #in_step (r: Reading): boolean {
        if (!r.stamped) return true;
        return Math.abs(Number(r.ts / NS_PER_MS) - r.wall) <= this.#step_limit_ms;
    }

    /** A preferred reading of a metric (section 7.2). */
    preferred (pm: PMetric, r: Reading, out: sparkplugMetric[]) {
        /* A capture is not published while the device is dead. */
        if (!this.#host.alive()) return;
        const pc = pm.conn;
        if (pc.state != "up") return;

        const step = this.#in_step(r);
        if (pc.pref_out_of_step == step) {
            pc.pref_out_of_step = !step;
            this.#update_fault(pc, out);
        }
        if (!step) return;
        /* While the ordinary source is out of step the metric behaves
         * as it does without this design. */
        if (pm.ord_out_of_step) return;

        pm.last_arrival = r.arrival;
        pm.kept = [];
        pm.win_cur = widen(pm.win_cur, r.value);
        if (!pm.in_use) {
            pm.in_use = true;
            const first = pc.using.size == 0;
            pc.using.add(pm);
            if (first) this.#set(pc.in_use_index, true, r.ts, out);
            this.#start_check();
        }
        if (r.ts > pc.last_taken) pc.last_taken = r.ts;

        /* Time order (section 7.4): a preferred reading that is not
         * later than the last published value is skipped. It still
         * counted for the timeout above. */
        if (r.ts <= this.#last_ns(pm.index)) return;
        this.#host.take(pm.index, r, r.ts, out);
    }

    /** An ordinary reading of a metric with a preferred source, a value
     * the write path stores included. */
    ordinary (pm: PMetric, r: Reading, out: sparkplugMetric[]) {
        const step = this.#in_step(r);
        if (pm.ord_out_of_step == step) {
            pm.ord_out_of_step = !step;
            this.#update_fault(pm.conn, out);
        }
        if (pm.in_use) {
            if (step) {
                this.#disagreement(pm, r.value, out);
                pm.kept.push(r);
                return;
            }
            /* An ordinary source out of step stops the preferred
             * source being used for the metric. */
            this.return_metrics([pm], out);
        }
        /* Time order: an ordinary reading is never dropped, but moved
         * to just after the last published value. */
        const last = this.#last_ns(pm.index);
        this.#host.take(pm.index, r, r.ts > last ? r.ts : last + 1n, out);
    }

    /** Return metrics to their ordinary source, publishing the kept
     * readings at their own times (section 7.3). */
    return_metrics (pms: PMetric[], out: sparkplugMetric[]) {
        const now = this.#clock.now();
        for (const pm of [...pms].sort((a, b) => a.index - b.index)) {
            if (!pm.in_use) continue;
            pm.in_use = false;
            const kept = pm.kept;
            pm.kept = [];
            pm.win_prev = pm.win_cur = null;
            for (const r of kept) {
                const last = this.#last_ns(pm.index);
                this.#host.take(pm.index, r, r.ts > last ? r.ts : last + 1n, out);
            }
            const pc = pm.conn;
            pc.using.delete(pm);
            if (pc.using.size == 0) {
                this.#set(pc.in_use_index, false, pc.last_taken + 1n, out);
                this.#count_return(pc, now, out);
            }
            /* The ordinary connection went down while the preferred
             * source was in use: one null after the kept readings. */
            if (pm.ord && this.#host.alive() && this.#host.state(pm.ord) == "down")
                this.#host.null_metric(pm.index, out);
        }
        if (![...this.#conns.values()].some(c => c.using.size)) this.#stop_check();
    }

    /** A connection the device uses changed state. A preferred source
     * that leaves UP returns its metrics at once (section 7.2). */
    connection_state (key: string, state: ConnState, out: sparkplugMetric[]) {
        const pc = this.#conns.get(key);
        if (!pc) return;
        pc.state = state;
        if (state != "up" && pc.using.size)
            this.return_metrics([...pc.using], out);
    }

    /** A driver reported a status. A preferred-only connection that
     * reports a configuration fault has the Driver fault. */
    driver_status (key: string, status: string, out: sparkplugMetric[]) {
        const pc = this.#conns.get(key);
        if (!pc) return;
        const fault = pc.only && DRIVER_FAULTS.includes(status);
        if (fault == pc.driver_fault) return;
        pc.driver_fault = fault;
        this.#update_fault(pc, out);
    }

    /** The device died: every metric is back on its ordinary source,
     * with nothing published. */
    reset () {
        this.#stop_check();
        for (const pm of this.#by_index.values()) {
            pm.in_use = false;
            pm.kept = [];
            pm.win_prev = pm.win_cur = null;
        }
        for (const pc of this.#conns.values()) {
            pc.using.clear();
            if (this.#metrics.array[pc.in_use_index].value !== false)
                this.#metrics.setValueByIndex(pc.in_use_index, false);
        }
    }

    /** Stop every timer. */
    stop () {
        this.#stop_check();
        for (const pc of this.#conns.values()) {
            if (pc.returns_timer !== null) this.#clock.clear_timeout(pc.returns_timer);
            pc.returns_timer = null;
        }
    }

    #set (index: number, value: any, ts: bigint, out: sparkplugMetric[]) {
        out.push({ ...this.#metrics.setValueByIndex(index, value, Number(ts / NS_PER_MS), ts) });
    }

    #start_check () {
        if (this.#timer !== null) return;
        this.#timer = this.#clock.set_interval(() => this.#check(), CHECK_MS);
    }

    #stop_check () {
        if (this.#timer !== null) this.#clock.clear_interval(this.#timer);
        if (this.#looking !== null) this.#clock.clear_immediate(this.#looking);
        this.#timer = this.#looking = null;
    }

    /* The metrics whose preferred timeout has passed. */
    #due (): PMetric[] {
        const now = this.#clock.now_ns();
        return [...this.#by_index.values()].filter(pm => pm.in_use
            && now - pm.last_arrival > BigInt(pm.conn.timeout) * NS_PER_MS);
    }

    /* The return check (section 7.2, step 4). It waits one turn of the
     * event loop and looks again before it acts, so that readings
     * waiting behind a stalled event loop are handled first. */
    #check () {
        if (this.#looking !== null || !this.#due().length) return;
        this.#looking = this.#clock.set_immediate(() => {
            this.#looking = null;
            const due = this.#due();
            if (!due.length) return;
            const out: sparkplugMetric[] = [];
            this.return_metrics(due, out);
            this.#host.publish(out);
        });
    }

    /* Count a return of a connection. More than RETURN_LIMIT in a
     * minute is the Timeout fault, which clears once the count falls. */
    #count_return (pc: PConn, now: number, out: sparkplugMetric[]) {
        pc.returns.push(now);
        this.#review_returns(pc, now, out);
    }

    #review_returns (pc: PConn, now: number, out: sparkplugMetric[]) {
        pc.returns = pc.returns.filter(t => now - t < RETURN_WINDOW_MS);
        const fault = pc.returns.length > RETURN_LIMIT;
        if (fault != pc.timeout_fault) {
            pc.timeout_fault = fault;
            if (fault)
                log(`${this.#name}: preferred source ${pc.name} returned `
                    + `${pc.returns.length} times in a minute`);
            this.#update_fault(pc, out);
        }
        if (pc.returns_timer !== null) this.#clock.clear_timeout(pc.returns_timer);
        pc.returns_timer = null;
        if (!pc.timeout_fault) return;
        /* Look again when the oldest return leaves the minute. */
        const wait = pc.returns[0] + RETURN_WINDOW_MS - now;
        pc.returns_timer = this.#clock.set_timeout(() => {
            pc.returns_timer = null;
            const later: sparkplugMetric[] = [];
            this.#review_returns(pc, this.#clock.now(), later);
            this.#host.publish(later);
        }, wait);
    }

    /* The disagreement check (section 8.5). Each ordinary reading of a
     * numeric metric with a range, or of a Boolean, is compared with
     * the preferred values taken since the ordinary reading before the
     * previous one. It never changes the choice of source. */
    #disagreement (pm: PMetric, raw: any, out: sparkplugMetric[]) {
        const m = this.#metrics.array[pm.index];
        const range = merge(pm.win_prev, pm.win_cur);
        pm.win_prev = pm.win_cur;
        pm.win_cur = null;
        if (!range) return;

        let agree: boolean;
        if (m.type == sparkplugDataType.boolean) {
            if (typeof raw != "boolean") return;
            agree = range.states.has(raw);
        }
        else {
            const lo = m.properties?.engLow?.value;
            const hi = m.properties?.engHigh?.value;
            const value = typeof raw == "bigint" ? Number(raw) : raw;
            if (typeof lo != "number" || typeof hi != "number" || !(hi > lo)
                || typeof value != "number" || !Number.isFinite(range.min))
                return;
            const w = (hi - lo) * DISAGREE_WIDEN;
            agree = value >= range.min - w && value <= range.max + w;
        }

        if (agree) {
            pm.agree_run++;
            pm.disagree_run = 0;
        }
        else {
            pm.disagree_run++;
            pm.agree_run = 0;
        }
        const was = pm.disagreeing;
        if (pm.disagree_run >= DISAGREE_RUN) pm.disagreeing = true;
        if (pm.agree_run >= DISAGREE_RUN) pm.disagreeing = false;
        if (was != pm.disagreeing) this.#update_fault(pm.conn, out);
    }

    /* Work out a connection's fault, and publish it and its alert if it
     * changed. */
    #update_fault (pc: PConn, out: sparkplugMetric[]) {
        const fault: Fault = pc.driver_fault ? "Driver"
            : pc.pref_out_of_step || pc.metrics.some(p => p.ord_out_of_step) ? "Clock"
            : pc.metrics.some(p => p.disagreeing) ? "Disagreement"
            : pc.timeout_fault ? "Timeout"
            : "None";
        if (fault == pc.fault) return;
        pc.fault = fault;
        out.push({ ...this.#metrics.setValueByIndex(pc.fault_index, fault) });
        const active = fault != "None";
        if (this.#metrics.array[pc.active_index].value !== active)
            out.push({ ...this.#metrics.setValueByIndex(pc.active_index, active) });
    }
}

/* A window with one more preferred value. */
function widen (w: Window | null, raw: any): Window {
    const out = w ?? { min: Infinity, max: -Infinity, states: new Set<boolean>() };
    if (typeof raw == "boolean") out.states.add(raw);
    else {
        const v = typeof raw == "bigint" ? Number(raw) : raw;
        if (typeof v == "number" && Number.isFinite(v)) {
            if (v < out.min) out.min = v;
            if (v > out.max) out.max = v;
        }
    }
    return out;
}

/* Two windows as one, or null if neither has a value. */
function merge (a: Window | null, b: Window | null): Window | null {
    if (!a && !b) return null;
    if (!a) return b;
    if (!b) return a;
    return {
        min: Math.min(a.min, b.min),
        max: Math.max(a.max, b.max),
        states: new Set([...a.states, ...b.states]),
    };
}

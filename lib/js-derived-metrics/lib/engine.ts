/*
 * ACS Derived Metrics
 * The engine that calculates the derived metrics of one device
 * Copyright 2026 University of Sheffield
 */

import { num, V } from "./formula.js";
import {
    compile_rule, CompiledRule, InputContext, parse_rule, rule_revision,
    STATELESS_KINDS, Trigger,
} from "./rule.js";
import { canonical_json, sha256_hex } from "./sha256.js";
import { Scheduler, Task } from "./scheduler.js";
import { check_sample, fit_result, Refusal, value_class, ValueClass } from "./sparkplug.js";
import {
    Clock, CONNECTION_DOWN, Flags, ms_to_ns, NS_PER_MS, ns_to_ms, Result,
    ResultValue, Source, Timers, Value,
} from "./types.js";

/* One derived metric as the engine is given it: its rule, as the
 * stored string or as an object, its declared type, and what is known
 * of its metric inputs. */
export interface EngineRule {
    rule: unknown,
    type: string,
    inputs?: Record<string, InputContext>,
}

export interface EngineOptions {
    /* The derived metrics, by metric name. */
    rules: Record<string, EngineRule>,
    /* The source of each input, by the input's engine name: the metric
     * name of a metric input, or input_id() of a direct read. */
    sources?: Record<string, Source>,
    clock: Clock,
    timers: Timers,
    /* One line for each null with its reason, and other problems. */
    log?: (line: string) => void,
    /* Each event and each calculation, as replay lines. */
    debug?: (line: string) => void,
    /* Results that timers produce. */
    on_results?: (results: Result[]) => void,
    /* The device's name, for log lines. */
    name?: string,
    /* The Edge Agent's gather time in milliseconds, added to Wait. */
    gather?: number,
    /* The offset of this device's Interval calculations, in
     * milliseconds (interval_offset()). */
    offset?: number,
    /* Start paused, as a device that is not yet born. */
    paused?: boolean,
}

/* A snapshot of an engine, to carry across a config reload. */
export interface Snapshot {
    version: 1,
    rules: Record<string, RuleSnapshot>,
}

export interface SavedSample {
    value: Value,
    ts: bigint,
    arrival: bigint,
    flags?: Flags,
}

export interface RuleSnapshot {
    rev: string,
    inputs: Record<string, SavedSample>,
    last: ResultValue | null,
    state?: Record<string, unknown>,
}

/* The fixed offset, from 0 to 250 ms, of a device's Interval
 * calculations, so that the devices of a node don't all calculate in
 * the same millisecond. */
export function interval_offset (device: string): number {
    return parseInt(sha256_hex(device).slice(0, 8), 16) % 251;
}

const MISSING = 0, OK = 1, INVALID = 2;
const SAMPLE = 0, INVALIDATE = 1;

interface Ev {
    kind: number,
    input: EInput,
    value: Value,
    ts: bigint,
    arrival: bigint,
    flags?: Flags,
    reason: string,
    seq: number,
}

/* An input of the device, shared by every rule that reads it. It
 * holds the last good sample and the input's state. */
class EInput {
    id: string;
    cls: ValueClass = "any";
    source: Source | null = null;
    polled = false;
    conn = "";
    has = false;
    value: Value = 0;
    ts = 0n;
    arrival = 0n;
    flags?: Flags;
    status = MISSING;
    reason = "";
    newest = -1n;
    old_logged = false;
    stale_from = 0n;
    units: Unit[] = [];

    constructor (id: string) { this.id = id; }
}

interface Out {
    value: ResultValue | null,
    reason: string,
}

/* One derived metric. */
class Member {
    metric: string;
    rule: CompiledRule | null;
    broken: string | null;
    rev: string;
    group: string | null;
    unit: Unit | null = null;
    /* For each rule input, its place in the unit's view, or -1 for a
     * static input, whose value is in consts. */
    slots: number[] = [];
    consts: V[] = [];
    vals: V[] = [];
    names: string[] = [];
    /* The last value published. A derived metric starts as a null in
     * the birth. */
    last: ResultValue | null = null;
    /* The timestamp of the last result published as data, and whether
     * one that did not move forward has been logged. */
    last_ts = -1n;
    went_back = false;
    logged = new Set<string>();
    out: Out = { value: null, reason: "" };
    /* The state of a stateful kind. */
    count = 0;
    prev: boolean | null = null;
    mark: bigint | null = null;
    window: WindowState | null = null;

    constructor (metric: string, rule: CompiledRule | null, broken: string | null, rev: string, group: string | null) {
        this.metric = metric;
        this.rule = rule;
        this.broken = broken;
        this.rev = rev;
        this.group = group;
    }

    get stateless () {
        return !this.rule || STATELESS_KINDS.includes(this.rule.kind);
    }
}

/* The running state of one window (section 6.2). Values are held
 * between samples, and times are on the Edge Agent's clock. */
class WindowState {
    fn: string;
    period: bigint;
    start = 0n;
    end = 0n;
    void = true;
    why = "";
    has = false;
    held: V = null;
    since = 0n;
    first: V = null;
    integral = 0;
    time_true = 0;
    min = Infinity;
    max = -Infinity;
    samples = 0;
    sum = 0;
    edges = 0;

    constructor (fn: string, period: number) {
        this.fn = fn;
        this.period = ms_to_ns(period);
    }

    /* Start the window that holds now, as a void one. */
    begin (now: bigint, why: string) {
        this.start = now - (((now % this.period) + this.period) % this.period);
        this.end = this.start + this.period;
        this.reset();
        this.void = true;
        this.why = why;
    }

    reset () {
        this.void = !this.has;
        this.why = this.has ? "" : "the input had no value at the start of the window";
        this.first = this.held;
        this.since = this.start;
        this.integral = 0;
        this.time_true = 0;
        this.samples = 0;
        this.sum = 0;
        this.edges = 0;
        const n = this.has ? num(this.held) : null;
        this.min = n ?? Infinity;
        this.max = n ?? -Infinity;
    }

    spoil (why: string) {
        if (!this.void) {
            this.void = true;
            this.why = why;
        }
    }

    advance (t: bigint) {
        if (t <= this.since) return;
        if (this.has) {
            const dt = Number(t - this.since);
            if (this.held === true) this.time_true += dt;
            const n = num(this.held);
            if (n != null) this.integral += n * dt;
        }
        this.since = t;
    }

    /* A new value of the windowed input, or null with the reason. */
    feed (at: bigint, v: V, why: string) {
        const t = at < this.start ? this.start : at;
        this.advance(t);
        if (v === null) {
            this.spoil(why);
            this.has = false;
            this.held = null;
            return;
        }
        const n = num(v);
        if (this.fn == "Time_True" || this.fn == "Edges") {
            if (typeof v != "boolean") {
                this.spoil("the value is not a Boolean");
                this.has = false;
                return;
            }
            if (this.has && this.held === false && v === true) this.edges++;
        }
        else if (this.fn != "Samples" && n == null) {
            this.spoil("the value is not a number");
            this.has = false;
            return;
        }
        this.samples++;
        if (n != null) {
            this.sum += n;
            if (n < this.min) this.min = n;
            if (n > this.max) this.max = n;
        }
        this.held = v;
        this.has = true;
    }

    /* The result of the window that is ending. */
    finish (): Out {
        this.advance(this.end);
        if (this.void) return { value: null, reason: `the window has no value: ${this.why}` };
        const p = Number(this.period);
        let v: number | null;
        switch (this.fn) {
            case "Mean":        v = this.integral / p; break;
            case "Min":         v = this.min; break;
            case "Max":         v = this.max; break;
            case "Samples":     v = this.samples; break;
            case "Sum":         v = this.sum; break;
            case "Rate": {
                const a = num(this.first), b = num(this.held);
                v = a == null || b == null ? null : (b - a) / (p / 1e9);
                break;
            }
            case "Time_True":   v = this.time_true / 1e9; break;
            case "Edges":       v = this.edges; break;
            default:            v = null;
        }
        if (v == null || !Number.isFinite(v))
            return { value: null, reason: "the window has no value" };
        return { value: v, reason: "" };
    }

    next () {
        this.start = this.end;
        this.end = this.start + this.period;
        this.reset();
    }
}

type UnitTrigger =
    | { on: "Change", from: boolean[] | null, wait: bigint | null }
    | { on: "All", within: bigint | null }
    | { on: "Interval", every: bigint };

/* A unit is one rule or one group: what a trigger applies to. It keeps
 * its own view of its inputs, because a unit that waits holds samples
 * back that other units have already applied. */
class Unit {
    engine: Engine;
    members: Member[];
    group: string | null;
    inputs: EInput[] = [];
    index = new Map<EInput, number>();
    trigger: UnitTrigger;
    stale_after: bigint | null;

    val: V[] = [];
    ts: bigint[] = [];
    at: bigint[] = [];
    st: number[] = [];
    why: string[] = [];
    flags: (Flags | undefined)[] = [];
    stale: boolean[] = [];
    names: string[] = [];

    fresh: boolean[] = [];
    fresh_ts: bigint[] = [];
    fresh_at: bigint[] = [];
    applied: boolean[] = [];
    dirty = false;
    cause_ts = -1n;
    cause_at = -1n;
    held: Ev[] | null = null;

    wait_task: Task | null = null;
    stale_task: Task | null = null;
    tick_task: Task | null = null;
    window_task: Task | null = null;

    constructor (engine: Engine, members: Member[], group: string | null, trigger: Trigger | null, stale_after: number | null) {
        this.engine = engine;
        this.members = members;
        this.group = group;
        this.stale_after = stale_after == null ? null : ms_to_ns(stale_after);

        for (const m of members) {
            m.unit = this;
            if (!m.rule) continue;
            for (const ri of m.rule.inputs) {
                m.names.push(ri.name);
                if (ri.static) {
                    m.slots.push(-1);
                    m.consts.push(ri.value ?? null);
                    continue;
                }
                const inp = engine.input(ri.id, ri.cls, ri.source);
                let i = this.index.get(inp);
                if (i == undefined) {
                    i = this.inputs.length;
                    this.inputs.push(inp);
                    this.index.set(inp, i);
                    this.names.push(ri.name);
                    inp.units.push(this);
                }
                m.slots.push(i);
                m.consts.push(null);
            }
            m.vals = new Array(m.slots.length).fill(null);
        }
        const n = this.inputs.length;
        this.val = new Array(n).fill(null);
        this.ts = new Array(n).fill(0n);
        this.at = new Array(n).fill(0n);
        this.st = new Array(n).fill(MISSING);
        this.why = new Array(n).fill("");
        this.flags = new Array(n).fill(undefined);
        this.stale = new Array(n).fill(false);
        this.fresh = new Array(n).fill(false);
        this.fresh_ts = new Array(n).fill(0n);
        this.fresh_at = new Array(n).fill(0n);
        this.applied = new Array(n).fill(false);

        const t = trigger ?? { On: "Change" };
        switch (t.On) {
            case "Change": {
                let from: boolean[] | null = null;
                if (t.From) {
                    from = new Array(n).fill(false);
                    for (const m of members) {
                        if (!m.rule) continue;
                        m.rule.inputs.forEach((ri, k) => {
                            if (t.From!.includes(ri.name) && m.slots[k] >= 0)
                                from![m.slots[k]] = true;
                        });
                    }
                }
                this.trigger = {
                    on: "Change", from,
                    wait: t.Wait == undefined ? null : ms_to_ns(t.Wait),
                };
                break;
            }
            case "All":
                this.trigger = { on: "All", within: t.Within == undefined ? null : ms_to_ns(t.Within) };
                break;
            case "Interval":
                this.trigger = { on: "Interval", every: ms_to_ns(t.Every) };
                break;
        }
    }

    /* Copy every input's engine state into the view. */
    load () {
        this.inputs.forEach((inp, i) => {
            this.st[i] = inp.has ? inp.status : inp.status == INVALID ? INVALID : MISSING;
            if (inp.has) {
                this.val[i] = inp.value;
                this.ts[i] = inp.ts;
                this.at[i] = inp.arrival;
                this.flags[i] = inp.flags;
            }
            this.why[i] = inp.reason;
        });
    }

    apply (ev: Ev) {
        const i = this.index.get(ev.input)!;
        if (ev.kind == SAMPLE) {
            this.val[i] = ev.value;
            this.ts[i] = ev.ts;
            this.at[i] = ev.arrival;
            this.st[i] = OK;
            this.flags[i] = ev.flags;
            this.stale[i] = false;
        }
        else {
            this.st[i] = INVALID;
            this.why[i] = ev.reason;
        }
    }

    cause (t: bigint, at: bigint) {
        if (t > this.cause_ts) this.cause_ts = t;
        if (at > this.cause_at) this.cause_at = at;
    }

    /* Is every input fresh, or not worth waiting for. strict asks
     * whether every input is fresh. */
    complete (strict = false) {
        for (let i = 0; i < this.inputs.length; i++) {
            if (this.fresh[i]) continue;
            if (strict || (!this.stale[i] && this.st[i] != INVALID)) return false;
        }
        return true;
    }

    event (ev: Ev, out: Result[]) {
        const i = this.index.get(ev.input)!;
        if (ev.kind == SAMPLE) this.stale[i] = false;
        const t = this.trigger;

        if (t.on == "Interval") {
            this.apply(ev);
            return;
        }

        if (t.on == "All") {
            if (ev.kind == SAMPLE) {
                if (this.fresh[i]) {
                    /* A repeat starts the set again for the inputs on
                     * this input's connection. */
                    const conn = ev.input.conn;
                    for (let j = 0; j < this.inputs.length; j++)
                        if (this.inputs[j].conn == conn) this.fresh[j] = false;
                }
                this.apply(ev);
                this.fresh[i] = true;
                this.fresh_ts[i] = ev.ts;
                this.fresh_at[i] = ev.arrival;
            }
            else {
                this.apply(ev);
                this.fresh[i] = true;
                this.fresh_ts[i] = ev.arrival;
                this.fresh_at[i] = ev.arrival;
            }
            /* Inside a batch the unit runs only on a full set. An input
             * that is stale or invalid is not waited for, but that is
             * decided at the end of the batch, which may still bring
             * its sample. */
            this.check_all(out, -1n, true);
            return;
        }

        /* Change */
        if (ev.kind == INVALIDATE) {
            /* An invalid reading runs the unit at once. */
            if (this.held) this.flush(out);
            if (this.fresh[i] && this.dirty) this.run_change(out);
            this.apply(ev);
            this.fresh[i] = true;
            this.dirty = true;
            this.cause(ev.arrival, ev.arrival);
            return;
        }
        const named = !t.from || t.from[i];
        if (t.wait != null) {
            if (this.held) {
                this.held.push(ev);
                this.fresh[i] = true;
                return;
            }
            if (!named) {
                this.apply(ev);
                return;
            }
            this.held = [ev];
            this.fresh.fill(false);
            this.fresh[i] = true;
            const e = this.engine;
            this.wait_task = e.sched.add(
                e.clock.now_ns() + t.wait + e.gather,
                () => this.flush(e.timer_out));
            return;
        }
        if (!named) {
            this.apply(ev);
            return;
        }
        if (this.fresh[i] && this.dirty) this.run_change(out);
        this.apply(ev);
        this.fresh[i] = true;
        this.dirty = true;
        this.cause(ev.ts, ev.arrival);
    }

    end_batch (out: Result[]) {
        const t = this.trigger;
        if (t.on == "All") {
            if (this.fresh.includes(true)) this.check_all(out);
            return;
        }
        if (t.on != "Change") return;
        if (this.held) {
            if (this.complete()) this.flush(out);
            return;
        }
        if (this.dirty) this.run_change(out);
    }

    /* The end of a wait: apply the held samples in time order, running
     * the unit before any input would take a second sample. */
    flush (out: Result[]) {
        const held = this.held;
        if (!held) return;
        this.held = null;
        this.engine.sched.cancel(this.wait_task);
        this.wait_task = null;
        held.sort(by_time);
        this.applied.fill(false);
        for (const ev of held) {
            const i = this.index.get(ev.input)!;
            if (this.applied[i] && this.dirty) {
                this.run_change(out);
                this.applied.fill(false);
            }
            this.apply(ev);
            this.applied[i] = true;
            this.dirty = true;
            this.cause(ev.ts, ev.arrival);
        }
        if (this.dirty) this.run_change(out);
    }

    run_change (out: Result[]) {
        this.run(this.cause_ts, this.cause_at, out, false);
    }

    /* now is the time an input was found stale, when that completed
     * the set: the result then carries the time of detection. */
    check_all (out: Result[], now = -1n, strict = false) {
        if (!this.complete(strict)) return;
        const t = this.trigger;
        if (t.on == "All" && t.within != null) {
            let lo = -1n, hi = -1n;
            for (let j = 0; j < this.inputs.length; j++) {
                if (!this.fresh[j] || this.st[j] != OK || this.stale[j]) continue;
                const ts = this.fresh_ts[j];
                if (lo < 0n || ts < lo) lo = ts;
                if (ts > hi) hi = ts;
            }
            if (hi >= 0n && hi - lo > t.within) {
                /* The oldest samples stop counting, and the unit
                 * waits for newer ones. */
                for (let j = 0; j < this.inputs.length; j++)
                    if (this.fresh[j] && this.st[j] == OK && this.fresh_ts[j] < hi - t.within)
                        this.fresh[j] = false;
                return;
            }
        }
        let ts = -1n, at = -1n;
        for (let j = 0; j < this.inputs.length; j++) {
            if (!this.fresh[j]) continue;
            if (this.fresh_ts[j] > ts) ts = this.fresh_ts[j];
            if (this.fresh_at[j] > at) at = this.fresh_at[j];
        }
        if (now > ts) ts = now;
        if (now > at) at = now;
        if (ts < 0n) ts = at = this.engine.clock.now_ns();
        this.run(ts, at, out, false);
    }

    /* An input of the unit has gone stale. */
    on_stale (now: bigint, out: Result[]) {
        const t = this.trigger;
        if (t.on == "Interval") return;
        if (t.on == "All") {
            this.check_all(out, now);
            return;
        }
        if (this.held) this.flush(out);
        this.dirty = true;
        this.cause(now, now);
        this.run_change(out);
    }

    /* Check which inputs have gone stale, and set the next check. */
    check_stale (out: Result[]) {
        const e = this.engine;
        if (this.stale_after == null || e.paused) return;
        this.engine.sched.cancel(this.stale_task);
        this.stale_task = null;
        const now = e.clock.now_ns();
        let next = -1n;
        let changed = false;
        for (let i = 0; i < this.inputs.length; i++) {
            const inp = this.inputs[i];
            if (!inp.polled || this.stale[i] || this.st[i] == INVALID) continue;
            const due = inp.stale_from + this.stale_after;
            if (due <= now) {
                this.stale[i] = true;
                changed = true;
            }
            else if (next < 0n || due < next) next = due;
        }
        if (next >= 0n)
            this.stale_task = e.sched.add(next, () => this.check_stale(e.timer_out));
        if (changed) this.on_stale(now, out);
    }

    /* Make sure a stale check is set after a sample arrives. */
    watch_stale () {
        if (this.stale_after == null || this.stale_task || this.engine.paused) return;
        this.check_stale(this.engine.timer_out);
    }

    /* Calculate every member and publish what is due. ts is the result
     * timestamp, and at the Edge Agent's time of the run, which a
     * window uses. birth marks the run made when the engine resumes,
     * whose results all go into the birth. */
    run (ts: bigint, at: bigint, out: Result[], birth: boolean) {
        this.dirty = false;
        this.fresh.fill(false);
        this.cause_ts = -1n;
        this.cause_at = -1n;
        const e = this.engine;
        const always = this.trigger.on == "Interval";

        if (!this.group) {
            const m = this.members[0];
            if (m.stateless) {
                this.compute(m);
                if (birth) e.birth_result(m, ts, out);
                else e.publish(m, m.out, ts, always, out, this);
            }
            else
                this.run_stateful(m, ts, at, out);
            return;
        }

        let changed = false, any = false;
        for (const m of this.members) {
            this.compute(m);
            if (m.out.value !== m.last) changed = true;
            if (m.out.value !== null) any = true;
        }
        if (!birth && !changed && !(always && any)) return;
        for (const m of this.members) {
            if (birth) e.birth_result(m, ts, out);
            else e.publish(m, m.out, ts, true, out, this);
        }
    }

    /* Fill m.out with the member's value, or a null and its reason. */
    compute (m: Member) {
        const o = m.out;
        o.value = null;
        if (m.broken || !m.rule) {
            o.reason = m.broken ?? "the rule has a problem";
            return;
        }
        if (!this.gather_inputs(m)) return;
        try {
            const v = m.rule.evaluate(m.vals);
            if (v === null) {
                o.reason = "the calculation gave no value";
            }
            else {
                const fit = fit_result(v, m.rule.type);
                if (fit instanceof Refusal)
                    o.reason = `the result ${String(v)} can't be published as ${m.rule.type}: ${fit.reason}`;
                else {
                    o.value = fit;
                    o.reason = "";
                }
            }
        }
        catch (err) {
            o.reason = `the calculation failed: ${(err as Error).message}`;
        }
        if (this.engine.debug) this.engine.trace_calc(m, this);
    }

    /* Copy the member's input values into m.vals, or set the reason
     * for a null and return false. */
    gather_inputs (m: Member): boolean {
        const slots = m.slots;
        for (let k = 0; k < slots.length; k++) {
            const i = slots[k];
            if (i < 0) {
                m.vals[k] = m.consts[k];
                continue;
            }
            const st = this.st[i];
            if (st != OK) {
                m.out.reason = st == MISSING
                    ? `input ${m.names[k]} has had no value`
                    : this.why[i] == CONNECTION_DOWN
                        ? `input ${m.names[k]} is on connection ${this.inputs[i].source?.name ?? this.inputs[i].conn}, which is down`
                        : `input ${m.names[k]} is invalid: ${this.why[i]}`;
                return false;
            }
            if (this.stale[i]) {
                m.out.reason = `input ${m.names[k]} is stale: no value for more than ${ns_to_ms(this.stale_after!)} ms`;
                return false;
            }
            m.vals[k] = this.val[i];
        }
        return true;
    }

    run_stateful (m: Member, ts: bigint, at: bigint, out: Result[]) {
        const e = this.engine;
        const rule = m.rule!;
        let c: V = null;
        let why = "";
        if (this.gather_inputs(m)) {
            try {
                c = rule.evaluate(m.vals);
                if (c === null) why = "the condition gave no value";
            }
            catch (err) {
                why = `the calculation failed: ${(err as Error).message}`;
            }
        }
        else why = m.out.reason;
        if (e.debug) {
            m.out.value = typeof c == "bigint" ? num(c) : c;
            m.out.reason = why;
            e.trace_calc(m, this);
        }

        if (rule.kind == "Window") {
            const w = m.window!;
            this.roll(at, out);
            w.feed(at, c, why);
            return;
        }

        if (c !== null && typeof c != "boolean") {
            c = null;
            why = "the condition is not a Boolean";
        }
        if (c === null) {
            m.prev = null;
            if (rule.kind != "Count") m.mark = null;
            e.publish(m, { value: null, reason: why }, ts, false, out, this);
            return;
        }

        const rising = m.prev === false && c === true;
        const falling = m.prev === true && c === false;
        m.prev = c as boolean;
        switch (rule.kind) {
            case "Count":
                if (rising) m.count++;
                e.publish(m, { value: m.count, reason: "" }, ts, false, out, this);
                break;
            case "Time_Between":
                if (rising) {
                    if (m.mark != null)
                        e.publish(m, { value: Number(ts - m.mark) / 1e9, reason: "" }, ts, true, out, this);
                    m.mark = ts;
                }
                break;
            case "Time_In_State":
                if (rising) m.mark = ts;
                else if (falling && m.mark != null) {
                    e.publish(m, { value: Number(ts - m.mark) / 1e9, reason: "" }, ts, true, out, this);
                    m.mark = null;
                }
                break;
        }
    }

    /* Close every window that has ended by now. */
    roll (now: bigint, out: Result[]) {
        const m = this.members[0];
        const w = m.window;
        if (!w) return;
        let rolled = false;
        while (now >= w.end) {
            const r = w.finish();
            this.engine.publish(m, r, w.end, true, out, this);
            w.next();
            rolled = true;
        }
        if (rolled || !this.window_task) this.schedule_window();
    }

    schedule_window () {
        const e = this.engine;
        const w = this.members[0].window!;
        e.sched.cancel(this.window_task);
        this.window_task = e.sched.add(w.end, at => this.roll(at, e.timer_out));
    }

    schedule_tick (after: bigint) {
        const t = this.trigger;
        if (t.on != "Interval") return;
        const e = this.engine;
        const next = after - (((after % t.every) + t.every) % t.every) + t.every;
        this.tick_task = e.sched.add(next + e.offset, () => {
            const now = e.clock.now_ns();
            /* A tick the timer missed is skipped. */
            this.run(next, next, e.timer_out, false);
            this.schedule_tick(now - e.offset >= next + t.every ? now - e.offset : next);
        });
    }

    /* Start the unit's timers, as the engine starts or resumes. */
    start (now: bigint) {
        const m = this.members[0];
        if (m.window) {
            /* The window holds the input's current value, which may
             * have arrived while the engine was paused. */
            const w = m.window;
            let v: V = null;
            if (this.gather_inputs(m)) {
                try { v = m.rule!.evaluate(m.vals); }
                catch (err) { v = null; }
            }
            w.has = v !== null;
            w.held = v;
            w.begin(now, "the device was not running for the whole window");
            this.schedule_window();
        }
        this.schedule_tick(now);
        if (this.stale_after != null) this.check_stale(this.engine.timer_out);
    }

    /* Drop the unit's timers and anything in progress, as the device
     * dies. Held samples become the inputs' values. */
    abandon () {
        if (this.held) {
            const held = this.held.sort(by_time);
            this.held = null;
            for (const ev of held) this.apply(ev);
        }
        this.wait_task = this.stale_task = this.tick_task = this.window_task = null;
        this.fresh.fill(false);
        this.dirty = false;
        this.cause_ts = this.cause_at = -1n;
        for (const m of this.members) {
            m.prev = null;
            if (m.rule?.kind == "Time_Between" || m.rule?.kind == "Time_In_State")
                m.mark = null;
            m.window?.spoil("the device was not running for the whole window");
        }
    }
}

function by_time (a: Ev, b: Ev) {
    const ka = a.kind == SAMPLE ? a.ts : a.arrival;
    const kb = b.kind == SAMPLE ? b.ts : b.arrival;
    return ka < kb ? -1 : ka > kb ? 1 : a.seq - b.seq;
}

function plain (v: Value | null): unknown {
    if (typeof v != "bigint") return v;
    return num(v) ?? v.toString();
}

/* The engine for one device (section 13.1). */
export class Engine {
    clock: Clock;
    timers: Timers;
    sched: Scheduler;
    name: string;
    log: (line: string) => void;
    debug?: (line: string) => void;
    on_results?: (results: Result[]) => void;
    gather: bigint;
    offset: bigint;
    sources: Record<string, Source>;

    members: Member[] = [];
    by_metric = new Map<string, Member>();
    units: Unit[] = [];
    inputs = new Map<string, EInput>();

    pending: Ev[] = [];
    seq = 0;
    paused = false;
    paused_at = 0n;
    stopped = false;
    timer_out: Result[] = [];

    constructor (opts: EngineOptions) {
        this.clock = opts.clock;
        this.timers = opts.timers;
        this.name = opts.name ?? "device";
        this.log = opts.log ?? (() => {});
        this.debug = opts.debug;
        this.on_results = opts.on_results;
        this.gather = ms_to_ns(opts.gather ?? 0);
        this.offset = ms_to_ns(opts.offset ?? 0);
        this.sources = opts.sources ?? {};
        this.sched = new Scheduler({
            clock: this.clock, timers: this.timers,
            on_fire: run => this.fire(run),
        });

        this.build(opts.rules ?? {});

        const now = this.clock.now_ns();
        for (const inp of this.inputs.values()) inp.stale_from = now;
        if (opts.paused) {
            this.paused = true;
            this.paused_at = now;
        }
        else
            for (const u of this.units) u.start(now);
    }

    /* The engine's input of this name, made when first used. */
    input (id: string, cls: ValueClass, source: Source | null): EInput {
        let inp = this.inputs.get(id);
        if (!inp) {
            inp = new EInput(id);
            inp.cls = cls;
            inp.source = this.sources[id] ?? source;
            inp.polled = !!inp.source?.polled;
            inp.conn = inp.source?.connection ?? "";
            this.inputs.set(id, inp);
        }
        else if (inp.cls == "any")
            inp.cls = cls;
        return inp;
    }

    build (rules: Record<string, EngineRule>) {
        const groups = new Map<string, Member[]>();
        const singles: Member[] = [];

        for (const metric of Object.keys(rules).sort()) {
            const spec = rules[metric];
            const inputs: Record<string, InputContext> = {};
            const parsed = parse_rule(spec.rule);
            const raw = parsed.ok ? parsed.rule : {};
            const rule_inputs = raw.Inputs && typeof raw.Inputs == "object" ? raw.Inputs as Record<string, any> : {};
            const conns: Record<string, string> = {};
            for (const name of Object.keys(rule_inputs)) {
                const ctx = { ...(spec.inputs?.[name] ?? {}) };
                const def = rule_inputs[name];
                const id = def && typeof def == "object"
                    ? typeof def.Metric == "string" ? def.Metric : direct_id(def)
                    : undefined;
                if (id != undefined && this.sources[id]) ctx.source = this.sources[id];
                inputs[name] = ctx;
                /* An input's preferred source changes the revision, so
                 * adding or changing one shows as a new rule. */
                conns[name] = (ctx.source?.connection ?? "")
                    + (ctx.source?.preferred ? `\n${ctx.source.preferred}` : "");
            }
            const rev = rule_revision(spec.rule, conns);
            const res = compile_rule(spec.rule, { type: spec.type, inputs });
            const group = typeof raw.Group == "string" && raw.Group != "" ? raw.Group : null;
            const m = res.ok === true
                ? new Member(metric, res.rule, null, rev, res.rule.group)
                : new Member(metric, null,
                    `the rule has a problem: ${res.problems.map(p => p.field ? `${p.field}: ${p.message}` : p.message).join("; ")}`,
                    rev, group);
            if (m.rule?.window)
                m.window = new WindowState(m.rule.window.function, m.rule.window.period);
            this.members.push(m);
            this.by_metric.set(metric, m);
            if (m.group) {
                const list = groups.get(m.group) ?? [];
                list.push(m);
                groups.set(m.group, list);
            }
            else singles.push(m);
            if (m.broken) this.log_null(m, m.broken);
        }

        for (const m of singles)
            this.units.push(new Unit(this, [m], null, m.rule?.trigger ?? null, m.rule?.stale_after ?? null));

        for (const [name, members] of groups) {
            const lead = members.find(m => m.rule);
            if (lead) {
                const key = canonical_json([lead.rule!.trigger, lead.rule!.stale_after]);
                for (const m of members) {
                    if (!m.rule || m === lead) continue;
                    if (canonical_json([m.rule.trigger, m.rule.stale_after]) != key) {
                        m.broken = `its Trigger or Stale_After differs from ${lead.metric}, the first member of group ${name}`;
                        m.rule = null;
                        this.log_null(m, m.broken);
                    }
                }
                if (!lead.rule!.trigger) {
                    const ids = new Set<string>();
                    for (const m of members)
                        for (const ri of m.rule?.inputs ?? [])
                            if (!ri.static) ids.add(ri.id);
                    if (ids.size > 1)
                        for (const m of members)
                            if (m.rule) {
                                m.broken = `group ${name} has more than one input and no Trigger`;
                                m.rule = null;
                                this.log_null(m, m.broken);
                            }
                }
            }
            const first = members.find(m => m.rule);
            this.units.push(new Unit(this, members, name,
                first?.rule?.trigger ?? null, first?.rule?.stale_after ?? null));
        }
    }

    /* The engine names of every input, for the Edge Agent to feed. */
    input_ids (): string[] {
        return [...this.inputs.keys()];
    }

    /* The revision (derivedRev) of a derived metric. */
    revision (metric: string): string | undefined {
        return this.by_metric.get(metric)?.rev;
    }

    /* The last value published for each derived metric, null where it
     * has none, for a birth. */
    published (): Record<string, ResultValue | null> {
        const out: Record<string, ResultValue | null> = {};
        for (const m of this.members) out[m.metric] = m.last;
        return out;
    }

    /* Whether an input has a good value, has had none, or is invalid.
     * undefined for a name the engine does not use. */
    input_status (input: string): "ok" | "missing" | "invalid" | undefined {
        const inp = this.inputs.get(input);
        if (!inp) return undefined;
        if (inp.status == INVALID) return "invalid";
        return inp.has ? "ok" : "missing";
    }

    /* The value a birth carries for a derived metric that keeps
     * history, which the engine does not recalculate on resume: the
     * last value published, or null when one of its inputs is missing,
     * invalid or stale (section 8.3). Call after resume(). */
    birth_value (metric: string): ResultValue | null {
        const m = this.by_metric.get(metric);
        if (!m || !m.rule || !m.unit) return null;
        const u = m.unit;
        for (const i of m.slots) {
            if (i < 0) continue;
            if (u.inputs[i].status != OK || !u.inputs[i].has || u.stale[i]) return null;
        }
        return m.last;
    }

    /* Whether a derived metric keeps history: Window, Count,
     * Time_Between and Time_In_State. */
    stateful (metric: string): boolean {
        const m = this.by_metric.get(metric);
        return !!m && !m.stateless;
    }

    /* One sample of an input (section 7.1). A null or undefined value
     * is no reading and is ignored. timestamp and arrival are
     * nanoseconds. */
    sample (input: string, value: unknown, timestamp: bigint, arrival: bigint, flags?: Flags) {
        if (this.stopped) return;
        const inp = this.inputs.get(input);
        if (!inp || value === null || value === undefined) return;
        const v = check_sample(value, inp.cls);
        if (v instanceof Refusal) {
            this.invalid(input, v.reason, arrival);
            return;
        }
        if (this.debug)
            this.debug(JSON.stringify({ t: ns_to_ms(timestamp), at: ns_to_ms(arrival), input, value: plain(v) }));
        const ev: Ev = {
            kind: SAMPLE, input: inp, value: v, ts: timestamp, arrival, flags,
            reason: "", seq: this.seq++,
        };
        if (this.paused) this.apply_paused(ev);
        else this.pending.push(ev);
    }

    /* A failed reading, or an input whose connection is down. */
    invalid (input: string, reason: string, arrival: bigint) {
        if (this.stopped) return;
        const inp = this.inputs.get(input);
        if (!inp) return;
        if (this.debug)
            this.debug(JSON.stringify({ at: ns_to_ms(arrival), invalid: input, reason }));
        const ev: Ev = {
            kind: INVALIDATE, input: inp, value: 0, ts: arrival, arrival,
            reason, seq: this.seq++,
        };
        if (this.paused) this.apply_paused(ev);
        else this.pending.push(ev);
    }

    /* Run the units that are due and return their results. */
    end_batch (): Result[] {
        const out: Result[] = [];
        if (this.stopped || this.paused || !this.pending.length) return out;
        if (this.debug) this.debug(JSON.stringify({ end_batch: true }));
        const batch = this.pending;
        this.pending = [];
        if (batch.length > 1) batch.sort(by_time);

        const touched = new Set<Unit>();
        for (const ev of batch) {
            if (!this.accept(ev)) continue;
            for (const u of ev.input.units) {
                touched.add(u);
                try {
                    u.event(ev, out);
                }
                catch (err) {
                    this.log(`${this.name}: derived metrics failed on input ${ev.input.id}: ${(err as Error).message}`);
                }
            }
        }
        for (const u of touched) {
            try {
                u.end_batch(out);
                if (u.stale_after != null) u.watch_stale();
            }
            catch (err) {
                this.log(`${this.name}: derived metrics failed: ${(err as Error).message}`);
            }
        }
        return out;
    }

    /* Record a sample or an invalid reading on the engine's input.
     * Returns false for a sample older than the newest. */
    accept (ev: Ev): boolean {
        const inp = ev.input;
        if (ev.kind == SAMPLE) {
            if (ev.ts < inp.newest) {
                if (!inp.old_logged) {
                    this.log(`${this.name}: a sample of ${inp.id} older than the newest is ignored`);
                    inp.old_logged = true;
                }
                return false;
            }
            inp.newest = ev.ts;
            inp.has = true;
            inp.value = ev.value;
            inp.ts = ev.ts;
            inp.arrival = ev.arrival;
            inp.flags = ev.flags;
            inp.status = OK;
            inp.reason = "";
            inp.stale_from = ev.arrival;
        }
        else {
            inp.status = INVALID;
            inp.reason = ev.reason;
        }
        return true;
    }

    apply_paused (ev: Ev) {
        if (!this.accept(ev)) return;
        for (const u of ev.input.units) u.apply(ev);
    }

    /* The device has died (section 11.1). */
    pause () {
        if (this.stopped || this.paused) return;
        const batch = this.pending;
        this.pending = [];
        batch.sort(by_time);
        this.paused = true;
        this.paused_at = this.clock.now_ns();
        this.sched.clear();
        for (const u of this.units) u.abandon();
        for (const ev of batch) this.apply_paused(ev);
        if (this.debug) this.debug(JSON.stringify({ at: ns_to_ms(this.paused_at), pause: true }));
    }

    /* The device is born. Recalculates every rule that keeps no history
     * and returns the results, for the birth. */
    resume (): Result[] {
        const out: Result[] = [];
        if (this.stopped) return out;
        const now = this.clock.now_ns();
        if (this.debug) this.debug(JSON.stringify({ at: ns_to_ms(now), resume: true }));
        if (this.paused) {
            /* The time without a sample while paused does not count
             * towards Stale_After. */
            const gap = now - this.paused_at;
            for (const inp of this.inputs.values())
                inp.stale_from = inp.stale_from < this.paused_at ? inp.stale_from + gap : now;
            this.paused = false;
        }
        else this.end_batch().forEach(r => out.push(r));

        for (const u of this.units) {
            u.stale.fill(false);
            u.fresh.fill(false);
            if (u.stale_after != null) {
                for (let i = 0; i < u.inputs.length; i++) {
                    const inp = u.inputs[i];
                    if (inp.polled && u.st[i] != INVALID && inp.stale_from + u.stale_after <= now)
                        u.stale[i] = true;
                }
            }
            if (!u.members[0].stateless) continue;
            /* The newest sample's timestamp, or the birth time when an
             * input has no good value. */
            let ts = -1n;
            for (let i = 0; i < u.inputs.length; i++) {
                if (u.st[i] != OK || u.stale[i]) {
                    ts = now;
                    break;
                }
                if (u.ts[i] > ts) ts = u.ts[i];
            }
            if (ts < 0n) ts = now;
            try {
                u.run(ts, now, out, true);
            }
            catch (err) {
                this.log(`${this.name}: derived metrics failed: ${(err as Error).message}`);
            }
        }
        for (const u of this.units) u.start(now);
        return out;
    }

    /* Values and state to carry across a config reload. */
    snapshot (): Snapshot {
        const rules: Record<string, RuleSnapshot> = {};
        for (const m of this.members) {
            const inputs: Record<string, SavedSample> = {};
            for (const ri of m.rule?.inputs ?? []) {
                if (ri.static) continue;
                const inp = this.inputs.get(ri.id);
                if (inp?.has)
                    inputs[ri.id] = { value: inp.value, ts: inp.ts, arrival: inp.arrival, flags: inp.flags };
            }
            const snap: RuleSnapshot = { rev: m.rev, inputs, last: m.last };
            if (m.rule && !m.stateless)
                snap.state = { count: m.count, mark: m.mark };
            rules[m.metric] = snap;
        }
        return { version: 1, rules };
    }

    /* Take back values and state from before a reload. A rule takes its
     * entries back only when its revision is the same. */
    restore (state: Snapshot) {
        if (this.stopped || !state || state.version !== 1) return;
        for (const m of this.members) {
            const s = state.rules[m.metric];
            if (!s || s.rev !== m.rev) continue;
            for (const [id, saved] of Object.entries(s.inputs)) {
                const inp = this.inputs.get(id);
                if (!inp || (inp.has && inp.ts >= saved.ts)) continue;
                inp.has = true;
                inp.value = saved.value;
                inp.ts = saved.ts;
                inp.arrival = saved.arrival;
                inp.flags = saved.flags;
                inp.newest = saved.ts;
                inp.stale_from = saved.arrival;
                if (inp.status == MISSING) inp.status = OK;
            }
            m.last = s.last;
            if (s.state) {
                if (typeof s.state.count == "number") m.count = s.state.count;
                m.mark = (s.state.mark as bigint | null) ?? null;
            }
            /* A window in progress missed samples during the reload. */
            m.window?.spoil("the Edge Agent reloaded during the window");
        }
        for (const u of this.units) u.load();
        if (!this.paused)
            for (const u of this.units)
                if (u.stale_after != null) u.check_stale(this.timer_out);
        this.flush_timer_out();
    }

    /* Cancel every timer. The engine does nothing more. */
    stop () {
        this.stopped = true;
        this.sched.clear();
    }

    fire (run: () => void) {
        if (this.stopped) return;
        try {
            run();
        }
        catch (err) {
            this.log(`${this.name}: derived metrics timer failed: ${(err as Error).message}`);
        }
        this.flush_timer_out();
    }

    flush_timer_out () {
        const out = this.timer_out;
        if (!out.length) return;
        this.timer_out = [];
        if (this.on_results) {
            try {
                this.on_results(out);
            }
            catch (err) {
                this.log(`${this.name}: publishing derived results failed: ${(err as Error).message}`);
            }
        }
    }

    /* Publish one result where report by exception allows it (section
     * 8.4). always marks a fact about a period or an event, published
     * even when equal to the last value. A null is published once. */
    publish (m: Member, o: Out, ts: bigint, always: boolean, out: Result[], u: Unit) {
        const v = o.value;
        if (v === null) {
            this.log_null(m, o.reason);
            if (m.last === null && !u.group) return;
        }
        else {
            if (!always && v === m.last && !u.group) return;
            if (m.last === null && m.logged.size) {
                this.debug?.(JSON.stringify({ recovered: m.metric }));
                m.logged.clear();
            }
        }
        m.last = v;
        /* Inputs stamped by two clocks can give results that do not
         * move forward in time (section 7.5). Logged once a metric. */
        if (ts <= m.last_ts && !m.went_back) {
            m.went_back = true;
            this.log(`${this.name}: a result of ${m.metric} does not carry a later timestamp than the one before`);
        }
        if (ts > m.last_ts) m.last_ts = ts;
        out.push(this.result(m, v, ts, o.reason, u));
    }

    /* A result for the birth. Not checked against the last value, and
     * recorded as published. */
    birth_result (m: Member, ts: bigint, out: Result[]) {
        const o = m.out;
        if (o.value === null) this.log_null(m, o.reason);
        else m.logged.clear();
        m.last = o.value;
        out.push(this.result(m, o.value, ts, o.reason, m.unit!));
    }

    result (m: Member, v: ResultValue | null, ts: bigint, reason: string, u: Unit): Result {
        const r: Result = { metric: m.metric, value: v, timestamp: ts };
        if (v === null) r.reason = reason;
        if (m.group) r.group = m.group;
        /* A result from a simulated input carries the marker and the
         * run of its newest simulated input (section 8.5). */
        let newest = -1n;
        for (const i of m.slots) {
            if (i < 0) continue;
            const f = u.flags[i];
            if (f?.simulated && u.ts[i] > newest) {
                newest = u.ts[i];
                r.simulated = true;
                if (f.run_id != undefined) r.run_id = f.run_id;
                else delete r.run_id;
            }
        }
        return r;
    }

    log_null (m: Member, reason: string) {
        if (m.logged.has(reason)) return;
        m.logged.add(reason);
        this.log(`${this.name}: ${m.metric} is null: ${reason}`);
    }

    trace_calc (m: Member, u: Unit) {
        const now = this.clock.now_ns();
        const inputs: Record<string, unknown> = {};
        m.slots.forEach((i, k) => {
            if (i < 0) {
                inputs[m.names[k]] = { value: plain(m.consts[k]) };
                return;
            }
            inputs[m.names[k]] = {
                value: u.st[i] == OK ? plain(u.val[i]) : null,
                t: ns_to_ms(u.ts[i]),
                age: ns_to_ms(now - u.at[i]),
            };
        });
        const line: Record<string, unknown> = { calc: m.metric, at: ns_to_ms(now), inputs, result: m.out.value };
        if (m.out.value === null) line.reason = m.out.reason;
        this.debug!(JSON.stringify(line));
    }
}

function direct_id (def: Record<string, unknown>): string | undefined {
    if (typeof def.Address != "string" || typeof def.Type != "string") return;
    return "direct:" + JSON.stringify([
        typeof def.Connection == "string" ? def.Connection : "",
        def.Address,
        typeof def.Path == "string" ? def.Path : "",
        def.Type,
    ]);
}

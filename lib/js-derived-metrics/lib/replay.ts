/*
 * ACS Derived Metrics
 * Run a recorded sequence of events against a simulated clock
 * Copyright 2026 University of Sheffield
 */

import { Engine, EngineRule } from "./engine.js";
import { input_id, parse_rule } from "./rule.js";
import { SimClock } from "./sim-clock.js";
import { CONNECTION_DOWN, ms_to_ns, ns_to_ms, Result, ResultValue, Source } from "./types.js";

/* One line of a replay (section 14). Times are milliseconds. A sample
 * has t, its timestamp, and at, its arrival, which defaults to t. A
 * line with only at moves the clock. Lines with calc or recovered are
 * the engine's own debug lines and are skipped, so a captured debug
 * log replays as it is. */
export interface ReplayEvent {
    t?: number,
    at?: number,
    input?: string,
    value?: unknown,
    simulated?: boolean,
    run_id?: string,
    end_batch?: boolean,
    invalid?: string,
    reason?: string,
    down?: string,
    up?: string,
    pause?: boolean,
    resume?: boolean,
    reload?: boolean,
    [key: string]: unknown,
}

export interface ReplayOptions {
    /* The source of each input, by engine name or by input name. A
     * connection is named by the label in its connection key, which
     * down and up lines use. */
    sources?: Record<string, Source>,
    /* The clock's time before the first event, in milliseconds. */
    start?: number,
    gather?: number,
    offset?: number,
    name?: string,
    /* Start paused, as a device not yet born. */
    paused?: boolean,
    /* Receives the engine's debug lines, which are in this format. */
    debug?: (line: string) => void,
}

/* One result, with the clock's time when the engine returned it. */
export interface ReplayResult {
    at: number,
    t: number,
    metric: string,
    value: ResultValue | null,
    reason?: string,
    group?: string,
    simulated?: boolean,
    run_id?: string,
}

/* Parse JSON lines. Blank lines and lines starting with # or // are
 * skipped. */
export function parse_events (text: string): ReplayEvent[] {
    const out: ReplayEvent[] = [];
    text.split("\n").forEach((line, n) => {
        const s = line.trim();
        if (s == "" || s.startsWith("#") || s.startsWith("//")) return;
        try {
            out.push(JSON.parse(s));
        }
        catch (e) {
            throw new Error(`replay line ${n + 1} is not JSON: ${(e as Error).message}`);
        }
    });
    return out;
}

/* Run events against the rules of one device, and return every result
 * with its timestamp and, for a null, its reason (section 13.1). */
export function replay (
    rules: Record<string, EngineRule>,
    events: ReplayEvent[] | string,
    options: ReplayOptions = {},
): ReplayResult[] {
    const list = typeof events == "string" ? parse_events(events) : events;
    const clock = new SimClock(options.start ?? 0);
    const results: ReplayResult[] = [];
    const record = (rs: Result[]) => {
        const at = ns_to_ms(clock.now_ns());
        for (const r of rs) {
            const o: ReplayResult = { at, t: ns_to_ms(r.timestamp), metric: r.metric, value: r.value };
            if (r.reason != undefined) o.reason = r.reason;
            if (r.group != undefined) o.group = r.group;
            if (r.simulated) o.simulated = true;
            if (r.run_id != undefined) o.run_id = r.run_id;
            results.push(o);
        }
    };

    /* Input names as the rules write them, to the engine's names. */
    const by_name = new Map<string, Set<string>>();
    for (const spec of Object.values(rules)) {
        const p = parse_rule(spec.rule);
        if (!p.ok || !p.rule.Inputs || typeof p.rule.Inputs != "object") continue;
        for (const [name, def] of Object.entries(p.rule.Inputs as Record<string, any>)) {
            if (!def || typeof def != "object") continue;
            const set = by_name.get(name) ?? new Set();
            set.add(input_id(def));
            by_name.set(name, set);
        }
    }
    const ids = (name: string): string[] => {
        const engine_ids = engine.input_ids();
        if (engine_ids.includes(name)) return [name];
        return [...(by_name.get(name) ?? [])];
    };

    const sources: Record<string, Source> = {};
    const all_ids = new Set<string>();
    for (const set of by_name.values()) set.forEach(id => all_ids.add(id));
    for (const [key, src] of Object.entries(options.sources ?? {})) {
        if (all_ids.has(key)) sources[key] = src;
        else for (const id of by_name.get(key) ?? []) sources[id] = src;
    }

    const make = (paused: boolean) => new Engine({
        rules, sources, clock, timers: clock,
        on_results: record,
        name: options.name ?? "replay",
        gather: options.gather,
        offset: options.offset,
        debug: options.debug,
        paused,
    });
    let engine = make(!!options.paused);

    for (const ev of list) {
        if ("calc" in ev || "recovered" in ev) continue;
        const target = ev.at ?? ev.t;
        if (typeof target == "number") clock.advance_to(ms_to_ns(target));
        const now = clock.now_ns();

        if (ev.input != undefined) {
            if (typeof ev.t != "number") throw new Error(`a sample of ${ev.input} has no t`);
            const at = typeof ev.at == "number" ? ms_to_ns(ev.at) : ms_to_ns(ev.t);
            const flags = ev.simulated ? { simulated: true, run_id: ev.run_id } : undefined;
            for (const id of ids(ev.input))
                engine.sample(id, ev.value, ms_to_ns(ev.t), at, flags);
        }
        else if (ev.end_batch)
            record(engine.end_batch());
        else if (ev.invalid != undefined) {
            for (const id of ids(ev.invalid))
                engine.invalid(id, ev.reason ?? "read failed", now);
        }
        else if (ev.down != undefined) {
            for (const [id, src] of Object.entries(sources))
                if (src.connection == ev.down || src.name == ev.down)
                    engine.invalid(id, CONNECTION_DOWN, now);
            record(engine.end_batch());
        }
        else if (ev.pause)
            engine.pause();
        else if (ev.resume)
            record(engine.resume());
        else if (ev.reload) {
            const snap = engine.snapshot();
            engine.stop();
            engine = make(true);
            engine.restore(snap);
        }
        /* up, and a line with only at, move the clock and do nothing
         * more. A connection that returns makes its inputs valid again
         * from their first good sample. */
    }
    record(engine.end_batch());
    engine.stop();
    return results;
}

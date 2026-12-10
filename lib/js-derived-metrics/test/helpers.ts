/*
 * ACS Derived Metrics
 * Helpers shared by the tests
 * Copyright 2026 University of Sheffield
 */

import { Engine, EngineOptions, EngineRule } from "../lib/engine.js";
import { SimClock } from "../lib/sim-clock.js";
import { ms_to_ns, ns_to_ms, Result, Source } from "../lib/types.js";

export const ms = ms_to_ns;

/* A result in milliseconds, for comparing with an expected list. */
export interface Seen {
    metric: string,
    t: number,
    value: unknown,
    reason?: string,
    at?: number,
}

export function seen (r: Result, at?: number): Seen {
    const o: Seen = { metric: r.metric, t: ns_to_ms(r.timestamp), value: r.value };
    if (r.reason != undefined) o.reason = r.reason;
    if (at != undefined) o.at = at;
    return o;
}

/* An engine on a simulated clock that starts at 0, with every result,
 * from end_batch, resume or a timer, collected in order. */
export class Rig {
    clock: SimClock;
    engine: Engine;
    results: Seen[] = [];
    logs: string[] = [];
    rules: Record<string, EngineRule>;
    opts: Partial<EngineOptions>;

    constructor (rules: Record<string, EngineRule>, opts: Partial<EngineOptions> = {}, start = 0) {
        this.clock = new SimClock(start);
        this.rules = rules;
        this.opts = opts;
        this.engine = this.make(!!opts.paused);
    }

    make (paused: boolean) {
        return new Engine({
            rules: this.rules,
            clock: this.clock,
            timers: this.clock,
            log: l => this.logs.push(l),
            on_results: rs => this.take(rs),
            ...this.opts,
            paused,
        });
    }

    take (rs: Result[]) {
        const at = ns_to_ms(this.clock.now_ns());
        for (const r of rs) this.results.push(seen(r, at));
        return rs;
    }

    /* Move the clock to t ms. */
    to (t: number) {
        this.clock.advance_to(ms(t));
        return this;
    }

    /* A sample taken at t, arriving at at (t by default). The clock
     * moves to the arrival first. */
    sample (input: string, value: unknown, t: number, at = t) {
        this.to(Math.max(at, ns_to_ms(this.clock.now_ns())));
        this.engine.sample(input, value, ms(t), ms(at));
        return this;
    }

    invalid (input: string, reason: string, at: number) {
        this.to(at);
        this.engine.invalid(input, reason, ms(at));
        return this;
    }

    end () {
        this.take(this.engine.end_batch());
        return this;
    }

    /* One sample in a batch of its own. */
    batch (input: string, value: unknown, t: number, at = t) {
        return this.sample(input, value, t, at).end();
    }

    pause () {
        this.engine.pause();
        return this;
    }

    resume () {
        this.take(this.engine.resume());
        return this;
    }

    /* A config reload: snapshot, stop, and a new engine that takes the
     * snapshot back, paused until it is born. */
    reload (rules = this.rules) {
        const snap = this.engine.snapshot();
        this.engine.stop();
        this.rules = rules;
        this.engine = this.make(true);
        this.engine.restore(snap);
        return this;
    }

    /* The values of one metric's results, in order. */
    values (metric?: string) {
        return this.results.filter(r => !metric || r.metric == metric).map(r => r.value);
    }

    /* Results since the last call. */
    mark = 0;
    fresh () {
        const out = this.results.slice(this.mark);
        this.mark = this.results.length;
        return out;
    }
}

/* A rule over metric inputs, which need no source. */
export function rule (r: Record<string, unknown>, type = "Double", inputs?: EngineRule["inputs"]): EngineRule {
    return { rule: r, type, inputs };
}

export function source (connection: string, polled = false, poll_interval?: number): Source {
    return { connection, polled, poll_interval };
}

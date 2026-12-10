/*
 * ACS Derived Metrics
 * Benchmark of the engine against the targets of section 12
 * Copyright 2026 University of Sheffield
 */

/* Run with `npm run bench`. Each case runs untimed first so the code is
 * optimised, then timed. Times are CPU time on the Edge Agent's thread
 * as wall time, since the engine never waits. */

import { Engine, EngineRule } from "../lib/engine.js";
import { SimClock } from "../lib/sim-clock.js";
import { ms_to_ns, Result } from "../lib/types.js";

const NS = (): bigint => process.hrtime.bigint();

function time (n: number, fn: (i: number) => void): number {
    for (let i = 0; i < Math.min(n, 50_000); i++) fn(i);
    const t0 = NS();
    for (let i = 0; i < n; i++) fn(i);
    return Number(NS() - t0) / n;
}

const M = (metric: string) => ({ Metric: metric });

function engine (rules: Record<string, EngineRule>, extra: Record<string, unknown> = {}) {
    const clock = new SimClock(0);
    const sink: Result[] = [];
    const e = new Engine({
        rules, clock, timers: clock, on_results: rs => { sink.length = 0; sink.push(...rs); },
        log: () => {}, ...extra,
    });
    return { e, clock };
}

const rows: [string, string, string][] = [];
const us = (ns: number) => `${(ns / 1000).toFixed(2)} µs`;

/* One sample for one metric input, which a rule under Interval takes
 * without calculating. */
{
    const { e } = engine({ r: { rule: { Kind: "Scale", Inputs: { x: M("x") }, Trigger: { On: "Interval", Every: 1000 } }, type: "Double" } });
    const ns = time(1_000_000, i => {
        e.sample("x", i, BigInt(i), BigInt(i));
        e.end_batch();
    });
    rows.push(["One sample for one metric input", "< 1 µs", us(ns)]);
}

/* One Scale calculation: a sample, the calculation, the type check and
 * the result. */
{
    const { e } = engine({ r: { rule: { Kind: "Scale", Inputs: { x: M("x") }, Scale: 0.1, Offset: 3 }, type: "Double" } });
    const ns = time(1_000_000, i => {
        e.sample("x", i, BigInt(i), BigInt(i));
        e.end_batch();
    });
    rows.push(["One Scale calculation, with its sample", "< 2 µs", us(ns)]);
}

/* One six-input formula, run by one changed input. */
{
    const inputs: Record<string, unknown> = {};
    for (let k = 0; k < 6; k++) inputs[`i${k}`] = M(`m${k}`);
    const { e } = engine({ r: {
        rule: { Kind: "Formula", Inputs: inputs, Trigger: { On: "Change" },
            Formula: "if(i0 > 0, (i1 + i2) * i3 / max(i4, 1), sqrt(abs(i5)))" },
        type: "Double",
    } });
    for (let k = 0; k < 6; k++) e.sample(`m${k}`, k + 1, 0n, 0n);
    e.end_batch();
    const ns = time(1_000_000, i => {
        e.sample(`m${i % 6}`, i, BigInt(i + 1), BigInt(i + 1));
        e.end_batch();
    });
    rows.push(["One six-input formula, with its sample", "< 5 µs", us(ns)]);
}

/* 1000 samples a second for each of six joints, converted by a group of
 * six under Change with Wait. The cost of one second of data. */
{
    const rules: Record<string, EngineRule> = {};
    for (let k = 1; k <= 6; k++)
        rules[`Axes/${k}/Angle`] = { rule: {
            Kind: "Scale", Inputs: { x: M(`J${k}`) }, Scale: 180 / Math.PI,
            Group: "Joints", Trigger: { On: "Change", Wait: 5 },
        }, type: "Double" };
    const { e, clock } = engine(rules);
    let t = 0;
    const second = () => {
        for (let s = 0; s < 1000; s++, t++) {
            const ns = ms_to_ns(t);
            clock.advance_to(ns);
            for (let k = 1; k <= 6; k++) e.sample(`J${k}`, Math.sin(t / 100 + k), ns, ns);
            e.end_batch();
        }
    };
    const ns = time(20, second);
    rows.push(["1000 samples a second on six joints, a group of six", "-",
        `${(ns / 1e6).toFixed(2)} ms a second of data (${(ns / 1e7).toFixed(2)}% of one core)`]);
}

/* Many devices on one interval: 1000 devices of ten Interval rules
 * each, ticking every second. The cost of one tick of every device.
 * The timers here run due callbacks in one pass, so that the figure is
 * the engines' own cost and not a simulated clock's. */
{
    let now = 0n;
    let due: { at: bigint, fn: () => void }[] = [];
    const clock = { now_ns: () => now };
    const timers = {
        set_timeout: (fn: () => void, ms: number) => {
            const t = { at: now + ms_to_ns(Math.max(1, Math.trunc(ms))), fn };
            due.push(t);
            return t;
        },
        clear_timeout: (h: unknown) => { due = due.filter(t => t !== h); },
    };
    const advance_to = (t: bigint) => {
        now = t;
        const run = due.filter(x => x.at <= t);
        due = due.filter(x => x.at > t);
        for (const x of run) x.fn();
    };
    for (let d = 0; d < 1000; d++) {
        const rules: Record<string, EngineRule> = {};
        for (let k = 0; k < 10; k++)
            rules[`r${k}`] = { rule: { Kind: "Scale", Inputs: { x: M(`m${k}`) }, Scale: 2, Trigger: { On: "Interval", Every: 1000 } }, type: "Double" };
        const e = new Engine({ rules, clock, timers, name: `device-${d}`, on_results: () => {}, log: () => {} });
        for (let k = 0; k < 10; k++) e.sample(`m${k}`, k, 0n, 0n);
        e.end_batch();
    }
    let s = 0;
    const ns = time(20, () => advance_to(ms_to_ns(1000 * ++s + 300)));
    rows.push(["1000 devices of ten rules on one 1 s interval", "-",
        `${(ns / 1e6).toFixed(2)} ms a tick of every device (${(ns / 1e6).toFixed(2)} µs a device)`]);
}

/* Two connections: one input polled every 100 ms, one every 5 s, under
 * All and under Change with Wait. The cost of one minute of data. */
{
    const ins = { f: M("fast"), s: M("slow") };
    const { e, clock } = engine({
        all: { rule: { Kind: "Formula", Inputs: ins, Formula: "f + s", Trigger: { On: "All" }, Stale_After: 10000 }, type: "Double" },
        wait: { rule: { Kind: "Formula", Inputs: ins, Formula: "f + s", Trigger: { On: "Change", Wait: 50 } }, type: "Double" },
    }, { sources: {
        fast: { connection: "fast", polled: true, poll_interval: 100 },
        slow: { connection: "slow", polled: true, poll_interval: 5000 },
    } });
    let t = 0;
    const minute = () => {
        for (let k = 0; k < 600; k++, t += 100) {
            const ns = ms_to_ns(t);
            clock.advance_to(ns);
            e.sample("fast", t, ns, ns);
            e.end_batch();
            if (t % 5000 == 0) {
                e.sample("slow", t, ns, ns + 1_000_000n);
                e.end_batch();
            }
        }
    };
    const ns = time(50, minute);
    rows.push(["Two connections at 100 ms and 5 s, under All and Change with Wait", "-",
        `${(ns / 1e3).toFixed(1)} µs a minute of data`]);
}

const w = [0, 1, 2].map(c => Math.max(...rows.map(r => r[c].length), ["Case", "Target", "Measured"][c].length));
const line = (r: string[]) => `| ${r.map((c, i) => c.padEnd(w[i])).join(" | ")} |`;
console.log(line(["Case", "Target", "Measured"]));
console.log(line(w.map(n => "-".repeat(n))));
for (const r of rows) console.log(line(r));
console.log(`\nNode ${process.version} on ${process.platform} ${process.arch}`);

/*
 * ACS Derived Metrics
 * Tests of triggers, groups, nulls, pause and resume, and reloads
 * (sections 7, 8, 10 and 11), against a simulated clock
 * Copyright 2026 University of Sheffield
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { CONNECTION_DOWN } from "../lib/types.js";
import { Rig, rule, source } from "./helpers.js";

const M = (metric: string) => ({ Metric: metric });
const SUM = (trigger: unknown, extra: Record<string, unknown> = {}) =>
    rule({ Kind: "Formula", Inputs: { a: M("a"), b: M("b") }, Formula: "a + b", Trigger: trigger, ...extra });
const tv = (rig: Rig) => rig.results.map(r => [r.t, r.value]);

describe("the triggers (section 7.3)", () => {
    test("Change: at the end of each batch that brought a sample for any input", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) });
        rig.sample("a", 1, 0).sample("b", 2, 0).end();
        rig.batch("a", 5, 100);
        rig.batch("b", 5, 200);
        assert.deepEqual(tv(rig), [[0, 3], [100, 7], [200, 10]]);
    });

    test("Change: a second sample for an input that is already fresh runs the unit first", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) });
        rig.sample("a", 1, 0).sample("b", 2, 0).end();
        rig.sample("a", 10, 100).sample("a", 20, 110).sample("b", 0, 105).end();
        assert.deepEqual(tv(rig), [[0, 3], [105, 10], [110, 20]]);
    });

    test("Change: a result from a half-updated set when related values land in two batches", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) });
        rig.sample("a", 1, 0).sample("b", 1, 0).end();
        rig.batch("a", 2, 100);
        rig.batch("b", 2, 112);
        assert.deepEqual(tv(rig), [[0, 2], [100, 3], [112, 4]]);
    });

    test("Change with From: only samples of the named inputs cause a run, the others are held", () => {
        const rig = new Rig({
            torque: rule({
                Kind: "Formula", Inputs: { torque: M("torque"), done: M("done") },
                Formula: "torque", Trigger: { On: "Change", From: ["done"] },
            }),
        });
        rig.sample("torque", 5, 0).sample("done", false, 0).end();
        rig.batch("torque", 12, 1000);
        rig.batch("torque", 13, 1500);
        rig.batch("done", true, 2000);
        assert.deepEqual(tv(rig), [[0, 5], [2000, 13]]);
    });

    test("Change with Wait: once every input is fresh, or when the wait ends", () => {
        const rig = new Rig({ s: SUM({ On: "Change", Wait: 20 }) }, { gather: 10 });
        rig.sample("a", 1, 0).sample("b", 1, 0).end();
        /* Both arrive inside the wait: one run, when the second
         * arrives. */
        rig.batch("a", 2, 1000);
        rig.batch("b", 2, 1015);
        /* Only a arrives: the run comes when the wait and the gather
         * time end, with b's held value. */
        rig.batch("a", 3, 2000);
        rig.to(2100);
        assert.deepEqual(rig.results.map(r => [r.at, r.t, r.value]), [[0, 0, 2], [1015, 1015, 4], [2030, 2000, 5]]);
    });

    test("Change with Wait: the samples held in a wait are applied in time order, one run for each", () => {
        const rig = new Rig({ s: SUM({ On: "Change", Wait: 50 }) });
        rig.sample("a", 0, 0).sample("b", 0, 0).end();
        rig.batch("a", 1, 1000);
        rig.batch("a", 2, 1010);
        rig.batch("a", 3, 1020);
        rig.to(1100);
        assert.deepEqual(tv(rig), [[0, 0], [1000, 1], [1010, 2], [1020, 3]]);
    });

    test("Change with From and Wait: a sample of a named input starts the wait", () => {
        const rig = new Rig({
            torque: rule({
                Kind: "Formula", Inputs: { torque: M("torque"), done: M("done") },
                Formula: "torque", Trigger: { On: "Change", From: ["done"], Wait: 50 },
            }),
        });
        rig.sample("torque", 5, 0).sample("done", false, 0).end();
        /* The value arrives before the strobe and starts nothing. */
        rig.batch("torque", 11, 900);
        /* The strobe, then the value delivered just after it. */
        rig.batch("done", true, 1000);
        rig.batch("torque", 12, 1010);
        assert.deepEqual(tv(rig), [[0, 5], [1010, 12]]);
    });

    test("All: when every input is fresh", () => {
        const rig = new Rig({ s: SUM({ On: "All" }, { Stale_After: 5000 }) });
        rig.batch("a", 1, 0);
        rig.batch("b", 2, 10);
        rig.batch("a", 3, 1000);
        rig.batch("b", 4, 1010);
        assert.deepEqual(tv(rig), [[10, 3], [1010, 7]]);
    });

    test("All: a repeat starts the set again for the inputs on the same connection", () => {
        const rig = new Rig({ s: SUM({ On: "All" }, { Stale_After: 5000 }) },
            { sources: { a: source("plc", true, 1000), b: source("plc", true, 1000) } });
        /* b's read fails at 1000 ms, so the poll at 1000 ms brings only
         * a. The next a starts the set again, and b at 2010 ms pairs
         * with it, not with the a of 1000 ms. */
        rig.batch("a", 1, 0);
        rig.batch("b", 1, 10);
        rig.batch("a", 2, 1000);
        rig.batch("a", 3, 2000);
        rig.batch("b", 3, 2010);
        assert.deepEqual(tv(rig), [[10, 2], [2010, 6]]);
    });

    test("All with Within: only when the timestamps of the samples used are within Within", () => {
        const rig = new Rig({ s: SUM({ On: "All", Within: 50 }, { Stale_After: 5000 }) });
        rig.batch("a", 1, 0);
        rig.batch("b", 2, 100);
        rig.batch("a", 3, 130);
        assert.deepEqual(tv(rig), [[130, 5]]);
    });

    test("Interval: every Every milliseconds on the Edge Agent's clock, aligned to the epoch, with the latest values", () => {
        const rig = new Rig({ s: SUM({ On: "Interval", Every: 1000 }) }, { offset: 37 }, 250);
        rig.batch("a", 1, 300);
        rig.batch("b", 2, 400);
        rig.batch("a", 5, 1500);
        rig.to(3100);
        assert.deepEqual(rig.results.map(r => [r.at, r.t, r.value]), [[1037, 1000, 3], [2037, 2000, 7], [3037, 3000, 7]]);
    });

    test("Interval: a tick the timer misses is skipped", () => {
        const rig = new Rig({ s: SUM({ On: "Interval", Every: 1000 }) });
        rig.sample("a", 1, 100).sample("b", 1, 100).end();
        /* The engine's timer is late by 2.5 s, as a stalled event loop
         * makes it. */
        const late = rig.clock.timers;
        for (const t of late.values()) t.at += 2_500_000_000n;
        rig.to(5000);
        assert.deepEqual(rig.results.map(r => r.t), [1000, 4000, 5000]);
    });
});

describe("inputs on two connections and of two kinds", () => {
    test("an All unit with inputs at two rates on two connections keeps the slow input's sample", () => {
        const rig = new Rig({ s: SUM({ On: "All" }, { Stale_After: 15000 }) },
            { sources: { a: source("fast", true, 100), b: source("slow", true, 5000) } });
        for (let t = 0; t <= 5000; t += 100) {
            rig.batch("a", t, t);
            if (t == 2500) rig.batch("b", 1, 2550);
        }
        /* a's repeats do not discard b's sample, and the set is
         * complete when b arrives. */
        assert.deepEqual(tv(rig), [[2550, 2501]]);
    });

    test("a unit with a polled input and an input that reports only on change", () => {
        const rig = new Rig({
            s: SUM({ On: "Change" }, { Stale_After: 1000 }),
        }, { sources: { a: source("plc", true, 500), b: source("opc", false) } });
        rig.batch("a", 1, 0);
        rig.batch("b", 1, 0);
        for (let t = 500; t <= 3000; t += 500) rig.batch("a", 1, t);
        /* b has said nothing for 3 s and is not stale, because it
         * reports only on change. a stops, and is stale 1 s after its
         * last sample. */
        rig.to(6000);
        assert.deepEqual(rig.results.map(r => [r.t, r.value, r.reason]), [
            [0, 2, undefined],
            [4000, null, "input a is stale: no value for more than 1000 ms"],
        ]);
    });

    test("a missed read under All: a stale input counts as fresh, so the unit carries on without it", () => {
        const rig = new Rig({ s: SUM({ On: "All" }, { Stale_After: 1500 }) },
            { sources: { a: source("plc", true, 1000), b: source("plc", true, 1000) } });
        rig.batch("a", 1, 0);
        rig.batch("b", 1, 0);
        rig.batch("a", 2, 1000);
        rig.batch("b", 2, 1000);
        /* b's reads fail from here: a alone arrives. */
        rig.batch("a", 3, 2000);
        rig.batch("a", 4, 3000);
        rig.to(3500);
        rig.batch("b", 5, 4000);
        rig.batch("a", 5, 4000);
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[0, 2], [1000, 4], [2500, null], [4000, 10]]);
    });

    test("a stale input that returns in the same batch as the others completes the set", () => {
        const rig = new Rig({ s: SUM({ On: "All" }, { Stale_After: 1500 }) },
            { sources: { a: source("plc", true, 1000), b: source("plc", true, 1000) } });
        rig.sample("a", 1, 0).sample("b", 1, 0).end();
        rig.batch("a", 2, 1000);
        rig.batch("a", 3, 2000);
        rig.to(3000);
        rig.sample("a", 4, 3000).sample("b", 4, 3000).end();
        assert.deepEqual(tv(rig), [[0, 2], [1500, null], [3000, 8]]);
    });

    test("a connection that is down makes its inputs invalid with the reason connection down", () => {
        const rig = new Rig({ s: SUM({ On: "Change", Wait: 20 }) },
            { sources: { a: { connection: "c1", name: "PLC" }, b: source("c2") } });
        rig.sample("a", 1, 0).end().sample("b", 1, 0).end();
        rig.invalid("a", CONNECTION_DOWN, 1000).end();
        rig.batch("b", 2, 1100);
        rig.to(1200);
        rig.batch("a", 4, 2000);
        rig.to(2100);
        assert.deepEqual(rig.results.map(r => [r.t, r.value, r.reason]), [
            [0, 2, undefined],
            [1000, null, "input a is on connection PLC, which is down"],
            [2000, 6, undefined],
        ]);
    });
});

describe("the clocks (section 7.5)", () => {
    test("Order of samples within a batch or a wait: sample timestamps", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) });
        rig.sample("a", 0, 0).sample("b", 0, 0).end();
        /* Batched arrays for both inputs in one batch, one whole array
         * after the other in arrival order. */
        rig.sample("a", 1, 100, 300).sample("a", 2, 110, 300).sample("a", 3, 120, 300)
            .sample("b", 10, 100, 300).sample("b", 20, 110, 300).sample("b", 30, 120, 300).end();
        assert.deepEqual(tv(rig), [[0, 0], [100, 11], [110, 22], [120, 33]]);
    });

    test("The timestamp of a result: sample timestamps", () => {
        const rig = new Rig({ s: SUM({ On: "Change", Wait: 20 }) });
        rig.sample("a", 1, 500, 900).sample("b", 1, 510, 905).end();
        assert.deepEqual(rig.results.map(r => [r.at, r.t]), [[905, 510]]);
    });

    test("Within: sample timestamps", () => {
        const rig = new Rig({ s: SUM({ On: "All", Within: 20 }, { Stale_After: 5000 }) });
        /* They arrive 500 ms apart, but were taken 10 ms apart. */
        rig.batch("a", 1, 100, 100);
        rig.batch("b", 1, 110, 600);
        assert.deepEqual(rig.results.map(r => [r.at, r.t]), [[600, 110]]);
    });

    test("Times measured by Time_Between and Time_In_State: sample timestamps", () => {
        const rig = new Rig({ ct: rule({ Kind: "Time_Between", Inputs: { b: M("b") } }) });
        rig.batch("b", false, 0, 50);
        rig.batch("b", true, 1000, 1700);
        rig.batch("b", false, 2000, 2050);
        rig.batch("b", true, 3000, 3010);
        assert.deepEqual(tv(rig), [[3000, 2]]);
    });

    test("a result that does not carry a later timestamp than the one before is logged once", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) }, { sources: { a: source("c1"), b: source("c2") } });
        /* c1 stamps on arrival, c2's payloads carry a clock 5 s behind. */
        rig.sample("a", 1, 10000).end();
        rig.batch("b", 1, 5100, 10100);
        rig.batch("a", 2, 10200);
        rig.batch("b", 2, 5300, 10300);
        rig.batch("b", 3, 5400, 10400);
        assert.deepEqual(rig.results.map(r => r.t), [5100, 10200, 5300, 5400]);
        assert.deepEqual(rig.logs.filter(l => /later/.test(l)), ["device: a result of s does not carry a later timestamp than the one before"]);
    });

    test("Wait: the Edge Agent's clock", () => {
        const rig = new Rig({ s: SUM({ On: "Change", Wait: 100 }) });
        rig.sample("a", 0, 0).sample("b", 0, 0).end();
        /* The source stamps the sample 5 s in the past. */
        rig.batch("a", 1, 5000, 10000);
        rig.to(10099);
        assert.equal(rig.results.length, 1);
        rig.to(10100);
        assert.deepEqual(rig.results.map(r => [r.at, r.t]), [[0, 0], [10100, 5000]]);
    });

    test("Stale_After: the Edge Agent's clock, from the arrival of the last sample", () => {
        const rig = new Rig({ s: rule({ Kind: "Scale", Inputs: { x: M("x") }, Stale_After: 1000 }) },
            { sources: { x: source("plc", true, 500) } }, 3_700_000);
        /* Taken an hour earlier by the source's clock. */
        rig.batch("x", 1, 101_000, 3_701_000);
        rig.to(3_701_999);
        assert.equal(rig.results.length, 1);
        rig.to(3_702_000);
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[101_000, 1], [3_702_000, null]]);
    });

    test("Interval ticks and their timestamps: the Edge Agent's clock", () => {
        const rig = new Rig({ s: rule({ Kind: "Scale", Inputs: { x: M("x") }, Trigger: { On: "Interval", Every: 1000 } }) });
        rig.batch("x", 1, 99_000, 500);
        rig.to(1000);
        assert.deepEqual(tv(rig), [[1000, 1]]);
    });

    test("Window boundaries, membership and timestamps: the Edge Agent's clock", () => {
        const rig = new Rig({ w: rule({ Kind: "Window", Inputs: { x: M("x") }, Function: "Samples", Period: 1000 }, "UInt32") });
        rig.batch("x", 1, 99_000, 500);
        rig.batch("x", 1, 99_100, 1500);
        rig.batch("x", 1, 50, 1600);
        rig.to(2000);
        assert.deepEqual(tv(rig), [[2000, 1]]);
    });
});

describe("the timestamp of a result (section 8.1)", () => {
    test("A Change or All run: the newest timestamp among the samples that caused the run", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) });
        rig.sample("a", 1, 400).sample("b", 1, 300).end();
        rig.batch("a", 2, 500);
        assert.deepEqual(rig.results.map(r => r.t), [400, 500]);
    });

    test("A held input with a timestamp from another clock can't set the result's time", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) });
        rig.batch("a", 1, 900_000);
        rig.batch("b", 1, 1000);
        rig.batch("b", 2, 2000);
        assert.deepEqual(rig.results.map(r => r.t), [1000, 2000]);
    });

    test("An Interval run: the tick time", () => {
        const rig = new Rig({ s: SUM({ On: "Interval", Every: 500 }) }, { offset: 100 });
        rig.sample("a", 1, 10).sample("b", 1, 10).end();
        rig.to(700);
        assert.deepEqual(rig.results.map(r => [r.at, r.t]), [[600, 500]]);
    });

    test("A Window: the end of the window", () => {
        const rig = new Rig({ w: rule({ Kind: "Window", Inputs: { x: M("x") }, Function: "Max", Period: 500 }) });
        rig.batch("x", 1, 10);
        rig.to(1000);
        assert.deepEqual(rig.results.map(r => r.t), [1000]);
    });

    test("Count, Time_Between, Time_In_State: the sample that completed the change", () => {
        const rig = new Rig({ n: rule({ Kind: "Count", Inputs: { b: M("b") } }, "UInt32") });
        rig.batch("b", false, 10, 15);
        rig.batch("b", true, 20, 27);
        assert.deepEqual(rig.results.map(r => r.t), [10, 20]);
    });

    test("A null caused by a failed reading: the arrival time of that reading", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) });
        rig.sample("a", 1, 10).sample("b", 1, 10).end();
        rig.invalid("b", "not a number", 777).end();
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[10, 2], [777, null]]);
    });

    test("A null caused by staleness: the Edge Agent's clock when it was detected", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }, { Stale_After: 1000 }) },
            { sources: { a: source("plc", true, 500) } });
        rig.sample("a", 1, 10).sample("b", 1, 10).end();
        rig.to(5000);
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[10, 2], [1010, null]]);
    });

    test("A null caused by a connection going down: the Edge Agent's clock when it was seen to be down", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) }, { sources: { a: source("plc") } });
        rig.sample("a", 1, 10).sample("b", 1, 10).end();
        rig.invalid("a", CONNECTION_DOWN, 4321).end();
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[10, 2], [4321, null]]);
    });
});

describe("null (section 8.3)", () => {
    test("missing: an input with no sample since the device started", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) });
        rig.batch("a", 1, 0);
        rig.resume();
        assert.deepEqual(rig.results.map(r => [r.value, r.reason]), [[null, "input b has had no value"]]);
        assert.deepEqual(rig.logs, ["device: s is null: input b has had no value"]);
    });

    test("invalid: its last reading failed, until its next good sample", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) });
        rig.sample("a", 1, 0).sample("b", 1, 0).end();
        rig.invalid("a", "the value can't be converted", 100).end();
        rig.batch("b", 2, 200);
        rig.batch("a", 1, 300);
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[0, 2], [100, null], [300, 3]]);
        assert.equal(rig.results[1].reason, "input a is invalid: the value can't be converted");
    });

    test("stale: only on a polled connection", () => {
        const rig = new Rig({ s: rule({ Kind: "Scale", Inputs: { x: M("x") }, Stale_After: 100 }) },
            { sources: { x: source("opc", false) } });
        rig.batch("x", 1, 0);
        rig.to(100000);
        assert.deepEqual(rig.values(), [1]);
    });

    test("a reading that produces no value is not a sample and does not make the input invalid", () => {
        const rig = new Rig({ s: rule({ Kind: "Scale", Inputs: { x: M("x") } }) });
        rig.batch("x", 1, 0);
        rig.batch("x", null, 10);
        rig.batch("x", undefined, 20);
        assert.deepEqual(rig.values(), [1]);
    });

    test("a value that does not suit the declared type, or is not finite, is a failed reading", () => {
        const rig = new Rig({ s: rule({ Kind: "Scale", Inputs: { x: M("x") } }, "Double", { x: { type: "Double" } }) });
        rig.batch("x", 1, 0);
        rig.batch("x", "text", 10);
        rig.batch("x", 2, 20);
        rig.batch("x", Infinity, 30);
        assert.deepEqual(rig.results.map(r => [r.value, r.reason]), [
            [1, undefined],
            [null, "input x is invalid: a string, not a number"],
            [2, undefined],
            [null, "input x is invalid: not a finite number"],
        ]);
    });

    test("a sample older than the newest is ignored and logged once", () => {
        const rig = new Rig({ s: rule({ Kind: "Scale", Inputs: { x: M("x") } }) });
        rig.batch("x", 1, 100);
        rig.batch("x", 2, 50, 110);
        rig.batch("x", 3, 60, 120);
        assert.deepEqual(rig.values(), [1]);
        assert.deepEqual(rig.logs, ["device: a sample of x older than the newest is ignored"]);
    });

    test("a result that does not fit the declared type is null and the reason is logged", () => {
        const rig = new Rig({ n: rule({ Kind: "Scale", Inputs: { x: M("x") }, Scale: 0.5 }, "Int16") });
        rig.batch("x", 4, 0);
        rig.batch("x", 5, 10);
        assert.deepEqual(rig.results.map(r => [r.value, r.reason]), [
            [2, undefined],
            [null, "the result 2.5 can't be published as Int16: it is not a whole number"],
        ]);
    });

    test("the same reason is logged once until the metric recovers", () => {
        const rig = new Rig({ s: rule({ Kind: "Scale", Inputs: { x: M("x") } }) });
        rig.batch("x", 1, 0);
        rig.invalid("x", "read failed", 10).end();
        rig.invalid("x", "read failed", 20).end();
        rig.batch("x", 2, 30);
        rig.invalid("x", "read failed", 40).end();
        assert.deepEqual(rig.logs, [
            "device: s is null: input x is invalid: read failed",
            "device: s is null: input x is invalid: read failed",
        ]);
        assert.deepEqual(rig.values(), [1, null, 2, null]);
    });

    test("a static input is a constant: it never causes a calculation and is never stale", () => {
        const rig = new Rig({
            s: rule({ Kind: "Formula", Inputs: { x: M("x"), k: M("K") }, Formula: "x * k", Stale_After: 100 },
                "Double", { k: { type: "Double", static: true, value: 3 } }),
        }, { sources: { x: source("plc", true, 50) } });
        rig.batch("x", 2, 0);
        rig.batch("x", 2, 50);
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[0, 6]]);
    });

    test("simulated inputs mark the result with the run of the newest simulated input", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) });
        rig.engine.sample("a", 1, 10n, 10n, { simulated: true, run_id: "r1" });
        rig.engine.sample("b", 1, 20n, 20n, { simulated: true, run_id: "r2" });
        const out = rig.engine.end_batch();
        assert.equal(out[0].simulated, true);
        assert.equal(out[0].run_id, "r2");
    });
});

describe("groups (section 7.4)", () => {
    const joint = (n: number, extra: Record<string, unknown> = {}) => rule({
        Kind: "Scale", Inputs: { x: M(`j${n}`) }, Scale: 2,
        Group: "Joints", Trigger: { On: "Change", Wait: 20 }, ...extra,
    });

    test("every member is calculated from one set of inputs and published together with one timestamp", () => {
        const rig = new Rig({ a1: joint(1), a2: joint(2), a3: joint(3) });
        rig.sample("j1", 1, 0).sample("j2", 1, 1).sample("j3", 1, 2).end();
        assert.deepEqual(rig.results.map(r => [r.metric, r.t, r.value]), [["a1", 2, 2], ["a2", 2, 2], ["a3", 2, 2]]);
    });

    test("when any member's value changes, every member is published", () => {
        const rig = new Rig({ a1: joint(1), a2: joint(2) });
        rig.sample("j1", 1, 0).sample("j2", 1, 0).end();
        rig.fresh();
        rig.batch("j1", 3, 100);
        rig.to(200);
        assert.deepEqual(rig.fresh().map(r => [r.metric, r.t, r.value]), [["a1", 100, 6], ["a2", 100, 2]]);
        rig.batch("j1", 3, 300);
        rig.to(400);
        assert.deepEqual(rig.fresh(), []);
    });

    test("a member whose inputs are invalid is null in every set, and the others carry their values", () => {
        const rig = new Rig({ a1: joint(1), a2: joint(2) });
        rig.sample("j1", 1, 0).sample("j2", 1, 0).end();
        rig.invalid("j2", "read failed", 50).end();
        rig.batch("j1", 2, 100);
        rig.to(200);
        rig.batch("j1", 3, 300);
        rig.to(400);
        assert.deepEqual(rig.results.map(r => [r.metric, r.t, r.value]), [
            ["a1", 0, 2], ["a2", 0, 2],
            ["a1", 50, 2], ["a2", 50, null],
            ["a1", 100, 4], ["a2", 100, null],
            ["a1", 300, 6], ["a2", 300, null],
        ]);
    });

    test("a member whose rule has a problem is a null in the set and adds no inputs", () => {
        const rig = new Rig({ a1: joint(1), a2: joint(2, { Scale: "two" }) });
        rig.batch("j1", 1, 0);
        assert.deepEqual(rig.results.map(r => [r.metric, r.value]), [["a1", 2], ["a2", null]]);
        assert.match(rig.results[1].reason!, /the rule has a problem: Scale: Scale must be a number/);
        assert.deepEqual(rig.engine.input_ids(), ["j1"]);
    });

    test("a member that disagrees on the trigger gives null, and the first member in name order wins", () => {
        const rig = new Rig({ a1: joint(1), a2: joint(2, { Trigger: { On: "Change" } }) });
        rig.batch("j1", 1, 0);
        assert.deepEqual(rig.results.map(r => [r.metric, r.value]), [["a1", 2], ["a2", null]]);
        assert.equal(rig.results[1].reason, "its Trigger or Stale_After differs from a1, the first member of group Joints");
        assert.match(rig.logs.join("\n"), /a2 is null: its Trigger or Stale_After differs/);
    });

    test("a group with more than one input and no trigger is null", () => {
        const rig = new Rig({
            a1: rule({ Kind: "Scale", Inputs: { x: M("j1") }, Group: "G" }),
            a2: rule({ Kind: "Scale", Inputs: { x: M("j2") }, Group: "G" }),
        });
        rig.batch("j1", 1, 0);
        rig.resume();
        assert.deepEqual(rig.values(), [null, null]);
    });

    test("a group under Interval publishes every tick", () => {
        const rig = new Rig({
            a1: joint(1, { Trigger: { On: "Interval", Every: 1000 } }),
            a2: joint(2, { Trigger: { On: "Interval", Every: 1000 } }),
        });
        rig.sample("j1", 1, 0).sample("j2", 1, 0).end();
        rig.to(2000);
        assert.deepEqual(rig.results.map(r => [r.metric, r.t]), [["a1", 1000], ["a2", 1000], ["a1", 2000], ["a2", 2000]]);
    });

    test("six joint angles converted and published as one set from one moment", () => {
        const rules: Record<string, ReturnType<typeof joint>> = {};
        for (let n = 1; n <= 6; n++)
            rules[`Axes/${n}/Angle/Actual`] = rule({
                Kind: "Scale", Inputs: { x: M(`J${n}`) }, Scale: 180 / Math.PI,
                Group: "Joints", Trigger: { On: "Change", Wait: 20 },
            });
        const rig = new Rig(rules, { gather: 10 });
        /* An OPC UA subscription: each joint is its own message, a few
         * ms apart, and joint 6 is still. */
        for (let n = 1; n <= 6; n++) rig.batch(`J${n}`, 0, 0);
        rig.fresh();
        for (let n = 1; n <= 5; n++) rig.batch(`J${n}`, Math.PI / 2, 1000 + n * 3);
        rig.to(1100);
        const set = rig.fresh();
        assert.equal(set.length, 6);
        assert.ok(set.every(r => r.t == 1015));
        assert.deepEqual(set.map(r => Math.round(r.value as number)), [90, 90, 90, 90, 90, 0]);
    });
});

describe("pause and resume (section 11.1)", () => {
    test("samples that arrive while paused become the inputs' values, and nothing runs", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) });
        rig.sample("a", 1, 0).sample("b", 1, 0).end();
        rig.pause();
        rig.batch("a", 5, 100);
        rig.batch("b", 7, 200);
        assert.deepEqual(rig.values(), [2]);
        rig.to(300).resume();
        assert.deepEqual(rig.results.map(r => [r.at, r.t, r.value]), [[0, 0, 2], [300, 200, 12]]);
    });

    test("resume recalculates every rule that keeps no history, and returns the results whether or not they changed", () => {
        const rig = new Rig({
            s: rule({ Kind: "Scale", Inputs: { x: M("x") } }),
            n: rule({ Kind: "Count", Inputs: { b: M("b") } }, "UInt32"),
            w: rule({ Kind: "Window", Inputs: { x: M("x") }, Function: "Mean", Period: 1000 }),
        });
        rig.batch("x", 1, 0);
        rig.batch("b", false, 0);
        rig.pause().to(100).resume();
        /* The Count keeps its history, so only the Scale is returned. */
        assert.deepEqual(rig.fresh().map(r => [r.metric, r.value]), [["s", 1], ["n", 0], ["s", 1]]);
    });

    test("no timer runs while paused: no Interval result, and Count does not count", () => {
        const rig = new Rig({
            i: rule({ Kind: "Scale", Inputs: { x: M("x") }, Trigger: { On: "Interval", Every: 1000 } }),
            n: rule({ Kind: "Count", Inputs: { b: M("b") } }, "UInt32"),
        });
        rig.batch("x", 1, 0);
        rig.batch("b", false, 0);
        rig.pause();
        rig.batch("b", true, 500);
        rig.to(5000);
        rig.batch("b", false, 5100);
        rig.batch("b", true, 5200);
        rig.resume();
        rig.to(6500);
        rig.batch("b", false, 6600);
        rig.batch("b", true, 6700);
        assert.deepEqual(rig.results.map(r => [r.metric, r.t, r.value]), [
            ["n", 0, 0],
            ["i", 0, 1],
            ["i", 6000, 1],
            ["n", 6700, 1],
        ]);
    });

    test("the time without a sample while paused does not count towards Stale_After", () => {
        const rig = new Rig({ s: rule({ Kind: "Scale", Inputs: { x: M("x") }, Stale_After: 1000 }) },
            { sources: { x: source("plc", true, 500) } });
        rig.batch("x", 1, 0);
        rig.to(600).pause().to(10000).resume();
        rig.to(10399);
        assert.deepEqual(rig.results.map(r => [r.at, r.value]), [[0, 1], [10000, 1]]);
        rig.to(10400);
        assert.deepEqual(rig.results.map(r => [r.at, r.value]), [[0, 1], [10000, 1], [10400, null]]);
    });

    test("an input on a connection that is down at the birth gives null in the birth", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) }, { sources: { a: source("c1"), b: source("c2") } });
        rig.sample("a", 1, 0).sample("b", 1, 0).end();
        rig.pause();
        rig.invalid("b", CONNECTION_DOWN, 100);
        rig.to(200).resume();
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[0, 2], [200, null]]);
    });

    test("a null in the birth is not sent again", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) });
        rig.batch("a", 1, 0);
        rig.resume();
        rig.batch("a", 2, 100);
        assert.deepEqual(rig.values(), [null]);
    });

    test("a wait in progress is abandoned, and its held samples become the inputs' values", () => {
        const rig = new Rig({ s: SUM({ On: "Change", Wait: 100 }) });
        rig.sample("a", 1, 0).sample("b", 1, 0).end();
        rig.batch("a", 5, 1000);
        rig.pause();
        rig.to(2000).resume();
        assert.deepEqual(rig.results.map(r => [r.at, r.t, r.value]), [[0, 0, 2], [2000, 1000, 6]]);
    });
});

describe("snapshot and restore across a reload (section 11)", () => {
    const rules = () => ({
        s: rule({ Kind: "Scale", Inputs: { x: M("a") } }),
        n: rule({ Kind: "Count", Inputs: { b: M("b") } }, "UInt32"),
    });
    function before () {
        const rig = new Rig(rules(), { sources: { a: source("c1"), b: source("c1") } });
        rig.sample("a", 1, 0).sample("b", false, 0).end();
        rig.batch("b", true, 10);
        rig.batch("b", false, 20);
        rig.batch("b", true, 30);
        return rig;
    }

    const cases: [string, (rig: Rig) => void, string][] = [
        ["Another device, or another metric, is edited and the Edge Agent reloads: kept",
            rig => rig.reload({ ...rules(), other: rule({ Kind: "Scale", Inputs: { x: M("x") } }) }), "kept"],
        ["This metric's rule or inputs are edited: start again",
            rig => rig.reload({ ...rules(), n: rule({ Kind: "Count", Inputs: { b: M("b") }, Stale_After: 100000 }, "UInt32") }), "again"],
        ["An input's source changes: start again",
            rig => { rig.opts = { ...rig.opts, sources: { a: source("c1"), b: source("c2") } }; rig.reload(); }, "again"],
        ["A connection the rule does not use is added to the device: kept",
            rig => { rig.opts = { ...rig.opts, sources: { a: source("c1"), b: source("c1"), x: source("c3") } }; rig.reload(); }, "kept"],
        ["The device is renamed, the pod restarts, or a connection is used for the first or last time: start again",
            rig => { rig.engine.stop(); rig.engine = rig.make(true); }, "again"],
    ];
    for (const [row, change, want] of cases)
        test(row, () => {
            const rig = before();
            change(rig);
            rig.fresh();
            rig.to(1000).resume();
            rig.batch("b", false, 1010);
            rig.batch("b", true, 1020);
            const n = rig.fresh().filter(r => r.metric == "n").map(r => r.value);
            assert.deepEqual(n, want == "kept" ? [3] : [0, 1]);
        });

    test("the first birth after a reload carries the values from before it", () => {
        const rig = before();
        rig.reload();
        rig.fresh();
        rig.to(1000).resume();
        assert.deepEqual(rig.fresh().map(r => [r.metric, r.value]), [["s", 1]]);
        assert.deepEqual(rig.engine.published(), { n: 2, s: 1 });
    });

    test("a count carries on from its value, and changes during the reload are not counted", () => {
        const rig = before();
        rig.reload();
        rig.to(1000).resume();
        rig.fresh();
        rig.batch("b", true, 1010);
        rig.batch("b", false, 1020);
        rig.batch("b", true, 1030);
        assert.deepEqual(rig.fresh().map(r => r.value), [3]);
    });

    test("a window in progress during a reload gives null for that window", () => {
        const w = { w: rule({ Kind: "Window", Inputs: { x: M("x") }, Function: "Mean", Period: 1000 }) };
        const rig = new Rig(w);
        rig.batch("x", 4, 100);
        rig.to(2500);
        rig.reload();
        rig.to(2600).resume();
        rig.to(4000);
        assert.deepEqual(tv(rig), [[2000, 4], [3000, null], [4000, 4]]);
    });

    test("a restored input older than the rule's Stale_After is stale", () => {
        const r = { s: rule({ Kind: "Scale", Inputs: { x: M("x") }, Stale_After: 1000 }) };
        const rig = new Rig(r, { sources: { x: source("plc", true, 500) } });
        rig.batch("x", 1, 0);
        rig.to(1500);
        rig.reload();
        rig.to(1600).resume();
        /* The null is already published, so the birth carries it and
         * nothing more. */
        assert.deepEqual(rig.results.map(r => [r.at, r.value]), [[0, 1], [1000, null], [1600, null]]);
    });

    test("a starting connection keeps the values carried over, so a birth carries results from them", () => {
        const rig = new Rig({ s: SUM({ On: "Change" }) }, { sources: { a: source("c1"), b: source("c2") } });
        rig.sample("a", 1, 0).end();
        rig.sample("b", 2, 0).end();
        rig.reload();
        /* c1 reports first and the device is born. c2 is still starting
         * and reports later. */
        rig.to(500).batch("a", 1, 500);
        rig.resume();
        rig.batch("b", 3, 900);
        assert.deepEqual(rig.results.map(r => [r.at, r.value]), [[0, 3], [500, 3], [900, 4]]);
    });

    test("a snapshot taken after stop is still usable, and stop cancels every timer", () => {
        const rig = new Rig({ i: rule({ Kind: "Scale", Inputs: { x: M("x") }, Trigger: { On: "Interval", Every: 100 } }) });
        rig.batch("x", 1, 0);
        rig.engine.stop();
        assert.equal(rig.clock.pending, 0);
        assert.equal(rig.engine.snapshot().rules.i.inputs.x.value, 1);
    });
});

describe("failure isolation (section 10)", () => {
    test("a rule that fails to compile does not stop the others, and its metric is null in the birth", () => {
        const rig = new Rig({
            bad: rule({ Kind: "Scale", Inputs: { x: M("x") }, Scale: "oops" }),
            good: rule({ Kind: "Scale", Inputs: { x: M("x") }, Scale: 2 }),
        });
        rig.batch("x", 1, 0);
        rig.resume();
        assert.deepEqual(rig.results.map(r => [r.metric, r.value]), [["good", 2], ["bad", null], ["good", 2]]);
        assert.match(rig.logs[0], /bad is null: the rule has a problem: Scale: Scale must be a number/);
    });

    test("an exception in on_results does not stop the engine", () => {
        const logs: string[] = [];
        const rig = new Rig({ i: rule({ Kind: "Scale", Inputs: { x: M("x") }, Trigger: { On: "Interval", Every: 100 } }) },
            { on_results: () => { throw new Error("publish failed"); }, log: l => logs.push(l) });
        rig.batch("x", 1, 0);
        rig.to(350);
        assert.equal(logs.length, 3);
        assert.match(logs[0], /publishing derived results failed: publish failed/);
    });
});

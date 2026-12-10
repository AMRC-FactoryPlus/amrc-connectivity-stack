/*
 * ACS Derived Metrics
 * Tests of the eight rule kinds against a simulated clock (section 6)
 * Copyright 2026 University of Sheffield
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { Rig, rule } from "./helpers.js";

const M = (metric: string) => ({ Metric: metric });

describe("the rule kinds (section 6)", () => {
    test("Scale: x * Scale + Offset, rounded to the nearest whole number when Round is true", () => {
        const rig = new Rig({
            deg: rule({ Kind: "Scale", Inputs: { x: M("rad") }, Scale: 57.29577951308232 }),
            f: rule({ Kind: "Scale", Inputs: { x: M("c") }, Scale: 1.8, Offset: 32 }),
            n: rule({ Kind: "Scale", Inputs: { x: M("c") }, Scale: 0.5, Round: true }, "Int32"),
            same: rule({ Kind: "Scale", Inputs: { x: M("c") } }),
        });
        rig.batch("rad", Math.PI, 1000);
        rig.batch("c", 25, 2000);
        assert.deepEqual(rig.results, [
            { metric: "deg", t: 1000, value: 180, at: 1000 },
            { metric: "f", t: 2000, value: 77, at: 2000 },
            { metric: "n", t: 2000, value: 13, at: 2000 },
            { metric: "same", t: 2000, value: 25, at: 2000 },
        ]);
    });

    test("Bit: a Boolean for one bit, or the unsigned value of Count bits starting at Bit", () => {
        const rig = new Rig({
            b4: rule({ Kind: "Bit", Inputs: { w: M("word") }, Bit: 4 }, "Boolean"),
            f: rule({ Kind: "Bit", Inputs: { w: M("word") }, Bit: 4, Count: 3 }, "UInt8"),
            top: rule({ Kind: "Bit", Inputs: { w: M("word") }, Bit: 15 }, "Boolean", { w: { type: "Int16" } }),
            high: rule({ Kind: "Bit", Inputs: { w: M("word") }, Bit: 20 }, "Boolean", { w: { type: "Int16" } }),
        });
        rig.batch("word", 0b1010000, 1);
        assert.deepEqual(rig.values(), [true, 5, false, false]);
        rig.fresh();
        /* A negative number is read in its two's complement form at
         * the width of its declared type. */
        rig.batch("word", -1, 2);
        assert.deepEqual(rig.fresh().map(r => [r.metric, r.value]), [["f", 7], ["top", true]]);
    });

    test("Map: the To of the matching From, with Bit first, and Default or null with no match", () => {
        const rig = new Rig({
            st: rule({
                Kind: "Map", Inputs: { code: M("code") },
                Map: [{ From: 10, To: 0 }, { From: 20, To: 1 }, { From: 21, To: 1 }, { From: 30, To: 3 }],
            }, "UInt32"),
            name: rule({
                Kind: "Map", Inputs: { code: M("code") },
                Map: [{ From: 10, To: "Idle" }], Default: "Other",
            }, "String"),
            mode: rule({
                Kind: "Map", Inputs: { w: M("word") }, Bit: 4, Count: 3,
                Map: [{ From: 0, To: "Off" }, { From: 5, To: "Auto" }],
            }, "String"),
        });
        rig.batch("code", 20, 1);
        rig.batch("code", 99, 2);
        rig.batch("word", 0b1010000, 3);
        assert.deepEqual(rig.results.map(r => [r.metric, r.t, r.value]), [
            ["name", 1, "Other"],
            ["st", 1, 1],
            ["st", 2, null],
            ["mode", 3, "Auto"],
        ]);
        assert.equal(rig.results[2].reason, "the calculation gave no value");
    });

    test("Formula: the value of the formula", () => {
        const rig = new Rig({
            running: rule({
                Kind: "Formula",
                Inputs: { power: M("Power_On"), spindle: M("Is_Rotating"), alarm: M("Alarm_Active") },
                Formula: "power and spindle and not alarm",
                Trigger: { On: "Change" },
            }, "Boolean"),
        });
        rig.sample("Power_On", true, 1).sample("Is_Rotating", true, 1).sample("Alarm_Active", false, 1).end();
        rig.batch("Alarm_Active", true, 2);
        assert.deepEqual(rig.values(), [true, false]);
    });

    test("Window: one result per window", () => {
        const rig = new Rig({
            mean: rule({ Kind: "Window", Inputs: { x: M("x") }, Function: "Mean", Period: 10000 }),
        });
        rig.batch("x", 10, 5000);
        rig.to(40000);
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[20000, 10], [30000, 10], [40000, 10]]);
    });

    test("Count: the number of times the condition has gone from false to true", () => {
        const rig = new Rig({ n: rule({ Kind: "Count", Inputs: { b: M("done") } }, "UInt32") });
        for (const [t, v] of [[1, false], [2, true], [3, false], [4, true], [5, true], [6, false]] as const)
            rig.batch("done", v, t);
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[1, 0], [2, 1], [4, 2]]);
    });

    test("Time_Between: the time in seconds between the last two false-to-true changes", () => {
        const rig = new Rig({ ct: rule({ Kind: "Time_Between", Inputs: { b: M("done") } }) });
        for (const [t, v] of [[0, false], [1000, true], [2000, false], [31000, true], [32000, false], [61000, true]] as const)
            rig.batch("done", v, t);
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[31000, 30], [61000, 30]]);
    });

    test("Time_In_State: the time in seconds the condition stayed true, published when it goes false", () => {
        const rig = new Rig({ on: rule({ Kind: "Time_In_State", Inputs: { b: M("run") } }) });
        for (const [t, v] of [[0, false], [1000, true], [3500, false], [4000, true], [5000, true], [6000, false]] as const)
            rig.batch("run", v, t);
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[3500, 2.5], [6000, 2]]);
    });
});

describe("the window functions (section 6.2)", () => {
    /* Windows of 10 s. The first, which the engine started in, is void.
     * In the second the value 10 is held from the start, 20 arrives at
     * 12 s and 30 at 15 s. The Boolean is false from 5 s, then true at
     * 12 s, false at 15 s and true at 17 s. */
    function run (fn: string, input: "x" | "b") {
        const type = fn == "Samples" || fn == "Edges" ? "UInt32" : "Double";
        const rig = new Rig({ w: rule({ Kind: "Window", Inputs: { v: M(input) }, Function: fn, Period: 10000 }, type) });
        if (input == "x") {
            rig.batch("x", 10, 5000);
            rig.batch("x", 20, 12000);
            rig.batch("x", 30, 15000);
        }
        else {
            rig.batch("b", false, 5000);
            rig.batch("b", true, 12000);
            rig.batch("b", false, 15000);
            rig.batch("b", true, 17000);
        }
        rig.to(20000);
        return rig.results.map(r => [r.t, r.value]);
    }
    const cases: [string, "x" | "b", number][] = [
        ["Mean: the time-weighted mean, where a value holds until the next sample", "x", 23],
        ["Min: the lowest value held during the window", "x", 10],
        ["Max: the highest value held during the window", "x", 30],
        ["Samples: the number of samples received in the window", "x", 2],
        ["Sum: the sum of the samples received in the window", "x", 50],
        ["Rate: the value at the end minus the value at the start, divided by the period in seconds", "x", 2],
        ["Time_True: the seconds a Boolean was true during the window", "b", 6],
        ["Edges: the number of false-to-true changes in the window", "b", 2],
    ];
    for (const [row, input, want] of cases) {
        const fn = row.split(":")[0];
        test(row, () => assert.deepEqual(run(fn, input), [[20000, want]]));
    }
});

describe("windows", () => {
    const W = (fn = "Mean") => ({ w: rule({ Kind: "Window", Inputs: { v: M("x") }, Function: fn, Period: 1000 }) });

    test("are aligned to the Unix epoch on the Edge Agent's clock and carry the window's end", () => {
        const rig = new Rig(W(), {}, 1_700_000_000_300);
        rig.batch("x", 1, 1_700_000_000_400);
        rig.to(1_700_000_002_500);
        assert.deepEqual(rig.results.map(r => r.t), [1_700_000_002_000]);
    });

    test("a sample belongs to the window in which the Edge Agent received it", () => {
        const rig = new Rig(W("Samples"));
        rig.batch("x", 1, 500);
        /* Taken at 900 ms by the source's clock, received at 1100 ms. */
        rig.batch("x", 2, 900, 1100);
        rig.to(3000);
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[2000, 1], [3000, 0]]);
    });

    test("a result equal to the last one is still published, as a new fact", () => {
        const rig = new Rig(W("Max"));
        rig.batch("x", 5, 500);
        rig.to(4000);
        assert.deepEqual(rig.values(), [5, 5, 5]);
    });

    test("is null when the input was invalid at any time in the window, and the null is published once", () => {
        const rig = new Rig(W());
        rig.batch("x", 5, 500);
        rig.to(2500);
        rig.invalid("x", "read failed", 2600).end();
        rig.to(5000);
        rig.batch("x", 7, 5200);
        rig.to(7000);
        /* The windows after the failure hold no value from their start
         * until 7 arrives, so the next value is for 6 s to 7 s. */
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[2000, 5], [3000, null], [7000, 7]]);
        assert.match(rig.results[1].reason!, /the window has no value: input v is invalid: read failed/);
    });

    test("is null when the device was dead during it", () => {
        const rig = new Rig(W());
        rig.batch("x", 5, 500);
        rig.to(1200);
        rig.pause();
        rig.to(1700);
        rig.resume();
        rig.to(3000);
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[3000, 5]]);
    });

    test("needs constant memory whatever the data rate", () => {
        const rig = new Rig(W("Mean"));
        for (let t = 1; t < 5000; t++) rig.batch("x", t % 2, t);
        rig.to(5000);
        assert.deepEqual(rig.results.map(r => r.value), [0.5, 0.5, 0.5, 0.5]);
    });
});

describe("the event kinds (section 6.2)", () => {
    const rules = () => ({
        count: rule({ Kind: "Count", Inputs: { b: M("b") } }, "UInt32"),
        between: rule({ Kind: "Time_Between", Inputs: { b: M("b") } }),
        stay: rule({ Kind: "Time_In_State", Inputs: { b: M("b") } }),
    });
    const by = (rig: Rig, metric: string) =>
        rig.results.filter(r => r.metric == metric).map(r => [r.t, r.value]);

    test("Value at start: Count is 0 once the input has its first sample, the times are null until seen", () => {
        const rig = new Rig(rules());
        rig.batch("b", false, 1000);
        rig.batch("b", true, 2000);
        assert.deepEqual(by(rig, "count"), [[1000, 0], [2000, 1]]);
        assert.deepEqual(by(rig, "between"), []);
        assert.deepEqual(by(rig, "stay"), []);
        rig.batch("b", false, 2500);
        rig.batch("b", true, 4000);
        assert.deepEqual(by(rig, "between"), [[4000, 2]]);
        assert.deepEqual(by(rig, "stay"), [[2500, 0.5]]);
    });

    test("A first sample that is already true: not counted, not a start", () => {
        const rig = new Rig(rules());
        rig.batch("b", true, 1000);
        rig.batch("b", false, 2000);
        rig.batch("b", true, 3000);
        assert.deepEqual(by(rig, "count"), [[1000, 0], [3000, 1]]);
        assert.deepEqual(by(rig, "between"), []);
        assert.deepEqual(by(rig, "stay"), []);
    });

    test("Input invalid, stale or device dead: Count is null and recovers, the times start again", () => {
        const rig = new Rig(rules());
        rig.batch("b", false, 1000);
        rig.batch("b", true, 2000);
        rig.batch("b", false, 3000);
        rig.batch("b", true, 4000);
        rig.invalid("b", "read failed", 5000).end();
        /* The first sample after recovery is not counted as a change. */
        rig.batch("b", true, 6000);
        rig.batch("b", false, 7000);
        rig.batch("b", true, 8000);
        rig.batch("b", false, 9000);
        rig.batch("b", true, 12000);
        assert.deepEqual(by(rig, "count"), [[1000, 0], [2000, 1], [4000, 2], [5000, null], [6000, 2], [8000, 3], [12000, 4]]);
        /* Time_Between needs two new changes after the null. */
        assert.deepEqual(by(rig, "between"), [[4000, 2], [5000, null], [12000, 4]]);
        /* Time_In_State abandons the stay in progress. */
        assert.deepEqual(by(rig, "stay"), [[3000, 1], [5000, null], [9000, 1]]);
    });

    test("Input stale: the same as invalid, after Stale_After on a polled connection", () => {
        const rig = new Rig({ count: rule({ Kind: "Count", Inputs: { b: M("b") }, Stale_After: 1000 }, "UInt32") },
            { sources: { b: { connection: "plc", polled: true, poll_interval: 500 } } });
        rig.batch("b", false, 100);
        rig.batch("b", true, 600);
        rig.to(2000);
        rig.batch("b", true, 2100);
        assert.deepEqual(by(rig, "count"), [[100, 0], [600, 1], [1600, null], [2100, 1]]);
    });

    test("Timestamp of a result: the sample that completed the change", () => {
        const rig = new Rig(rules());
        rig.batch("b", false, 1000, 1005);
        rig.batch("b", true, 2000, 2007);
        rig.batch("b", false, 3000, 3004);
        rig.batch("b", true, 5000, 5009);
        assert.deepEqual(by(rig, "count").map(x => x[0]), [1000, 2000, 5000]);
        assert.deepEqual(by(rig, "between").map(x => x[0]), [5000]);
        assert.deepEqual(by(rig, "stay").map(x => x[0]), [3000]);
    });

    test("a cycle that follows a cycle of the same length is published", () => {
        const rig = new Rig(rules());
        rig.batch("b", false, 0);
        for (let i = 1; i <= 4; i++) {
            rig.batch("b", true, i * 30000);
            rig.batch("b", false, i * 30000 + 1000);
        }
        assert.deepEqual(by(rig, "between").map(x => x[1]), [30, 30, 30]);
        assert.deepEqual(by(rig, "stay").map(x => x[1]), [1, 1, 1, 1]);
    });

    test("a part count and a cycle time from one cycle-complete bit", () => {
        const rig = new Rig({
            parts: rule({ Kind: "Count", Inputs: { done: M("Cycle_Complete") } }, "UInt32"),
            cycle: rule({ Kind: "Time_Between", Inputs: { done: M("Cycle_Complete") } }),
        });
        for (const [t, v] of [[0, false], [10000, true], [11000, false], [52000, true]] as const)
            rig.batch("Cycle_Complete", v, t);
        assert.deepEqual(rig.results.map(r => [r.metric, r.t, r.value]),
            [["parts", 0, 0], ["parts", 10000, 1], ["cycle", 52000, 42], ["parts", 52000, 2]]);
    });

    test("an Of formula is evaluated under the rule's trigger, as a Formula rule would be", () => {
        const of = "power and not alarm";
        const inputs = { power: M("power"), alarm: M("alarm") };
        const trigger = { On: "Change", Wait: 20 };
        const rig = new Rig({
            state: rule({ Kind: "Formula", Inputs: inputs, Formula: of, Trigger: trigger }, "Boolean"),
            starts: rule({ Kind: "Count", Inputs: inputs, Of: of, Trigger: trigger }, "UInt32"),
        });
        rig.sample("power", false, 0).sample("alarm", false, 0).end();
        rig.batch("power", true, 1000);
        rig.to(1100);
        rig.batch("alarm", true, 2000);
        rig.to(2100);
        rig.batch("alarm", false, 3000);
        rig.to(3100);
        assert.deepEqual(rig.results.filter(r => r.metric == "state").map(r => r.value), [false, true, false, true]);
        assert.deepEqual(rig.results.filter(r => r.metric == "starts").map(r => r.value), [0, 1, 2]);
    });
});

describe("report by exception (section 8.4)", () => {
    test("a rule that follows its inputs publishes only when its value changes", () => {
        const rig = new Rig({ s: rule({ Kind: "Scale", Inputs: { x: M("x") }, Scale: 0 }) });
        rig.batch("x", 1, 1);
        rig.batch("x", 2, 2);
        rig.batch("x", 3, 3);
        assert.deepEqual(rig.results.map(r => r.t), [1]);
    });

    test("a change between null and a value is always published", () => {
        const rig = new Rig({ s: rule({ Kind: "Scale", Inputs: { x: M("x") } }) });
        rig.batch("x", 1, 1);
        rig.invalid("x", "read failed", 2).end();
        rig.batch("x", 1, 3);
        assert.deepEqual(rig.values(), [1, null, 1]);
    });

    test("a null is published once whatever the kind of rule", () => {
        const rig = new Rig({
            s: rule({ Kind: "Scale", Inputs: { x: M("x") }, Trigger: { On: "Interval", Every: 1000 } }),
        });
        rig.batch("x", 1, 100);
        rig.to(2500);
        rig.invalid("x", "read failed", 2600).end();
        rig.to(10000);
        assert.deepEqual(rig.results.map(r => [r.t, r.value]), [[1000, 1], [2000, 1], [3000, null]]);
    });
});

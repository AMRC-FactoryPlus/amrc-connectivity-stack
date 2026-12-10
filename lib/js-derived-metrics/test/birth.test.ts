/*
 * ACS Derived Metrics
 * What a birth carries for rules that keep history, and input states
 * Copyright 2026 University of Sheffield
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { CONNECTION_DOWN } from "../lib/types.js";
import { Rig, rule, source } from "./helpers.js";

/* Section 8.3 and 11.1 of the design. resume() recalculates only the
 * rules that keep no history, so the Edge Agent fills the birth of a
 * stateful rule with birth_value(). */
describe("birth_value and input_status", () => {
    const count = () => rule({ Kind: "Count", Inputs: { x: { Metric: "x" } } }, "UInt32");

    test("an input with no sample is missing, and the count is null in the birth", () => {
        const r = new Rig({ C: count() }, { paused: true });
        assert.equal(r.engine.input_status("x"), "missing");
        r.resume();
        assert.equal(r.engine.birth_value("C"), null);
        assert.equal(r.engine.input_status("nope"), undefined);
    });

    test("a count carries its last value into the birth after a death", () => {
        const r = new Rig({ C: count() });
        r.batch("x", false, 10).batch("x", true, 20).batch("x", false, 30).batch("x", true, 40);
        assert.deepEqual(r.values("C"), [0, 1, 2]);
        r.pause();
        r.resume();
        assert.equal(r.engine.input_status("x"), "ok");
        assert.equal(r.engine.birth_value("C"), 2);
    });

    test("an input whose connection is down makes the birth value null", () => {
        const r = new Rig({ C: count() }, { sources: { x: source("plc", false) } });
        r.batch("x", false, 10).batch("x", true, 20);
        r.pause();
        r.invalid("x", CONNECTION_DOWN, 30);
        r.resume();
        assert.equal(r.engine.input_status("x"), "invalid");
        assert.equal(r.engine.birth_value("C"), null);
    });

    test("an input that is stale at the birth makes the birth value null", () => {
        const r = new Rig({
            C: rule({ Kind: "Count", Inputs: { x: { Metric: "x" } }, Stale_After: 1000 }, "UInt32"),
        }, { sources: { x: source("plc", true, 500) } });
        r.batch("x", false, 10).batch("x", true, 20);
        r.to(5000);
        r.pause();
        r.resume();
        assert.equal(r.engine.birth_value("C"), null);
    });

    test("stateful tells the kinds that keep history", () => {
        const r = new Rig({
            C: count(),
            S: rule({ Kind: "Scale", Inputs: { x: { Metric: "x" } } }),
        });
        assert.equal(r.engine.stateful("C"), true);
        assert.equal(r.engine.stateful("S"), false);
        assert.equal(r.engine.stateful("nope"), false);
    });
});

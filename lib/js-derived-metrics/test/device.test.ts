/*
 * ACS Derived Metrics
 * Tests of the check of every rule of a device (section 13.1)
 * Copyright 2026 University of Sheffield
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { DeviceMetric, DeviceSpec, engine_options, validate_device } from "../lib/device.js";
import { Engine } from "../lib/engine.js";
import { SimClock } from "../lib/sim-clock.js";

const PLC = "11111111-1111-1111-1111-111111111111";
const OPC = "22222222-2222-2222-2222-222222222222";

/* A device with a polled PLC as its first connection and an OPC UA
 * server that reports on change. */
function device (metrics: Record<string, DeviceMetric>): DeviceSpec {
    return {
        metrics: {
            Speed: { type: "Double" },
            Load: { type: "Double", connection: OPC },
            Running: { type: "Boolean" },
            Factor: { type: "Double", value: 2.5 },
            "Device Control/Rebirth": { type: "Boolean" },
            ...metrics,
        },
        connections: {
            [PLC]: { polled: true, poll_interval: 1000, name: "PLC" },
            [OPC]: { polled: false, name: "OPC UA" },
        },
        first_connection: PLC,
    };
}

const D = (rule: Record<string, unknown>, type = "Double"): DeviceMetric => ({ type, derived: JSON.stringify(rule) });

const issues = (list: { metric: string, field: string, message: string }[]) =>
    list.map(i => `${i.metric} ${i.field}: ${i.message}`);

function problems (metrics: Record<string, DeviceMetric>) {
    return issues(validate_device(device(metrics)).problems);
}
function warnings (metrics: Record<string, DeviceMetric>) {
    return issues(validate_device(device(metrics)).warnings);
}

describe("the problems validate_device reports", () => {
    const cases: [string, Record<string, DeviceMetric>, string][] = [
        ["a metric input that does not exist",
            { X: D({ Kind: "Scale", Inputs: { v: { Metric: "Sped" } } }) },
            "X Inputs.v: the device has no metric Sped"],
        ["a metric input that is not read or static",
            { X: D({ Kind: "Scale", Inputs: { v: { Metric: "Y" } } }), Y: D({ Kind: "Scale", Inputs: { v: { Metric: "Speed" } } }) },
            "X Inputs.v: Y is a derived metric, and a rule can't use one"],
        ["a metric input that is one of the Edge Agent's own metrics",
            { X: D({ Kind: "Scale", Inputs: { v: { Metric: "Device Control/Rebirth" } } }) },
            "X Inputs.v: Device Control/Rebirth is one of the Edge Agent's own metrics and can't be an input"],
        ["a metric input that is a connection alert",
            { X: D({ Kind: "Scale", Inputs: { v: { Metric: "Alerts/Connection/PLC" } } }) },
            "X Inputs.v: Alerts/Connection/PLC is one of the Edge Agent's own metrics and can't be an input"],
        ["a type that does not suit the rule",
            { X: D({ Kind: "Scale", Inputs: { v: { Metric: "Running" } } }) },
            "X Inputs.v: a Scale rule needs a number input, and v is a Boolean"],
        ["a direct read that does not resolve to one of the device's connections",
            { X: D({ Kind: "Scale", Inputs: { v: { Address: "40001", Type: "Int16", Connection: "33333333-3333-3333-3333-333333333333" } } }) },
            "X Inputs.v.Connection: the device has no connection 33333333-3333-3333-3333-333333333333"],
        ["group members that disagree",
            {
                A: D({ Kind: "Scale", Inputs: { v: { Metric: "Speed" } }, Group: "G", Trigger: { On: "Change", Wait: 20 } }),
                B: D({ Kind: "Scale", Inputs: { v: { Metric: "Load" } }, Group: "G", Trigger: { On: "Change" } }),
            },
            "B Trigger: the members of group G must agree on Trigger and Stale_After, and this one differs from A"],
        ["a group with more than one input and no Trigger",
            {
                A: D({ Kind: "Scale", Inputs: { v: { Metric: "Speed" } }, Group: "G" }),
                B: D({ Kind: "Scale", Inputs: { v: { Metric: "Load" } }, Group: "G" }),
            },
            "A Trigger: group G has more than one input, so its members must have a Trigger"],
        ["a limit that is exceeded",
            { X: D({ Kind: "Scale", Inputs: { v: { Metric: "Speed" } }, Stale_After: 50 }) },
            "X Stale_After: Stale_After must be 100 or more"],
        ["a problem in the rule itself",
            { X: { type: "Double", derived: "{ not json" } },
            "X : the rule is not valid JSON"],
    ];
    for (const [row, metrics, want] of cases)
        test(row, () => {
            const ps = problems(metrics);
            assert.ok(ps.some(p => p.startsWith(want)), `expected ${want}, got ${JSON.stringify(ps)}`);
        });

    test("more derived metrics than the limit", () => {
        const many: Record<string, DeviceMetric> = {};
        for (let i = 0; i < 501; i++) many[`D${i}`] = D({ Kind: "Scale", Inputs: { v: { Metric: "Speed" } } });
        assert.deepEqual(problems(many), [" : the device has 501 derived metrics, and the limit is 500"]);
    });

    test("a direct read with no Connection on a device with no connection", () => {
        const spec = device({ X: D({ Kind: "Scale", Inputs: { v: { Address: "40001", Type: "Int16" } } }) });
        spec.first_connection = null;
        assert.deepEqual(issues(validate_device(spec).problems),
            ["X Inputs.v: the device has no connection for this direct read to use"]);
    });

    test("a problem with an input is reported once", () =>
        assert.equal(problems({ X: D({ Kind: "Scale", Inputs: { v: { Metric: "Sped" } } }) }).length, 1));

    test("a device whose rules are sound has no problems", () =>
        assert.deepEqual(problems({
            X: D({ Kind: "Formula", Inputs: { s: { Metric: "Speed" }, k: { Metric: "Factor" } }, Formula: "s * k" }),
            Y: D({ Kind: "Bit", Inputs: { w: { Address: "40001", Type: "UInt16", Connection: OPC } }, Bit: 3 }, "Boolean"),
        }), []));

    test("only the device's derived metrics are checked", () =>
        assert.deepEqual(validate_device(device({})), { problems: [], warnings: [] }));
});

describe("the warnings validate_device reports", () => {
    const cases: [string, Record<string, DeviceMetric>, string][] = [
        ["plain Change over inputs on two connections",
            { X: D({ Kind: "Formula", Inputs: { s: { Metric: "Speed" }, l: { Metric: "Load" } }, Formula: "s + l", Trigger: { On: "Change" } }) },
            "X Trigger: the inputs are read through more than one connection, so a plain Change trigger publishes a half-updated result"],
        ["All over an input that is not on a polled connection",
            { X: D({ Kind: "Formula", Inputs: { s: { Metric: "Speed" }, l: { Metric: "Load" } }, Formula: "s + l", Trigger: { On: "All" }, Stale_After: 5000 }) },
            "X Trigger: input l is not on a polled connection"],
        ["a Stale_After shorter than the slowest poll interval among the inputs",
            { X: D({ Kind: "Scale", Inputs: { s: { Metric: "Speed" } }, Stale_After: 500 }) },
            "X Stale_After: Stale_After is shorter than the slowest poll interval of the inputs, 1000 ms"],
        ["the same warnings for the inputs of a group as a whole",
            {
                A: D({ Kind: "Scale", Inputs: { v: { Metric: "Speed" } }, Group: "G", Trigger: { On: "Change" } }),
                B: D({ Kind: "Scale", Inputs: { v: { Metric: "Load" } }, Group: "G", Trigger: { On: "Change" } }),
            },
            "A Trigger: group G: the inputs are read through more than one connection, so a plain Change trigger publishes a half-updated result"],
    ];
    for (const [row, metrics, want] of cases)
        test(row, () => {
            const ws = warnings(metrics);
            assert.ok(ws.some(w => w.startsWith(want)), `expected ${want}, got ${JSON.stringify(ws)}`);
            assert.deepEqual(problems(metrics), []);
        });

    test("a direct read on the polled connection counts as polled", () =>
        assert.deepEqual(warnings({
            X: D({ Kind: "Formula", Inputs: { s: { Metric: "Speed" }, r: { Address: "40002", Type: "Int16" } }, Formula: "s + r", Trigger: { On: "All" }, Stale_After: 3000 }),
        }), []));
});

describe("engine_options", () => {
    test("gives an engine the rules and the source of each input", () => {
        const spec = device({
            X: D({ Kind: "Formula", Inputs: { s: { Metric: "Speed" }, l: { Metric: "Load" } }, Formula: "s + l", Trigger: { On: "Change", Wait: 20 } }),
        });
        const opts = engine_options(spec);
        assert.deepEqual(opts.sources, {
            Speed: { connection: PLC, polled: true, poll_interval: 1000, name: "PLC" },
            Load: { connection: OPC, polled: false, poll_interval: undefined, name: "OPC UA" },
        });
        const clock = new SimClock();
        const engine = new Engine({ ...opts, clock, timers: clock });
        engine.sample("Speed", 1, 0n, 0n);
        engine.sample("Load", 2, 0n, 0n);
        assert.deepEqual(engine.end_batch().map(r => [r.metric, r.value]), [["X", 3]]);
    });
});

describe("an input with a preferred source", () => {
    const X = D({ Kind: "Scale", Inputs: { x: { Metric: "Speed" } }, Scale: 2 });
    const rev = (preferred?: string) => {
        const spec = device({ X });
        if (preferred) spec.metrics.Speed = { ...spec.metrics.Speed, preferred };
        const clock = new SimClock();
        return new Engine({ ...engine_options(spec), clock, timers: clock }).revision("X");
    };

    test("changes the rule's revision when it is added or changed", () => {
        const none = rev();
        const one = rev(`${OPC}\n\n$.q[0]`);
        const other = rev(`${OPC}\n\n$.q[1]`);
        assert.equal(new Set([none, one, other]).size, 3);
        assert.equal(rev(`${OPC}\n\n$.q[0]`), one);
    });

    test("leaves the source the engine is told as the ordinary source", () => {
        const spec = device({ X });
        spec.metrics.Speed = { ...spec.metrics.Speed, preferred: `${OPC}\n\n$.q[0]` };
        const src = engine_options(spec).sources.Speed;
        assert.equal(src.connection, PLC);
        assert.equal(src.polled, true);
    });

    test("can't be read from the Edge Agent's own preferred source metrics", () => {
        const spec = device({
            Y: D({ Kind: "Scale", Inputs: { x: { Metric: "Preferred_Source/stream/In_Use" } }, Scale: 2 }),
        });
        spec.metrics["Preferred_Source/stream/In_Use"] = { type: "Boolean" };
        assert.match(issues(validate_device(spec).problems).join(), /Edge Agent's own metrics/);
    });
});

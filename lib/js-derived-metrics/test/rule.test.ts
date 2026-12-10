/*
 * ACS Derived Metrics
 * Tests of the rule parser and its checks (sections 5, 6 and 8.2)
 * Copyright 2026 University of Sheffield
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
    compile_rule, input_id, parse_rule, rule_revision, RuleContext,
} from "../lib/rule.js";
import { fit_result, Refusal } from "../lib/sparkplug.js";

const X = { x: { Address: "40001", Type: "Int16" } };

function check (rule: unknown, ctx: Partial<RuleContext> = {}) {
    return compile_rule(rule, { type: "Double", ...ctx });
}

/* The problems, as "field: message". */
function problems (rule: unknown, ctx: Partial<RuleContext> = {}): string[] {
    const r = check(rule, ctx);
    return r.ok ? [] : r.problems.map(p => `${p.field}: ${p.message}`);
}

function warnings (rule: unknown, ctx: Partial<RuleContext> = {}): string[] {
    return check(rule, ctx).warnings.map(p => `${p.field}: ${p.message}`);
}

function refused (rule: unknown, re: RegExp, ctx: Partial<RuleContext> = {}) {
    const ps = problems(rule, ctx);
    assert.ok(ps.some(p => re.test(p)), `expected a problem matching ${re}, got ${JSON.stringify(ps)}`);
}

function accepted (rule: unknown, ctx: Partial<RuleContext> = {}) {
    assert.deepEqual(problems(rule, ctx), []);
}

describe("the keys of a rule (section 5.1)", () => {
    test("Kind is required", () =>
        refused({ Inputs: X }, /^Kind: the rule has no Kind/));
    test("Kind is one of the kinds", () =>
        refused({ Kind: "Lookup", Inputs: X }, /^Kind: Lookup is not a kind of rule/));
    test("Inputs is required", () =>
        refused({ Kind: "Scale" }, /^Inputs: the rule must have Inputs/));
    test("Inputs has at most 32 inputs", () => {
        const inputs: Record<string, unknown> = {};
        for (let i = 0; i < 33; i++) inputs[`i${i}`] = { Address: `a${i}`, Type: "Double" };
        refused({ Kind: "Formula", Inputs: inputs, Formula: "i0", Trigger: { On: "Change" } },
            /^Inputs: a rule may have at most 32 inputs/);
    });
    test("kind parameters are the kind's own", () =>
        refused({ Kind: "Scale", Inputs: X, Formula: "x" }, /^Formula: Formula is not a key of a Scale rule/));
    test("Trigger is required when the unit has more than one input", () =>
        refused({ Kind: "Formula", Inputs: { a: X.x, b: { Address: "2", Type: "Double" } }, Formula: "a + b" },
            /^Trigger: a rule with more than one input must have a Trigger/));
    test("Trigger is not required with one input", () =>
        accepted({ Kind: "Scale", Inputs: X, Scale: 2 }));
    test("Stale_After is required with the All trigger", () =>
        refused({ Kind: "Scale", Inputs: X, Trigger: { On: "All" } }, /^Stale_After: a rule with the All trigger must have Stale_After/));
    test("Group is optional and names a group", () => {
        accepted({ Kind: "Scale", Inputs: X, Group: "Joints" });
        refused({ Kind: "Scale", Inputs: X, Group: 3 }, /^Group: Group must be a name/);
    });
    test("an unknown key is a problem", () =>
        refused({ Kind: "Scale", Inputs: X, Scael: 2 }, /^Scael: Scael is not a key of a Scale rule/));
});

describe("the rule as stored", () => {
    test("is a JSON string or an object", () => {
        accepted(JSON.stringify({ Kind: "Scale", Inputs: X }));
        accepted({ Kind: "Scale", Inputs: X });
    });
    test("that is not JSON is a problem", () =>
        refused("{ Kind: Scale", /^: the rule is not valid JSON/));
    test("that is not an object is a problem", () => {
        refused("[1, 2]", /^: the rule must be a JSON object/);
        refused(null, /^: the rule must be a JSON object/);
    });
    test("may be at most 12 kB", () => {
        const map = Array.from({ length: 200 }, (_, i) => ({ From: i, To: "x".repeat(70) }));
        refused({ Kind: "Map", Inputs: X, Map: map }, /larger than 12288 bytes/, { type: "String" });
    });
    test("parse_rule gives the object back", () => {
        const p = parse_rule('{"Kind":"Scale"}');
        assert.ok(p.ok);
        assert.deepEqual(p.ok && p.rule, { Kind: "Scale" });
    });
});

describe("the inputs (section 5.2)", () => {
    const cases: [string, unknown, RegExp | null, Partial<RuleContext>?][] = [
        ["a metric input names a metric", { m: { Metric: "Status/Power_On" } }, null, { type: "Double" }],
        ["a metric input has only Metric", { m: { Metric: "A", Type: "Double" } }, /^Inputs\.m\.Type: a metric input has only Metric/],
        ["a metric input's name must not be empty", { m: { Metric: "" } }, /^Inputs\.m\.Metric: Metric must be the name/],
        ["a direct read has Address and Type", { d: { Address: "ns=2;s=X", Type: "Double" } }, null],
        ["a direct read may have Path and Connection", { d: { Address: "t", Path: "$.v", Type: "Double", Connection: "c1" } }, null],
        ["an empty address is a real address", { d: { Address: "", Type: "Double" } }, null],
        ["a direct read needs Type", { d: { Address: "x" } }, /^Inputs\.d\.Type: Type must be a Sparkplug type/],
        ["a direct read needs Address", { d: { Type: "Double" } }, /^Inputs\.d\.Address: an input needs Metric, or Address and Type/],
        ["a direct read has no other keys", { d: { Address: "x", Type: "Double", Scale: 2 } }, /^Inputs\.d\.Scale: a direct read has Address, Path, Type and Connection/],
        ["Type keeps its byte order", { d: { Address: "x", Type: "UInt16BE" } }, null],
        ["an input of type Bytes is a problem", { d: { Address: "x", Type: "Bytes" } }, /a rule can't read an input of type Bytes/],
        ["an input of type DataSet is a problem", { d: { Address: "x", Type: "DataSet" } }, /a rule can't read an input of type DataSet/],
        ["a metric input of an unusable type is a problem", { m: { Metric: "File" } }, /has the type File, which a rule can't read/],
        ["an input name starts with a letter", { "1x": { Address: "x", Type: "Double" } }, /must be a letter followed by letters/],
        ["an input name has at most 32 characters", { ["a".repeat(33)]: { Address: "x", Type: "Double" } }, /longer than 32 characters/],
        ["an input name is not a word of the language", { AND: { Address: "x", Type: "Double" } }, /is a word of the formula language/],
        ["an input name is not a constant", { pi: { Address: "x", Type: "Double" } }, /is a constant of the formula language/],
        ["an Address has at most 512 characters", { d: { Address: "a".repeat(513), Type: "Double" } }, /Address is longer than 512/],
        ["a Path has at most 512 characters", { d: { Address: "a", Path: "p".repeat(513), Type: "Double" } }, /Path is longer than 512/],
        ["Connection must be a UUID", { d: { Address: "a", Type: "Double", Connection: "" } }, /Connection must be the UUID/],
    ];
    for (const [name, inputs, re, ctx] of cases) {
        test(name, () => {
            const keys = Object.keys(inputs as object);
            const rule = keys.length == 1
                ? { Kind: "Scale", Inputs: inputs }
                : { Kind: "Formula", Inputs: inputs, Formula: keys.join(" + "), Trigger: { On: "Change" } };
            const c: Partial<RuleContext> = { ...(ctx ?? {}) };
            if (name.includes("unusable")) c.inputs = { m: { type: "File" } };
            if (re) refused(rule, re, c);
            else accepted(rule, c);
        });
    }

    test("a static metric is a constant input", () => {
        const r = check({ Kind: "Formula", Inputs: { x: X.x, k: { Metric: "Config/Factor" } }, Formula: "x * k" },
            { inputs: { k: { type: "Double", static: true, value: 2.5 } } });
        assert.ok(r.ok);
        assert.equal(r.ok && r.rule.inputs[1].static, true);
        assert.equal(r.ok && r.rule.inputs[1].value, 2.5);
    });
    test("a static metric's value must suit its type", () =>
        refused({ Kind: "Scale", Inputs: { k: { Metric: "K" } } }, /has no value a rule can use/,
            { inputs: { k: { type: "Double", static: true, value: "text" } } }));
    test("a rule whose inputs are all static is warned about", () =>
        assert.ok(warnings({ Kind: "Scale", Inputs: { k: { Metric: "K" } } },
            { inputs: { k: { type: "Double", static: true, value: 2 } } }).some(w => /every input is static/.test(w))));

    test("input_id names a metric input by its metric", () =>
        assert.equal(input_id({ Metric: "Status/Power_On" }), "Status/Power_On"));
    test("direct reads with one connection, address, path and type share an id", () => {
        assert.equal(input_id({ Address: "a", Type: "Double" }), input_id({ Address: "a", Path: "", Type: "Double" }));
        assert.notEqual(input_id({ Address: "a", Type: "Double" }), input_id({ Address: "a", Type: "Double", Connection: "c2" }));
        assert.notEqual(input_id({ Address: "a", Type: "DoubleLE" }), input_id({ Address: "a", Type: "DoubleBE" }));
    });
});

describe("the limits (section 5.4)", () => {
    const S = (extra: Record<string, unknown>) => ({ Kind: "Scale", Inputs: X, ...extra });
    const cases: [string, unknown, RegExp | null, Partial<RuleContext>?][] = [
        ["Wait of 0 ms is refused", S({ Trigger: { On: "Change", Wait: 0 } }), /^Trigger\.Wait: Wait must be from 1 to 10000/],
        ["Wait of 1 ms is accepted", S({ Trigger: { On: "Change", Wait: 1 } }), null],
        ["Wait of 10,000 ms is accepted", S({ Trigger: { On: "Change", Wait: 10000 } }), null],
        ["Wait of 10,001 ms is refused", S({ Trigger: { On: "Change", Wait: 10001 } }), /^Trigger\.Wait/],
        ["Wait must be whole", S({ Trigger: { On: "Change", Wait: 2.5 } }), /Wait must be a whole number/],
        ["Within of 0 ms is refused", S({ Trigger: { On: "All", Within: 0 }, Stale_After: 1000 }), /^Trigger\.Within: Within must be from 1 to 60000/],
        ["Within of 60,000 ms is accepted", S({ Trigger: { On: "All", Within: 60000 }, Stale_After: 1000 }), null],
        ["Within of 60,001 ms is refused", S({ Trigger: { On: "All", Within: 60001 }, Stale_After: 1000 }), /^Trigger\.Within/],
        ["Every of 99 ms is refused", S({ Trigger: { On: "Interval", Every: 99 } }), /^Trigger\.Every: Every must be 100 or more/],
        ["Every of 100 ms is accepted", S({ Trigger: { On: "Interval", Every: 100 } }), null],
        ["Period of 99 ms is refused", { Kind: "Window", Inputs: X, Function: "Mean", Period: 99 }, /^Period: Period must be 100 or more/],
        ["Period of 100 ms is accepted", { Kind: "Window", Inputs: X, Function: "Mean", Period: 100 }, null],
        ["Stale_After of 99 ms is refused", S({ Stale_After: 99 }), /^Stale_After: Stale_After must be 100 or more/],
        ["Stale_After of 100 ms is accepted", S({ Stale_After: 100 }), null],
        ["a group name of 64 characters is accepted", S({ Group: "g".repeat(64) }), null],
        ["a group name of 65 characters is refused", S({ Group: "g".repeat(65) }), /^Group: a group name may have at most 64/],
        ["a formula of 1,025 characters is refused", { Kind: "Formula", Inputs: X, Formula: "x" + " ".repeat(1024) }, /^Formula: the formula is longer than 1024/],
        ["a Map of 257 entries is refused", { Kind: "Map", Inputs: X, Map: Array.from({ length: 257 }, (_, i) => ({ From: i, To: i })) }, /^Map: Map may have at most 256/],
        ["a To of 129 characters is refused", { Kind: "Map", Inputs: X, Map: [{ From: 1, To: "t".repeat(129) }] }, /^Map\.0\.To: a To value may have at most 128/, { type: "String" }],
    ];
    for (const [name, rule, re, ctx] of cases)
        test(name, () => re ? refused(rule, re, ctx) : accepted(rule, ctx));
});

describe("triggers", () => {
    const two = { a: { Address: "1", Type: "Double" }, b: { Address: "2", Type: "Double" } };
    const F = (trigger: unknown, extra = {}) => ({ Kind: "Formula", Inputs: two, Formula: "a + b", Trigger: trigger, ...extra });
    const cases: [string, unknown, RegExp | null][] = [
        ["Change", F({ On: "Change" }), null],
        ["Change with From", F({ On: "Change", From: ["a"] }), null],
        ["Change with Wait", F({ On: "Change", Wait: 20 }), null],
        ["Change with From and Wait", F({ On: "Change", From: ["a"], Wait: 20 }), null],
        ["All", F({ On: "All" }, { Stale_After: 3000 }), null],
        ["All with Within", F({ On: "All", Within: 50 }, { Stale_After: 3000 }), null],
        ["Interval", F({ On: "Interval", Every: 1000 }), null],
        ["an unknown On", F({ On: "Sometimes" }), /^Trigger\.On: On must be Change, All or Interval/],
        ["Trigger is an object", F("Change"), /^Trigger: Trigger must be an object/],
        ["From names inputs of the rule", F({ On: "Change", From: ["c"] }), /^Trigger\.From: c is not an input/],
        ["From names an input once", F({ On: "Change", From: ["a", "a"] }), /^Trigger\.From: a is named twice/],
        ["From is a list", F({ On: "Change", From: "a" }), /^Trigger\.From: From must be a list/],
        ["Within belongs to All", F({ On: "Change", Within: 5 }), /^Trigger\.Within: Within is not a key of the Change trigger/],
        ["Wait belongs to Change", F({ On: "All", Wait: 5 }, { Stale_After: 3000 }), /^Trigger\.Wait: Wait is not a key of the All trigger/],
        ["Interval needs Every", F({ On: "Interval" }), /^Trigger\.Every: the Interval trigger must have Every/],
    ];
    for (const [name, rule, re] of cases)
        test(name, () => re ? refused(rule, re) : accepted(rule));

    test("From may not name a static input", () =>
        refused({ Kind: "Formula", Inputs: { a: two.a, k: { Metric: "K" } }, Formula: "a + k", Trigger: { On: "Change", From: ["k"] } },
            /^Trigger\.From: k is a static metric/, { inputs: { k: { type: "Double", static: true, value: 1 } } }));
});

describe("the kinds' parameters (section 6)", () => {
    const B = { b: { Address: "x", Type: "Boolean" } };
    const S = { s: { Address: "x", Type: "String" } };
    const F = { f: { Address: "x", Type: "Float" } };
    const cases: [string, unknown, string, RegExp | null][] = [
        ["Scale needs a number input", { Kind: "Scale", Inputs: B }, "Double", /a Scale rule needs a number input/],
        ["Scale gives a number", { Kind: "Scale", Inputs: X }, "Boolean", /a Scale rule gives a number, but the metric is a Boolean/],
        ["Scale must be a number", { Kind: "Scale", Inputs: X, Scale: "2" }, "Double", /^Scale: Scale must be a number/],
        ["Round must be true or false", { Kind: "Scale", Inputs: X, Round: 1 }, "Int32", /^Round: Round must be true or false/],
        ["Scale has one input", { Kind: "Scale", Inputs: { ...X, y: X.x } }, "Double", /a Scale rule has exactly one input/],
        ["Bit needs Bit", { Kind: "Bit", Inputs: X }, "Boolean", /^Bit: a Bit rule must have Bit/],
        ["Bit is from 0 to 63", { Kind: "Bit", Inputs: X, Bit: 64 }, "Boolean", /^Bit: Bit must be from 0 to 63/],
        ["Count is from 1 to 32", { Kind: "Bit", Inputs: X, Bit: 0, Count: 33 }, "UInt32", /^Count: Count must be from 1 to 32/],
        ["Bit and Count stay within 64 bits", { Kind: "Bit", Inputs: X, Bit: 60, Count: 8 }, "UInt32", /stay within 64 bits/],
        ["Bit needs an integer input", { Kind: "Bit", Inputs: F, Bit: 0 }, "Boolean", /a Bit rule needs an integer input/],
        ["one bit is a Boolean", { Kind: "Bit", Inputs: X, Bit: 0 }, "UInt8", /a single bit is a Boolean/],
        ["several bits are a number", { Kind: "Bit", Inputs: X, Bit: 0, Count: 3 }, "Boolean", /several bits give a number/],
        ["Map needs a list", { Kind: "Map", Inputs: X, Map: {} }, "UInt8", /^Map: Map must be a list/],
        ["Map entries have From and To", { Kind: "Map", Inputs: X, Map: [{ From: 1 }] }, "UInt8", /^Map\.0: each entry of Map has From and To/],
        ["a From matches the input's type", { Kind: "Map", Inputs: X, Map: [{ From: "1", To: 1 }] }, "UInt8", /^Map\.0\.From: From must be a number/],
        ["a From is whole", { Kind: "Map", Inputs: X, Map: [{ From: 1.5, To: 1 }] }, "UInt8", /^Map\.0\.From: From must be a whole number/],
        ["a From appears once", { Kind: "Map", Inputs: X, Map: [{ From: 1, To: 1 }, { From: 1, To: 2 }] }, "UInt8", /^Map\.1\.From: 1 is in Map twice/],
        ["a To suits the metric's type", { Kind: "Map", Inputs: X, Map: [{ From: 1, To: 300 }] }, "UInt8", /^Map\.0\.To: the value 300 can't be published as UInt8/],
        ["a To is not an empty string", { Kind: "Map", Inputs: X, Map: [{ From: 1, To: "" }] }, "String", /it is an empty string/],
        ["Default suits the metric's type", { Kind: "Map", Inputs: X, Map: [{ From: 1, To: "a" }], Default: 3 }, "String", /^Default: the value 3 can't be published as String/],
        ["Map needs an integer, Boolean or string input", { Kind: "Map", Inputs: F, Map: [{ From: 1, To: 1 }] }, "UInt8", /needs an integer, Boolean or string input/],
        ["Map with a Boolean input", { Kind: "Map", Inputs: B, Map: [{ From: true, To: "On" }, { From: false, To: "Off" }] }, "String", null],
        ["Map with a string input", { Kind: "Map", Inputs: S, Map: [{ From: "A", To: 1 }] }, "UInt8", null],
        ["Map with Bit takes a bit field", { Kind: "Map", Inputs: X, Bit: 4, Count: 3, Map: [{ From: 5, To: "x" }] }, "String", null],
        ["Map with one Bit takes Booleans", { Kind: "Map", Inputs: X, Bit: 4, Map: [{ From: 5, To: "x" }] }, "String", /From must be a Boolean/],
        ["Count in Map needs Bit", { Kind: "Map", Inputs: X, Count: 3, Map: [{ From: 5, To: 1 }] }, "UInt8", /^Count: Count needs Bit/],
        ["Formula must be a string", { Kind: "Formula", Inputs: X, Formula: 3 }, "Double", /^Formula: Formula must be a formula/],
        ["a formula's type suits the metric's", { Kind: "Formula", Inputs: X, Formula: "x > 1" }, "Double", /the formula gives a Boolean, but the metric is a number/],
        ["Window needs a known Function", { Kind: "Window", Inputs: X, Function: "Median", Period: 1000 }, "Double", /^Function: Function must be one of/],
        ["Window needs Period", { Kind: "Window", Inputs: X, Function: "Mean" }, "Double", /^Period: a Window rule must have a Period/],
        ["Time_True needs a Boolean", { Kind: "Window", Inputs: X, Function: "Time_True", Period: 1000 }, "Double", /the Time_True function needs a Boolean input/],
        ["Mean needs a number", { Kind: "Window", Inputs: B, Function: "Mean", Period: 1000 }, "Double", /the Mean function needs a number input/],
        ["Samples takes any input", { Kind: "Window", Inputs: S, Function: "Samples", Period: 1000 }, "UInt32", null],
        ["Window gives a number", { Kind: "Window", Inputs: X, Function: "Mean", Period: 1000 }, "String", /a Window rule gives a number/],
        ["Window over several inputs needs Of", { Kind: "Window", Inputs: { a: X.x, b: X.x }, Function: "Mean", Period: 1000, Trigger: { On: "Change" } }, "Double", /has one input, or a formula in Of/],
        ["Count needs a Boolean", { Kind: "Count", Inputs: X }, "UInt32", /a Count rule needs a Boolean input/],
        ["Count takes an Of formula", { Kind: "Count", Inputs: { a: X.x, b: B.b }, Of: "a > 3 and b", Trigger: { On: "Change", Wait: 20 } }, "UInt32", null],
        ["an Of formula gives a Boolean", { Kind: "Count", Inputs: X, Of: "x + 1" }, "UInt32", /^Of: a Count rule needs a Boolean, and the formula gives a number/],
        ["Time_Between gives a number", { Kind: "Time_Between", Inputs: B }, "Boolean", /a Time_Between rule gives a number/],
        ["Time_In_State needs a Boolean", { Kind: "Time_In_State", Inputs: S }, "Double", /needs a Boolean input/],
        ["the stateful kinds can't join a group", { Kind: "Count", Inputs: B, Group: "g" }, "UInt32", /^Group: only Scale, Bit, Map and Formula rules may join a group/],
    ];
    for (const [name, rule, type, re] of cases)
        test(name, () => re ? refused(rule, re, { type }) : accepted(rule, { type }));
});

describe("the metric's declared type (section 8.2)", () => {
    const fit = (v: unknown, type: string) => {
        const r = fit_result(v as never, type);
        return r instanceof Refusal ? `refused: ${r.reason}` : r;
    };
    const cases: [string, [unknown, string, unknown][]][] = [
        ["Float, Double: a finite number that the type can hold", [
            [1.5, "Double", 1.5], [1.5, "Float", 1.5], [1e39, "Float", "refused: it is too large for a Float"],
            [true, "Double", "refused: it is not a number"],
        ]],
        ["Signed and unsigned integers up to 32 bits: a whole number inside the type's range", [
            [255, "UInt8", 255], [256, "UInt8", "refused: it is outside the range of UInt8"],
            [-128, "Int8", -128], [-129, "Int8", "refused: it is outside the range of Int8"],
            [-1, "UInt32", "refused: it is outside the range of UInt32"], [1.5, "Int32", "refused: it is not a whole number"],
            [65535, "UInt16LE", 65535],
        ]],
        ["64-bit integers: a whole number within plus or minus 2^53", [
            [2 ** 53 - 1, "Int64", 2 ** 53 - 1], [2 ** 53 + 2, "Int64", "refused: it is outside plus or minus 2^53"],
            [-1, "UInt64", "refused: it is negative"], [5n, "Int64", 5],
        ]],
        ["Boolean: a Boolean", [[true, "Boolean", true], [1, "Boolean", "refused: it is not a Boolean"]]],
        ["String, Text: a string that is not empty", [
            ["a", "String", "a"], ["", "Text", "refused: it is an empty string"], [3, "String", "refused: it is not a string"],
        ]],
        ["DateTime: a whole number of milliseconds", [[1700000000000, "DateTime", 1700000000000], [1.5, "DateTime", "refused: it is not a whole number"]]],
        ["Any other type: not allowed for a derived metric", [[1, "UUID", "refused: UUID is not a type a derived metric can have"], [1, "Bytes", "refused: Bytes is not a type a derived metric can have"]]],
    ];
    for (const [row, examples] of cases)
        test(row, () => {
            for (const [v, type, want] of examples)
                assert.equal(fit(v, type), want, `${String(v)} as ${type}`);
        });

    test("a derived metric of another type is reported as a problem", () => {
        refused({ Kind: "Scale", Inputs: X }, /a derived metric can't have the type UUID/, { type: "UUID" });
        refused({ Kind: "Scale", Inputs: X }, /a derived metric can't have the type DataSet/, { type: "DataSet" });
    });
});

describe("warnings", () => {
    const two = {
        a: { Address: "1", Type: "Double", Connection: "c1" },
        b: { Address: "2", Type: "Double", Connection: "c2" },
    };
    const src = (polled: boolean, poll_interval?: number, connection = "c1") => ({ source: { connection, polled, poll_interval } });
    test("plain Change over inputs on two connections", () => {
        const w = warnings({ Kind: "Formula", Inputs: two, Formula: "a + b", Trigger: { On: "Change" } },
            { inputs: { a: src(false, undefined, "c1"), b: src(false, undefined, "c2") } });
        assert.ok(w.some(x => /^Trigger: .*plain Change trigger publishes a half-updated result/.test(x)), w.join());
    });
    test("Change with Wait over two connections is not warned about", () => {
        const w = warnings({ Kind: "Formula", Inputs: two, Formula: "a + b", Trigger: { On: "Change", Wait: 20 } },
            { inputs: { a: src(false, undefined, "c1"), b: src(false, undefined, "c2") } });
        assert.deepEqual(w, []);
    });
    test("All over an input that is not on a polled connection", () => {
        const w = warnings({ Kind: "Formula", Inputs: two, Formula: "a + b", Trigger: { On: "All" }, Stale_After: 3000 },
            { inputs: { a: src(true, 1000), b: src(false) } });
        assert.ok(w.some(x => /input b is not on a polled connection/.test(x)), w.join());
    });
    test("Stale_After shorter than the slowest poll interval", () => {
        const w = warnings({ Kind: "Formula", Inputs: two, Formula: "a + b", Trigger: { On: "All" }, Stale_After: 1500 },
            { inputs: { a: src(true, 1000), b: src(true, 2000, "c2") } });
        assert.ok(w.some(x => /^Stale_After: Stale_After is shorter than the slowest poll interval of the inputs, 2000 ms/.test(x)), w.join());
    });
    test("a formula input that is not used", () => {
        const w = warnings({ Kind: "Formula", Inputs: two, Formula: "a * 2", Trigger: { On: "Change" } });
        assert.ok(w.some(x => /^Inputs\.b: the formula does not use input b/.test(x)), w.join());
    });
    test("a Scale with a fraction into an integer type", () => {
        const w = warnings({ Kind: "Scale", Inputs: X, Scale: 0.1 }, { type: "Int32" });
        assert.ok(w.some(x => /^Round: .*set Round to true/.test(x)), w.join());
        assert.deepEqual(warnings({ Kind: "Scale", Inputs: X, Scale: 0.1, Round: true }, { type: "Int32" }), []);
    });
    test("a warning does not stop a rule compiling", () => {
        assert.ok(check({ Kind: "Formula", Inputs: two, Formula: "a * 2", Trigger: { On: "Change" } }).ok);
    });
});

describe("the rule's revision", () => {
    const r = { Kind: "Scale", Inputs: X, Scale: 2 };
    test("is 12 hexadecimal digits", () =>
        assert.match(rule_revision(r, { x: "c1" }), /^[0-9a-f]{12}$/));
    test("does not depend on key order or on the rule being a string", () => {
        assert.equal(rule_revision(r, { x: "c1" }), rule_revision({ Scale: 2, Inputs: X, Kind: "Scale" }, { x: "c1" }));
        assert.equal(rule_revision(r, { x: "c1" }), rule_revision(JSON.stringify(r), { x: "c1" }));
    });
    test("changes with the rule", () =>
        assert.notEqual(rule_revision(r, { x: "c1" }), rule_revision({ ...r, Scale: 3 }, { x: "c1" })));
    test("changes with the connection an input is read through", () =>
        assert.notEqual(rule_revision(r, { x: "c1" }), rule_revision(r, { x: "c2" })));
});

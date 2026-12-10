/*
 * ACS Derived Metrics
 * Tests of the formula language (section 6.1)
 * Copyright 2026 University of Sheffield
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { compile_formula, FUNCTIONS, V } from "../lib/formula.js";
import { ValueClass } from "../lib/sparkplug.js";

const TYPES: Record<string, ValueClass> = {
    a: "number", b: "number", d: "number", n: "number", x: "number",
    p: "boolean", q: "boolean", s: "string", big: "number", any: "any",
};
const NAMES = Object.keys(TYPES);
const SLOTS = Object.fromEntries(NAMES.map((n, i) => [n, i]));

function compile (text: string) {
    return compile_formula(text, TYPES, SLOTS);
}

/* Evaluate a formula with the given input values. */
function run (text: string, vals: Record<string, V> = {}): V {
    const f = compile(text);
    if (!f.ok) throw new Error(`${text}: ${f.problems.join("; ")}`);
    return f.formula.evaluate(NAMES.map(n => n in vals ? vals[n] : null));
}

function refused (text: string): string {
    const f = compile(text);
    assert.equal(f.ok, false, `${text} should be refused`);
    return (f as { problems: string[] }).problems.join("; ");
}

describe("the parser refuses", () => {
    const cases: [string, string, RegExp][] = [
        ["^, naming pow", "a ^ 2", /use pow\(x, y\)/],
        ["&&, naming and", "p && q", /use and/],
        ["&, naming and and bit", "a & 1", /use and, or bit\(x, n\)/],
        ["||, naming or", "p || q", /use or/],
        ["|, naming or and bit", "a | 1", /use or, or bit\(x, n\)/],
        ["!, naming not", "!p", /use not/],
        ["= alone, naming ==", "a = 1", /use == to compare/],
        ["a chained comparison", "a < b < d", /can't be chained/],
        ["a formula that ends too soon", "a +", /ends too soon/],
        ["an unclosed bracket", "(a + b", /expected "\)"/],
        ["two values with no operator", "a b", /expected the end/],
        ["an unknown name", "foo + 1", /"foo" is not an input/],
        ["an unknown function", "foo(1)", /no function called foo/],
        ["a function with no brackets", "sin + 1", /sin is a function/],
        ["an input called as a function", "a(1)", /a is not a function/],
        ["a function with too many arguments", "sin(1, 2)", /sin takes 1 argument, not 2/],
        ["a function with too few arguments", "min(1)", /min takes at least 2 arguments, not 1/],
        ["a string with no closing quote", "s == 'abc", /no closing quote/],
        ["an unknown escape in a string", "s == 'a\\nb'", /backslash/],
        ["a number that runs into a name", "12abc", /runs into "a"/],
        ["a number with two points", "1.2.3", /runs into "."/],
        ["a hexadecimal number above 2^53", "0xFFFFFFFFFFFFFFFF", /larger than 2\^53/],
        ["a character outside the language", "a # b", /"#" is not part of the language/],
        ["a dot", "a.b", /"\." is not part of the language/],
        ["a word used as a value", "and + 1", /expected a value but found "and"/],
        ["an empty formula", "  ", /empty/],
        ["a formula longer than 1,024 characters", "a" + " + a".repeat(300), /longer than 1024/],
        ["a formula with more than 256 parts", Array(130).fill("a").join(" + "), /more than 256 parts/],
        ["a formula nested more than 32 deep", "(".repeat(33) + "a" + ")".repeat(33), /nested more than 32 deep/],
        ["a formula whose tree is more than 32 deep", Array(34).fill("a").join(" + "), /nested more than 32 deep/],
        ["arithmetic on a Boolean", "a + p", /\+ needs a number, not a Boolean/],
        ["logic on a number", "p and a", /and needs a Boolean, not a number/],
        ["not on a number", "not a", /not needs a Boolean/],
        ["minus on a Boolean", "-p", /- needs a number/],
        ["ordering strings", "s < 'x'", /< needs a number, not a string/],
        ["comparing a number with a Boolean", "a == true", /== compares two values of one type/],
        ["an if whose condition is a number", "if(a, 1, 2)", /argument 1 of if needs a Boolean/],
        ["an if whose choices differ in type", "if(p, 1, 'x')", /two choices of if must be of one type/],
        ["a number function given a string", "abs(s)", /argument 1 of abs needs a number/],
    ];
    for (const [name, text, re] of cases)
        test(name, () => assert.match(refused(text), re));

    test("a formula of exactly 1,024 characters is accepted", () => {
        const text = "a" + " ".repeat(1023);
        assert.equal(text.length, 1024);
        assert.ok(compile(text).ok);
    });
});

describe("tokens", () => {
    const cases: [string, string, V][] = [
        ["a decimal number", "12", 12],
        ["a fraction", "0.5", 0.5],
        ["an exponent", "1e-3", 0.001],
        ["hexadecimal", "0x1F", 31],
        ["a string in single quotes", "s == 'it'", false],
        ["an escaped quote", "s == 'it\\'s'", true],
        ["an escaped backslash", "s == 'a\\\\b'", false],
        ["a string in double quotes", "s == \"ok\"", false],
        ["words in any letter case", "TRUE And Not FALSE", true],
        ["the constant pi", "pi", Math.PI],
        ["the constant e", "e", Math.E],
    ];
    for (const [name, text, want] of cases)
        test(name, () => assert.equal(run(text, { s: "it's" }), want));
});

describe("functions", () => {
    const cases: [string, V][] = [
        ["abs(-2)", 2],
        ["min(3, 1, 2)", 1],
        ["max(3, 1, 2)", 3],
        ["round(2.5)", 3],
        ["round(-2.5)", -3],
        ["round(2.4)", 2],
        ["floor(-1.5)", -2],
        ["ceil(1.2)", 2],
        ["trunc(-1.7)", -1],
        ["sqrt(9)", 3],
        ["sqrt(-1)", null],
        ["pow(2, 10)", 1024],
        ["exp(0)", 1],
        ["ln(1)", 0],
        ["ln(0)", null],
        ["log10(1000)", 3],
        ["clamp(5, 0, 3)", 3],
        ["clamp(-5, 0, 3)", 0],
        ["clamp(1, 3, 0)", null],
        ["sin(0)", 0],
        ["cos(0)", 1],
        ["tan(0)", 0],
        ["asin(1)", Math.PI / 2],
        ["acos(1)", 0],
        ["atan(1)", Math.PI / 4],
        ["atan2(1, 1)", Math.PI / 4],
        ["bit(5, 0)", true],
        ["bit(5, 1)", false],
        ["bit(-1, 63)", true],
        ["bit(1.5, 0)", null],
        ["bit(5, 64)", null],
        ["bits(0xF0, 4, 4)", 15],
        ["bits(-1, 60, 4)", 15],
        ["bits(5, 0, 33)", null],
        ["if(true, 1, 2)", 1],
        ["if(false, 1, 2)", 2],
    ];
    for (const [text, want] of cases)
        test(text, () => assert.equal(run(text), want));

    test("every function of the language has a case", () => {
        for (const name of Object.keys(FUNCTIONS))
            assert.ok(cases.some(([t]) => t.startsWith(name + "(")), name);
    });
});

describe("operators", () => {
    const cases: [string, Record<string, V>, V][] = [
        ["-190 % 360", {}, 170],
        ["190 % -360", {}, -170],
        ["5 % 0", {}, null],
        ["1 / 0", {}, null],
        ["1e308 * 10", {}, null],
        ["2 + 3 * 4", {}, 14],
        ["(2 + 3) * 4", {}, 20],
        ["-2 * -3", {}, 6],
        ["1 < 2 and 2 <= 2 and 3 > 2 and 3 >= 3", {}, true],
        ["s == 'x'", { s: "x" }, true],
        ["s != 'x'", { s: "x" }, false],
        ["p == q", { p: true, q: true }, true],
        ["p or q", { p: false, q: true }, true],
        ["not p and q", { p: false, q: true }, true],
        ["a == any", { a: 1, any: "1" }, null],
    ];
    for (const [text, vals, want] of cases)
        test(text, () => assert.equal(run(text, vals), want));
});

describe("null passes through every operator and function", () => {
    test("a comparison never turns a failed division into true or false", () => {
        assert.equal(run("a / d > 1", { a: 1, d: 0 }), null);
        assert.equal(run("a / d == 1", { a: 1, d: 0 }), null);
        assert.equal(run("a / d != 1", { a: 1, d: 0 }), null);
    });

    for (const op of ["+", "-", "*", "/", "%", "<", "<=", ">", ">=", "==", "!="]) {
        test(`n ${op} 1 and 1 ${op} n`, () => {
            assert.equal(run(`n ${op} 1`), null);
            assert.equal(run(`1 ${op} n`), null);
        });
    }
    test("-n", () => assert.equal(run("-n"), null));
    test("not q", () => assert.equal(run("not q"), null));
    test("q and true, q or false", () => {
        assert.equal(run("q and true"), null);
        assert.equal(run("q or false"), null);
        assert.equal(run("true and q"), null);
        assert.equal(run("false or q"), null);
    });

    for (const [name, fn] of Object.entries(FUNCTIONS)) {
        test(`${name} with a null in each argument`, () => {
            const good: string[] = fn.args.map(c => c == "boolean" ? "true" : "1");
            while (good.length < fn.min) good.push("1");
            for (let i = 0; i < good.length; i++) {
                const args = good.slice();
                args[i] = good[i] == "true" ? "q" : "n";
                if (name == "if" && i > 0) continue;
                assert.equal(run(`${name}(${args.join(", ")})`), null, `${name}(${args.join(", ")})`);
            }
        });
    }
    test("if passes a null in the choice it takes", () => {
        assert.equal(run("if(true, n, 1)"), null);
        assert.equal(run("if(false, 1, n)"), null);
    });
});

describe("lazy evaluation", () => {
    test("if guards a division", () => {
        assert.equal(run("if(d == 0, 0, n / d)", { d: 0, n: 5 }), 0);
        assert.equal(run("if(d == 0, 0, n / d)", { d: 2, n: 5 }), 2.5);
    });
    test("and does not evaluate its right side after false", () => {
        assert.equal(run("false and q"), false);
        assert.equal(run("p and a / d > 1", { p: false, a: 1, d: 0 }), false);
    });
    test("or does not evaluate its right side after true", () => {
        assert.equal(run("true or q"), true);
        assert.equal(run("p or a / d > 1", { p: true, a: 1, d: 0 }), true);
    });
    test("if does not evaluate the choice it does not take", () => {
        assert.equal(run("if(true, 1, sqrt(-1))"), 1);
        assert.equal(run("if(false, sqrt(-1), 2)"), 2);
    });
});

describe("64-bit integers", () => {
    test("are numbers in arithmetic within plus or minus 2^53", () => {
        assert.equal(run("big + 1", { big: 5n }), 6);
        assert.equal(run("big * 2", { big: -(2n ** 52n) }), -(2 ** 53));
    });
    test("are invalid in arithmetic outside plus or minus 2^53", () => {
        assert.equal(run("big + 1", { big: 2n ** 60n }), null);
        assert.equal(run("big > 1", { big: 2n ** 60n }), null);
    });
    test("bit and bits use the whole 64-bit value", () => {
        assert.equal(run("bit(big, 60)", { big: 2n ** 60n }), true);
        assert.equal(run("bits(big, 60, 4)", { big: 0xF000000000000000n }), 15);
        assert.equal(run("bit(big, 63)", { big: -1n }), true);
    });
    test("bit and bits give null for a fraction", () => {
        assert.equal(run("bit(x, 0)", { x: 2.5 }), null);
        assert.equal(run("bits(x, 0, 2)", { x: 2.5 }), null);
    });
});

describe("types at run time", () => {
    test("a type error that only appears at run time gives null", () => {
        assert.equal(run("any + 1", { any: "text" }), null);
        assert.equal(run("any and true", { any: 1 }), null);
        assert.equal(run("any == 1", { any: true }), null);
    });
    test("the result type follows the input types", () => {
        const f = compile("a + 1");
        assert.ok(f.ok && f.formula.type == "number");
        const g = compile("p and q");
        assert.ok(g.ok && g.formula.type == "boolean");
        const h = compile("any");
        assert.ok(h.ok && h.formula.type == "any");
    });
    test("names are looked up in tables with no prototype", () => {
        assert.match(refused("toString(1)"), /no function called toString/);
        assert.match(refused("constructor + 1"), /not an input/);
        assert.match(refused("__proto__ + 1"), /not an input/);
    });
});

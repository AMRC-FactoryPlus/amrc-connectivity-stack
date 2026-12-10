/*
 * ACS Derived Metrics
 * The formula language: its parser, type checks and compiler
 * Copyright 2026 University of Sheffield
 */

/* A formula is parsed once into a tree, checked against the types of
 * its inputs, and compiled into nested plain functions. It is never
 * passed to eval, to Function or to a vm context, and every name is
 * looked up in a table that has no prototype. */

import { ValueClass } from "./sparkplug.js";

/* A value inside a formula. null is a null, and also the result of any
 * step that has no value. */
export type V = number | boolean | string | bigint | null;

/* A compiled formula takes its input values by slot. */
export type Evaluate = (vals: V[]) => V;

export interface CompiledFormula {
    evaluate: Evaluate,
    /* The type of the result, where the input types decide it. */
    type: ValueClass,
    /* The input names the formula uses. */
    names: Set<string>,
}

export type FormulaResult =
    | { ok: true, formula: CompiledFormula }
    | { ok: false, problems: string[] };

export const MAX_LENGTH = 1024;
export const MAX_NODES = 256;
export const MAX_DEPTH = 32;

/* The words of the language, matched in any letter case. */
export const WORDS = ["and", "or", "not", "true", "false"];

/* The constants. Input names may not take these. */
export const CONSTANTS: Record<string, number> = Object.assign(Object.create(null), {
    pi: Math.PI,
    e:  Math.E,
});

/* Tokens */

type Tok =
    | { t: "num", v: number, pos: number }
    | { t: "str", v: string, pos: number }
    | { t: "name", v: string, pos: number }
    | { t: "word", v: string, pos: number }
    | { t: "op", v: string, pos: number }
    | { t: "end", pos: number };

class FormulaError extends Error {
    constructor (message: string, pos?: number) {
        super(pos == undefined ? message : `${message}, at character ${pos + 1}`);
    }
}

const REFUSED: Record<string, string> = Object.assign(Object.create(null), {
    "^":    "^ is not part of the language: use pow(x, y)",
    "&&":   "&& is not part of the language: use and",
    "&":    "& is not part of the language: use and, or bit(x, n) and bits(x, start, count) for bits",
    "||":   "|| is not part of the language: use or",
    "|":    "| is not part of the language: use or, or bit(x, n) and bits(x, start, count) for bits",
    "!":    "! is not part of the language: use not",
    "=":    "= is not part of the language: use == to compare",
});

const OPS = ["==", "!=", "<=", ">=", "<", ">", "+", "-", "*", "/", "%", "(", ")", ","];

function is_digit (c: string) { return c >= "0" && c <= "9"; }
function is_name_start (c: string) { return /[A-Za-z_]/.test(c); }
function is_name_char (c: string) { return /[A-Za-z0-9_]/.test(c); }

function lex (src: string): Tok[] {
    const toks: Tok[] = [];
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        if (c == " " || c == "\t" || c == "\n" || c == "\r") { i++; continue; }
        const pos = i;

        if (is_digit(c)) {
            let text: string;
            let v: number;
            const hex = /^0[xX][0-9A-Fa-f]+/.exec(src.slice(i));
            if (hex) {
                text = hex[0];
                v = parseInt(text.slice(2), 16);
                if (!Number.isSafeInteger(v))
                    throw new FormulaError(`the number ${text} is larger than 2^53`, pos);
            }
            else {
                const dec = /^[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?/.exec(src.slice(i))!;
                text = dec[0];
                v = Number(text);
                if (!Number.isFinite(v))
                    throw new FormulaError(`the number ${text} is too large`, pos);
            }
            i += text.length;
            if (i < src.length && (is_name_char(src[i]) || src[i] == "."))
                throw new FormulaError(`the number ${text} runs into "${src[i]}"`, pos);
            toks.push({ t: "num", v, pos });
            continue;
        }

        if (is_name_start(c)) {
            let j = i + 1;
            while (j < src.length && is_name_char(src[j])) j++;
            const name = src.slice(i, j);
            const lower = name.toLowerCase();
            if (WORDS.includes(lower))
                toks.push({ t: "word", v: lower, pos });
            else
                toks.push({ t: "name", v: name, pos });
            i = j;
            continue;
        }

        if (c == "'" || c == '"') {
            let j = i + 1;
            let v = "";
            for (;;) {
                if (j >= src.length)
                    throw new FormulaError("a string has no closing quote", pos);
                const d = src[j];
                if (d == c) { j++; break; }
                if (d == "\\") {
                    const e = src[j + 1];
                    if (e == "\\" || e == "'" || e == '"') { v += e; j += 2; continue; }
                    throw new FormulaError(
                        "a backslash in a string must be followed by \\, ' or \"", j);
                }
                v += d;
                j++;
            }
            toks.push({ t: "str", v, pos });
            i = j;
            continue;
        }

        const two = src.slice(i, i + 2);
        if (two in REFUSED) throw new FormulaError(REFUSED[two], pos);
        if (OPS.includes(two)) {
            toks.push({ t: "op", v: two, pos });
            i += 2;
            continue;
        }
        if (c in REFUSED) throw new FormulaError(REFUSED[c], pos);
        if (OPS.includes(c)) {
            toks.push({ t: "op", v: c, pos });
            i++;
            continue;
        }
        throw new FormulaError(`"${c}" is not part of the language`, pos);
    }
    toks.push({ t: "end", pos: src.length });
    return toks;
}

/* The tree */

type Node =
    | { k: "num", v: number, pos: number }
    | { k: "str", v: string, pos: number }
    | { k: "bool", v: boolean, pos: number }
    | { k: "name", v: string, pos: number }
    | { k: "call", fn: string, args: Node[], pos: number }
    | { k: "un", op: string, a: Node, pos: number }
    | { k: "bin", op: string, a: Node, b: Node, pos: number };

class Parser {
    toks: Tok[];
    i = 0;
    nodes = 0;
    /* How deeply the parser has recursed into brackets, calls, not and
     * minus. It bounds the recursion before the tree is measured. */
    level = 0;

    enter (pos: number) {
        if (++this.level > MAX_DEPTH)
            throw new FormulaError(`the formula is nested more than ${MAX_DEPTH} deep`, pos);
    }

    constructor (toks: Tok[]) { this.toks = toks; }

    peek () { return this.toks[this.i]; }
    next () { return this.toks[this.i++]; }

    node<T extends Node> (n: T): T {
        if (++this.nodes > MAX_NODES)
            throw new FormulaError(`the formula has more than ${MAX_NODES} parts`);
        return n;
    }

    is_op (v: string) {
        const t = this.peek();
        return t.t == "op" && t.v == v;
    }
    is_word (v: string) {
        const t = this.peek();
        return t.t == "word" && t.v == v;
    }

    expect_op (v: string) {
        const t = this.next();
        if (t.t != "op" || t.v != v)
            throw new FormulaError(`expected "${v}" but found ${describe(t)}`, t.pos);
    }

    parse (): Node {
        const n = this.or();
        const t = this.peek();
        if (t.t != "end")
            throw new FormulaError(`expected the end of the formula but found ${describe(t)}`, t.pos);
        return n;
    }

    or (): Node {
        let a = this.and();
        while (this.is_word("or")) {
            const pos = this.next().pos;
            a = this.node({ k: "bin", op: "or", a, b: this.and(), pos });
        }
        return a;
    }

    and (): Node {
        let a = this.not();
        while (this.is_word("and")) {
            const pos = this.next().pos;
            a = this.node({ k: "bin", op: "and", a, b: this.not(), pos });
        }
        return a;
    }

    not (): Node {
        if (this.is_word("not")) {
            const pos = this.next().pos;
            this.enter(pos);
            const a = this.not();
            this.level--;
            return this.node({ k: "un", op: "not", a, pos });
        }
        return this.compare();
    }

    compare (): Node {
        const a = this.sum();
        const t = this.peek();
        if (t.t == "op" && ["==", "!=", "<", "<=", ">", ">="].includes(t.v)) {
            this.next();
            const n = this.node({ k: "bin", op: t.v, a, b: this.sum(), pos: t.pos });
            const u = this.peek();
            if (u.t == "op" && ["==", "!=", "<", "<=", ">", ">="].includes(u.v))
                throw new FormulaError(
                    "comparisons can't be chained: join them with and", u.pos);
            return n;
        }
        return a;
    }

    sum (): Node {
        let a = this.term();
        for (;;) {
            const t = this.peek();
            if (t.t != "op" || (t.v != "+" && t.v != "-")) return a;
            this.next();
            a = this.node({ k: "bin", op: t.v, a, b: this.term(), pos: t.pos });
        }
    }

    term (): Node {
        let a = this.unary();
        for (;;) {
            const t = this.peek();
            if (t.t != "op" || (t.v != "*" && t.v != "/" && t.v != "%")) return a;
            this.next();
            a = this.node({ k: "bin", op: t.v, a, b: this.unary(), pos: t.pos });
        }
    }

    unary (): Node {
        if (this.is_op("-")) {
            const pos = this.next().pos;
            this.enter(pos);
            const a = this.unary();
            this.level--;
            return this.node({ k: "un", op: "-", a, pos });
        }
        return this.primary();
    }

    primary (): Node {
        const t = this.next();
        switch (t.t) {
            case "num":
                return this.node({ k: "num", v: t.v, pos: t.pos });
            case "str":
                return this.node({ k: "str", v: t.v, pos: t.pos });
            case "word":
                if (t.v == "true" || t.v == "false")
                    return this.node({ k: "bool", v: t.v == "true", pos: t.pos });
                throw new FormulaError(`expected a value but found "${t.v}"`, t.pos);
            case "name":
                if (this.is_op("(")) {
                    this.next();
                    this.enter(t.pos);
                    const args = [this.or()];
                    while (this.is_op(",")) {
                        this.next();
                        args.push(this.or());
                    }
                    this.expect_op(")");
                    this.level--;
                    return this.node({ k: "call", fn: t.v, args, pos: t.pos });
                }
                return this.node({ k: "name", v: t.v, pos: t.pos });
            case "op":
                if (t.v == "(") {
                    this.enter(t.pos);
                    const n = this.or();
                    this.expect_op(")");
                    this.level--;
                    return n;
                }
                throw new FormulaError(`expected a value but found "${t.v}"`, t.pos);
            case "end":
                throw new FormulaError("the formula ends too soon", t.pos);
        }
    }
}

function describe (t: Tok): string {
    switch (t.t) {
        case "end":     return "the end of the formula";
        case "num":     return `the number ${t.v}`;
        case "str":     return "a string";
        default:        return `"${t.v}"`;
    }
}

function depth (n: Node): number {
    switch (n.k) {
        case "call":    return 1 + Math.max(...n.args.map(depth));
        case "un":      return 1 + depth(n.a);
        case "bin":     return 1 + Math.max(depth(n.a), depth(n.b));
        default:        return 1;
    }
}

/* Run-time helpers */

const SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

/* A value as a number for arithmetic. A 64-bit integer is a number
 * within plus or minus 2^53 and has no value outside it. */
export function num (v: V): number | null {
    if (typeof v == "number") return v;
    if (typeof v == "bigint")
        return v <= SAFE_BIG && v >= -SAFE_BIG ? Number(v) : null;
    return null;
}

function fin (x: number): number | null {
    return Number.isFinite(x) ? x : null;
}

/* A value as a 64-bit integer for bit and bits. A fraction has none.
 * A negative number is taken in its two's complement form at width
 * bits. */
export function as_bits (v: V, width = 64): bigint | null {
    let b: bigint;
    if (typeof v == "bigint") b = v;
    else if (typeof v == "number") {
        if (!Number.isInteger(v)) return null;
        b = BigInt(v);
    }
    else return null;
    if (b < 0n) b = BigInt.asUintN(width, b);
    else if (b >= 1n << 64n) return null;
    return b;
}

/* Bit n of v, or null. */
export function get_bit (v: V, n: number, width = 64): boolean | null {
    if (!Number.isInteger(n) || n < 0 || n > 63) return null;
    if (typeof v == "number" && Number.isInteger(v) && v >= 0 && v <= 0x7fffffff && n < 31)
        return ((v >>> n) & 1) == 1;
    const b = as_bits(v, width);
    if (b == null) return null;
    return ((b >> BigInt(n)) & 1n) == 1n;
}

/* count bits of v from start, as an unsigned number, or null. */
export function get_bits (v: V, start: number, count: number, width = 64): number | null {
    if (!Number.isInteger(start) || start < 0 || start > 63) return null;
    if (!Number.isInteger(count) || count < 1 || count > 32) return null;
    if (start + count > 64) return null;
    if (typeof v == "number" && Number.isInteger(v) && v >= 0 && v <= 0x7fffffff
        && start + count <= 31)
        return (v >>> start) & ((1 << count) - 1);
    const b = as_bits(v, width);
    if (b == null) return null;
    return Number((b >> BigInt(start)) & ((1n << BigInt(count)) - 1n));
}

/* Round to the nearest whole number, with halves away from zero. */
export function round_half_away (x: number) {
    return x < 0 ? -Math.round(-x) : Math.round(x);
}

/* Normalise a value for == and !=. */
function eq_value (v: V): V {
    return typeof v == "bigint" ? num(v) : v;
}

/* Functions */

type Fn = {
    min: number,
    max: number,
    /* The argument types, by position. The last repeats. */
    args: ValueClass[],
    type: ValueClass,
    impl: (...a: V[]) => V,
};

function math1 (f: (x: number) => number): Fn {
    return {
        min: 1, max: 1, args: ["number"], type: "number",
        impl: (a) => { const x = num(a); return x == null ? null : fin(f(x)); },
    };
}

function math2 (f: (x: number, y: number) => number): Fn {
    return {
        min: 2, max: 2, args: ["number", "number"], type: "number",
        impl: (a, b) => {
            const x = num(a), y = num(b);
            return x == null || y == null ? null : fin(f(x, y));
        },
    };
}

function mathn (f: (...x: number[]) => number): Fn {
    return {
        min: 2, max: 32, args: ["number"], type: "number",
        impl: (...a) => {
            const xs: number[] = [];
            for (const v of a) {
                const x = num(v);
                if (x == null) return null;
                xs.push(x);
            }
            return fin(f(...xs));
        },
    };
}

export const FUNCTIONS: Record<string, Fn> = Object.assign(Object.create(null), {
    abs:    math1(Math.abs),
    min:    mathn(Math.min),
    max:    mathn(Math.max),
    round:  math1(round_half_away),
    floor:  math1(Math.floor),
    ceil:   math1(Math.ceil),
    trunc:  math1(Math.trunc),
    sqrt:   math1(Math.sqrt),
    pow:    math2(Math.pow),
    exp:    math1(Math.exp),
    ln:     math1(Math.log),
    log10:  math1(Math.log10),
    clamp:  {
        min: 3, max: 3, args: ["number", "number", "number"], type: "number",
        impl: (a: V, b: V, c: V) => {
            const x = num(a), lo = num(b), hi = num(c);
            if (x == null || lo == null || hi == null || lo > hi) return null;
            return Math.min(Math.max(x, lo), hi);
        },
    },
    sin:    math1(Math.sin),
    cos:    math1(Math.cos),
    tan:    math1(Math.tan),
    asin:   math1(Math.asin),
    acos:   math1(Math.acos),
    atan:   math1(Math.atan),
    atan2:  math2(Math.atan2),
    bit:    {
        min: 2, max: 2, args: ["number", "number"], type: "boolean",
        impl: (x: V, n: V) => {
            const i = num(n);
            return i == null ? null : get_bit(x, i);
        },
    },
    bits:   {
        min: 3, max: 3, args: ["number", "number", "number"], type: "number",
        impl: (x: V, s: V, c: V) => {
            const start = num(s), count = num(c);
            return start == null || count == null ? null : get_bits(x, start, count);
        },
    },
    /* if is lazy and is compiled on its own. */
    if:     { min: 3, max: 3, args: ["boolean", "any", "any"], type: "any", impl: () => null },
});

/* The compiler */

function own (o: object, k: string) {
    return Object.prototype.hasOwnProperty.call(o, k);
}

type Compiled = { type: ValueClass, fn: Evaluate };

const CLASS_NAME: Record<ValueClass, string> = {
    number: "a number", boolean: "a Boolean", string: "a string", any: "a value",
};

class Compiler {
    types: Record<string, ValueClass>;
    slots: Record<string, number>;
    names = new Set<string>();

    constructor (types: Record<string, ValueClass>, slots: Record<string, number>) {
        this.types = types;
        this.slots = slots;
    }

    need (c: Compiled, cls: ValueClass, what: string, pos: number) {
        if (c.type == "any" || c.type == cls) return;
        throw new FormulaError(`${what} needs ${CLASS_NAME[cls]}, not ${CLASS_NAME[c.type]}`, pos);
    }

    compile (n: Node): Compiled {
        switch (n.k) {
            case "num": {
                const v = n.v;
                return { type: "number", fn: () => v };
            }
            case "str": {
                const v = n.v;
                return { type: "string", fn: () => v };
            }
            case "bool": {
                const v = n.v;
                return { type: "boolean", fn: () => v };
            }
            case "name":
                return this.name(n.v, n.pos);
            case "call":
                return this.call(n.fn, n.args, n.pos);
            case "un":
                return this.unary(n.op, this.compile(n.a), n.pos);
            case "bin":
                return this.binary(n.op, this.compile(n.a), this.compile(n.b), n.pos);
        }
    }

    name (name: string, pos: number): Compiled {
        if (own(this.slots, name)) {
            this.names.add(name);
            const slot = this.slots[name];
            return { type: own(this.types, name) ? this.types[name] : "any", fn: vals => vals[slot] };
        }
        if (name in CONSTANTS) {
            const v = CONSTANTS[name];
            return { type: "number", fn: () => v };
        }
        if (name in FUNCTIONS)
            throw new FormulaError(`${name} is a function, so it needs ( ) after it`, pos);
        throw new FormulaError(`"${name}" is not an input, a constant or a function`, pos);
    }

    call (name: string, nodes: Node[], pos: number): Compiled {
        const fn = FUNCTIONS[name];
        if (!fn) {
            if (own(this.slots, name) || name in CONSTANTS)
                throw new FormulaError(`${name} is not a function`, pos);
            throw new FormulaError(`there is no function called ${name}`, pos);
        }
        if (nodes.length < fn.min || nodes.length > fn.max) {
            const want = fn.min == fn.max ? `${fn.min}` : `at least ${fn.min}`;
            throw new FormulaError(
                `${name} takes ${want} argument${fn.min == 1 && fn.max == 1 ? "" : "s"}, not ${nodes.length}`, pos);
        }
        const args = nodes.map(a => this.compile(a));
        args.forEach((a, i) => {
            const cls = fn.args[Math.min(i, fn.args.length - 1)];
            if (cls != "any")
                this.need(a, cls, `argument ${i + 1} of ${name}`, nodes[i].pos);
        });

        if (name == "if") {
            const [c, a, b] = args;
            if (a.type != "any" && b.type != "any" && a.type != b.type)
                throw new FormulaError(
                    `the two choices of if must be of one type, not ${CLASS_NAME[a.type]} and ${CLASS_NAME[b.type]}`, pos);
            const fc = c.fn, fa = a.fn, fb = b.fn;
            return {
                type: a.type != "any" ? a.type : b.type,
                fn: vals => {
                    const v = fc(vals);
                    return v === true ? fa(vals) : v === false ? fb(vals) : null;
                },
            };
        }

        const impl = fn.impl;
        const fns = args.map(a => a.fn);
        let f: Evaluate;
        switch (fns.length) {
            case 1: {
                const [f0] = fns;
                f = vals => impl(f0(vals));
                break;
            }
            case 2: {
                const [f0, f1] = fns;
                f = vals => impl(f0(vals), f1(vals));
                break;
            }
            case 3: {
                const [f0, f1, f2] = fns;
                f = vals => impl(f0(vals), f1(vals), f2(vals));
                break;
            }
            default:
                f = vals => impl(...fns.map(g => g(vals)));
        }
        return { type: fn.type, fn: f };
    }

    unary (op: string, a: Compiled, pos: number): Compiled {
        const fa = a.fn;
        if (op == "not") {
            this.need(a, "boolean", "not", pos);
            return {
                type: "boolean",
                fn: vals => { const v = fa(vals); return typeof v == "boolean" ? !v : null; },
            };
        }
        this.need(a, "number", "-", pos);
        return {
            type: "number",
            fn: vals => { const v = num(fa(vals)); return v == null ? null : -v; },
        };
    }

    binary (op: string, a: Compiled, b: Compiled, pos: number): Compiled {
        const fa = a.fn, fb = b.fn;
        switch (op) {
            case "and":
                this.need(a, "boolean", "and", pos);
                this.need(b, "boolean", "and", pos);
                return {
                    type: "boolean",
                    fn: vals => {
                        const x = fa(vals);
                        if (x === false) return false;
                        if (x !== true) return null;
                        const y = fb(vals);
                        return typeof y == "boolean" ? y : null;
                    },
                };
            case "or":
                this.need(a, "boolean", "or", pos);
                this.need(b, "boolean", "or", pos);
                return {
                    type: "boolean",
                    fn: vals => {
                        const x = fa(vals);
                        if (x === true) return true;
                        if (x !== false) return null;
                        const y = fb(vals);
                        return typeof y == "boolean" ? y : null;
                    },
                };
            case "==":
            case "!=": {
                if (a.type != "any" && b.type != "any" && a.type != b.type)
                    throw new FormulaError(
                        `${op} compares two values of one type, not ${CLASS_NAME[a.type]} and ${CLASS_NAME[b.type]}`, pos);
                const want = op == "==";
                return {
                    type: "boolean",
                    fn: vals => {
                        const x = eq_value(fa(vals));
                        if (x === null) return null;
                        const y = eq_value(fb(vals));
                        if (y === null || typeof x != typeof y) return null;
                        return (x === y) == want;
                    },
                };
            }
            case "<":
            case "<=":
            case ">":
            case ">=": {
                this.need(a, "number", op, pos);
                this.need(b, "number", op, pos);
                const cmp = op == "<" ? (x: number, y: number) => x < y
                    : op == "<=" ? (x: number, y: number) => x <= y
                    : op == ">" ? (x: number, y: number) => x > y
                    : (x: number, y: number) => x >= y;
                return {
                    type: "boolean",
                    fn: vals => {
                        const x = num(fa(vals));
                        if (x == null) return null;
                        const y = num(fb(vals));
                        return y == null ? null : cmp(x, y);
                    },
                };
            }
        }

        this.need(a, "number", op, pos);
        this.need(b, "number", op, pos);
        let f: (x: number, y: number) => number | null;
        switch (op) {
            case "+": f = (x, y) => fin(x + y); break;
            case "-": f = (x, y) => fin(x - y); break;
            case "*": f = (x, y) => fin(x * y); break;
            case "/": f = (x, y) => fin(x / y); break;
            /* The result takes the sign of the divisor. */
            case "%": f = (x, y) => y == 0 ? null : fin(((x % y) + y) % y); break;
            default: throw new FormulaError(`unknown operator ${op}`, pos);
        }
        return {
            type: "number",
            fn: vals => {
                const x = num(fa(vals));
                if (x == null) return null;
                const y = num(fb(vals));
                return y == null ? null : f(x, y);
            },
        };
    }
}

/* Parse, check and compile a formula. types gives the class of each
 * input, and slots the position of each input in the array the
 * compiled formula is called with. */
export function compile_formula (
    text: string,
    types: Record<string, ValueClass>,
    slots: Record<string, number>,
): FormulaResult {
    if (typeof text != "string")
        return { ok: false, problems: ["the formula must be a string"] };
    if (text.length > MAX_LENGTH)
        return { ok: false, problems: [`the formula is longer than ${MAX_LENGTH} characters`] };
    if (text.trim() == "")
        return { ok: false, problems: ["the formula is empty"] };
    try {
        const tree = new Parser(lex(text)).parse();
        if (depth(tree) > MAX_DEPTH)
            throw new FormulaError(`the formula is nested more than ${MAX_DEPTH} deep`);
        const c = new Compiler(types, slots);
        const out = c.compile(tree);
        return { ok: true, formula: { evaluate: out.fn, type: out.type, names: c.names } };
    }
    catch (e) {
        if (e instanceof FormulaError)
            return { ok: false, problems: [e.message] };
        throw e;
    }
}

/*
 * ACS Derived Metrics
 * Parse and check one rule, and compile its calculation
 * Copyright 2026 University of Sheffield
 */

import {
    compile_formula, get_bit, get_bits, num, round_half_away, V, WORDS, CONSTANTS,
} from "./formula.js";
import {
    base_type, check_sample, fit_result, is_input_type, is_integer_type,
    is_known_type, is_result_type, Refusal, type_width, value_class, ValueClass,
} from "./sparkplug.js";
import { canonical_json, sha256_hex, utf8 } from "./sha256.js";
import { Issue, Source, Value } from "./types.js";

export type Kind =
    | "Scale" | "Bit" | "Map" | "Formula"
    | "Window" | "Count" | "Time_Between" | "Time_In_State";

export const KINDS: Kind[] = [
    "Scale", "Bit", "Map", "Formula", "Window", "Count", "Time_Between", "Time_In_State",
];

/* The kinds that keep no history. Only these may join a group, and
 * these are recalculated when the engine resumes. */
export const STATELESS_KINDS: Kind[] = ["Scale", "Bit", "Map", "Formula"];

export const WINDOW_FUNCTIONS = [
    "Mean", "Min", "Max", "Samples", "Sum", "Rate", "Time_True", "Edges",
];

/* The limits of section 5.4. */
export const Limits = {
    inputs:         32,
    derived:        500,
    map_entries:    256,
    map_to:         128,
    input_name:     32,
    group_name:     64,
    address:        512,
    wait:           [1, 10_000],
    within:         [1, 60_000],
    every:          100,
    period:         100,
    stale_after:    100,
    /* 12 kB, as UTF-8 bytes of the rule's JSON. */
    rule_bytes:     12 * 1024,
};

const COMMON_KEYS = ["Kind", "Inputs", "Trigger", "Stale_After", "Group"];
const KIND_KEYS: Record<Kind, string[]> = {
    Scale:          ["Scale", "Offset", "Round"],
    Bit:            ["Bit", "Count"],
    Map:            ["Map", "Default", "Bit", "Count"],
    Formula:        ["Formula"],
    Window:         ["Function", "Period", "Of"],
    Count:          ["Of"],
    Time_Between:   ["Of"],
    Time_In_State:  ["Of"],
};

/* An input definition as written in a rule. */
export interface MetricInput {
    Metric: string,
}
export interface DirectInput {
    Address: string,
    Path?: string,
    Type: string,
    Connection?: string,
}
export type InputDef = MetricInput | DirectInput;

/* What the caller knows about an input: the declared type of a metric
 * input, whether it is a static metric and its value, and the source
 * of the input. A direct read's type is in the rule. */
export interface InputContext {
    type?: string,
    static?: boolean,
    value?: unknown,
    source?: Source | null,
}

export interface RuleContext {
    /* The metric's declared Sparkplug type. */
    type: string,
    /* What is known of each input, by input name. */
    inputs?: Record<string, InputContext>,
    /* The rule is checked as a member of a group, whose trigger and
     * warnings the device check handles. Defaults to whether the rule
     * names a group. */
    grouped?: boolean,
}

export type Trigger =
    | { On: "Change", From?: string[], Wait?: number }
    | { On: "All", Within?: number }
    | { On: "Interval", Every: number };

export interface RuleInput {
    name: string,
    def: InputDef,
    /* The engine's name for the input: the metric name for a metric
     * input, and input_id() of the definition for a direct read. */
    id: string,
    type?: string,
    cls: ValueClass,
    width: number,
    static: boolean,
    value?: Value,
    source: Source | null,
}

export interface CompiledRule {
    kind: Kind,
    type: string,
    rule: Record<string, unknown>,
    inputs: RuleInput[],
    trigger: Trigger | null,
    stale_after: number | null,
    group: string | null,
    stateful: boolean,
    /* The calculation for a kind with no history. For the other kinds,
     * the value of the condition or of the windowed value. Takes the
     * input values in the order of inputs. */
    evaluate: (vals: V[]) => V,
    window?: { function: string, period: number },
}

export type CompileResult =
    | { ok: true, rule: CompiledRule, warnings: Issue[] }
    | { ok: false, problems: Issue[], warnings: Issue[] };

const NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

function is_object (v: unknown): v is Record<string, unknown> {
    return v != null && typeof v == "object" && !Array.isArray(v);
}

function has (o: Record<string, unknown>, k: string) {
    return Object.prototype.hasOwnProperty.call(o, k);
}

/* The engine's name for an input. A metric input is named by its
 * metric. Direct reads with the same connection, address, path and
 * type share one name, so the Edge Agent decodes them once. A direct
 * read with no Connection uses the device's first connection. */
export function input_id (def: InputDef): string {
    if ("Metric" in def) return def.Metric;
    return "direct:" + JSON.stringify([
        def.Connection ?? "", def.Address, def.Path ?? "", def.Type,
    ]);
}

/* Is a rule input a metric input or a direct read. */
export function is_metric_input (def: InputDef): def is MetricInput {
    return "Metric" in def;
}

/* Parse a rule from its stored string, or take it as given. Returns
 * the rule object or a problem. */
export function parse_rule (rule: unknown): { ok: true, rule: Record<string, unknown> } | { ok: false, problem: Issue } {
    let text: string;
    let obj: unknown = rule;
    if (typeof rule == "string") {
        text = rule;
        try {
            obj = JSON.parse(rule);
        }
        catch (e) {
            return { ok: false, problem: { field: "", message: `the rule is not valid JSON: ${(e as Error).message}` } };
        }
    }
    else {
        try {
            text = JSON.stringify(rule) ?? "";
        }
        catch (e) {
            return { ok: false, problem: { field: "", message: "the rule can't be written as JSON" } };
        }
    }
    if (!is_object(obj))
        return { ok: false, problem: { field: "", message: "the rule must be a JSON object" } };
    if (utf8(text).length > Limits.rule_bytes)
        return { ok: false, problem: { field: "", message: `the rule is larger than ${Limits.rule_bytes} bytes` } };
    return { ok: true, rule: obj };
}

/* The revision of a rule (section 9): 12 hexadecimal digits of a
 * SHA-256 of the rule in a fixed form, with the connection each input
 * is read through. It changes when the rule, an input or the source of
 * an input changes. */
export function rule_revision (rule: unknown, connections: Record<string, string | null | undefined>): string {
    const parsed = parse_rule(rule);
    const body = parsed.ok ? parsed.rule : rule;
    const conns: Record<string, string> = {};
    for (const k of Object.keys(connections).sort())
        conns[k] = connections[k] ?? "";
    return sha256_hex(canonical_json({ rule: body, connections: conns })).slice(0, 12);
}

class Checker {
    problems: Issue[] = [];
    warnings: Issue[] = [];

    problem (field: string, message: string) {
        this.problems.push({ field, message });
    }
    warn (field: string, message: string) {
        this.warnings.push({ field, message });
    }

    /* A whole number in a range, or undefined when absent. */
    int (o: Record<string, unknown>, key: string, lo: number, hi: number, field = key): number | undefined {
        if (!has(o, key) || o[key] === undefined) return undefined;
        const v = o[key];
        if (typeof v != "number" || !Number.isInteger(v)) {
            this.problem(field, `${key} must be a whole number`);
            return undefined;
        }
        if (v < lo || v > hi) {
            this.problem(field, hi == Infinity
                ? `${key} must be ${lo} or more`
                : `${key} must be from ${lo} to ${hi}`);
            return undefined;
        }
        return v;
    }

    number (o: Record<string, unknown>, key: string, dflt: number): number {
        if (!has(o, key) || o[key] === undefined) return dflt;
        const v = o[key];
        if (typeof v != "number" || !Number.isFinite(v)) {
            this.problem(key, `${key} must be a number`);
            return dflt;
        }
        return v;
    }
}

const CLASS_NAME: Record<ValueClass, string> = {
    number: "a number", boolean: "a Boolean", string: "a string", any: "a value",
};

/* Check one rule, and compile it when it has no problems (section
 * 13.1). */
export function compile_rule (rule: unknown, context: RuleContext): CompileResult {
    const c = new Checker();
    const fail = (): CompileResult => ({ ok: false, problems: c.problems, warnings: c.warnings });

    const parsed = parse_rule(rule);
    if (parsed.ok === false) {
        c.problems.push(parsed.problem);
        return fail();
    }
    const r = parsed.rule;
    const ctx_inputs = context.inputs ?? {};

    /* The metric's own type */
    const type = context.type;
    if (typeof type != "string" || !is_known_type(type))
        c.problem("", `the metric's type ${type} is not a Sparkplug type`);
    else if (!is_result_type(type))
        c.problem("", `a derived metric can't have the type ${type}`);
    const out_cls = value_class(type);

    /* Kind and keys */
    const kind = r.Kind as Kind;
    if (!has(r, "Kind")) {
        c.problem("Kind", "the rule has no Kind");
        return fail();
    }
    if (!KINDS.includes(kind)) {
        c.problem("Kind", `${String(r.Kind)} is not a kind of rule: use one of ${KINDS.join(", ")}`);
        return fail();
    }
    const allowed = [...COMMON_KEYS, ...KIND_KEYS[kind]];
    for (const k of Object.keys(r))
        if (!allowed.includes(k))
            c.problem(k, `${k} is not a key of a ${kind} rule`);
    const stateful = !STATELESS_KINDS.includes(kind);

    /* Inputs */
    const inputs: RuleInput[] = [];
    if (!is_object(r.Inputs)) {
        c.problem("Inputs", "the rule must have Inputs, a map from input name to input");
        return fail();
    }
    const names = Object.keys(r.Inputs);
    if (names.length < 1)
        c.problem("Inputs", "the rule must have at least one input");
    if (names.length > Limits.inputs)
        c.problem("Inputs", `a rule may have at most ${Limits.inputs} inputs`);
    for (const name of names) {
        const input = check_input(c, name, r.Inputs[name], ctx_inputs[name]);
        if (input) inputs.push(input);
    }
    if (c.problems.length) return fail();

    const by_name: Record<string, RuleInput> = Object.create(null);
    for (const i of inputs) by_name[i.name] = i;
    const live = inputs.filter(i => !i.static);
    if (live.length == 0)
        c.warn("Inputs", "every input is static, so the rule is calculated only when the device is born");

    /* Group */
    let group: string | null = null;
    if (has(r, "Group") && r.Group !== undefined) {
        if (typeof r.Group != "string" || r.Group == "")
            c.problem("Group", "Group must be a name");
        else if (r.Group.length > Limits.group_name)
            c.problem("Group", `a group name may have at most ${Limits.group_name} characters`);
        else if (stateful)
            c.problem("Group", "only Scale, Bit, Map and Formula rules may join a group");
        else
            group = r.Group;
    }
    const grouped = context.grouped ?? group != null;

    /* Trigger and Stale_After */
    const trigger = check_trigger(c, r, by_name);
    const stale_after = c.int(r, "Stale_After", Limits.stale_after, Infinity) ?? null;
    if (trigger?.On == "All" && stale_after == null && !c.problems.some(p => p.field == "Stale_After"))
        c.problem("Stale_After", "a rule with the All trigger must have Stale_After, as a failed read sends nothing");
    if (!trigger && live.length > 1)
        c.problem("Trigger", "a rule with more than one input must have a Trigger that says when it is calculated");

    if (!grouped)
        source_warnings(c, trigger, stale_after, live);

    /* The kind */
    let evaluate: ((vals: V[]) => V) | undefined;
    let window: CompiledRule["window"];
    switch (kind) {
        case "Scale":
            evaluate = compile_scale(c, r, inputs, out_cls, type);
            break;
        case "Bit":
            evaluate = compile_bit(c, r, inputs, out_cls);
            break;
        case "Map":
            evaluate = compile_map(c, r, inputs, type);
            break;
        case "Formula":
            evaluate = compile_formula_kind(c, r, "Formula", inputs, out_cls, true)?.evaluate;
            break;
        case "Window": {
            const fn = r.Function;
            if (typeof fn != "string" || !WINDOW_FUNCTIONS.includes(fn))
                c.problem("Function", `Function must be one of ${WINDOW_FUNCTIONS.join(", ")}`);
            const period = c.int(r, "Period", Limits.period, Infinity);
            if (!has(r, "Period")) c.problem("Period", "a Window rule must have a Period in milliseconds");
            const need: ValueClass = fn == "Time_True" || fn == "Edges" ? "boolean"
                : fn == "Samples" ? "any" : "number";
            evaluate = compile_condition(c, r, inputs, need, fn ? `the ${fn} function` : "the window");
            if (out_cls != "number" && out_cls != "any")
                c.problem("", `a Window rule gives a number, but the metric is ${CLASS_NAME[out_cls]}`);
            if (typeof fn == "string" && period != undefined)
                window = { function: fn, period };
            break;
        }
        case "Count":
        case "Time_Between":
        case "Time_In_State":
            evaluate = compile_condition(c, r, inputs, "boolean", `a ${kind} rule`);
            if (out_cls != "number" && out_cls != "any")
                c.problem("", `a ${kind} rule gives a number, but the metric is ${CLASS_NAME[out_cls]}`);
            if (kind != "Count" && is_integer_type(type))
                c.warn("", `a ${kind} rule gives seconds with a fraction, which an integer type can't hold: use Float or Double`);
            break;
    }

    if (c.problems.length || !evaluate) return fail();
    return {
        ok: true,
        warnings: c.warnings,
        rule: {
            kind, type, rule: r, inputs, trigger, stale_after, group, stateful,
            evaluate, window,
        },
    };
}

function check_input (c: Checker, name: string, def: unknown, ctx: InputContext | undefined): RuleInput | undefined {
    const field = `Inputs.${name}`;
    if (!NAME_RE.test(name)) {
        c.problem(field, `the input name ${name} must be a letter followed by letters, digits and underscores`);
        return;
    }
    if (name.length > Limits.input_name) {
        c.problem(field, `the input name ${name} is longer than ${Limits.input_name} characters`);
        return;
    }
    if (WORDS.includes(name.toLowerCase())) {
        c.problem(field, `${name} is a word of the formula language and can't name an input`);
        return;
    }
    if (name in CONSTANTS) {
        c.problem(field, `${name} is a constant of the formula language and can't name an input`);
        return;
    }
    if (!is_object(def)) {
        c.problem(field, "an input must be an object with Metric, or with Address and Type");
        return;
    }

    if (has(def, "Metric")) {
        for (const k of Object.keys(def))
            if (k != "Metric")
                c.problem(`${field}.${k}`, `a metric input has only Metric, not ${k}`);
        if (typeof def.Metric != "string" || def.Metric == "") {
            c.problem(`${field}.Metric`, "Metric must be the name of a metric of the device");
            return;
        }
        const type = ctx?.type;
        if (type != undefined) {
            if (!is_known_type(type)) {
                c.problem(field, `the metric ${def.Metric} has the type ${type}, which is not a Sparkplug type`);
                return;
            }
            if (!is_input_type(type)) {
                c.problem(field, `the metric ${def.Metric} has the type ${type}, which a rule can't read`);
                return;
            }
        }
        const cls = value_class(type);
        let value: Value | undefined;
        if (ctx?.static) {
            const v = check_sample(ctx.value, cls);
            if (v instanceof Refusal) {
                c.problem(field, `the static metric ${def.Metric} has no value a rule can use: it is ${v.reason}`);
                return;
            }
            value = v;
        }
        const d = { Metric: def.Metric };
        return {
            name, def: d, id: input_id(d), type: type == undefined ? undefined : base_type(type),
            cls, width: type_width(type), static: !!ctx?.static, value,
            source: ctx?.source ?? null,
        };
    }

    let ok = true;
    for (const k of Object.keys(def))
        if (!["Address", "Path", "Type", "Connection"].includes(k)) {
            c.problem(`${field}.${k}`, `a direct read has Address, Path, Type and Connection, not ${k}`);
            ok = false;
        }
    if (typeof def.Address != "string") {
        c.problem(`${field}.Address`, "an input needs Metric, or Address and Type");
        return;
    }
    if (def.Address.length > Limits.address) {
        c.problem(`${field}.Address`, `Address is longer than ${Limits.address} characters`);
        ok = false;
    }
    if (has(def, "Path") && def.Path !== undefined && def.Path !== null) {
        if (typeof def.Path != "string") {
            c.problem(`${field}.Path`, "Path must be a string");
            ok = false;
        }
        else if (def.Path.length > Limits.address) {
            c.problem(`${field}.Path`, `Path is longer than ${Limits.address} characters`);
            ok = false;
        }
    }
    if (typeof def.Type != "string" || !is_known_type(def.Type)) {
        c.problem(`${field}.Type`, `Type must be a Sparkplug type, not ${String(def.Type)}`);
        return;
    }
    if (!is_input_type(def.Type)) {
        c.problem(`${field}.Type`, `a rule can't read an input of type ${def.Type}`);
        return;
    }
    if (has(def, "Connection") && def.Connection !== undefined
        && (typeof def.Connection != "string" || def.Connection == "")) {
        c.problem(`${field}.Connection`, "Connection must be the UUID of one of the device's connections");
        ok = false;
    }
    if (!ok) return;

    const d: DirectInput = { Address: def.Address, Type: def.Type };
    if (typeof def.Path == "string") d.Path = def.Path;
    if (typeof def.Connection == "string") d.Connection = def.Connection;
    return {
        name, def: d, id: input_id(d), type: base_type(def.Type),
        cls: value_class(def.Type), width: type_width(def.Type), static: false,
        source: ctx?.source ?? null,
    };
}

function check_trigger (c: Checker, r: Record<string, unknown>, inputs: Record<string, RuleInput>): Trigger | null {
    if (!has(r, "Trigger") || r.Trigger === undefined || r.Trigger === null) return null;
    const t = r.Trigger;
    if (!is_object(t)) {
        c.problem("Trigger", "Trigger must be an object with On");
        return null;
    }
    const keys = (allowed: string[]) => {
        for (const k of Object.keys(t))
            if (!allowed.includes(k))
                c.problem(`Trigger.${k}`, `${k} is not a key of the ${String(t.On)} trigger`);
    };

    switch (t.On) {
        case "Change": {
            keys(["On", "From", "Wait"]);
            const out: Trigger = { On: "Change" };
            if (has(t, "From") && t.From !== undefined) {
                const from = t.From;
                if (!Array.isArray(from) || from.length == 0 || !from.every(f => typeof f == "string")) {
                    c.problem("Trigger.From", "From must be a list of input names");
                }
                else {
                    const seen = new Set<string>();
                    for (const f of from as string[]) {
                        if (!(f in inputs))
                            c.problem("Trigger.From", `${f} is not an input of the rule`);
                        else if (inputs[f].static)
                            c.problem("Trigger.From", `${f} is a static metric, which never changes`);
                        else if (seen.has(f))
                            c.problem("Trigger.From", `${f} is named twice`);
                        seen.add(f);
                    }
                    out.From = from as string[];
                }
            }
            const wait = c.int(t, "Wait", Limits.wait[0], Limits.wait[1], "Trigger.Wait");
            if (wait != undefined) out.Wait = wait;
            return out;
        }
        case "All": {
            keys(["On", "Within"]);
            const out: Trigger = { On: "All" };
            const within = c.int(t, "Within", Limits.within[0], Limits.within[1], "Trigger.Within");
            if (within != undefined) out.Within = within;
            return out;
        }
        case "Interval": {
            keys(["On", "Every"]);
            const every = c.int(t, "Every", Limits.every, Infinity, "Trigger.Every");
            if (!has(t, "Every"))
                c.problem("Trigger.Every", "the Interval trigger must have Every, in milliseconds");
            return every == undefined ? null : { On: "Interval", Every: every };
        }
        default:
            c.problem("Trigger.On", `On must be Change, All or Interval, not ${String(t.On)}`);
            return null;
    }
}

/* The warnings that come from the sources of a unit's inputs (section
 * 13.1). The device check gives them for a group as a whole. */
export function source_warnings (
    c: { warn (field: string, message: string): void },
    trigger: Trigger | null,
    stale_after: number | null,
    inputs: { name: string, source: Source | null }[],
) {
    const conns = new Set(inputs.map(i => i.source?.connection).filter(x => x != undefined));
    if (trigger?.On == "Change" && trigger.Wait == undefined && conns.size > 1)
        c.warn("Trigger", "the inputs are read through more than one connection, so a plain Change trigger "
            + "publishes a half-updated result whenever both change: add a Wait");
    if (trigger?.On == "All")
        for (const i of inputs)
            if (i.source && !i.source.polled)
                c.warn("Trigger", `input ${i.name} is not on a polled connection, so the All trigger may wait for it without limit`);
    if (stale_after != null) {
        const polled = inputs.filter(i => i.source?.polled);
        const slowest = Math.max(0, ...polled.map(i => i.source!.poll_interval ?? 0));
        if (slowest > stale_after)
            c.warn("Stale_After", `Stale_After is shorter than the slowest poll interval of the inputs, ${slowest} ms`);
        if (inputs.length && inputs.every(i => i.source) && polled.length == 0)
            c.warn("Stale_After", "no input is on a polled connection, so Stale_After has no effect");
    }
}

function single_input (c: Checker, inputs: RuleInput[], kind: string): RuleInput | undefined {
    if (inputs.length != 1) {
        c.problem("Inputs", `a ${kind} rule has exactly one input`);
        return;
    }
    return inputs[0];
}

function need_class (c: Checker, input: RuleInput, cls: ValueClass, what: string) {
    if (input.cls != "any" && cls != "any" && input.cls != cls)
        c.problem(`Inputs.${input.name}`, `${what} needs ${CLASS_NAME[cls]} input, and ${input.name} is ${CLASS_NAME[input.cls]}`);
}

function compile_scale (c: Checker, r: Record<string, unknown>, inputs: RuleInput[], out: ValueClass, type: string) {
    const scale = c.number(r, "Scale", 1);
    const offset = c.number(r, "Offset", 0);
    let round = false;
    if (has(r, "Round") && r.Round !== undefined) {
        if (typeof r.Round != "boolean") c.problem("Round", "Round must be true or false");
        else round = r.Round;
    }
    const input = single_input(c, inputs, "Scale");
    if (!input) return;
    need_class(c, input, "number", "a Scale rule");
    if (out != "number" && out != "any")
        c.problem("", `a Scale rule gives a number, but the metric is ${CLASS_NAME[out]}`);
    if (!round && is_integer_type(type)
        && (!Number.isInteger(scale) || !Number.isInteger(offset)
            || (input.type != undefined && !is_integer_type(input.type))))
        c.warn("Round", `a result with a fraction is null for an integer type: set Round to true`);
    return (vals: V[]) => {
        const x = num(vals[0]);
        if (x == null) return null;
        const y = x * scale + offset;
        if (!Number.isFinite(y)) return null;
        return round ? round_half_away(y) : y;
    };
}

function bit_params (c: Checker, r: Record<string, unknown>) {
    const bit = c.int(r, "Bit", 0, 63);
    const count = c.int(r, "Count", 1, 32) ?? 1;
    if (bit != undefined && bit + count > 64)
        c.problem("Count", "Bit and Count together must stay within 64 bits");
    return { bit, count };
}

function compile_bit (c: Checker, r: Record<string, unknown>, inputs: RuleInput[], out: ValueClass) {
    const { bit, count } = bit_params(c, r);
    if (!has(r, "Bit")) c.problem("Bit", "a Bit rule must have Bit, from 0 to 63");
    const input = single_input(c, inputs, "Bit");
    if (!input || bit == undefined) return;
    if (input.type != undefined && !is_integer_type(input.type))
        c.problem(`Inputs.${input.name}`, `a Bit rule needs an integer input, and ${input.name} is ${input.type}`);
    if (count == 1 && out != "boolean" && out != "any")
        c.problem("", "a single bit is a Boolean, so the metric must be Boolean");
    if (count > 1 && out != "number" && out != "any")
        c.problem("", "several bits give a number, so the metric must have a number type");
    const width = input.width;
    if (count == 1)
        return (vals: V[]) => get_bit(vals[0], bit, width);
    return (vals: V[]) => get_bits(vals[0], bit, count, width);
}

function compile_map (c: Checker, r: Record<string, unknown>, inputs: RuleInput[], type: string) {
    const input = single_input(c, inputs, "Map");
    const with_bit = has(r, "Bit") && r.Bit !== undefined;
    const { bit, count } = with_bit ? bit_params(c, r) : { bit: undefined, count: 1 };
    if (!with_bit && has(r, "Count"))
        c.problem("Count", "Count needs Bit");
    if (!input) return;

    let key_cls: ValueClass;
    if (with_bit) {
        if (input.type != undefined && !is_integer_type(input.type))
            c.problem(`Inputs.${input.name}`, `Map with Bit needs an integer input, and ${input.name} is ${input.type}`);
        key_cls = count == 1 ? "boolean" : "number";
    }
    else {
        if (input.type != undefined && input.cls == "number" && !is_integer_type(input.type))
            c.problem(`Inputs.${input.name}`, `a Map rule needs an integer, Boolean or string input, and ${input.name} is ${input.type}`);
        key_cls = input.cls;
    }

    const table = new Map<number | boolean | string, number | boolean | string>();
    const list = r.Map;
    if (!Array.isArray(list) || list.length == 0) {
        c.problem("Map", "Map must be a list of From and To pairs");
        return;
    }
    if (list.length > Limits.map_entries) {
        c.problem("Map", `Map may have at most ${Limits.map_entries} entries`);
        return;
    }
    const check_to = (v: unknown, field: string) => {
        if (typeof v == "string" && v.length > Limits.map_to) {
            c.problem(field, `a To value may have at most ${Limits.map_to} characters`);
            return;
        }
        if (typeof v != "number" && typeof v != "boolean" && typeof v != "string") {
            c.problem(field, "a To value must be a number, a Boolean or a string");
            return;
        }
        const fit = fit_result(v, type);
        if (fit instanceof Refusal) {
            c.problem(field, `the value ${JSON.stringify(v)} can't be published as ${type}: ${fit.reason}`);
            return;
        }
        return fit;
    };
    list.forEach((e, i) => {
        const field = `Map.${i}`;
        if (!is_object(e) || !has(e, "From") || !has(e, "To")) {
            c.problem(field, "each entry of Map has From and To");
            return;
        }
        for (const k of Object.keys(e))
            if (k != "From" && k != "To")
                c.problem(`${field}.${k}`, `an entry of Map has only From and To, not ${k}`);
        const from = e.From;
        const fc: ValueClass = typeof from == "number" ? "number"
            : typeof from == "boolean" ? "boolean"
            : typeof from == "string" ? "string" : "any";
        if (fc == "any" || (key_cls != "any" && fc != key_cls)) {
            c.problem(`${field}.From`, `From must be ${CLASS_NAME[key_cls == "any" ? "number" : key_cls]}`);
            return;
        }
        if (fc == "number" && !Number.isSafeInteger(from)) {
            c.problem(`${field}.From`, "From must be a whole number");
            return;
        }
        if (table.has(from as number))
            c.problem(`${field}.From`, `${JSON.stringify(from)} is in Map twice`);
        const to = check_to(e.To, `${field}.To`);
        if (to !== undefined) table.set(from as number, to);
    });
    let dflt: number | boolean | string | null = null;
    if (has(r, "Default") && r.Default !== undefined && r.Default !== null) {
        const d = check_to(r.Default, "Default");
        if (d !== undefined) dflt = d;
    }

    const width = input.width;
    const key = with_bit
        ? count == 1
            ? (v: V) => get_bit(v, bit!, width)
            : (v: V) => get_bits(v, bit!, count, width)
        : (v: V) => typeof v == "bigint" ? num(v) : v;
    return (vals: V[]) => {
        const k = key(vals[0]);
        if (k === null) return null;
        const v = table.get(k as number);
        return v === undefined ? dflt : v;
    };
}

function slots_and_types (inputs: RuleInput[]) {
    const slots: Record<string, number> = Object.create(null);
    const types: Record<string, ValueClass> = Object.create(null);
    inputs.forEach((i, n) => {
        slots[i.name] = n;
        types[i.name] = i.cls;
    });
    return { slots, types };
}

function compile_formula_kind (
    c: Checker, r: Record<string, unknown>, key: string, inputs: RuleInput[],
    out: ValueClass, check_out: boolean,
) {
    const text = r[key];
    if (typeof text != "string") {
        c.problem(key, `${key} must be a formula`);
        return;
    }
    const { slots, types } = slots_and_types(inputs);
    const f = compile_formula(text, types, slots);
    if (f.ok === false) {
        for (const p of f.problems) c.problem(key, p);
        return;
    }
    if (check_out && f.formula.type != "any" && out != "any" && f.formula.type != out)
        c.problem(key, `the formula gives ${CLASS_NAME[f.formula.type]}, but the metric is ${CLASS_NAME[out]}`);
    for (const i of inputs)
        if (!f.formula.names.has(i.name))
            c.warn(`Inputs.${i.name}`, `the formula does not use input ${i.name}`);
    return { evaluate: f.formula.evaluate, type: f.formula.type };
}

/* The value a stateful kind follows: its one input, or its Of
 * formula. */
function compile_condition (c: Checker, r: Record<string, unknown>, inputs: RuleInput[], need: ValueClass, what: string) {
    if (has(r, "Of") && r.Of !== undefined) {
        const f = compile_formula_kind(c, r, "Of", inputs, need, false);
        if (!f) return;
        if (need != "any" && f.type != "any" && f.type != need)
            c.problem("Of", `${what} needs ${CLASS_NAME[need]}, and the formula gives ${CLASS_NAME[f.type]}`);
        return f.evaluate;
    }
    const input = inputs.length == 1 ? inputs[0] : undefined;
    if (!input) {
        c.problem("Inputs", `${what} has one input, or a formula in Of over several`);
        return;
    }
    need_class(c, input, need, what);
    return (vals: V[]) => vals[0];
}

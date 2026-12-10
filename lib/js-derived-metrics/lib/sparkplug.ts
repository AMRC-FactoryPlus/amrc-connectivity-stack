/*
 * ACS Derived Metrics
 * The Sparkplug types a rule reads and publishes
 * Copyright 2026 University of Sheffield
 */

import { ResultValue, Value } from "./types.js";

/* What a value is to the formula language. "any" is a value whose
 * type is not known when the rule is checked. */
export type ValueClass = "number" | "boolean" | "string" | "any";

interface TypeInfo {
    class: ValueClass,
    /* Integer types: the bit width and whether the type is signed. */
    bits?: number,
    signed?: boolean,
    /* Usable as an input (section 5.2). */
    input: boolean,
    /* Allowed as a derived metric's type (section 8.2). */
    result: boolean,
}

const Types: Record<string, TypeInfo> = Object.assign(Object.create(null), {
    Boolean:    { class: "boolean", input: true, result: true },
    Int8:       { class: "number", bits: 8, signed: true, input: true, result: true },
    Int16:      { class: "number", bits: 16, signed: true, input: true, result: true },
    Int32:      { class: "number", bits: 32, signed: true, input: true, result: true },
    Int64:      { class: "number", bits: 64, signed: true, input: true, result: true },
    UInt8:      { class: "number", bits: 8, signed: false, input: true, result: true },
    UInt16:     { class: "number", bits: 16, signed: false, input: true, result: true },
    UInt32:     { class: "number", bits: 32, signed: false, input: true, result: true },
    UInt64:     { class: "number", bits: 64, signed: false, input: true, result: true },
    Float:      { class: "number", input: true, result: true },
    Double:     { class: "number", input: true, result: true },
    String:     { class: "string", input: true, result: true },
    Text:       { class: "string", input: true, result: true },
    UUID:       { class: "string", input: true, result: false },
    DateTime:   { class: "number", input: true, result: true },
    DataSet:    { class: "any", input: false, result: false },
    Bytes:      { class: "any", input: false, result: false },
    File:       { class: "any", input: false, result: false },
    Template:   { class: "any", input: false, result: false },
});

/* A type name without its byte order suffix, as the Edge Agent
 * removes it (acs-edge/utils/FormatConfig.ts). */
export function base_type (name: string): string {
    if (name in Types) return name;
    const m = /^(.+?)(LE|BE)$/.exec(name);
    return m && m[1] in Types ? m[1] : name;
}

export function type_info (name: string): TypeInfo | undefined {
    return Types[base_type(name)];
}

export function is_known_type (name: string) {
    return type_info(name) != undefined;
}

export function is_input_type (name: string) {
    return !!type_info(name)?.input;
}

export function is_result_type (name: string) {
    return !!type_info(name)?.result;
}

export function value_class (name: string | undefined): ValueClass {
    if (name == undefined) return "any";
    return type_info(name)?.class ?? "any";
}

export function is_integer_type (name: string) {
    return type_info(name)?.bits != undefined;
}

/* The bit width of an integer type, for the two's complement form of
 * a negative value. Other types are taken as 64 bits. */
export function type_width (name: string | undefined): number {
    return (name && type_info(name)?.bits) || 64;
}

const FLOAT_MAX = 3.4028234663852886e38;
const SAFE = Number.MAX_SAFE_INTEGER;

/* Why a value was refused. A refusal is an object, so it can't be
 * mistaken for a string value. */
export class Refusal {
    reason: string;
    constructor (reason: string) { this.reason = reason; }
}

function no (reason: string) { return new Refusal(reason); }

/* Check a result against the metric's declared type (section 8.2).
 * Returns the value to publish, or a Refusal that says why it does
 * not fit. */
export function fit_result (value: Value, type: string): ResultValue | Refusal {
    const name = base_type(type);
    const info = Types[name];
    if (!info || !info.result)
        return no(`${type} is not a type a derived metric can have`);

    if (info.class == "boolean")
        return typeof value == "boolean" ? value : no("it is not a Boolean");
    if (info.class == "string") {
        if (typeof value != "string") return no("it is not a string");
        return value == "" ? no("it is an empty string") : value;
    }

    let n: number;
    if (typeof value == "bigint") {
        if (value > BigInt(SAFE) || value < -BigInt(SAFE))
            return no("it is outside plus or minus 2^53");
        n = Number(value);
    }
    else if (typeof value == "number")
        n = value;
    else
        return no("it is not a number");

    if (!Number.isFinite(n)) return no("it is not a finite number");
    if (name == "Float")
        return Math.abs(n) > FLOAT_MAX ? no("it is too large for a Float") : n;
    if (name == "Double") return n;
    if (!Number.isInteger(n)) return no("it is not a whole number");
    if (name == "DateTime") return n;

    const bits = info.bits!;
    if (bits == 64) {
        if (Math.abs(n) > SAFE) return no("it is outside plus or minus 2^53");
        if (!info.signed && n < 0) return no("it is negative");
        return n;
    }
    const lo = info.signed ? -(2 ** (bits - 1)) : 0;
    const hi = info.signed ? 2 ** (bits - 1) - 1 : 2 ** bits - 1;
    if (n < lo || n > hi) return no(`it is outside the range of ${name}`);
    return n;
}

/* Check a sample against its input's declared type. Returns the
 * value, or a Refusal that says why the reading failed. A 64-bit
 * integer stays a bigint when it arrives as one. */
export function check_sample (value: unknown, cls: ValueClass): Value | Refusal {
    switch (typeof value) {
        case "number":
            if (!Number.isFinite(value)) return no("not a finite number");
            return cls == "number" || cls == "any" ? value : no(`a number, not ${CLASS_ARTICLE[cls]}`);
        case "bigint":
            return cls == "number" || cls == "any" ? value : no(`a number, not ${CLASS_ARTICLE[cls]}`);
        case "boolean":
            return cls == "boolean" || cls == "any" ? value : no(`a Boolean, not ${CLASS_ARTICLE[cls]}`);
        case "string":
            return cls == "string" || cls == "any" ? value : no(`a string, not ${CLASS_ARTICLE[cls]}`);
        default:
            return no(`a value of type ${typeof value}`);
    }
}

const CLASS_ARTICLE: Record<ValueClass, string> = {
    number: "a number", boolean: "a Boolean", string: "a string", any: "a value",
};

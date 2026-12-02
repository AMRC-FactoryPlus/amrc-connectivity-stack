/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* Deadbands. A metric with a deadband only reports a new value when it
 * differs from the last value the device reported by at least the
 * deadband. The comparison is with the last reported value, not the
 * last value read, so a slow drift is still reported once it adds up
 * to the deadband.
 *
 * The deadband comes from the metric's Deadband field in the origin
 * map. It is a positive number ("0.5") for an absolute change, or a
 * percentage ("1.5%") of the range from Eng_Low to Eng_High. It only
 * applies to numeric metrics. A deadband we cannot use (not a number,
 * negative, or a percentage without a valid range) is ignored, so the
 * metric reports every change as it does with no deadband. */

import Long from "long";

import { sparkplugDataType, sparkplugMetric } from "./typeHandler.js";

const NUMERIC = new Set<string>([
    sparkplugDataType.int8, sparkplugDataType.int16,
    sparkplugDataType.int32, sparkplugDataType.int64,
    sparkplugDataType.uInt8, sparkplugDataType.uInt16,
    sparkplugDataType.uInt32, sparkplugDataType.uInt64,
    sparkplugDataType.float, sparkplugDataType.double,
]);

/* Parsed deadbands, by properties object. reHashConf shares one
 * properties object between metrics with identical properties, so this
 * holds one entry for each distinct set, not one for each metric. A
 * null entry means the set has no usable deadband. */
const parsed = new WeakMap<object, number | null>();

function is_unset (spec: unknown) {
    return spec === undefined || spec === null
        || (typeof spec == "string" && spec.trim() === "");
}

/**
 * Work out the size of a deadband, in the metric's own units.
 * @param spec The Deadband field: a number, a numeric string or a
 * percentage string
 * @param low The metric's Eng_Low, needed for a percentage
 * @param high The metric's Eng_High, needed for a percentage
 * @returns The deadband, or null if there is none or it is not usable
 */
export function parse_deadband (spec: unknown, low?: unknown, high?: unknown): number | null {
    if (is_unset(spec)) return null;

    let band: number;
    if (typeof spec == "number") {
        band = spec;
    }
    else if (typeof spec == "string") {
        const str = spec.trim();
        if (str.endsWith("%")) {
            const pct = str.slice(0, -1).trim();
            if (pct === "" || typeof low != "number" || typeof high != "number")
                return null;
            band = Number(pct) / 100 * (high - low);
        }
        else {
            band = Number(str);
        }
    }
    else {
        return null;
    }

    return Number.isFinite(band) && band > 0 ? band : null;
}

function metric_deadband (metric: sparkplugMetric): number | null {
    const props = metric.properties;
    if (!props || !NUMERIC.has(metric.type)) return null;

    let band = parsed.get(props);
    if (band === undefined) {
        const spec = props.deadband?.value;
        band = parse_deadband(spec, props.engLow?.value, props.engHigh?.value);
        /* A deadband of zero is a valid way to say there is none */
        if (band === null && !is_unset(spec) && Number(spec) !== 0)
            console.warn(`Ignoring deadband "${spec}" on metric ${metric.name}: it must be a positive number, or a percentage of a valid Eng_Low to Eng_High range`);
        parsed.set(props, band);
    }
    return band;
}

/* 64-bit values go through a double. That loses precision above 2^53,
 * which only matters for a deadband smaller than the precision lost. */
function to_number (value: unknown): number | null {
    if (typeof value == "number")
        return Number.isFinite(value) ? value : null;
    if (Long.isLong(value)) return value.toNumber();
    if (typeof value == "bigint") return Number(value);
    return null;
}

/**
 * Check whether a new value for a metric is inside the metric's
 * deadband, and so should not be reported.
 * @param metric The metric, holding the last value reported
 * @param value The new value read from the device
 * @returns True if the change is smaller than the deadband. False if
 * the value should be reported, including when the metric has no
 * deadband, has reported no value yet, or either value is not a finite
 * number.
 */
export function inside_deadband (metric: sparkplugMetric, value: unknown): boolean {
    const band = metric_deadband(metric);
    if (band === null) return false;

    const last = to_number(metric.value);
    const next = to_number(value);
    if (last === null || next === null) return false;

    return Math.abs(next - last) < band;
}

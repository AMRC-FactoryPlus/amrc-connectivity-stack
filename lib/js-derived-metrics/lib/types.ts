/*
 * ACS Derived Metrics
 * Types shared by the parser, the checks and the engine
 * Copyright 2026 University of Sheffield
 */

/* A value as a rule sees it. 64-bit integers may arrive as bigint. */
export type Value = number | boolean | string | bigint;

/* A result value. Results are never bigint. */
export type ResultValue = number | boolean | string;

/* Where an input's value comes from: one of the device's
 * connections, whether that connection is polled, and its poll
 * interval in milliseconds. name is the connection's name for logs. */
export interface Source {
    connection: string,
    polled?: boolean,
    poll_interval?: number,
    name?: string,
    /* The input metric's preferred source, as one string, if it has
     * one. It changes the rule's revision and nothing else (section 10
     * of docs/design/2026-12-10-preferred-source-design.md). */
    preferred?: string,
}

/* A problem or a warning. field is the key path in the rule it
 * concerns, such as "Trigger.Wait" or "Inputs.x.Type", or "" for the
 * rule as a whole. */
export interface Issue {
    field: string,
    message: string,
}

/* A problem or a warning from the check of a whole device. */
export interface DeviceIssue extends Issue {
    metric: string,
}

/* The clock the engine reads. Nanoseconds since the Unix epoch. */
export interface Clock {
    now_ns (): bigint,
}

/* The timers the engine sets. The Edge Agent's Clock has both. */
export interface Timers {
    set_timeout (fn: () => void, ms: number): unknown,
    clear_timeout (handle: any): void,
}

/* Markers a sample carries from the simulator driver. */
export interface Flags {
    simulated?: boolean,
    run_id?: string,
}

/* One result of a derived metric. value is null for a null result,
 * and reason then says why. */
export interface Result {
    metric: string,
    value: ResultValue | null,
    timestamp: bigint,
    reason?: string,
    group?: string,
    simulated?: boolean,
    run_id?: string,
}

/* The reason the Edge Agent gives invalid() for an input whose
 * connection is down. */
export const CONNECTION_DOWN = "connection down";

export const NS_PER_MS = 1_000_000n;

/* Milliseconds to nanoseconds. The whole and the fractional parts are
 * converted apart, as a time since the epoch in nanoseconds is too
 * large for a double to hold exactly. */
export function ms_to_ns (ms: number): bigint {
    const whole = Math.trunc(ms);
    return BigInt(whole) * NS_PER_MS + BigInt(Math.round((ms - whole) * 1e6));
}

/* Nanoseconds to milliseconds, exact to the nanosecond for any time
 * before the year 2255. */
export function ns_to_ms (ns: bigint): number {
    return Number(ns / NS_PER_MS) + Number(ns % NS_PER_MS) / 1e6;
}

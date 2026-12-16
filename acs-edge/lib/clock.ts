/*
 * ACS Edge Agent
 * The clock and timers the agent's devices, connections and node use
 * Copyright 2026 University of Sheffield
 */

/* A timer handle. The system clock returns Node's handles, and a
 * clock made for a test may return anything it can cancel by. */
export type TimerHandle = any;

/* Every time the agent reads and every timer it sets goes through a
 * Clock, so a test can pass its own and move time itself, rather
 * than wait. Code that has no clock given to it uses system_clock. */
export interface Clock {
    /* Milliseconds since the Unix epoch, as Date.now(). */
    now (): number,
    /* Nanoseconds since the Unix epoch. Never goes backwards. */
    now_ns (): bigint,
    set_timeout (fn: () => void, ms: number): TimerHandle,
    clear_timeout (handle: TimerHandle): void,
    set_interval (fn: () => void, ms: number): TimerHandle,
    clear_interval (handle: TimerHandle): void,
    /* Run fn after the I/O that is waiting, as setImmediate. */
    set_immediate (fn: () => void): TimerHandle,
    clear_immediate (handle: TimerHandle): void,
}

/* Captured once at startup to align hrtime with the wall clock.
 * Date.now() has millisecond precision, so the absolute accuracy is
 * about 1 ms, but the time between two readings is exact to the
 * nanosecond, and hrtime is monotonic so a reading never goes back. */
const HRTIME_OFFSET = BigInt(Date.now()) * 1_000_000n - process.hrtime.bigint();

/* The real clock. Each method looks the global up when it is called,
 * not when this module loads, so Jest's fake timers still apply to
 * code that uses it. */
export const system_clock: Clock = {
    now: () => Date.now(),
    now_ns: () => process.hrtime.bigint() + HRTIME_OFFSET,
    set_timeout: (fn, ms) => setTimeout(fn, ms),
    clear_timeout: handle => clearTimeout(handle),
    set_interval: (fn, ms) => setInterval(fn, ms),
    clear_interval: handle => clearInterval(handle),
    set_immediate: fn => setImmediate(fn),
    clear_immediate: handle => clearImmediate(handle),
};

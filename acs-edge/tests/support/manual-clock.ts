/*
 * ACS Edge Agent
 * A clock for tests that moves only when the test moves it
 * Copyright 2026 University of Sheffield
 */

import { Clock, TimerHandle } from "../../lib/clock";

const NS_PER_MS = 1_000_000n;

interface Timer {
    id:     number,
    at:     bigint,
    every?: bigint,
    fn:     () => void,
}

/* Time stands still until advance() moves it. Timers that fall due
 * run in time order, and each reads its own due time from the clock
 * while it runs. Immediates run at the start and end of advance(), or
 * when run_immediates() is called, as Node runs them after I/O. */
export class ManualClock implements Clock {
    #ns: bigint
    #next = 1
    #timers = new Map<number, Timer>()
    #immediates = new Map<number, () => void>()

    /* start is milliseconds since the Unix epoch. */
    constructor (start = Date.UTC(2026, 0, 1)) {
        this.#ns = BigInt(start) * NS_PER_MS;
    }

    now () { return Number(this.#ns / NS_PER_MS); }
    now_ns () { return this.#ns; }

    set_timeout (fn: () => void, ms: number): TimerHandle {
        return this.#add(fn, ms);
    }
    clear_timeout (handle: TimerHandle) { this.#timers.delete(handle); }

    set_interval (fn: () => void, ms: number): TimerHandle {
        return this.#add(fn, ms, true);
    }
    clear_interval (handle: TimerHandle) { this.#timers.delete(handle); }

    set_immediate (fn: () => void): TimerHandle {
        const id = this.#next++;
        this.#immediates.set(id, fn);
        return id;
    }
    clear_immediate (handle: TimerHandle) { this.#immediates.delete(handle); }

    /* The number of timers and immediates still waiting. */
    get pending () { return this.#timers.size + this.#immediates.size; }

    /* Run every immediate waiting, including those they set. */
    run_immediates () {
        while (this.#immediates.size) {
            const [id, fn] = this.#immediates.entries().next().value!;
            this.#immediates.delete(id);
            fn();
        }
    }

    /* Move time on by ms milliseconds, running each timer as it falls
     * due. */
    advance (ms: number) {
        const end = this.#ns + BigInt(Math.round(ms * 1e6));
        this.run_immediates();
        for (;;) {
            const due = this.#due(end);
            if (!due) break;
            this.#ns = due.at;
            if (due.every)
                due.at += due.every;
            else
                this.#timers.delete(due.id);
            due.fn();
            this.run_immediates();
        }
        this.#ns = end;
        this.run_immediates();
    }

    #add (fn: () => void, ms: number, repeat = false) {
        /* Node takes whole milliseconds, and runs a timer of less than
         * 1 ms, or of no number at all, after 1 ms. */
        const n = Number(ms);
        const step = BigInt(Number.isFinite(n) && n >= 1 ? Math.trunc(n) : 1) * NS_PER_MS;
        const id = this.#next++;
        this.#timers.set(id, {
            id, fn, at: this.#ns + step,
            every: repeat ? step : undefined,
        });
        return id;
    }

    /* The earliest timer due by end, the first set winning a tie. */
    #due (end: bigint) {
        let best: Timer | undefined;
        for (const t of this.#timers.values())
            if (t.at <= end && (!best || t.at < best.at || (t.at == best.at && t.id < best.id)))
                best = t;
        return best;
    }
}

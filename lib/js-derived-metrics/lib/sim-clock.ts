/*
 * ACS Derived Metrics
 * A simulated clock that moves only when told to
 * Copyright 2026 University of Sheffield
 */

import { Clock, ms_to_ns, NS_PER_MS, Timers } from "./types.js";

interface SimTimer {
    id: number,
    at: bigint,
    fn: () => void,
}

/* The clock and timers replay() runs an engine on, and that the
 * library's tests use. Time stands still until advance() or
 * advance_to() moves it, and each timer runs at its own due time, in
 * time order. Timers take whole milliseconds and wait at least 1 ms,
 * as Node's do. */
export class SimClock implements Clock, Timers {
    ns: bigint;
    next = 1;
    timers = new Map<number, SimTimer>();

    /* start is milliseconds since the Unix epoch. */
    constructor (start = 0) {
        this.ns = ms_to_ns(start);
    }

    now_ns () { return this.ns; }
    now () { return Number(this.ns / NS_PER_MS); }

    set_timeout (fn: () => void, ms: number) {
        const n = Number(ms);
        const step = BigInt(Number.isFinite(n) && n >= 1 ? Math.trunc(n) : 1) * NS_PER_MS;
        const id = this.next++;
        this.timers.set(id, { id, at: this.ns + step, fn });
        return id;
    }

    clear_timeout (handle: any) {
        this.timers.delete(handle);
    }

    get pending () { return this.timers.size; }

    advance (ms: number) {
        this.advance_to(this.ns + ms_to_ns(ms));
    }

    /* Move time to end, running each timer as it falls due. Time never
     * goes backwards. */
    advance_to (end: bigint) {
        if (end < this.ns) return;
        for (;;) {
            let due: SimTimer | undefined;
            for (const t of this.timers.values())
                if (t.at <= end && (!due || t.at < due.at || (t.at == due.at && t.id < due.id)))
                    due = t;
            if (!due) break;
            this.timers.delete(due.id);
            if (due.at > this.ns) this.ns = due.at;
            due.fn();
        }
        this.ns = end;
    }
}

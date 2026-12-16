/*
 * ACS Derived Metrics
 * One timer for every timed task of an engine
 * Copyright 2026 University of Sheffield
 */

import { Clock, NS_PER_MS, Timers } from "./types.js";

export interface Task {
    at: bigint,
    seq: number,
    fn: (at: bigint) => void,
    dead: boolean,
}

/* The tasks of an engine (waits, ticks, window ends and stale checks)
 * wait in a heap ordered by time, and one timer is set for the
 * earliest. A cancelled task stays in the heap, marked dead, until it
 * reaches the top. */
export class Scheduler {
    clock: Clock;
    timers: Timers;
    on_fire: (run: () => void) => void;
    heap: Task[] = [];
    seq = 0;
    handle: unknown = undefined;
    armed_at: bigint | null = null;

    /* on_fire wraps each firing of the timer, so the engine can gather
     * the results of the tasks that run. */
    constructor (opts: { clock: Clock, timers: Timers, on_fire: (run: () => void) => void }) {
        this.clock = opts.clock;
        this.timers = opts.timers;
        this.on_fire = opts.on_fire;
    }

    add (at: bigint, fn: (at: bigint) => void): Task {
        const task = { at, seq: this.seq++, fn, dead: false };
        this.push(task);
        this.arm();
        return task;
    }

    cancel (task: Task | null | undefined) {
        if (task) task.dead = true;
    }

    /* Drop every task and the timer. */
    clear () {
        for (const t of this.heap) t.dead = true;
        this.heap = [];
        this.disarm();
    }

    disarm () {
        if (this.handle !== undefined)
            this.timers.clear_timeout(this.handle);
        this.handle = undefined;
        this.armed_at = null;
    }

    arm () {
        while (this.heap.length && this.heap[0].dead) this.pop();
        const top = this.heap[0];
        if (!top) {
            this.disarm();
            return;
        }
        if (this.armed_at === top.at) return;
        this.disarm();
        const now = this.clock.now_ns();
        const wait = top.at > now ? top.at - now : 0n;
        const ms = Number((wait + NS_PER_MS - 1n) / NS_PER_MS);
        this.armed_at = top.at;
        this.handle = this.timers.set_timeout(() => this.fire(), ms);
    }

    fire () {
        this.handle = undefined;
        this.armed_at = null;
        this.on_fire(() => {
            const now = this.clock.now_ns();
            while (this.heap.length && this.heap[0].at <= now) {
                const task = this.pop()!;
                if (task.dead) continue;
                task.dead = true;
                task.fn(task.at);
            }
        });
        this.arm();
    }

    less (a: Task, b: Task) {
        return a.at < b.at || (a.at == b.at && a.seq < b.seq);
    }

    push (t: Task) {
        const h = this.heap;
        h.push(t);
        let i = h.length - 1;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (!this.less(h[i], h[p])) break;
            [h[i], h[p]] = [h[p], h[i]];
            i = p;
        }
    }

    pop (): Task | undefined {
        const h = this.heap;
        if (!h.length) return;
        const top = h[0];
        const last = h.pop()!;
        if (h.length) {
            h[0] = last;
            let i = 0;
            for (;;) {
                const l = 2 * i + 1, r = l + 1;
                let m = i;
                if (l < h.length && this.less(h[l], h[m])) m = l;
                if (r < h.length && this.less(h[r], h[m])) m = r;
                if (m == i) break;
                [h[i], h[m]] = [h[m], h[i]];
                i = m;
            }
        }
        return top;
    }
}

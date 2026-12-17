/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * A counting semaphore for async work. History uses one, shared by
 * every request, to cap the Flux queries in flight across the whole
 * process: a per-request limit does not stop many requests at once
 * from queueing thousands of queries on InfluxDB.
 */

/**
 * Thrown by a bounded wait (see Semaphore.acquire) when the queue is
 * full. `status` and `retryAfter` (in seconds) are what the API's error
 * handler sends: HTTP 503 with a Retry-After header.
 */
export class QueueFullError extends Error {
    readonly status = 503;
    constructor(readonly retryAfter: number) {
        super("The server is busy reading history for other requests. Try again later.");
        this.name = "QueueFullError";
    }
}

export interface AcquireOpts {
    /**
     * Refuse with QueueFullError, rather than wait, when `maxWaiting`
     * calls are already waiting. For work a client asked for, which it
     * can ask for again; background work waits however long the queue.
     */
    bounded?: boolean;
}

export class Semaphore {
    private active = 0;
    private waiters: Array<() => void> = [];
    private head = 0;
    /** Waiting calls past which a bounded wait is refused. */
    readonly maxWaiting: number;
    /** Seconds a refused caller is told to wait before it tries again. */
    readonly retryAfter: number;

    constructor(readonly limit: number, opts: { maxWaiting?: number; retryAfter?: number } = {}) {
        if (!(limit >= 1)) throw new RangeError(`Semaphore limit must be at least 1, not ${limit}`);
        this.maxWaiting = opts.maxWaiting ?? Infinity;
        this.retryAfter = opts.retryAfter ?? 5;
        if (!(this.maxWaiting >= 0))
            throw new RangeError(`Semaphore maxWaiting must not be negative, not ${this.maxWaiting}`);
    }

    /** Calls running now. */
    get running(): number { return this.active; }

    /** Calls waiting for a slot. */
    get waiting(): number { return this.waiters.length - this.head; }

    /** Run `fn` when a slot is free; the slot is held until it settles. */
    async run<T>(fn: () => Promise<T>, opts: AcquireOpts = {}): Promise<T> {
        const release = await this.acquire(opts);
        try {
            return await fn();
        } finally {
            release();
        }
    }

    /**
     * Wait for a slot and hold it until the returned function is
     * called, for work that is not one promise, such as a query read
     * as a stream. Calling the function again does nothing. A bounded
     * wait rejects with QueueFullError, at once, if the queue is full.
     */
    async acquire(opts: AcquireOpts = {}): Promise<() => void> {
        if (this.active >= this.limit) {
            if (opts.bounded && this.waiting >= this.maxWaiting)
                throw new QueueFullError(this.retryAfter);
            await new Promise<void>(r => this.waiters.push(r));
        } else {
            this.active++;
        }
        let held = true;
        return () => {
            if (!held) return;
            held = false;
            this.release();
        };
    }

    /* Hand the slot straight to the next waiter, if any, so a new
     * caller cannot jump the queue. */
    private release(): void {
        if (this.head < this.waiters.length) {
            const next = this.waiters[this.head];
            this.waiters[this.head++] = undefined as any;
            if (this.head > 1024 && this.head * 2 > this.waiters.length) {
                this.waiters = this.waiters.slice(this.head);
                this.head = 0;
            }
            next();
        } else {
            this.active--;
        }
    }
}

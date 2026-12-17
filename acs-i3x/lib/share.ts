/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * Shares identical history work that runs at the same time. When many
 * people open the same chart, each of their requests asks InfluxDB the
 * same questions over the same range: here the first request asks, and
 * every identical request that arrives while it runs waits for the
 * same answer instead of asking again.
 *
 * The caller builds each key from everything the answer depends on,
 * including what the caller may see (see APIv1.history_objects), so
 * two callers whose grants differ never share. An entry is dropped as
 * soon as its work settles: this shares work in flight, it is not a
 * cache.
 *
 * A shared read is read to its end into memory whatever its readers
 * do, so a reader that is slow, or has stopped, holds no InfluxDB
 * query slot for the others (the same rule Prefetch keeps for one
 * reader). Only reads that fit in memory are shared. A reader that
 * leaves does not stop the read for the others: the read is closed
 * only when every reader has left before it finished.
 */

/** One reader's view of a shared read, shaped like Prefetch. */
export interface SharedReader<T> {
    /** The read's batches, from the first, once it is read whole. */
    take(): AsyncGenerator<T[]>;
    /** Leave the read; closes it if no reader is left. */
    close(): Promise<void>;
}

class SharedRead<T> {
    private batches: T[][] = [];
    private finished = false;
    private failure: { err: unknown } | undefined;
    private waiters: Array<() => void> = [];
    private readers = 0;
    private abort = new AbortController();
    /** Settles when the read has ended, failed or been closed. */
    readonly filled: Promise<void>;

    constructor(open: (signal: AbortSignal) => AsyncGenerator<T[]>, private onSettled: () => void) {
        this.filled = this.fill(open(this.abort.signal));
    }

    /** False once the read is over, or closed: no one may join it. */
    get joinable(): boolean {
        return !this.finished && !this.failure && !this.abort.signal.aborted;
    }

    private async fill(source: AsyncGenerator<T[]>): Promise<void> {
        try {
            for await (const batch of source) {
                if (this.abort.signal.aborted) break;
                if (batch.length) this.batches.push(batch);
            }
            if (!this.abort.signal.aborted) this.finished = true;
        } catch (err) {
            this.failure = { err };
        } finally {
            this.onSettled();
            const w = this.waiters;
            this.waiters = [];
            for (const wake of w) wake();
        }
    }

    join(): SharedReader<T> {
        this.readers++;
        let present = true;
        const leave = async () => {
            if (!present) return;
            present = false;
            if (--this.readers === 0 && this.joinable) {
                this.abort.abort();
                await this.filled;
            }
        };
        const self = this;
        return {
            async *take() {
                try {
                    if (!(self.finished || self.failure || self.abort.signal.aborted))
                        await new Promise<void>(r => self.waiters.push(r));
                    if (self.failure) throw self.failure.err;
                    for (const batch of self.batches) yield batch;
                } finally {
                    await leave();
                }
            },
            close: leave,
        };
    }
}

export class InFlight {
    private plans = new Map<string, Promise<unknown>>();
    private reads = new Map<string, SharedRead<unknown>>();

    /** Plans in flight, for tests and logs. */
    get planning(): number { return this.plans.size; }

    /** Reads in flight, for tests and logs. */
    get reading(): number { return this.reads.size; }

    /**
     * `work()`'s answer, shared with every call for `key` made while
     * it runs, failure included.
     */
    share<T>(key: string, work: () => Promise<T>): Promise<T> {
        const running = this.plans.get(key);
        if (running) return running as Promise<T>;
        const p = work().finally(() => {
            if (this.plans.get(key) === p) this.plans.delete(key);
        });
        this.plans.set(key, p);
        return p;
    }

    /**
     * Join the read for `key` running now, or start one with `open`,
     * which must stop when its signal aborts. The read is read whole
     * into memory, so give only reads that fit.
     */
    read<T>(key: string, open: (signal: AbortSignal) => AsyncGenerator<T[]>): SharedReader<T> {
        let read = this.reads.get(key) as SharedRead<T> | undefined;
        if (!read?.joinable) {
            const made: SharedRead<T> = new SharedRead<T>(open, () => {
                if (this.reads.get(key) === made) this.reads.delete(key);
            });
            read = made;
            if (read.joinable) this.reads.set(key, read as SharedRead<unknown>);
        }
        return read.join();
    }
}

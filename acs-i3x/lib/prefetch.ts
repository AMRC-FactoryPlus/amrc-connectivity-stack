/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * Reads a stream of batches into memory ahead of whoever takes them,
 * up to a limit, so that the stream's resources are freed as soon as
 * it is read rather than when its consumer has taken it all. History
 * uses it so that a client reading a response slowly does not hold
 * one of the process's InfluxDB query slots meanwhile: an element's
 * values (at most `historyMaxValues`) are read into memory and the
 * slot is freed, whatever the client is doing.
 *
 * A Prefetch starts reading at once. Made `ahead`, for work started
 * before its turn, it never waits for its consumer: if the stream
 * holds more than the limit it is closed, the values are dropped, and
 * take() opens it again later. Otherwise, once the limit is buffered,
 * it reads on only as its consumer takes, so a stream longer than the
 * limit holds its resources until it is taken.
 */

export interface PrefetchOpts {
    /** Batches are buffered up to this many items. At least 1. */
    limit: number;
    /** Started before its turn: never wait for the consumer. */
    ahead?: boolean;
}

export class Prefetch<T> {
    private batches: T[][] = [];
    private held = 0;
    private finished = false;
    private failure: { err: unknown } | undefined;
    private consuming: boolean;
    private closed = false;
    private overflowed = false;
    private notify: (() => void) | null = null;
    private space: (() => void) | null = null;
    private readonly limit: number;
    /** Settles when the stream has been read to its end, failed, or closed. */
    private filled: Promise<void>;

    constructor(private open: () => AsyncGenerator<T[]>, opts: PrefetchOpts) {
        if (!(opts.limit >= 1)) throw new RangeError(`Prefetch limit must be at least 1, not ${opts.limit}`);
        this.limit = opts.limit;
        this.consuming = !opts.ahead;
        this.filled = this.fill(open());
    }

    /** True when the stream is read and its resources freed. */
    get settled(): boolean {
        return this.finished || !!this.failure || this.overflowed || this.closed;
    }

    /**
     * The stream's batches. Waits until the stream is read to its end,
     * or the buffer is full, before yielding any, so that a failure
     * within the buffer throws before anything is taken. A failure
     * after that throws once the batches before it are taken.
     */
    take(): AsyncGenerator<T[]> {
        if (this.overflowed) {
            /* Read ahead, it held more than fits: read it now, at the
             * consumer's pace. */
            this.overflowed = false;
            this.consuming = true;
            this.filled = this.fill(this.open());
        }
        this.consuming = true;
        return this.drain();
    }

    /** Stop reading, close the stream and drop what is buffered. */
    async close(): Promise<void> {
        this.closed = true;
        this.batches = [];
        this.held = 0;
        this.wakeProducer();
        this.wakeConsumer();
        await this.filled;
    }

    private wakeConsumer(): void {
        const n = this.notify;
        this.notify = null;
        n?.();
    }

    private wakeProducer(): void {
        const n = this.space;
        this.space = null;
        n?.();
    }

    private async fill(source: AsyncGenerator<T[]>): Promise<void> {
        let ended = false;
        try {
            while (!this.closed) {
                const step = await source.next();
                if (step.done) {
                    ended = true;
                    this.finished = true;
                    return;
                }
                if (this.closed) return;
                if (step.value.length) {
                    this.batches.push(step.value);
                    this.held += step.value.length;
                }
                this.wakeConsumer();
                /* Ahead of its turn, read on to the end or until it
                 * holds more than the limit: a stream of exactly the
                 * limit is then still read whole. */
                if (!this.consuming && this.held > this.limit) {
                    this.overflowed = true;
                    this.batches = [];
                    this.held = 0;
                    return;
                }
                while (this.consuming && this.held >= this.limit && !this.closed)
                    await new Promise<void>(r => { this.space = r; });
            }
        } catch (err) {
            ended = true;
            this.failure = { err };
        } finally {
            /* Frees the stream's resources if we stopped before its end. */
            if (!ended) await source.return(undefined).catch(() => {});
            this.wakeConsumer();
        }
    }

    private throwIfFailed(): void {
        if (this.failure) throw this.failure.err;
    }

    private wait(): Promise<void> {
        return new Promise<void>(r => { this.notify = r; });
    }

    private async *drain(): AsyncGenerator<T[]> {
        while (!(this.settled || this.held >= this.limit)) await this.wait();
        this.throwIfFailed();
        for (;;) {
            if (this.batches.length) {
                const batch = this.batches.shift()!;
                this.held -= batch.length;
                this.wakeProducer();
                yield batch;
                continue;
            }
            this.throwIfFailed();
            if (this.finished || this.closed) return;
            await this.wait();
        }
    }
}

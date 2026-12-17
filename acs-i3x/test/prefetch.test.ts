/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * Prefetch reads a stream into memory ahead of its consumer, so the
 * stream's resources (an InfluxDB query slot) are freed when it is
 * read, not when a slow consumer has taken it. These tests drive it
 * with a stand-in stream that records how far it was read and whether
 * it was closed, and with the Semaphore that bounds the slots.
 */

import { Prefetch } from "../lib/prefetch.js";
import { QueueFullError, Semaphore } from "../lib/semaphore.js";

/* Let every pending promise callback run. */
const settle = () => new Promise(r => setImmediate(r));

/**
 * A stream of `batches` batches of `size` numbers, holding a slot of
 * `sem` from the first read until it ends or is closed, as
 * History.streamHistory does. `fail` throws after that many batches.
 */
function source(batches: number, size: number, opts: { sem?: Semaphore; fail?: number } = {}) {
    const state = { opened: 0, read: 0, closed: 0, ended: 0 };
    const open = () => {
        state.opened++;
        return (async function* () {
            const release = opts.sem ? await opts.sem.acquire() : () => {};
            let done = false;
            try {
                for (let b = 0; b < batches; b++) {
                    if (b === opts.fail) throw new Error("InfluxDB failed");
                    state.read++;
                    yield Array.from({ length: size }, (_, i) => b * size + i);
                }
                done = true;
                state.ended++;
            } finally {
                if (!done) state.closed++;
                release();
            }
        })();
    };
    return { open, state };
}

async function takeAll<T>(p: Prefetch<T>): Promise<T[]> {
    const out: T[] = [];
    for await (const b of p.take()) out.push(...b);
    return out;
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

describe("Prefetch", () => {
    it("reads a stream that fits to its end, freeing its slot, before anything is taken", async () => {
        const sem = new Semaphore(1);
        const { open, state } = source(5, 10, { sem });
        const p = new Prefetch(open, { limit: 100 });
        for (let i = 0; i < 100 && !p.settled; i++) await settle();
        expect(p.settled).toBe(true);
        expect(state).toMatchObject({ read: 5, ended: 1, closed: 0 });
        expect(sem.running).toBe(0);
        expect(await takeAll(p)).toEqual(range(50));
    });

    it("reads a longer stream only as it is taken, once the limit is buffered", async () => {
        const { open, state } = source(10, 10);
        const p = new Prefetch(open, { limit: 30 });
        for (let i = 0; i < 20; i++) await settle();
        expect(state.read).toBe(3);
        expect(p.settled).toBe(false);
        expect(await takeAll(p)).toEqual(range(100));
        expect(state).toMatchObject({ opened: 1, ended: 1 });
    });

    it("throws a failure within the buffer before yielding anything", async () => {
        const { open } = source(5, 10, { fail: 3 });
        const p = new Prefetch(open, { limit: 100 });
        const got: number[] = [];
        await expect((async () => {
            for await (const b of p.take()) got.push(...b);
        })()).rejects.toThrow("InfluxDB failed");
        expect(got).toEqual([]);
    });

    it("throws a failure past the buffer after the values before it", async () => {
        const { open } = source(10, 10, { fail: 6 });
        const p = new Prefetch(open, { limit: 20 });
        const got: number[] = [];
        await expect((async () => {
            for await (const b of p.take()) got.push(...b);
        })()).rejects.toThrow("InfluxDB failed");
        expect(got).toEqual(range(60));
    });

    describe("read ahead", () => {
        it("reads a stream of up to the limit whole", async () => {
            const sem = new Semaphore(1);
            const { open, state } = source(3, 10, { sem });
            const p = new Prefetch(open, { limit: 30, ahead: true });
            for (let i = 0; i < 100 && !p.settled; i++) await settle();
            expect(state).toMatchObject({ opened: 1, ended: 1, closed: 0 });
            expect(sem.running).toBe(0);
            expect(await takeAll(p)).toEqual(range(30));
            expect(state.opened).toBe(1);
        });

        it("closes a stream longer than the limit, freeing its slot, and reads it again when taken", async () => {
            const sem = new Semaphore(1);
            const { open, state } = source(10, 10, { sem });
            const p = new Prefetch(open, { limit: 25, ahead: true });
            for (let i = 0; i < 100 && !p.settled; i++) await settle();
            expect(state).toMatchObject({ opened: 1, read: 3, closed: 1 });
            expect(sem.running).toBe(0);
            expect(await takeAll(p)).toEqual(range(100));
            expect(state).toMatchObject({ opened: 2, ended: 1 });
            expect(sem.running).toBe(0);
        });
    });

    it("closes the stream and frees its slot when closed early", async () => {
        const sem = new Semaphore(1);
        const { open, state } = source(10, 10, { sem });
        const p = new Prefetch(open, { limit: 20 });
        for (let i = 0; i < 20; i++) await settle();
        expect(sem.running).toBe(1);
        await p.close();
        expect(state.closed).toBe(1);
        expect(sem.running).toBe(0);
        expect(await takeAll(p)).toEqual([]);
    });

    it("refuses a limit below 1", () => {
        expect(() => new Prefetch(source(1, 1).open, { limit: 0 })).toThrow(RangeError);
    });
});

describe("Semaphore bounded waits", () => {
    it("refuses a bounded wait when the queue is full, and lets an unbounded one wait", async () => {
        const sem = new Semaphore(1, { maxWaiting: 2, retryAfter: 7 });
        const release = await sem.acquire({ bounded: true });
        const waits = [sem.acquire({ bounded: true }), sem.acquire({ bounded: true })];
        expect(sem.waiting).toBe(2);

        const refused = sem.acquire({ bounded: true });
        await expect(refused).rejects.toBeInstanceOf(QueueFullError);
        await expect(refused).rejects.toMatchObject({ status: 503, retryAfter: 7 });
        expect(sem.waiting).toBe(2);

        /* Background work is never refused. */
        const background = sem.acquire();
        expect(sem.waiting).toBe(3);

        release();
        for (const w of [...waits, background]) (await w)();
        expect(sem.running).toBe(0);
        expect(sem.waiting).toBe(0);
    });

    it("never refuses a bounded wait while a slot is free", async () => {
        const sem = new Semaphore(2, { maxWaiting: 0 });
        const a = await sem.acquire({ bounded: true });
        const b = await sem.acquire({ bounded: true });
        await expect(sem.acquire({ bounded: true })).rejects.toBeInstanceOf(QueueFullError);
        a();
        const c = await sem.acquire({ bounded: true });
        b(); c();
        expect(sem.running).toBe(0);
    });

    it("waits without end by default", async () => {
        const sem = new Semaphore(1);
        const release = await sem.acquire();
        const waits = Array.from({ length: 1000 }, () => sem.run(async () => 1, { bounded: true }));
        expect(sem.waiting).toBe(1000);
        release();
        expect((await Promise.all(waits)).length).toBe(1000);
    });
});

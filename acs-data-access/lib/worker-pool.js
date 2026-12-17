/*
 * ACS Data Access Service
 * A small pool of worker threads for the CPU work of series answers.
 * Copyright 2026 University of Sheffield
 *
 * Decoding InfluxDB's CSV and shaping the rows is most of the CPU a
 * large series answer costs: about 300 ms for one day of 50 metrics at
 * 1 minute. On the main thread that time is spent between other
 * requests' work, and the shaping is one block that stalls every other
 * request and WebSocket until it ends. Here a job whose input is large
 * runs on a worker thread instead, so the main thread stays free and a
 * pod with more than one CPU uses more than one. A small job runs
 * inline, where it costs less than the trip to a worker.
 *
 * A job whose caller gives up leaves the pool at once: a waiting job
 * leaves the queue, and a running job stops its worker, which a new
 * worker replaces. The CPU then goes to work someone still waits for.
 */

import os from "node:os";
import { Worker } from "node:worker_threads";

import { job_bytes, run_job } from "./series-decode.js";

const KB = 1024;

export const WORKER_DEFAULTS = {
    /* Jobs reading fewer bytes than this run inline. About 5 ms of
     * work on the main thread: see tests/perf/series-cpu.mjs. */
    min_bytes: 256 * KB,
};

/** The default pool size: a worker per CPU after the first, which the
 * main thread uses, at least one and at most two. */
export function default_workers (cpus = os.availableParallelism()) {
    return Math.max(1, Math.min(2, cpus - 1));
}

/** Reads a worker count setting. Unset is the default, 0 runs every
 * job inline. */
export function worker_count (value, dflt = default_workers()) {
    if (value == null || value === "") return dflt;
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 ? n : dflt;
}

export class WorkerPool {
    /**
     * @param opts.size Worker threads (default: default_workers()).
     *   0 runs every job inline.
     * @param opts.min_bytes Jobs reading fewer bytes run inline.
     * @param opts.debug The service's Debug (optional).
     * @param opts.script The worker's module (for tests).
     */
    constructor (opts = {}) {
        this.log = opts.debug?.bound("workers") ?? (() => {});
        this.size = worker_count(opts.size);
        const min = Number(opts.min_bytes);
        this.min_bytes = opts.min_bytes == null || opts.min_bytes === "" || !(min >= 0)
            ? WORKER_DEFAULTS.min_bytes : min;
        this.script = opts.script ?? new URL("./series-worker.js", import.meta.url);

        this.workers = new Set();
        this.idle = [];
        /* worker => the task it runs */
        this.busy = new Map();
        this.queue = [];
        this.next_id = 1;
        this.stats = { inline: 0, worker: 0, aborted: 0, failed: 0 };
    }

    /** A pool that runs everything inline. */
    static inline () {
        return new WorkerPool({ size: 0 });
    }

    /** Jobs waiting for a worker. */
    get waiting () { return this.queue.length; }

    /** Jobs running on a worker. */
    get running () { return this.busy.size; }

    /** Runs a job (see series-decode.js run_job), on a worker if it is
     * large enough and the pool has workers.
     * @param signal An AbortSignal. Aborting it takes the job out of
     *   the pool, stopping its worker if it runs.
     * @returns A promise of run_job's result. */
    run (job, signal) {
        if (signal?.aborted) return Promise.reject(signal.reason);
        if (!this.size || job_bytes(job) < this.min_bytes) {
            this.stats.inline++;
            try {
                return Promise.resolve(run_job(job));
            }
            catch (err) {
                return Promise.reject(err);
            }
        }

        this.stats.worker++;
        return new Promise((resolve, reject) => {
            const task = { job, resolve, reject, signal, worker: null, id: null };
            task.on_abort = () => this.#abort(task);
            signal?.addEventListener("abort", task.on_abort, { once: true });
            this.queue.push(task);
            this.#pump();
        });
    }

    /** Stops every worker. Waiting and running jobs fail. */
    async stop () {
        const err = new Error("The worker pool has stopped");
        for (const task of this.queue.splice(0)) this.#settle(task, null, err);
        for (const [, task] of this.busy) this.#settle(task, null, err);
        this.busy.clear();
        const all = [...this.workers];
        this.workers.clear();
        this.idle = [];
        await Promise.all(all.map(w => w.terminate()));
    }

    #pump () {
        while (this.queue.length) {
            const worker = this.idle.pop()
                ?? (this.workers.size < this.size ? this.#spawn() : null);
            if (!worker) return;
            const task = this.queue.shift();
            task.worker = worker;
            task.id = this.next_id++;
            this.busy.set(worker, task);
            worker.postMessage({ id: task.id, job: task.job });
        }
    }

    #spawn () {
        const worker = new Worker(this.script);
        /* The pool never keeps the process alive on its own. */
        worker.unref();
        worker.on("message", msg => this.#done(worker, msg));
        worker.on("error", err => this.#lost(worker, err));
        worker.on("exit", code => this.#lost(worker,
            new Error(`A series worker stopped with code ${code}`)));
        this.workers.add(worker);
        return worker;
    }

    #done (worker, msg) {
        const task = this.busy.get(worker);
        if (!task || task.id != msg.id) return;
        this.busy.delete(worker);
        this.idle.push(worker);
        if (msg.failed != null) {
            this.stats.failed++;
            this.#settle(task, null, new Error(msg.failed));
        }
        else this.#settle(task, msg);
        this.#pump();
    }

    #settle (task, value, err) {
        task.signal?.removeEventListener("abort", task.on_abort);
        if (err) task.reject(err);
        else task.resolve(value);
    }

    #abort (task) {
        this.stats.aborted++;
        if (!task.worker) {
            const i = this.queue.indexOf(task);
            if (i >= 0) this.queue.splice(i, 1);
            return task.reject(task.signal.reason);
        }
        /* A running job cannot be interrupted: stop its worker. */
        const worker = task.worker;
        this.busy.delete(worker);
        this.#retire(worker);
        task.reject(task.signal.reason);
        this.#pump();
    }

    #retire (worker) {
        this.workers.delete(worker);
        const i = this.idle.indexOf(worker);
        if (i >= 0) this.idle.splice(i, 1);
        worker.terminate();
    }

    /* A worker that failed or stopped by itself. */
    #lost (worker, err) {
        if (!this.workers.has(worker)) return;
        this.log("Series worker lost: %s", err?.message ?? err);
        const task = this.busy.get(worker);
        this.busy.delete(worker);
        this.#retire(worker);
        if (task) {
            this.stats.failed++;
            this.#settle(task, null, err);
        }
        this.#pump();
    }
}

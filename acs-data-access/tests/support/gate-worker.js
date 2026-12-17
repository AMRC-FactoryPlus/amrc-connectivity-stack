/*
 * ACS Data Access Service
 * A series worker for tests of the worker pool.
 * Copyright 2026 University of Sheffield
 *
 * It runs real jobs as lib/series-worker.js does, and two more kinds:
 * `gate` keeps the worker busy until the test sets the job's gate (an
 * Int32Array over a SharedArrayBuffer) to 1, and `crash` ends the
 * worker thread. `started` in the gate's second slot says the job has
 * started.
 */

import { parentPort } from "node:worker_threads";

import { run_job } from "../../lib/series-decode.js";

parentPort.on("message", ({ id, job }) => {
    if (job.kind == "crash") process.exit(3);
    if (job.kind == "gate") {
        const gate = new Int32Array(job.gate);
        Atomics.store(gate, 1, 1);
        /* Busy, as a large job is: only stopping the thread ends it. */
        while (Atomics.load(gate, 0) == 0) { /* spin */ }
        parentPort.postMessage({ id, value: "opened", rows: 0 });
        return;
    }
    parentPort.postMessage({ id, ...run_job(job) });
});

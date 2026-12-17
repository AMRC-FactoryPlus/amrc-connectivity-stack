/*
 * ACS Data Access Service
 * A worker thread that decodes and shapes series query results.
 * Copyright 2026 University of Sheffield
 *
 * Each message is one job from the WorkerPool: `{ id, job }`. The
 * answer is `{ id, value, rows }`, `{ id, error }` for an InfluxDB error
 * table, or `{ id, failed }` if the job threw. See series-decode.js.
 */

import { parentPort } from "node:worker_threads";

import { run_job } from "./series-decode.js";

parentPort.on("message", ({ id, job }) => {
    let out;
    try {
        out = run_job(job);
    }
    catch (err) {
        out = { failed: String(err?.stack ?? err) };
    }
    parentPort.postMessage({ id, ...out });
});

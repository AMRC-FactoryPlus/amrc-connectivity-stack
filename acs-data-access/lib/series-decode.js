/*
 * ACS Data Access Service
 * Decoding and shaping of series query results, for the worker pool.
 * Copyright 2026 University of Sheffield
 *
 * The series reader keeps the bytes InfluxDB sends for a count or mean
 * query, and turns them into an answer piece in one job: parse the
 * annotated CSV into rows, then shape the rows. That job is most of the
 * CPU a large answer costs, so the worker pool runs big jobs on worker
 * threads and small ones inline. This module is the job itself. It has
 * no state and does no I/O, so it gives the same answer on either side.
 */

import { chunksToLines, linesToTables } from "@influxdata/influxdb-client";

import { shape_counts, shape_means, collect_means } from "./series.js";

/** The bytes of one query's answer: the chunks InfluxDB sent, copied
 * into one SharedArrayBuffer so a worker can read them without a copy.
 * Nothing writes to it once it is made, so callers that share a query
 * share its bytes too.
 * @param chunks Buffers or Uint8Arrays, in order. */
export function raw_rows (chunks) {
    let length = 0;
    for (const c of chunks) length += c.length;
    const sab = new SharedArrayBuffer(length);
    const view = new Uint8Array(sab);
    let at = 0;
    for (const c of chunks) {
        view.set(c, at);
        at += c.length;
    }
    return { sab, length };
}

/** The bytes a job reads, to choose between inline and a worker.
 * Rows already decoded count as none: they never go to a worker. */
export function job_bytes (job) {
    return job.parts.reduce((n, p) => n + (p.sab ? p.length : 0), 0);
}

/* Whether a table is InfluxDB's error table: InfluxDB has sent 200 by
 * then, so it reports a failure as a table with the columns `error`
 * and `reference` in place of the rows. No series query of ours has
 * those two columns alone. */
function is_error_table (meta) {
    const labels = meta?.columns?.map(c => c.label);
    return labels?.length == 2
        && labels.includes("error") && labels.includes("reference");
}

/** Parses the annotated CSV of one query's answer into row objects.
 * @param part `{ sab, length }` from raw_rows.
 * @returns `{ rows }`, or `{ error }` with InfluxDB's message if the
 *   answer was an error table. */
export function parse_rows (part) {
    const rows = [];
    let error = null;
    const sink = chunksToLines(linesToTables({
        next: (values, meta) => {
            if (error != null) return;
            if (is_error_table(meta)) error = String(meta.toObject(values).error);
            else rows.push(meta.toObject(values));
        },
        error: err => { throw err; },
        complete: () => {},
    }));
    if (part.length) sink.next(new Uint8Array(part.sab, 0, part.length));
    sink.complete();
    return error == null ? { rows } : { error };
}

/** Runs one job.
 * @param job.kind `counts` or `means`.
 * @param job.parts One `{ sab, length }` per query, or `{ rows }` for
 *   a query whose rows are already decoded.
 * @param job.every The step.
 * @param job.metrics For means: the parsed `mean` entries.
 * @param job.store For means: the store the rows came from.
 * @param job.partial For means: give collect_means' result rather than
 *   the finished series (the closed-chunk cache splits it).
 * @returns `{ value, rows }` with the rows decoded, or `{ error }`. */
export function run_job (job) {
    const rows = [];
    for (const part of job.parts) {
        const out = part.rows ? part : parse_rows(part);
        if (out.error != null) return { error: out.error };
        for (const r of out.rows) rows.push(r);
    }
    return { value: shape(job, rows), rows: rows.length };
}

/** Shapes rows already decoded, as run_job does. */
export function shape (job, rows) {
    switch (job.kind) {
        case "counts":
            return shape_counts(rows, job.every);
        case "means":
            return job.partial
                ? collect_means(rows, job.metrics, job.every, job.store)
                : shape_means(rows, job.metrics, job.every, job.store);
        default:
            throw new Error(`Unknown series job ${job.kind}`);
    }
}

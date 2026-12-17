/*
 * ACS Data Access Service
 * Compression of JSON answers.
 * Copyright 2026 University of Sheffield
 *
 * A one-day, one-minute series answer is megabytes of JSON, and the
 * same digits repeat on every row, so it compresses many times over.
 * Only JSON is compressed: the CSV download streams to the browser and
 * is left as it is. The client picks gzip or Brotli with
 * Accept-Encoding. Brotli runs at quality 4 (the compression package's
 * default), which costs about the same CPU as gzip and compresses
 * better; the top qualities are far too slow for a live answer.
 */

import compression from "compression";

const JSON_TYPE = /^application\/([\w.-]+\+)?json\b/i;

/** Whether a response is JSON that compression may change. */
export function compress_filter (req, res) {
    const type = String(res.getHeader("Content-Type") ?? "");
    return JSON_TYPE.test(type) && compression.filter(req, res);
}

/** Express middleware that compresses JSON answers.
 * @param opts.enabled false to send everything uncompressed. */
export function json_compression (opts = {}) {
    if (opts.enabled === false)
        return (req, res, next) => next();
    return compression({ filter: compress_filter });
}

/** Reads an on/off setting from the environment. Unset is `dflt`. */
export function env_flag (value, dflt) {
    if (value == null || value === "") return dflt;
    return !/^(false|0|no|off)$/i.test(String(value).trim());
}

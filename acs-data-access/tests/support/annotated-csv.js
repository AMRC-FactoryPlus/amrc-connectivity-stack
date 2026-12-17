/*
 * ACS Data Access Service
 * Rows as InfluxDB's annotated CSV, for tests of the raw query path.
 * Copyright 2026 University of Sheffield
 *
 * A raw query hands over InfluxDB's bytes and a worker decodes them
 * (see lib/series-decode.js). Fakes of InfluxDB give rows, so this
 * writes rows back out as InfluxDB would: a table for each run of rows
 * with the same columns, with the datatype, group and default
 * annotations, and a blank line after each table.
 */

const quote = v => /[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;

function type_of (values) {
    const known = values.filter(v => v != null);
    if (known.length && known.every(v => typeof v == "number"))
        return known.every(Number.isInteger) ? "long" : "double";
    if (known.length && known.every(v => typeof v == "boolean")) return "boolean";
    return "string";
}

/** The annotated CSV of rows, as one string. */
export function annotated_csv (rows) {
    const tables = [];
    for (const r of rows) {
        const { result = "_result", ...rest } = r;
        const cols = Object.keys(rest).filter(k => k != "table");
        const sig = JSON.stringify([result, cols]);
        let t = tables[tables.length - 1];
        if (!t || t.sig != sig) {
            t = { sig, result, cols, rows: [] };
            tables.push(t);
        }
        t.rows.push(rest);
    }
    const out = [];
    tables.forEach((t, i) => {
        const types = t.cols.map(c => type_of(t.rows.map(r => r[c])));
        out.push(["#datatype", "string", "long", ...types].join(","));
        out.push(["#group", "false", "false", ...t.cols.map(() => "false")].join(","));
        out.push(["#default", t.result, "", ...t.cols.map(() => "")].join(","));
        out.push(["", "result", "table", ...t.cols].join(","));
        for (const r of t.rows)
            out.push(["", "", String(i), ...t.cols.map(c => r[c] == null ? "" : quote(String(r[c])))].join(","));
        out.push("");
    });
    return out.join("\r\n") + (out.length ? "\r\n" : "");
}

/** Feeds a string to a raw consumer as bytes, in pieces of `size`, so
 * lines are cut across chunks as they are on the wire. */
export function send_csv (text, consumer, size = 97) {
    const buf = Buffer.from(text);
    for (let i = 0; i < buf.length; i += size)
        consumer.next(buf.subarray(i, i + size));
    consumer.complete();
}

/*
 * ACS Data Access Service
 * Write a dataset download as Parquet
 * Copyright 2026 University of Sheffield
 */

import { once }         from "node:events";
import zlib             from "node:zlib";

import { ByteWriter, ParquetWriter } from "hyparquet-writer";

/* Rows in each row group. A download holds at most two groups in
 * memory: the one being written and the one filling. Larger groups
 * barely shrink the file but cost far more memory. */
const ROW_GROUP = 25_000;

const string = (name, repetition_type = "OPTIONAL") => ({
    name, repetition_type,
    type:           "BYTE_ARRAY",
    converted_type: "UTF8",
    logical_type:   { type: "STRING" },
});

/* The CSV columns, with the value split by type as the briefcase
 * Parquet does, and the same names where the two share a column.
 * value_uint has only the older UINT_64 converted type: hyparquet-writer
 * 0.18 writes the INTEGER logical type wrongly (its issue #60), and
 * pyarrow then can't read the file at all. */
export const SCHEMA = [
    { name: "root", num_children: 15 },
    string("device"),
    string("metric", "REQUIRED"),
    {
        name:               "timestamp",
        type:               "INT64",
        repetition_type:    "REQUIRED",
        logical_type:       { type: "TIMESTAMP", isAdjustedToUTC: true, unit: "MICROS" },
    },
    { name: "timestamp_ns", type: "INT64", repetition_type: "REQUIRED" },
    string("unit"),
    string("path"),
    string("device_uuid"),
    string("instance_uuid"),
    string("schema_uuid"),
    string("type"),
    { name: "value_double", type: "DOUBLE", repetition_type: "OPTIONAL" },
    { name: "value_int", type: "INT64", repetition_type: "OPTIONAL" },
    { name: "value_uint", type: "INT64", repetition_type: "OPTIONAL", converted_type: "UINT_64" },
    { name: "value_boolean", type: "BOOLEAN", repetition_type: "OPTIONAL" },
    string("value_string"),
];

const COLUMNS = SCHEMA.slice(1).map(c => c.name);

const DOUBLES = { "+Inf": Infinity, "-Inf": -Infinity, "NaN": NaN };
const BOOLEANS = { true: true, false: false };

/* How to read each type's value, from the text InfluxDB returned. */
const VALUES = {
    double: v => {
        if (v in DOUBLES) return DOUBLES[v];
        if (v === "") throw new Error("An empty double");
        return Number(v);
    },
    int:        v => BigInt(v),
    uint:       v => BigInt(v),
    boolean:    v => {
        if (!(v in BOOLEANS)) throw new Error(`Not a boolean: ${v}`);
        return BOOLEANS[v];
    },
    string:     v => v,
};

const VALUE_COLUMNS = Object.keys(VALUES).map(v => `value_${v}`);

/* Rows come in time order, so most share their second with the row
 * before. Parsing the date is the slow part. */
let last_second = null;
let last_second_ns = 0n;

/** Nanoseconds since the epoch, as a BigInt, from an RFC 3339 UTC time
 * as InfluxDB writes it, with from none to nine fractional digits. */
export function time_ns (ts) {
    const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/.exec(ts);
    if (!m) throw new Error(`Unexpected timestamp ${ts}`);
    if (m[1] !== last_second) {
        const ms = Date.parse(`${m[1]}Z`);
        if (Number.isNaN(ms)) throw new Error(`Unexpected timestamp ${ts}`);
        last_second = m[1];
        last_second_ns = BigInt(ms) * 1_000_000n;
    }
    return last_second_ns + BigInt((m[2] ?? "").padEnd(9, "0"));
}

const blank = v => v == null || v === "" ? null : String(v);

function empty_batch () {
    return Object.fromEntries(COLUMNS.map(c => [c, []]));
}

/** A hyparquet-writer Writer that sends each row group, and the footer,
 * to a Node stream, waiting when the stream is full. */
function stream_writer (out) {
    const writer = new ByteWriter();

    writer.flush = async () => {
        if (!writer.index) return;
        const chunk = Buffer.from(writer.buffer.slice(0, writer.index));
        writer.index = 0;
        if (!out.write(chunk))
            await once(out, "drain");
    };
    writer.finish = () => writer.flush();
    writer.getBuffer = writer.getBytes = () => {
        throw new Error("A stream writer keeps no buffer");
    };
    return writer;
}

/** Writes download rows to a stream as one Parquet file.
 *
 * Each row becomes one Parquet row. `timestamp` is the time truncated
 * to the microsecond, as a UTC timestamp, and `timestamp_ns` is the
 * exact time in nanoseconds since the epoch. Of the value columns, only
 * the one the row's `type` names is set. A row with no type, which only
 * a measurement without a type suffix gives, has its value as text in
 * `value_string`. Empty text columns are null.
 *
 * Rows may come from several sources at once. The writer does not end
 * the stream.
 */
export class ParquetRows {
    /**
     * @param out The stream to write to.
     * @param opts.row_group Rows per row group.
     */
    constructor (out, { row_group = ROW_GROUP } = {}) {
        this.row_group = row_group;
        this.writer = new ParquetWriter({
            writer:         stream_writer(out),
            schema:         SCHEMA,
            codec:          "ZSTD",
            compressors:    { ZSTD: b => new Uint8Array(zlib.zstdCompressSync(b)) },
        });

        this.batch = empty_batch();
        this.size = 0;
        this.pending = Promise.resolve();
    }

    /** Add one row, `{ device, metric, timestamp, value, unit, path,
     * device_uuid, instance_uuid, schema_uuid, type }`, with the value
     * as the text InfluxDB returned. Resolves once the row's group is
     * written, if the row filled it. */
    async row (r) {
        while (this.size >= this.row_group)
            await this.pending;

        const ns = time_ns(r.timestamp);
        const read = VALUES[r.type];
        const value = read ? read(String(r.value)) : blank(r.value);
        const column = read ? `value_${r.type}` : "value_string";

        const b = this.batch;
        b.device.push(blank(r.device));
        b.metric.push(String(r.metric));
        b.timestamp.push(ns / 1000n);
        b.timestamp_ns.push(ns);
        b.unit.push(blank(r.unit));
        b.path.push(blank(r.path));
        b.device_uuid.push(blank(r.device_uuid));
        b.instance_uuid.push(blank(r.instance_uuid));
        b.schema_uuid.push(blank(r.schema_uuid));
        b.type.push(blank(r.type));
        for (const c of VALUE_COLUMNS)
            b[c].push(null);
        b[column][this.size] = value;

        this.size++;
        if (this.size == this.row_group)
            await this.#flush();
    }

    /** Write the last row group and the footer. */
    async finish () {
        await this.#flush();
        await this.writer.finish();
    }

    /* Rows that arrive while a group is written start the next one. A
     * full group waits here for the one before it, and rows that arrive
     * meanwhile wait in row(), so no more than two groups are held. */
    async #flush () {
        await this.pending;
        if (!this.size) return;
        const batch = this.batch;
        const size = this.size;
        this.batch = empty_batch();
        this.size = 0;

        this.pending = Promise.resolve(this.writer.write({
            columnData:     COLUMNS.map(name => ({ name, data: batch[name] })),
            rowGroupSize:   size,
        }));
        await this.pending;
    }
}

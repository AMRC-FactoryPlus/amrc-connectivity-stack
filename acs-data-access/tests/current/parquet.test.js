/*
 * ACS Data Access Service
 * Unit tests for the Parquet download writer.
 *
 * These run against fakes, so they need no cluster.
 */

import { PassThrough } from "stream";
import zlib from "node:zlib";
import { describe, expect, test } from "vitest";
import { parquetMetadata, parquetReadObjects } from "hyparquet";

import { ParquetRows, time_ns } from "../../lib/parquet.js";

const DEVICE = "55555555-5555-5555-5555-555555555555";

/* hyparquet reads ZSTD only when given a decompressor. */
const compressors = { ZSTD: b => new Uint8Array(zlib.zstdDecompressSync(b)) };

/* A stream that keeps everything written to it, read by `bytes`. */
function sink(opts) {
    const out = new PassThrough(opts);
    const chunks = [];
    out.on("data", c => chunks.push(c));
    const done = new Promise(resolve => out.on("end", resolve));
    out.bytes = async () => {
        await done;
        const b = Buffer.concat(chunks);
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
    };
    return out;
}

function reading(i, metric = "Temp") {
    return {
        device: "Dev", metric, path: `Folder/${metric}`, unit: "",
        timestamp: `2024-01-01T00:00:${String(i % 60).padStart(2, "0")}Z`,
        value: String(i), type: "int",
        device_uuid: DEVICE, instance_uuid: DEVICE, schema_uuid: null,
    };
}

async function write_all(rows, opts) {
    const out = sink();
    const pq = new ParquetRows(out, opts);
    for (const r of rows) await pq.row(r);
    await pq.finish();
    out.end();
    return await out.bytes();
}

describe("time_ns", () => {
    test.each([
        ["2024-01-01T00:00:00Z", 1704067200000000000n],
        ["2024-01-01T00:00:00.5Z", 1704067200500000000n],
        ["2024-01-01T00:00:00.000001Z", 1704067200000001000n],
        ["2024-01-01T00:00:00.123456789Z", 1704067200123456789n],
    ])("reads %s", (ts, ns) => {
        expect(time_ns(ts)).toBe(ns);
    });

    test.each([
        "2024-01-01T00:00:00",
        "2024-01-01T00:00:00.1234567890Z",
        "2024-01-01 00:00:00Z",
        undefined,
    ])("refuses %s", ts => {
        expect(() => time_ns(ts)).toThrow(/Unexpected timestamp/);
    });
});

describe("ParquetRows", () => {
    test("an empty download is a valid file with no rows", async () => {
        const file = await write_all([]);
        expect(await parquetReadObjects({ file, compressors })).toEqual([]);
    });

    test("writes a row group each time one fills", async () => {
        const rows = Array.from({ length: 25 }, (_, i) => reading(i));
        const file = await write_all(rows, { row_group: 10 });

        const meta = parquetMetadata(file);
        expect(meta.row_groups.map(g => g.num_rows)).toEqual([10n, 10n, 5n]);

        const back = await parquetReadObjects({ file, compressors });
        expect(back.map(r => r.value_int)).toEqual(rows.map((_, i) => BigInt(i)));
        expect(back[0]).toMatchObject({
            device: "Dev", metric: "Temp", path: "Folder/Temp",
            unit: null, schema_uuid: null, type: "int",
            device_uuid: DEVICE, value_double: null,
        });
    });

    test("keeps every row when sources write at once", async () => {
        const out = sink({ highWaterMark: 16 });
        const pq = new ParquetRows(out, { row_group: 7 });
        const source = async name => {
            for (let i = 0; i < 50; i++) {
                await pq.row(reading(i, name));
                if (i % 3 == 0) await new Promise(r => setImmediate(r));
            }
        };
        await Promise.all(["A", "B", "C"].map(source));
        await pq.finish();
        out.end();

        const back = await parquetReadObjects({ file: await out.bytes(), compressors });
        expect(back).toHaveLength(150);
        for (const name of ["A", "B", "C"]) {
            const mine = back.filter(r => r.metric == name);
            expect(mine.map(r => r.value_int))
                .toEqual(Array.from({ length: 50 }, (_, i) => BigInt(i)));
        }
    });

    test("waits for a full stream to drain", async () => {
        const out = new PassThrough({ highWaterMark: 16 });
        const pq = new ParquetRows(out, { row_group: 1 });
        let written = false;
        const row = pq.row(reading(0)).then(() => written = true);

        await new Promise(r => setImmediate(r));
        expect(written).toBe(false);

        out.resume();
        await row;
        expect(written).toBe(true);
    });

    test("holds no more than two row groups when the reader stops", async () => {
        const out = new PassThrough({ highWaterMark: 16 });
        const pq = new ParquetRows(out, { row_group: 5 });
        let taken = 0;
        const source = async name => {
            for (let i = 0; i < 100; i++) {
                await pq.row(reading(i, name));
                taken++;
            }
        };
        const all = Promise.all(["A", "B", "C"].map(source));

        for (let i = 0; i < 20; i++)
            await new Promise(r => setImmediate(r));
        /* The first group is stuck in the stream and the second is
         * full; the rows that filled it are not yet counted. */
        expect(taken).toBeLessThanOrEqual(10);

        const chunks = [];
        out.on("data", c => chunks.push(c));
        await all;
        await pq.finish();
        out.end();
        await new Promise(r => out.on("end", r));
        const b = Buffer.concat(chunks);
        const file = b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
        expect(await parquetReadObjects({ file, compressors })).toHaveLength(300);
    });

    test("puts the value of a row with no type in value_string", async () => {
        const file = await write_all([{ ...reading(0), type: null, value: "7" }]);
        const [r] = await parquetReadObjects({ file, compressors });
        expect(r.type).toBeNull();
        expect(r.value_string).toBe("7");
        expect(r.value_int).toBeNull();
    });

    test("refuses a value its type can't read", async () => {
        const out = sink();
        const pq = new ParquetRows(out);
        await expect(pq.row({ ...reading(0), type: "boolean", value: "yes" }))
            .rejects.toThrow(/Not a boolean/);
        await expect(pq.row({ ...reading(0), type: "int", value: "1.5" }))
            .rejects.toThrow();
    });
});

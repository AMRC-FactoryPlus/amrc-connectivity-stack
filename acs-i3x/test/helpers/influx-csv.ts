/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * A stand-in for the InfluxDB transport that History streams history
 * through. It answers each Flux query with the annotated CSV InfluxDB
 * would send for the given rows, so the real parser runs in tests.
 */

type HistoryRow = { _value: unknown; _time: string };

function datatype(v: unknown): string {
    if (typeof v === "string") return "string";
    if (typeof v === "boolean") return "boolean";
    return "double";
}

function cell(v: unknown): string {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Annotated CSV for `rows`, one table per run of the same value type. */
export function annotatedCsv(rows: HistoryRow[]): string {
    let out = "";
    let table = -1;
    let type = "";
    for (const r of rows) {
        const t = datatype(r._value);
        if (t !== type) {
            if (table >= 0) out += "\r\n";
            table++;
            type = t;
            out += `#datatype,string,long,dateTime:RFC3339,${t}\r\n`
                + "#group,false,false,false,false\r\n"
                + "#default,_result,,,\r\n"
                + ",result,table,_time,_value\r\n";
        }
        out += `,,${table},${cell(r._time)},${cell(r._value)}\r\n`;
    }
    return out + "\r\n";
}

/**
 * A transport whose iterate() answers each query with `rows(query)` as
 * annotated CSV, in chunks of `chunkSize` bytes.
 */
export function csvTransport(
    rows: (query: string) => HistoryRow[] | Promise<HistoryRow[]>,
    opts: { chunkSize?: number } = {},
) {
    return {
        async *iterate(_path: string, body: string, _opts: unknown): AsyncIterableIterator<Uint8Array> {
            const csv = Buffer.from(annotatedCsv(await rows(JSON.parse(body).query)));
            const size = opts.chunkSize ?? csv.length;
            for (let i = 0; i < csv.length; i += size) yield csv.subarray(i, i + size);
        },
    };
}

/** The Flux string literal at the start of `s`, unquoted, and its length. */
function fluxLiteral(s: string): [string, number] {
    let out = "";
    let i = 1;
    for (; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === "\\") i++;
        out += s[i];
    }
    return [out, i + 1];
}

/**
 * The leaves a grouped count (History.planHistoryBatch) asks for, each
 * as its measurement, device and path, or null for any other query.
 */
export function batchLeaves(query: string): Array<{ measurement: string; tli: string; path: string }> | null {
    if (!query.includes(" or ") && !/\(r\["_measurement"\] == "[^\n]* and r\["topLevelInstance"\]/.test(query))
        return null;
    const out = [];
    const re = /\(r\["_measurement"\] == /g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(query))) {
        let at = m.index + m[0].length;
        const [measurement, n1] = fluxLiteral(query.slice(at));
        at += n1 + ' and r["topLevelInstance"] == '.length;
        const [tli, n2] = fluxLiteral(query.slice(at));
        at += n2 + ' and r["path"] == '.length;
        const [path] = fluxLiteral(query.slice(at));
        out.push({ measurement, tli, path });
    }
    return out.length ? out : null;
}

/** The one-leaf count query (History.buildCountQuery) for a leaf. */
function leafCountQuery(query: string, leaf: { measurement: string; tli: string; path: string }): string {
    const q = (v: string) => JSON.stringify(v);
    const lines = query.split("\n");
    return [
        lines[0], lines[1],
        `  |> filter(fn: (r) => r["_measurement"] == ${q(leaf.measurement)})`,
        `  |> filter(fn: (r) => r["topLevelInstance"] == ${q(leaf.tli)})`,
        `  |> filter(fn: (r) => r["path"] == ${q(leaf.path)})`,
        `  |> filter(fn: (r) => r["_field"] == "value")`,
        `  |> count()`,
    ].join("\n");
}

/**
 * A stand-in for the QueryApi that History plans history reads with:
 * collectRows answers a count() query with one row per series. By
 * default a query has one series holding the rows `rows(query)` gives,
 * or none if that is empty; `series(query)` gives other series, as
 * their tags and counts. A grouped count for several leaves is
 * answered as InfluxDB does, with each leaf's rows labelled with its
 * measurement, device and path; `rows` and `series` are asked about
 * each leaf with its own one-leaf count query.
 */
export function countQueryApi(
    rows: (query: string) => HistoryRow[] | Promise<HistoryRow[]>,
    series?: (query: string) => Array<Record<string, unknown>> | undefined,
) {
    const one = async (query: string): Promise<Array<Record<string, unknown>>> => {
        const given = series?.(query);
        if (given) return given;
        const n = (await rows(query)).length;
        return n ? [{ result: "_result", table: 0, _value: n }] : [];
    };
    return {
        async collectRows(query: string): Promise<Array<Record<string, unknown>>> {
            if (!query.includes("|> count()"))
                throw new Error(`Not a count query: ${query}`);
            const leaves = batchLeaves(query);
            if (!leaves) return one(query);
            const out: Array<Record<string, unknown>> = [];
            for (const leaf of leaves) {
                for (const row of await one(leafCountQuery(query, leaf))) {
                    out.push({ ...row, _measurement: leaf.measurement,
                        topLevelInstance: leaf.tli, path: leaf.path });
                }
            }
            return out;
        },
    };
}

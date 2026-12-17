/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * One history request must not be able to exhaust InfluxDB, whatever
 * range it asks for. These tests check the limits that bound it: no
 * blocking sort() in the query, at most `historyMaxValues` values per
 * element, read in time order across a metric's series and stopped as
 * soon as the limit is reached, an optional cap on the range, and an
 * HTTP 206 with a responseDetail whenever a limit cut a read short.
 */

import express from "express";
import request from "supertest";
import { HttpError } from "@influxdata/influxdb-client";

import { History } from "../lib/history.js";
import { routes } from "../lib/routes.js";
import type { ObjectTree } from "../lib/object-tree.js";
import type { I3xVqt } from "../lib/types/i3x.js";
import { annotatedCsv, countQueryApi, csvTransport } from "./helpers/influx-csv.js";

const T0 = Date.parse("2026-11-01T00:00:00Z");
const START = "2026-11-01T00:00:00Z";
const END = "2026-11-02T00:00:00Z";

const META = (name: string) => ({
    topLevelInstanceUuid: "dev", metricPath: "", metricName: name,
    sparkplugType: "Double", typeSuffix: "d",
});
const OBJECTS: Record<string, { isComposition: boolean; meta?: ReturnType<typeof META> }> = {
    temp: { isComposition: false, meta: META("Temp") },
    speed: { isComposition: false, meta: META("Speed") },
    broken: { isComposition: false, meta: META("Broken") },
    dev: { isComposition: true },
};

function tree(): ObjectTree {
    return {
        isReady: () => true,
        getObject: (id: string) => {
            const o = OBJECTS[id];
            return o && { elementId: id, isComposition: o.isComposition, parentId: null };
        },
        getMetricMeta: (id: string) => OBJECTS[id]?.meta,
        unsDeviceSegment: () => "dev",
    } as unknown as ObjectTree;
}

const access = { grants: async () => ({}), visible: () => undefined };

type Row = { _value: unknown; _time: string };

/* `n` rows from `from`, `step` ms apart. */
function rows(n: number, from = 0, step = 1000): Row[] {
    return Array.from({ length: n }, (_, i) => ({
        _value: from + i,
        _time: new Date(T0 + (from + i) * step).toISOString(),
    }));
}
const vqts = (r: Row[]): I3xVqt[] =>
    r.map(x => ({ value: x._value, quality: "Good", timestamp: x._time }));

const measurement = (q: string) => /_measurement"\] == "(\w+):d"/.exec(q)?.[1];

function makeHistory(opts: {
    rows: (q: string) => Row[];
    series?: (q: string) => Array<Record<string, unknown>> | undefined;
    transport?: any;
    historyMaxValues?: number;
}) {
    const history = new History({
        influxUrl: "http://influx.invalid", influxToken: "", influxOrg: "o", influxBucket: "b",
        objectTree: tree(), historyMaxValues: opts.historyMaxValues,
    });
    const queries: string[] = [];
    const data = (q: string) => { queries.push(q); return opts.rows(q); };
    (history as any).streamTransport = opts.transport ?? csvTransport(data, { chunkSize: 4096 });
    const counts = countQueryApi(opts.rows, opts.series);
    (history as any).queryApi = {
        collectRows: (q: string) => { queries.push(q); return counts.collectRows(q); },
    };
    return { history, queries };
}

function app(history: History, historyMaxRangeMs?: number) {
    const a = express();
    a.use(express.json());
    a.use((req, _res, next) => { (req as any).auth = "test@REALM"; next(); });
    routes({ objectTree: tree(), access, history, historyMaxRangeMs,
        valueCache: {} as any, subscriptions: {} as any })(a);
    return a;
}

const SEMAPHORE = (h: History) => (h as any).semaphore;

describe("History queries", () => {
    const { history } = makeHistory({ rows: () => [] });

    it("read values without a blocking sort, up to the limit", () => {
        const q = history.buildFluxQuery("temp", START, END)!;
        expect(q).not.toContain("sort(");
        expect(q.split("\n").at(-1)).toBe("  |> limit(n: 10000)");
    });

    it("count a leaf's values per series in the storage engine", () => {
        const q = history.buildCountQuery("temp", START, END)!;
        expect(q).toContain(`range(start: ${START}, stop: ${END})`);
        expect(q).toContain(`r["_measurement"] == "Temp:d"`);
        expect(q.split("\n").at(-1)).toBe("  |> count()");
        expect(history.buildCountQuery("nope", START, END)).toBeNull();
    });

    it("read one series by its tags, quoted, with absent tags tested as absent", () => {
        const q = history.buildFluxQuery("temp", START, END,
            { site: "S\"2", unit: "", "odd\"tag": "x" })!;
        const lines = q.split("\n");
        expect(lines.at(-2)).toBe(`  |> filter(fn: (r) => r["site"] == "S\\"2" and `
            + `not exists r["unit"] and r["odd\\"tag"] == "x")`);
        expect(lines.at(-1)).toBe("  |> limit(n: 10000)");
    });
});

describe("History.planHistory", () => {
    it("counts the values and says whether the read is cut short", async () => {
        const { history } = makeHistory({ rows: () => rows(30), historyMaxValues: 20 });
        expect(await history.planHistory("temp", START, END))
            .toEqual({ count: 30, truncated: true, series: [{}] });
        const { history: roomy } = makeHistory({ rows: () => rows(20), historyMaxValues: 20 });
        expect(await roomy.planHistory("temp", START, END))
            .toEqual({ count: 20, truncated: false, series: [{}] });
    });

    it("lists each series by the tags that tell them apart", async () => {
        const { history } = makeHistory({
            rows: () => [],
            series: () => [
                { result: "_result", table: 0, _start: START, _stop: END, _value: 3,
                    _field: "value", _measurement: "Temp:d", path: "dev", topLevelInstance: "dev",
                    site: "S1", unit: "degC" },
                { result: "_result", table: 1, _start: START, _stop: END, _value: 2,
                    _field: "value", _measurement: "Temp:d", path: "dev", topLevelInstance: "dev",
                    site: "S2" },
                /* A series with no values in the range reads nothing. */
                { result: "_result", table: 2, _value: 0, site: "S3", unit: "" },
            ],
        });
        expect(await history.planHistory("temp", START, END)).toEqual({
            count: 5,
            truncated: false,
            series: [{ site: "S1", unit: "degC" }, { site: "S2", unit: "" }],
        });
    });

    it("has no plan, and sends no query, for a composition or an id without meta", async () => {
        const { history, queries } = makeHistory({ rows: () => rows(1) });
        expect(await history.planHistory("dev", START, END)).toBeNull();
        expect(await history.planHistory("nope", START, END)).toBeNull();
        expect(queries).toEqual([]);
    });
});

describe("History.streamHistory under the limit", () => {
    it("stops at the limit and closes the request, as InfluxDB would read on", async () => {
        let signal: AbortSignal | undefined;
        let sent = 0;
        const { history } = makeHistory({
            rows: () => rows(1_000_000),
            historyMaxValues: 2500,
            transport: {
                async *iterate(_p: string, _b: string, o: { signal: AbortSignal }) {
                    signal = o.signal;
                    yield Buffer.from(annotatedCsv(rows(1)).replace(/\r\n\r\n$/, "\r\n"));
                    for (let i = 1; ; i += 500) {
                        if (o.signal.aborted) throw new Error("aborted");
                        await new Promise(r => setImmediate(r));
                        sent += 500;
                        yield Buffer.from(rows(500, i).map(r => `,,0,${r._time},${r._value}\r\n`).join(""));
                    }
                },
            },
        });
        const got = await history.queryHistory("temp", START, END);
        expect(got).toEqual(vqts(rows(2500)));
        expect(signal!.aborted).toBe(true);
        expect(sent).toBeLessThan(5000);
        expect(SEMAPHORE(history).running).toBe(0);
    });

    it("closes the response before aborting the request when the limit ends it", async () => {
        /* limit() ends InfluxDB's response at the limit, so a read cut
         * there has every byte but has not read the end. Aborting the
         * request then makes Node's socket emit an unhandled error. */
        const abortedAtClose: boolean[] = [];
        const { history } = makeHistory({
            rows: () => rows(500),
            historyMaxValues: 200,
            transport: {
                async *iterate(_p: string, _b: string, o: { signal: AbortSignal }) {
                    try {
                        yield Buffer.from(annotatedCsv(rows(200)));
                    } finally {
                        abortedAtClose.push(o.signal.aborted);
                    }
                },
            },
        });
        expect(await history.queryHistory("temp", START, END)).toEqual(vqts(rows(200)));
        expect(abortedAtClose).toEqual([false]);
    });

    it("sends no data query when the range holds no values", async () => {
        const { history, queries } = makeHistory({ rows: () => [] });
        expect(await history.queryHistory("temp", START, END)).toEqual([]);
        expect(queries).toHaveLength(1);
        expect(queries[0]).toContain("count()");
    });

    it("merges a metric's series in time order, a series at a time", async () => {
        /* S1 holds the even seconds, S2 the odd ones and the same
         * second with a fraction, as InfluxDB writes them. */
        const s1 = rows(5, 0, 2000);
        const s2 = [
            { _value: "a", _time: "2026-11-01T00:00:01Z" },
            { _value: "b", _time: "2026-11-01T00:00:02.5Z" },
            { _value: "c", _time: "2026-11-01T00:00:03Z" },
        ];
        const { history, queries } = makeHistory({
            rows: q => q.includes(`r["site"] == "S2"`) ? s2 : s1,
            series: () => [
                { _value: s1.length, site: "S1", unit: "degC" },
                { _value: s2.length, site: "S2" },
            ],
        });
        const got = await history.queryHistory("temp", START, END);
        expect(got.map(v => v.value)).toEqual([0, "a", 1, "b", "c", 2, 3, 4]);
        expect(queries.slice(1).map(q => q.split("\n").at(-2))).toEqual([
            `  |> filter(fn: (r) => r["site"] == "S1" and r["unit"] == "degC")`,
            `  |> filter(fn: (r) => r["site"] == "S2" and not exists r["unit"])`,
        ]);
        expect(SEMAPHORE(history).running).toBe(0);
    });

    it("keeps the earliest values of all the series when they hold more than the limit", async () => {
        const s1 = rows(40, 0, 2000);
        const s2 = rows(40, 100, 1000);
        const { history } = makeHistory({
            rows: q => q.includes(`r["site"] == "S2"`) ? s2 : s1,
            series: () => [{ _value: 40, site: "S1" }, { _value: 40, site: "S2" }],
            historyMaxValues: 60,
        });
        const got = await history.queryHistory("temp", START, END);
        const want = [...s1, ...s2]
            .sort((a, b) => Date.parse(a._time) - Date.parse(b._time))
            .slice(0, 60);
        expect(got).toEqual(vqts(want));
    });
});

describe("POST /v1/objects/history limits", () => {
    const byMeasurement = (q: string) => {
        switch (measurement(q)) {
            case "Temp": return rows(150);
            case "Speed": return rows(3);
            case "Broken": throw new HttpError(500, "Internal Server Error", "{\"message\":\"boom\"}");
            default: return [];
        }
    };

    it("answers 200 without a responseDetail when nothing is cut", async () => {
        const { history } = makeHistory({ rows: byMeasurement, historyMaxValues: 150 });
        const res = await request(app(history)).post("/v1/objects/history")
            .send({ elementIds: ["temp", "speed"], startTime: START, endTime: END });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, results: [
            { success: true, elementId: "temp", result: { isComposition: false, values: vqts(rows(150)) } },
            { success: true, elementId: "speed", result: { isComposition: false, values: vqts(rows(3)) } },
        ] });
    });

    it("answers 206 with the first values and a responseDetail when an element has more than the limit", async () => {
        const { history } = makeHistory({ rows: byMeasurement, historyMaxValues: 100 });
        const res = await request(app(history)).post("/v1/objects/history")
            .send({ elementIds: ["temp", "speed", "dev", "nope", "broken"], startTime: START, endTime: END });
        expect(res.status).toBe(206);
        expect(res.body).toEqual({
            success: false,
            results: [
                { success: true, elementId: "temp", result: { isComposition: false, values: vqts(rows(100)) } },
                { success: true, elementId: "speed", result: { isComposition: false, values: vqts(rows(3)) } },
                { success: true, elementId: "dev", result: { isComposition: true, values: [] } },
                { success: false, elementId: "nope", responseDetail: { title: "Not Found", status: 404, detail: "Element not found: nope" } },
                /* The count failed, so its read was not tried. */
                { success: false, elementId: "broken", responseDetail: { title: "Internal Server Error", status: 500, detail: expect.stringContaining("boom") } },
            ],
            responseDetail: {
                title: "Partial Content",
                status: 206,
                detail: "1 of the elements had more than 100 values in the range, so each returned "
                    + "its first 100. Read the rest of an element by asking again from the last "
                    + "timestamp it returned, which that read includes, and leaving out the values "
                    + "already received at that timestamp.",
            },
        });
        expect(SEMAPHORE(history).running).toBe(0);
    });

    it("reads a range longer than the cap from its start, and answers 206", async () => {
        const { history, queries } = makeHistory({ rows: byMeasurement });
        const res = await request(app(history, 6 * 3600_000)).post("/v1/objects/history")
            .send({ elementIds: ["speed"], startTime: START, endTime: END });
        expect(res.status).toBe(206);
        expect(res.body.success).toBe(true);
        expect(res.body.results[0].result.values).toEqual(vqts(rows(3)));
        expect(res.body.responseDetail).toEqual({
            title: "Partial Content",
            status: 206,
            detail: "The range was read to 2026-11-01T06:00:00.000Z, the server's limit of 6 hours "
                + "per request. Read the rest by asking again from that time.",
        });
        expect(queries).toHaveLength(2);
        for (const q of queries)
            expect(q).toContain(`range(start: ${START}, stop: 2026-11-01T06:00:00.000Z)`);
    });

    it("leaves a range within the cap alone", async () => {
        const { history, queries } = makeHistory({ rows: byMeasurement });
        const res = await request(app(history, 24 * 3600_000)).post("/v1/objects/history")
            .send({ elementIds: ["speed"], startTime: START, endTime: END });
        expect(res.status).toBe(200);
        expect(res.body.responseDetail).toBeUndefined();
        for (const q of queries) expect(q).toContain(`range(start: ${START}, stop: ${END})`);
    });
});

/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * History — Translates i3X value and history requests into InfluxDB
 * Flux queries against the UNS historian's bucket.
 *
 * Uses MetricMeta from ObjectTree to map elementIds to InfluxDB
 * measurement names and tag filters. The UNS historian's path tag is
 * every topic segment between "Edge" and the metric name
 * (UnsTopic.GetMetricPath): the device segment, then "/" and the
 * metric's path within its device, or the device segment alone for a
 * metric at the top level. See seriesPath.
 */

import {
    InfluxDB, RequestTimedOutError, chunksToLines, linesToTables,
} from "@influxdata/influxdb-client";
import type { FluxTableMetaData, QueryApi, Transport } from "@influxdata/influxdb-client";
import type { MetricMeta, ObjectTree, Visible } from "./object-tree.js";
import type { I3xVqt, I3xValueResponse } from "./types/i3x.js";
import type { InfluxValue } from "./value-cache.js";
import { Semaphore } from "./semaphore.js";
import type { AcquireOpts } from "./semaphore.js";
import { Slicer } from "./slicer.js";

interface HistoryOpts {
    influxUrl: string;
    influxToken: string;
    influxOrg: string;
    influxBucket: string;
    objectTree: ObjectTree;
    /** Devices per bulk last-value query. */
    bulkChunkSize?: number;
    /** Bulk last-value queries allowed in flight at once. */
    bulkConcurrency?: number;
    /**
     * Most distinct measurements a bulk query filters on. A chunk
     * that needs more reads every series of its devices instead.
     */
    bulkMeasurementFilterMax?: number;
    /**
     * InfluxDB query timeout in ms. Defaults to 10 s, the client's
     * own default, set explicitly so the bulk queries' time budget
     * does not depend on the client library version. Like the
     * client's, it limits how long InfluxDB may send nothing, so a
     * history stream fails when InfluxDB stalls for this long.
     */
    queryTimeout?: number;
    /**
     * Flux queries allowed in flight across the whole process, for
     * current values and history alike. Default 4. Ignored if
     * `semaphore` is given.
     */
    influxConcurrency?: number;
    /**
     * Most history counts (see planHistory) allowed to wait for a
     * query slot. A count past this is refused with QueueFullError
     * (HTTP 503), so a burst of history requests cannot queue without
     * end. Other queries always wait. Default 256. Ignored if
     * `semaphore` is given.
     */
    historyQueueMax?: number;
    /**
     * Leaves whose history one count query plans (see
     * planHistoryBatch). Default 20.
     */
    historyPlanChunk?: number;
    /** A semaphore to share with other users of InfluxDB. */
    semaphore?: Semaphore;
    /**
     * Most values one history read returns for one leaf. A read with
     * more values in its range returns the earliest this many, and its
     * plan says it was truncated. Default 10,000.
     */
    historyMaxValues?: number;
    /**
     * Where to keep current values read from InfluxDB, so the next
     * read of the same metric does not need a Flux query.
     */
    valueCache?: {
        recordInfluxValues(values: InfluxValue[]): void;
        recordInfluxEmpty?(leaves: Array<{ elementId: string; device: string | null; anchor: string | null }>): void;
    };
}

/** One row of the bulk last-value query. */
interface LastRow {
    _measurement: string;
    topLevelInstance: string;
    path?: string;
    _value: unknown;
    _time: string;
}

/** Map key for a series: measurement, device and path. */
function seriesKey(measurement: string, tli: string, path: string): string {
    return `${measurement}\u0000${tli}\u0000${path}`;
}

/** Quote a value as a Flux string literal. */
function fluxString(value: string): string {
    return `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\$\{/g, "\\${")}"`;
}

function chunk<T>(items: T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
        out.push(items.slice(i, i + size));
    }
    return out;
}

/**
 * Run `fn` over `items` with at most `limit` calls in flight. Rejects
 * with the first error, like Promise.all.
 */
async function mapLimit<T>(
    items: T[],
    limit: number,
    fn: (item: T) => Promise<void>,
): Promise<void> {
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const item = items[next++];
            await fn(item);
        }
    };
    await Promise.all(
        Array.from({ length: Math.min(limit, items.length) }, worker),
    );
}

/** The annotated CSV dialect QueryApi asks InfluxDB for. */
const CSV_DIALECT = {
    header: true,
    delimiter: ",",
    quoteChar: "\"",
    commentPrefix: "#",
    annotations: ["datatype", "group", "default"],
};

/**
 * What a leaf's history read will return, worked out before any value
 * is read (see History.planHistory).
 */
export interface HistoryPlan {
    /** Values in the range, over all the leaf's series. */
    count: number;
    /** True when `count` is more than the read will return. */
    truncated: boolean;
    /**
     * The leaf's series with values in the range, each as its tags
     * other than those every history query already filters on.
     */
    series: Array<Record<string, string>>;
}

export interface StreamOpts {
    /** Stops the stream and closes the InfluxDB request. */
    signal?: AbortSignal;
    /** The read's plan, if the caller has made it already. */
    plan?: HistoryPlan | null;
}

/**
 * Columns of a Flux result that are not tags of the series, and the
 * tags every history query filters on already.
 */
const NOT_SERIES_TAGS = new Set([
    "result", "table", "_start", "_stop", "_time", "_value", "_field",
    "_measurement", "topLevelInstance", "path",
]);

/** Values sent on in one batch from a merged read. */
const MERGE_BATCH = 1000;

/**
 * An RFC 3339 UTC time from InfluxDB, with its fraction padded to
 * nanoseconds, so that two of them compare correctly as strings.
 * InfluxDB leaves trailing zeros out of the fraction.
 */
function timeKey(time: string): string {
    const m = /^([^.Z]*)(?:\.(\d*))?Z$/.exec(time);
    if (!m) return time;
    return `${m[1]}.${(m[2] ?? "").padEnd(9, "0")}Z`;
}

/** The earliest `max` values of two lists already in time order. */
function mergeEarliest(a: I3xVqt[], b: I3xVqt[], max: number): I3xVqt[] {
    const out: I3xVqt[] = [];
    let i = 0, j = 0;
    while (out.length < max && (i < a.length || j < b.length)) {
        if (j >= b.length || (i < a.length && timeKey(a[i].timestamp) <= timeKey(b[j].timestamp)))
            out.push(a[i++]);
        else
            out.push(b[j++]);
    }
    return out;
}

export class History {
    private bucket: string;
    private org: string;
    private objectTree: ObjectTree;
    private queryApi: QueryApi;
    /** Transport for streamed queries; see the constructor. */
    private streamTransport: Pick<Transport, "iterate">;
    private queryTimeout: number;
    private bulkChunkSize: number;
    private bulkConcurrency: number;
    private bulkMeasurementFilterMax: number;
    private semaphore: Semaphore;
    private valueCache?: HistoryOpts["valueCache"];
    /** Most values a history read returns for one leaf. */
    readonly historyMaxValues: number;
    /** Leaves one count query plans; see planHistoryBatch. */
    readonly historyPlanChunk: number;

    constructor(opts: HistoryOpts) {
        this.historyMaxValues = opts.historyMaxValues ?? 10_000;
        this.historyPlanChunk = opts.historyPlanChunk ?? 20;
        if (!(this.historyPlanChunk >= 1))
            throw new RangeError(`historyPlanChunk must be at least 1, not ${this.historyPlanChunk}`);
        this.bucket = opts.influxBucket;
        this.org = opts.influxOrg;
        this.objectTree = opts.objectTree;
        this.semaphore = opts.semaphore ?? new Semaphore(opts.influxConcurrency ?? 4,
            { maxWaiting: opts.historyQueueMax ?? 256 });
        this.valueCache = opts.valueCache;
        this.bulkChunkSize = opts.bulkChunkSize ?? 100;
        this.bulkConcurrency = opts.bulkConcurrency ?? 4;
        this.bulkMeasurementFilterMax = opts.bulkMeasurementFilterMax ?? 50;

        this.queryTimeout = opts.queryTimeout ?? 10_000;
        const influx = new InfluxDB({
            url: opts.influxUrl,
            token: opts.influxToken,
            timeout: this.queryTimeout,
        });
        this.queryApi = influx.getQueryApi(opts.influxOrg);

        /* The client's timeout is the socket's idle timeout. A stream
         * stops reading while the HTTP client is slow, so the socket
         * would go idle and fail the query, although InfluxDB is fine.
         * Streams use a client without that timeout and time only the
         * waits for InfluxDB instead (see streamRows). */
        this.streamTransport = new InfluxDB({
            url: opts.influxUrl,
            token: opts.influxToken,
            timeout: 0,
        }).transport;
    }

    /** Run one Flux query, waiting for a slot under the process-wide cap. */
    private query<T>(flux: string, opts: AcquireOpts = {}): Promise<T[]> {
        return this.semaphore.run(() => this.queryApi.collectRows<T>(flux), opts);
    }

    /**
     * Keep leaf values read from InfluxDB in the value cache, for
     * devices that publish to UNS. A stored value is replaced only by a
     * later UNS message, and a device without ISA-95 hierarchy sends
     * none: its value would be served as current for ever. Its leaves
     * are read from InfluxDB every time instead.
     */
    private async remember(values: Iterable<I3xValueResponse>): Promise<void> {
        if (!this.valueCache) return;
        /* Written a chunk at a time, pausing between: a large read can
         * return values for millions of leaves. */
        const slicer = new Slicer();
        let out: InfluxValue[] = [];
        const write = () => {
            /* Sync may move a device out of its hierarchy during a
             * pause, so check just before writing. */
            out = this.publishingToUns(out);
            try {
                if (out.length) this.valueCache!.recordInfluxValues(out);
            } catch (err) {
                console.error("History: storing InfluxDB values failed:", err);
            }
            out = [];
        };
        for (const v of values) {
            const meta = this.objectTree.getMetricMeta(v.elementId);
            if (!meta) continue;
            out.push({
                elementId: v.elementId,
                device: meta.topLevelInstanceUuid,
                anchor: this.objectTree.getObject(v.elementId)?.parentId ?? null,
                value: v.value,
                quality: v.quality,
                timestamp: v.timestamp,
            });
            if (out.length >= 1000) write();
            await slicer.maybe();
        }
        if (out.length) write();
    }

    /**
     * Record, for each composition read, the leaves InfluxDB had no
     * value for. With the values remember() keeps, every leaf the read
     * covered is then accounted for, so the value cache can answer the
     * composition next time (see ValueCache.compositionComplete).
     */
    private async rememberEmpty(
        plan: Map<string, { composition: boolean; leafIds: string[] }>,
        values: Map<string, I3xValueResponse>,
    ): Promise<void> {
        if (!this.valueCache?.recordInfluxEmpty) return;
        const slicer = new Slicer();
        let out: Array<{ elementId: string; device: string | null; anchor: string | null }> = [];
        const write = () => {
            /* Sync may have removed a device while InfluxDB was read, or
             * during a pause here. A marker for a leaf that has gone
             * would never be deleted, so check just before writing. */
            out = this.publishingToUns(out.filter(l => this.objectTree.getObject(l.elementId)));
            try {
                if (out.length) this.valueCache!.recordInfluxEmpty!(out);
            } catch (err) {
                console.error("History: storing empty InfluxDB results failed:", err);
            }
            out = [];
        };
        const devices = new Map<string, string | null>();
        for (const { composition, leafIds } of plan.values()) {
            if (!composition) continue;
            for (const leafId of leafIds) {
                await slicer.maybe();
                if (values.has(leafId)) continue;
                const anchor = this.objectTree.getObject(leafId)?.parentId ?? null;
                const device = this.objectTree.getMetricMeta(leafId)?.topLevelInstanceUuid
                    ?? this.deviceAbove(anchor, devices);
                /* No device: removeDevice could never delete the marker. */
                if (!device) continue;
                out.push({ elementId: leafId, device, anchor });
                if (out.length >= 1000) write();
            }
        }
        if (out.length) write();
    }

    /**
     * The entries whose device publishes to UNS (see remember). No
     * marker either for a device that does not: a composition with its
     * leaves is then never complete. It is answered from its UNS values
     * only, as on main, or read from InfluxDB whole when it has none.
     * Synchronous, so the answer holds until the caller has written.
     */
    private publishingToUns<T extends { device: string | null }>(entries: T[]): T[] {
        const known = new Map<string, boolean>();
        return entries.filter(e => {
            if (!e.device) return false;
            let yes = known.get(e.device);
            if (yes === undefined) known.set(e.device, yes = this.objectTree.publishesToUns(e.device));
            return yes;
        });
    }

    /**
     * The device an object belongs to: the nearest of `id` and its
     * ancestors that has schemas, as a device does. For a leaf without
     * MetricMeta, so its marker goes with its own device. Answers are
     * kept in `cache` by object, as siblings share their ancestors.
     */
    private deviceAbove(id: string | null, cache: Map<string, string | null>): string | null {
        const path: string[] = [];
        let found: string | null = null;
        for (let i = 0; id && i < 64; i++) {
            if (cache.has(id)) { found = cache.get(id)!; break; }
            path.push(id);
            if (this.objectTree.getDeviceSchemaUuids(id).length) { found = id; break; }
            id = this.objectTree.getObject(id)?.parentId ?? null;
        }
        for (const p of path) cache.set(p, found);
        return found;
    }

    /**
     * Get the current (last known) value for a leaf metric from InfluxDB.
     */
    async getCurrentValue(elementId: string): Promise<I3xValueResponse | null> {
        const meta = this.objectTree.getMetricMeta(elementId);
        if (!meta) return null;
        const path = this.seriesPath(meta);
        if (path === undefined) return null;

        const query = this.buildSeriesQuery(meta, path,
            `  |> range(start: -30d)`, `  |> last()`);
        const rows = await this.query<{ _value: unknown; _time: string }>(query);

        if (rows.length === 0) return null;

        const row = rows[0];
        const result: I3xValueResponse = {
            elementId,
            isComposition: false,
            value: row._value,
            quality: "Good",
            timestamp: row._time,
        };
        await this.remember([result]);
        return result;
    }

    /**
     * Get the current value for a composition object by assembling
     * the last known values of all descendant leaf metrics.
     *
     * All leaves are read in one bulk query (see getCurrentValues)
     * rather than one query per leaf.
     */
    async getCompositionValue(elementId: string, maxDepth: number = 1,
            visible?: Visible): Promise<I3xValueResponse | null> {
        const values = await this.getValues([elementId], maxDepth, visible);
        return values.get(elementId) ?? null;
    }

    /**
     * Current values for a batch of elementIds, as used by the bulk
     * value endpoint on a UNS cache miss.
     *
     * Composition objects are assembled from their descendant leaves
     * down to `maxDepth`, exactly as getCompositionValue always did.
     * Any other id is treated as a leaf, exactly as getCurrentValue
     * does. Every leaf needed by the whole batch is read with a small,
     * bounded number of Flux queries instead of one query per leaf.
     *
     * The returned map holds a value, or null, for every requested id.
     * With `visible`, a composition leaves out hidden devices and
     * levels; the caller checks the requested ids themselves.
     */
    async getValues(
        elementIds: string[],
        maxDepth: number = 1,
        visible?: Visible,
    ): Promise<Map<string, I3xValueResponse | null>> {
        // Work out which leaves each requested id needs.
        /* A composition high in the hierarchy expands to millions of
         * leaves: read them in steps, pausing for the event loop. */
        const slicer = new Slicer();
        const plan = new Map<string, { composition: boolean; leafIds: string[] }>();
        const allLeaves = new Set<string>();
        for (const id of elementIds) {
            if (plan.has(id)) continue;
            const obj = this.objectTree.getObject(id);
            const composition = !!obj?.isComposition;
            let leafIds: string[];
            if (!composition) {
                leafIds = [id];
            } else if (this.objectTree.iterateDescendantLeafIds) {
                leafIds = [];
                for (const leaf of this.objectTree.iterateDescendantLeafIds(id, maxDepth, visible)) {
                    if (leaf !== null) leafIds.push(leaf);
                    await slicer.maybe();
                }
            } else {
                leafIds = this.objectTree.getDescendantLeafIds(id, maxDepth, 0, visible);
            }
            plan.set(id, { composition, leafIds });
            for (const leaf of leafIds) allLeaves.add(leaf);
            await slicer.maybe();
        }

        const leafValues = await this.getCurrentValues([...allLeaves]);
        await this.rememberEmpty(plan, leafValues);

        const out = new Map<string, I3xValueResponse | null>();
        for (const [id, { composition, leafIds }] of plan) {
            if (!composition) {
                out.set(id, leafValues.get(id) ?? null);
                continue;
            }

            // Components are added in getDescendantLeafIds order and the
            // latest timestamp is picked by string comparison, as before.
            const components: Record<string, I3xVqt> = {};
            let latestTimestamp = "";
            for (const leafId of leafIds) {
                await slicer.maybe();
                const val = leafValues.get(leafId);
                if (!val) continue;
                components[leafId] = {
                    value: val.value,
                    quality: val.quality,
                    timestamp: val.timestamp,
                };
                if (val.timestamp > latestTimestamp) {
                    latestTimestamp = val.timestamp;
                }
            }

            out.set(id, Object.keys(components).length === 0 ? null : {
                elementId: id,
                isComposition: true,
                value: null,
                quality: "GoodNoData",
                timestamp: latestTimestamp,
                components,
            });
        }
        return out;
    }

    /**
     * Last known values for many leaf metrics at once.
     *
     * Gives the same answer per leaf as getCurrentValue, but reads a
     * whole chunk of devices (topLevelInstance values) per Flux query:
     *
     *   range(start: -30d) |> filter(topLevelInstance in chunk)
     *     |> filter(_field == "value") |> last()
     *
     * last() runs per series, so this returns one row per series of
     * each device, in the same series order that the per-leaf query
     * sees. Each leaf then takes the first row whose measurement,
     * topLevelInstance and path match (see seriesPath). That is the
     * same row getCurrentValue returns as rows[0].
     *
     * When a chunk's leaves need at most `bulkMeasurementFilterMax`
     * distinct measurements, the query also filters on those
     * measurements. Without that, a request for a few fields of
     * devices with thousands of tags would read every one of those
     * series. The filter only drops series no leaf in the chunk can
     * match, so the rows each leaf sees, and their order, are the same.
     *
     * Leaves without MetricMeta or a known device segment, or with no
     * data in the window, are absent from the returned map.
     */
    async getCurrentValues(leafIds: string[]): Promise<Map<string, I3xValueResponse>> {
        const { values } = await this.readLast(leafIds, "-30d", this.bulkConcurrency);
        await this.remember(values.values());
        return values;
    }

    /**
     * For ValueCache's catch-up after a restart or reconnect: the last
     * value of each leaf that has a point at or after `start` (an RFC
     * 3339 time), matched exactly as getCurrentValues matches them.
     * `known` holds the leaves that have MetricMeta, so could be looked
     * up; a known leaf missing from `values` has no point since
     * `start`. Nothing is written to the value cache. Uses half the
     * bulk concurrency, leaving semaphore slots for the reads that fall
     * back to InfluxDB meanwhile.
     */
    async lastValuesSince(leafIds: string[], start: string): Promise<{
        known: Set<string>;
        values: Map<string, I3xValueResponse>;
    }> {
        return this.readLast(leafIds, start, Math.max(1, Math.floor(this.bulkConcurrency / 2)));
    }

    /** getCurrentValues over the window from `start`, without writing
     * the values back. */
    private async readLast(leafIds: string[], start: string, concurrency: number): Promise<{
        known: Set<string>;
        values: Map<string, I3xValueResponse>;
    }> {
        const wanted: Array<{ leafId: string; key: string }> = [];
        const known = new Set<string>();
        // Measurements each device's leaves need.
        const devices = new Map<string, Set<string>>();
        const slicer = new Slicer();
        for (const leafId of leafIds) {
            await slicer.maybe();
            const meta = this.objectTree.getMetricMeta(leafId);
            if (!meta) continue;
            const path = this.seriesPath(meta);
            if (path === undefined) continue;
            known.add(leafId);
            const measurement = `${meta.metricName}:${meta.typeSuffix}`;
            const key = seriesKey(measurement, meta.topLevelInstanceUuid, path);
            wanted.push({ leafId, key });
            let measurements = devices.get(meta.topLevelInstanceUuid);
            if (!measurements) devices.set(meta.topLevelInstanceUuid, measurements = new Set());
            measurements.add(measurement);
        }

        const out = new Map<string, I3xValueResponse>();
        if (wanted.length === 0) return { known, values: out };

        // First row seen per key.
        const first = new Map<string, { _value: unknown; _time: string }>();
        const chunks = chunk([...devices.keys()], this.bulkChunkSize);
        await mapLimit(chunks, concurrency, async (tlis) => {
            const measurements = new Set<string>();
            for (const tli of tlis) {
                for (const m of devices.get(tli)!) measurements.add(m);
            }
            const filter = measurements.size <= this.bulkMeasurementFilterMax
                ? [...measurements]
                : undefined;
            const rows = await this.query<LastRow>(this.buildBulkLastQuery(tlis, filter, start));
            for (const row of rows) {
                const key = seriesKey(row._measurement, row.topLevelInstance, row.path ?? "");
                if (!first.has(key)) first.set(key, row);
            }
        });

        for (const { leafId, key } of wanted) {
            await slicer.maybe();
            const row = first.get(key);
            if (!row) continue;
            out.set(leafId, {
                elementId: leafId,
                isComposition: false,
                value: row._value,
                quality: "Good",
                timestamp: row._time,
            });
        }
        return { known, values: out };
    }

    /**
     * Build the bulk last-value query for a chunk of devices, and
     * optionally only those measurements, over the window from `start`
     * (a Flux duration or an RFC 3339 time we made, never client
     * input). Uses `or` chains of equality tests, directly after
     * range(), because InfluxDB pushes those down to the storage index.
     */
    buildBulkLastQuery(topLevelInstances: string[], measurements?: string[], start: string = "-30d"): string {
        const anyOf = (tag: string, values: string[]) => values
            .map((v) => `r[${fluxString(tag)}] == ${fluxString(v)}`)
            .join(" or ");
        const measurementFilter = measurements
            ? `  |> filter(fn: (r) => ${anyOf("_measurement", measurements)})`
            : "";
        return [
            `from(bucket: ${fluxString(this.bucket)})`,
            `  |> range(start: ${start})`,
            measurementFilter,
            `  |> filter(fn: (r) => ${anyOf("topLevelInstance", topLevelInstances)})`,
            `  |> filter(fn: (r) => r["_field"] == "value")`,
            `  |> last()`,
        ].filter(Boolean).join("\n");
    }

    /**
     * Build a Flux query for historical data of a leaf metric: its
     * earliest `historyMaxValues` values in the range, for each of its
     * series, or for the one series `series` names (see HistoryPlan).
     *
     * There is no sort(). InfluxDB already returns each series in time
     * order, and sort() is a blocking step: InfluxDB would hold every
     * value in the range in memory before sending the first. limit()
     * passes values on as they come.
     *
     * Returns null when the elementId has no MetricMeta. Without meta we
     * have no measurement name and no topLevelInstance to filter on, so
     * there is no safe query to build: the caller-supplied elementId must
     * never be used as a tag value itself.
     */
    buildFluxQuery(
        elementId: string,
        startTime: string,
        endTime: string,
        series?: Record<string, string>,
    ): string | null {
        return this.buildHistoryQuery(elementId, startTime, endTime,
            `  |> limit(n: ${this.historyMaxValues})`, series);
    }

    /**
     * Build the query that counts a leaf's values in the range, a row
     * per series with the series' tags. InfluxDB counts in its storage
     * engine without holding the values in memory.
     */
    buildCountQuery(elementId: string, startTime: string, endTime: string): string | null {
        return this.buildHistoryQuery(elementId, startTime, endTime, `  |> count()`);
    }

    /** A history query over the range, ending with `final`. */
    private buildHistoryQuery(
        elementId: string,
        startTime: string,
        endTime: string,
        final: string,
        series?: Record<string, string>,
    ): string | null {
        const meta = this.objectTree.getMetricMeta(elementId);
        if (!meta) return null;
        const path = this.seriesPath(meta);
        if (path === undefined) return null;

        const steps = [];
        if (series) steps.push(this.seriesFilter(series));
        steps.push(final);
        return this.buildSeriesQuery(meta, path,
            `  |> range(start: ${startTime}, stop: ${endTime})`,
            steps.join("\n"));
    }

    /**
     * A filter that keeps one series of a leaf: each tag equal to its
     * value, and each tag left empty absent. The tag names and values
     * come from InfluxDB and are quoted with fluxString.
     */
    private seriesFilter(series: Record<string, string>): string {
        const tests = Object.entries(series).map(([tag, value]) => value === ""
            ? `not exists r[${fluxString(tag)}]`
            : `r[${fluxString(tag)}] == ${fluxString(value)}`);
        return `  |> filter(fn: (r) => ${tests.length ? tests.join(" and ") : "true"})`;
    }

    /**
     * Work out what a leaf's history read will return, before it
     * reads any value: how many values the range holds, whether that
     * is more than one read returns, and the series they are in.
     * Null for a composition or an id without MetricMeta, which have
     * no history to read. A failure rejects, with QueueFullError at
     * once when too many counts already wait for a query slot: the
     * count is the first InfluxDB work of a history request, so a
     * request the server is too busy for is refused before it starts.
     *
     * A leaf has several series when a tag of its values changed over
     * time, such as its unit, its schema or its device's place in the
     * hierarchy. InfluxDB returns the series one after another, so a
     * read of more than one merges them (see streamHistory).
     */
    async planHistory(elementId: string, startTime: string, endTime: string): Promise<HistoryPlan | null> {
        if (this.objectTree.getObject(elementId)?.isComposition) return null;
        const query = this.buildCountQuery(elementId, startTime, endTime);
        if (query === null) return null;

        const rows = await this.query<Record<string, unknown>>(query, { bounded: true });
        return this.planOf(rows);
    }

    /** A leaf's plan from the rows of its count query. */
    private planOf(rows: Array<Record<string, unknown>>): HistoryPlan {
        /* Every tag any series has, so a filter for one series can say
         * which tags it does not have. */
        const tags = new Set<string>();
        for (const row of rows) {
            for (const [k, v] of Object.entries(row)) {
                if (!NOT_SERIES_TAGS.has(k) && v !== "" && v != null) tags.add(k);
            }
        }
        let count = 0;
        const series: Array<Record<string, string>> = [];
        for (const row of rows) {
            const n = Number(row._value);
            if (!(n > 0)) continue;
            count += n;
            const s: Record<string, string> = {};
            for (const tag of [...tags].sort()) {
                const v = row[tag];
                s[tag] = v === "" || v == null ? "" : String(v);
            }
            series.push(s);
        }
        return { count, truncated: count > this.historyMaxValues, series };
    }

    /**
     * The plans (see planHistory) of up to historyPlanChunk leaves,
     * made with one count query, so a request for many elements costs
     * InfluxDB one round trip per chunk rather than one per element.
     * InfluxDB counts each series apart and labels each count row with
     * the series' measurement, device and path, which says whose plan
     * it belongs to. Null for an id planHistory gives null for. A
     * failure rejects the whole chunk: the caller plans its ids one at
     * a time instead, so each keeps its own result or error. Waits for
     * a query slot bounded, as planHistory does.
     */
    async planHistoryBatch(
        elementIds: string[],
        startTime: string,
        endTime: string,
    ): Promise<Map<string, HistoryPlan | null>> {
        const out = new Map<string, HistoryPlan | null>();
        /* The leaves to count, by the series key their rows carry. */
        const leaves = new Map<string, string[]>();
        const clauses: string[] = [];
        for (const id of elementIds) {
            out.set(id, null);
            if (this.objectTree.getObject(id)?.isComposition) continue;
            const meta = this.objectTree.getMetricMeta(id);
            if (!meta) continue;
            const path = this.seriesPath(meta);
            if (path === undefined) continue;
            const measurement = `${meta.metricName}:${meta.typeSuffix}`;
            const key = seriesKey(measurement, meta.topLevelInstanceUuid, path);
            if (!leaves.has(key)) {
                leaves.set(key, []);
                clauses.push(`(r["_measurement"] == ${fluxString(measurement)}`
                    + ` and r["topLevelInstance"] == ${fluxString(meta.topLevelInstanceUuid)}`
                    + ` and r["path"] == ${fluxString(path)})`);
            }
            leaves.get(key)!.push(id);
        }
        if (!clauses.length) return out;

        const query = [
            `from(bucket: ${fluxString(this.bucket)})`,
            `  |> range(start: ${startTime}, stop: ${endTime})`,
            `  |> filter(fn: (r) => ${clauses.join(" or ")})`,
            `  |> filter(fn: (r) => r["_field"] == "value")`,
            `  |> count()`,
        ].join("\n");
        const rows = await this.query<Record<string, unknown>>(query, { bounded: true });

        const byKey = new Map<string, Array<Record<string, unknown>>>();
        for (const row of rows) {
            const key = seriesKey(String(row._measurement ?? ""),
                String(row.topLevelInstance ?? ""), String(row.path ?? ""));
            if (!leaves.has(key)) continue;
            if (!byKey.has(key)) byKey.set(key, []);
            byKey.get(key)!.push(row);
        }
        for (const [key, ids] of leaves) {
            const plan = this.planOf(byKey.get(key) ?? []);
            for (const id of ids) out.set(id, plan);
        }
        return out;
    }

    /**
     * The path tag of a leaf's series in the UNS bucket: the device
     * segment of its UNS topics (ObjectTree.unsDeviceSegment), then "/"
     * and the metric's path within the device, or the segment alone
     * for a metric at the top level. Undefined while the segment is
     * not known, as there is then no series to match.
     */
    seriesPath(meta: MetricMeta): string | undefined {
        const segment = this.objectTree.unsDeviceSegment(meta.topLevelInstanceUuid);
        if (!segment) return undefined;
        return meta.metricPath ? `${segment}/${meta.metricPath}` : segment;
    }

    /**
     * One leaf's query: the range, the series filters, then the final
     * step. The path is matched exactly, so a same-named metric
     * elsewhere in the device is never read in its place. Every tag
     * value is quoted with fluxString; `range` and `final` are built
     * here, never from client input.
     */
    private buildSeriesQuery(meta: MetricMeta, path: string, range: string, final: string): string {
        const measurement = `${meta.metricName}:${meta.typeSuffix}`;
        return [
            `from(bucket: ${fluxString(this.bucket)})`,
            range,
            `  |> filter(fn: (r) => r["_measurement"] == ${fluxString(measurement)})`,
            `  |> filter(fn: (r) => r["topLevelInstance"] == ${fluxString(meta.topLevelInstanceUuid)})`,
            `  |> filter(fn: (r) => r["path"] == ${fluxString(path)})`,
            `  |> filter(fn: (r) => r["_field"] == "value")`,
            final,
        ].join("\n");
    }

    /**
     * A leaf's history over `[startTime, endTime]` in time order, at
     * most its earliest `historyMaxValues` values, read from InfluxDB
     * as it arrives, a batch of values per network read. The caller
     * writes each batch out before asking for the next, and InfluxDB
     * waits while it does. Holds one of the process's InfluxDB slots
     * until the stream ends or is closed early with return().
     *
     * Uses `opts.plan`, or makes the plan first (see planHistory). A
     * leaf with one series is streamed as InfluxDB sends it. A leaf
     * with several is read a series at a time, each to the limit, and
     * the earliest values of them all are sent once the last is read:
     * at most twice the limit is held in memory.
     *
     * Yields nothing for a composition or an id without MetricMeta,
     * which have no series to read. A failure, or the InfluxDB timeout,
     * throws from the next call; `signal` stops the stream and closes
     * the InfluxDB request.
     */
    async *streamHistory(
        elementId: string,
        startTime: string,
        endTime: string,
        opts: StreamOpts = {},
    ): AsyncGenerator<I3xVqt[]> {
        // Only support history on leaf metrics (those with MetricMeta).
        // Composition objects would return all child metrics mixed together
        // which is not useful. The reference implementation behaves the same.
        // No MetricMeta means we cannot identify a metric series for this
        // elementId. Return no data rather than guessing at a filter: a
        // leaf with no meta is indistinguishable from an unknown element.
        // planHistory returns null for both.
        const plan = opts.plan !== undefined
            ? opts.plan
            : await this.planHistory(elementId, startTime, endTime);
        if (!plan || plan.count === 0) return;

        const max = this.historyMaxValues;
        const release = await this.semaphore.acquire();
        try {
            if (opts.signal?.aborted) return;
            if (plan.series.length <= 1) {
                const query = this.buildFluxQuery(elementId, startTime, endTime);
                if (query === null) return;
                yield* this.streamRows(query, opts.signal, max);
                return;
            }

            let merged: I3xVqt[] = [];
            for (const series of plan.series) {
                const query = this.buildFluxQuery(elementId, startTime, endTime, series);
                if (query === null) return;
                const values: I3xVqt[] = [];
                for await (const batch of this.streamRows(query, opts.signal, max)) {
                    for (const v of batch) values.push(v);
                }
                merged = mergeEarliest(merged, values, max);
            }
            for (let i = 0; i < merged.length; i += MERGE_BATCH) {
                yield merged.slice(i, i + MERGE_BATCH);
            }
        } finally {
            release();
        }
    }

    /**
     * Query InfluxDB for historical data and return I3xVqt results.
     * Holds every value in memory: the routes use streamHistory.
     */
    async queryHistory(
        elementId: string,
        startTime: string,
        endTime: string,
    ): Promise<I3xVqt[]> {
        const out: I3xVqt[] = [];
        for await (const batch of this.streamHistory(elementId, startTime, endTime)) {
            for (const v of batch) out.push(v);
        }
        return out;
    }

    /**
     * Run a history query and yield its rows as VQTs, a batch per
     * chunk read from InfluxDB, stopping after `max` rows. Only the
     * waits for InfluxDB are timed, each against the query timeout, not
     * the time the consumer takes. Ending early, by `signal`, return()
     * or reaching `max`, closes the request, so InfluxDB stops reading.
     */
    private async *streamRows(query: string, signal: AbortSignal | undefined, max: number): AsyncGenerator<I3xVqt[]> {
        let sent = 0;
        const abort = new AbortController();
        const onAbort = () => abort.abort();
        signal?.addEventListener("abort", onAbort);
        let timedOut = false;

        let batch: I3xVqt[] = [];
        let failed: Error | undefined;
        let meta: FluxTableMetaData | undefined;
        const parser = chunksToLines(linesToTables({
            next (values, tableMeta) {
                if (tableMeta !== meta) {
                    meta = tableMeta;
                    /* InfluxDB reports an error after the response has
                     * started as a table with an error column. */
                    if (!meta.columns.some(c => c.label === "_value")
                            && meta.columns.some(c => c.label === "error")) {
                        failed ??= new Error(`InfluxDB: ${meta.get(values, "error")}`);
                    }
                }
                if (failed) return;
                batch.push({
                    value: tableMeta.get(values, "_value"),
                    quality: "Good",
                    timestamp: tableMeta.get(values, "_time"),
                });
            },
            error (err) { failed ??= err; },
            complete () {},
        }));

        const chunks = this.streamTransport.iterate(
            `/api/v2/query?org=${encodeURIComponent(this.org)}`,
            JSON.stringify({ query, dialect: CSV_DIALECT, type: "flux" }),
            {
                method: "POST",
                headers: {
                    "accept": "text/csv",
                    "accept-encoding": "identity",
                    "content-type": "application/json; encoding=utf-8",
                },
                signal: abort.signal,
            },
        );
        try {
            for (;;) {
                const timer = setTimeout(() => {
                    timedOut = true;
                    abort.abort();
                }, this.queryTimeout);
                let step: IteratorResult<Uint8Array>;
                try {
                    step = await chunks.next();
                } catch (err) {
                    if (timedOut) throw new RequestTimedOutError();
                    throw err;
                } finally {
                    clearTimeout(timer);
                }
                if (step.done) break;
                parser.next(step.value);
                if (failed) throw failed;
                if (batch.length) {
                    const out = batch.length > max - sent ? batch.slice(0, max - sent) : batch;
                    batch = [];
                    sent += out.length;
                    yield out;
                    /* limit() stops InfluxDB sending, not reading: it
                     * reads the rest of the range unless we close. */
                    if (sent >= max) return;
                }
            }
            parser.complete();
            if (failed) throw failed;
            if (batch.length) yield batch.slice(0, max - sent);
        } finally {
            signal?.removeEventListener("abort", onAbort);
            /* Closes the request if we stop before the end. Close the
             * response before aborting: aborting a request whose
             * response has all arrived, but has not been read to its
             * end, makes its socket emit an error that nothing
             * handles, which stops the process. A read cut at the limit
             * stops there, as limit() ends the response at the limit. */
            await chunks.return?.(undefined).catch(() => {});
            abort.abort();
        }
    }
}

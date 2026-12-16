import { PassThrough } from "stream";
import { once } from "events";
import pLimit from "p-limit";

import {
    csv_escape, csv_device_path, metric_type, nearest_uuid,
    strip_metric_suffix,
} from "./utils.js";
import { build_flux_queries } from "./flux.js";
import { DataAccess as Constants } from "./constants.js";
import { ParquetRows } from "./parquet.js";

/** The formats a download can be in, by media type. */
export const Format = {
    CSV:        "text/csv",
    Parquet:    "application/vnd.apache.parquet",
};

/* The UUID columns come from tags both historians write on every
 * point: the device, the instance nearest the metric, and that
 * instance's schema. A metric directly on the device has no instance
 * of its own, so its instance and schema are the device's. The
 * historians leave the bottom-level tags off some metrics that do have
 * one: see nearest_uuid. New columns go at the end. */
const CSV_COLUMNS = [
    "device", "metric", "timestamp", "value", "unit", "path",
    "device_uuid", "instance_uuid", "schema_uuid", "type",
];
const CSV_HEADER = CSV_COLUMNS.join(",");

/* The value as Influx wrote it. The client parses long and unsignedLong
 * into JS numbers, which lose precision above 2^53. */
function raw_value(row) {
    return row.values[row.tableMeta.column("_value").index];
}

/** Whether an error is InfluxDB saying a bucket does not exist. */
export function is_missing_bucket(err) {
    return err?.statusCode == 404;
}

async function write(writable, chunk) {
    if (!writable.write(chunk)) {
        await once(writable, "drain");
    }
}

/** Writes download rows to a stream as CSV, one line per row. */
class CSVRows {
    constructor(out) {
        this.out = out;
    }

    start() {
        return write(this.out, CSV_HEADER + "\n");
    }

    row(r) {
        const line = CSV_COLUMNS.map(c => csv_escape(r[c])).join(",");
        return write(this.out, line + "\n");
    }

    finish() {}
}

export class InfluxReader {
    /**
     * @param opts.buckets The bucket for each store, `{ sparkplug, uns }`.
     *   A store with no bucket cannot be read.
     * @param opts.influx_bucket The `sparkplug` bucket, when `buckets`
     *   is not given.
     */
    constructor(opts) {
        this.log = opts.debug.bound("influxReader");

        this.buckets = opts.buckets
            ?? { [Constants.Store.Sparkplug]: opts.influx_bucket };
        this.influx_org = opts.influx_org;
        /* The UNS bucket may not exist yet when Data Access starts. */
        this.warned_missing = false;

        this.influx_query_api =
            opts.influx_client.getQueryApi(
                this.influx_org
            );

        this.limit = pLimit(4);
    }

    /** The bucket a source reads. Sources resolved before stores
     * existed read the `sparkplug` store. */
    bucket_for(source) {
        return this.buckets[source.store ?? Constants.Store.Sparkplug];
    }

    /** Combines the resolved device sources of a dataset into a single
     * stream with columns device, metric, timestamp, value, unit, path,
     * device_uuid, instance_uuid, schema_uuid, type - see the @returns
     * doc on APIv1#dataset_data.
     *
     * @param format A `Format`: CSV, or one Parquet file with the value
     *   split by type (see ParquetRows).
     */
    exportDevices(deviceSources, meta = {}, format = Format.CSV) {
        const stream = new PassThrough({
            highWaterMark: 1024 * 1024,
        });

        stream.on("error", err => {
            this.log("export error", err);
        });

        const rows = format == Format.Parquet
            ? new ParquetRows(stream)
            : new CSVRows(stream);

        this.#writeDevices(
            stream,
            rows,
            deviceSources,
            meta
        ).catch(err => {
            stream.destroy(err);
        });

        return stream;
    }

    async #writeDevices(writable, rows, deviceSources, meta) {
        await rows.start?.();

        await Promise.all(
            deviceSources.map(source =>
                this.limit(() =>
                    this.#streamDevice(source, rows, meta)
                )
            )
        );

        await rows.finish();
        writable.end();

        await once(writable, "finish");
    }

    async #streamDevice(
        source,
        rows,
        meta
    ) {
        const queries = build_flux_queries({
            bucket: this.bucket_for(source),
            source,
            filter: meta,
        });

        this.log(
            "streaming %s from %s (%d queries)",
            source.device_uuid,
            source.store ?? Constants.Store.Sparkplug,
            queries.length
        );

        for (const query of queries) {
            try {
                await this.#streamQuery(query, source.store, rows);
            }
            catch (err) {
                /* historian-uns creates its bucket when it starts, which
                 * may be after Data Access. Until then the UNS has no
                 * data to give. */
                if (source.store != Constants.Store.UNS || !is_missing_bucket(err))
                    throw err;
                if (!this.warned_missing)
                    this.log("The UNS bucket does not exist yet; reading it as empty");
                this.warned_missing = true;
                return;
            }
        }
    }

    async #streamQuery(query, store, rows) {
        const response =
            this.influx_query_api.response(query);

        for await (
            const row of response.iterateRows()
        ) {
            const o = row.tableMeta.toObject(row.values);
            const { device, path } = csv_device_path(o, store);

            await rows.row({
                device,
                metric:         strip_metric_suffix(o._measurement),
                timestamp:      o._time,
                value:          raw_value(row),
                unit:           o.unit,
                path,
                device_uuid:    o.topLevelInstance,
                instance_uuid:  nearest_uuid(
                    o.bottomLevelInstance, o.usesInstances, o.topLevelInstance),
                schema_uuid:    nearest_uuid(
                    o.bottomLevelSchema, o.usesSchemas, o.topLevelSchema),
                type:           metric_type(o._measurement),
            });
        }
    }
}

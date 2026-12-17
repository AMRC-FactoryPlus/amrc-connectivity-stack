#!/usr/bin/env node

/*
* ACS Data Access Service
* Entry point: api.js
*/

import {InfluxDB, flux} from '@influxdata/influxdb-client';

import { RxClient, UUIDs } from '@amrc-factoryplus/rx-client';
import { WebAPI } from '@amrc-factoryplus/service-api';
import {DataFlow} from '../lib/dataflow.js';
import { APIv1 } from '../lib/api-v1.js';
import {DataAccessNotify} from '../lib/notify.js';
import { InfluxReader } from '../lib/influx-reader.js';
import { SERIES_DEFAULTS } from '../lib/series-reader.js';
import { ObservedSeriesReader, request_log } from '../lib/request-log.js';
import { json_compression, env_flag } from '../lib/compress.js';
import { series_influx } from '../lib/series-query.js';
import { SharedAnswers } from '../lib/shared-answers.js';
import { WorkerPool } from '../lib/worker-pool.js';
import { Coverage, InfluxAdmin } from '../lib/coverage-service.js';
import { COVERAGE_DEFAULTS } from '../lib/coverage.js';
import { Rollup, Lane } from '../lib/rollup-service.js';
import { ROLLUP_DEFAULTS } from '../lib/rollup.js';
import { body_errors } from '../lib/utils.js';
import { DefaultDatasets } from '../lib/default-datasets.js';
import { DeviceAuth } from '../lib/device-auth.js';
import { Isa95Hierarchy } from '../lib/isa95-hierarchy.js';

const { env } = process;

const fplus = await new RxClient({
  env,
}).init();

const Version = "2.0.0";

const debug = fplus.debug;
debug.log("app", "Starting acs-data-service revision %s");

const influxClient = new InfluxDB({
  url: env.INFLUXDB_URL,
  token: env.INFLUXDB_TOKEN
});

// The bucket each store reads. `sparkplug` is historian-sparkplug's
// bucket, which existing datasets read. `uns` is historian-uns's
// bucket, which the UNS device kinds read; without it they answer 503.
const buckets = {
  sparkplug: env.INFLUXDB_BUCKET,
  ...(env.INFLUXDB_UNS_BUCKET ? { uns: env.INFLUXDB_UNS_BUCKET } : {}),
};


// Build datasets from device, granted on an ISA-95 node, covers the
// devices under it. Every permission check goes through this.
const isa95 = new Isa95Hierarchy({ debug, cdb: fplus.ConfigDB });
const auth = new DeviceAuth({ auth: fplus.Auth, isa95 });

// the dataflow object is full of sequences that does most of the work of this service. Sequence means an RX observable.
const data = new DataFlow({
  debug,
  cdb: fplus.ConfigDB,
  auth,
  // How long a write waits for the index to show it before it answers.
  write_wait_ms: env.WRITE_WAIT_MS,
});

const influxReader = new InfluxReader({
  debug,
  influx_client: influxClient,
  influx_org: env.INFLUXDB_ORG,
  buckets,
})

// The coverage summary: Data Access creates its bucket and InfluxDB
// task on every start, then backfills and repairs it in the background.
// Its queries go through InfluxAdmin, which can abort them: a backfill
// day returns nothing until InfluxDB has written it, so they get a long
// timeout (COVERAGE_TIMEOUT_MS). A query that hits it is aborted, which
// closes the connection so InfluxDB can cancel it.
const influxAdmin = new InfluxAdmin({
  url: env.INFLUXDB_URL,
  token: env.INFLUXDB_TOKEN,
  timeout_ms: Number(env.COVERAGE_TIMEOUT_MS) || COVERAGE_DEFAULTS.timeout_ms,
});
const coverage = new Coverage({
  debug,
  admin: influxAdmin,
  org: env.INFLUXDB_ORG,
  raw_bucket: buckets.sparkplug,
  env,
});

// The UNS bucket gets a summary of its own: both buckets key on the
// device, so one summary of both would count every device twice.
// historian-uns creates the bucket when it starts, which may be after
// Data Access; until then this one keeps retrying.
const uns_coverage = buckets.uns
  ? new Coverage({
      debug,
      admin: influxAdmin,
      org: env.INFLUXDB_ORG,
      raw_bucket: buckets.uns,
      suffix: "uns",
      wait_for_raw: true,
      env,
    })
  : null;
const coverages = [coverage, uns_coverage].filter(c => c);

// The minute rollups: per raw series, the sum and count of each minute,
// in a bucket of their own per raw bucket. Data Access creates the
// buckets and InfluxDB tasks on every start, then backfills and repairs
// them like the coverage summary. Means and counts at 1m or coarser
// read them where they are complete. One lane paces the backfills of
// both buckets together.
const rollupAdmin = new InfluxAdmin({
  url: env.INFLUXDB_URL,
  token: env.INFLUXDB_TOKEN,
  timeout_ms: Number(env.ROLLUP_TIMEOUT_MS) || ROLLUP_DEFAULTS.timeout_ms,
});
const rollupLane = new Lane();
const rollup = new Rollup({
  debug,
  admin: rollupAdmin,
  org: env.INFLUXDB_ORG,
  raw_bucket: buckets.sparkplug,
  lane: rollupLane,
  env,
});
const uns_rollup = buckets.uns
  ? new Rollup({
      debug,
      admin: rollupAdmin,
      org: env.INFLUXDB_ORG,
      raw_bucket: buckets.uns,
      suffix: "uns",
      wait_for_raw: true,
      lane: rollupLane,
      env,
    })
  : null;
const rollups = [rollup, uns_rollup].filter(r => r);

// The series route has its own limiter and timeout, separate from the
// CSV export, so a long download does not stall the timeline. Its
// InfluxDB client waits a little longer than the query timeout:
// InfluxDB sends an aggregate's rows only when it has them all, and
// the client's default 10 s timeout ended slow queries first.
const series_query_ms = Number(env.SERIES_QUERY_TIMEOUT_MS)
  || SERIES_DEFAULTS.query_timeout_ms;
const seriesInflux = series_influx({
  url: env.INFLUXDB_URL,
  token: env.INFLUXDB_TOKEN,
  timeout: series_query_ms + 5000,
});
// Identical series queries running at the same time run once, and
// answers for closed time ranges are kept for a few minutes, so users
// loading the same chart share the work. Keys are the Flux text built
// after each request's permission check. See lib/shared-answers.js.
const MB = 1024 * 1024;
const shared = new SharedAnswers({
  debug,
  coalesce: env_flag(env.SERIES_SHARE_QUERIES, true),
  cache: env_flag(env.SERIES_CACHE, true),
  ttl_ms: env.SERIES_CACHE_TTL_MS,
  max_bytes: env.SERIES_CACHE_MAX_MB ? Number(env.SERIES_CACHE_MAX_MB) * MB : undefined,
  settle_ms: env.SERIES_CACHE_SETTLE_MS,
  // A chart that reaches now reads its closed hours from here and only
  // the open tail from InfluxDB. See lib/chunks.js.
  chunks: env_flag(env.SERIES_CHUNK_CACHE, true),
  chunk_ttl_ms: env.SERIES_CHUNK_CACHE_TTL_MS,
  chunk_max_bytes: env.SERIES_CHUNK_CACHE_MAX_MB
    ? Number(env.SERIES_CHUNK_CACHE_MAX_MB) * MB : undefined,
});

// Large series answers are decoded and shaped on worker threads, so
// the main thread stays free for other requests. See
// lib/worker-pool.js.
const pool = new WorkerPool({
  debug,
  size: env.SERIES_WORKERS,
  min_bytes: env.SERIES_WORKER_MIN_KB
    ? Number(env.SERIES_WORKER_MIN_KB) * 1024 : undefined,
});
debug.log("series", "Series workers: %d, inline below %d bytes",
  pool.size, pool.min_bytes);

// Its queries report to the request that made them, for the request
// log line and the Server-Timing header.
const seriesReader = new ObservedSeriesReader({
  debug,
  influx_client: seriesInflux,
  influx_org: env.INFLUXDB_ORG,
  buckets,
  concurrency: env.SERIES_CONCURRENCY,
  timeout_ms: env.SERIES_TIMEOUT_MS,
  query_timeout_ms: series_query_ms,
  max_queue: env.SERIES_MAX_QUEUE,
  // Queries that could not finish in time are refused at once with
  // 503 and Retry-After. See lib/fair-queue.js.
  refuse_early: env_flag(env.SERIES_REFUSE_EARLY, true),
  shared,
  pool,
  coverages: {
    sparkplug: coverage.enabled ? coverage : null,
    uns: uns_coverage?.enabled ? uns_coverage : null,
  },
  rollups: {
    sparkplug: rollup.enabled ? rollup : null,
    uns: uns_rollup?.enabled ? uns_rollup : null,
  },
});

// Every placed device gets a default UNS device dataset. A site with
// no UNS bucket cannot read one, so it makes none.
const defaults = new DefaultDatasets({
  data,
  debug,
  cdb: fplus.ConfigDB,
  enabled: !!buckets.uns,
});

const apiv1 = new APIv1({ 
  defaults,
  data,
  debug,
  auth,
  cdb: fplus.ConfigDB,
  influxReader,
  seriesReader,
  buckets,
});

const api = await new WebAPI({
  debug: fplus.debug,
  ping: {
    version: Version,
    service: UUIDs.Service.DataAccess,
    software: {
      vendor: 'AMRC',
      application: 'acs-data-access',
    },
  },
  realm: env.REALM,
  hostname: env.HOSTNAME,
  keytab: env.SERVER_KEYTAB,
  http_port: env.PORT,
  max_age: env.CACHE_MAX_AGE,
  // Data Access checks dataset permissions itself and writes to the
  // ConfigDB with its own rights, so it never forwards a caller's JWT.
  forward_jwt: false,
  routes: app => {
    // One log line per request. It comes before compression, so it
    // counts the bytes that go on the wire.
    app.use(request_log({ debug }));
    // JSON answers go out compressed when the client accepts it.
    // HTTP_COMPRESSION=false turns this off, for a site whose proxy
    // compresses already.
    app.use(json_compression({
      enabled: env_flag(env.HTTP_COMPRESSION, true),
    }));
    app.use("/v1", apiv1.routes);
    // Malformed or oversized bodies get a JSON 400 or 413, not a 500.
    app.use(body_errors);
  }

}).init();


const notify = new DataAccessNotify({
  api, data, debug,
  auth
});

isa95.run();
debug.log("app", "Running Data Access DataFlow");
data.run();
// A changed dataset drops its cached answers.
shared.follow(data.changes);

debug.log("app", "Running Data Access Notify");
notify.run();

debug.log("app", "Running Data Access WebAPI")
api.run();

/* In the background: the series route counts raw data until the
 * summary is ready. */
for (const c of coverages) c.run();
for (const r of rollups) r.run();

debug.log("app", "Running Data Access default datasets");
defaults.run();

/* Stop the background coverage work, then exit as the signal would. */
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    for (const c of coverages) c.stop();
    for (const r of rollups) r.stop();
    shared.stop();
    pool.stop();
    defaults.stop();
    data.stop();
    process.kill(process.pid, signal);
  });
}






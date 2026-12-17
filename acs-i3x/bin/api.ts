#!/usr/bin/env node
/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { UUIDs } from "@amrc-factoryplus/service-client";
import { RxClient } from "@amrc-factoryplus/rx-client";
import { WebAPI } from "@amrc-factoryplus/service-api";
import { routes } from "../lib/routes.js";
import { ObjectTree } from "../lib/object-tree.js";
import { ValueCache } from "../lib/value-cache.js";
import { parseConnectTimeout, parseStallTimeout } from "../lib/watchdog.js";
import { History } from "../lib/history.js";
import { SubscriptionManager } from "../lib/subscriptions.js";
import { Access } from "../lib/access.js";
import { Isa95Vocabulary } from "../lib/isa95.js";
import { Isa95Placements } from "../lib/placements.js";
import { EngUnits } from "../lib/eng-units.js";
import { Version } from "../lib/constants.js";
import { GIT_VERSION } from "../lib/git-version.js";

import { I3xStore } from "../lib/store.js";
import { ConfigSync, configSyncFeeds } from "../lib/sync.js";

const { env } = process;

/** A positive integer setting, or `dflt` if unset or not one. */
function positiveInt(name: string, dflt: number): number {
    const v = env[name];
    if (v === undefined || v === "") return dflt;
    const n = Number(v);
    if (Number.isInteger(n) && n > 0) return n;
    console.warn(`Ignoring ${name}=${v}: not a positive integer, using ${dflt}`);
    return dflt;
}

/** A non-negative integer setting, where 0 turns a limit off. */
function nonNegativeInt(name: string, dflt: number): number {
    const v = env[name];
    if (v === undefined || v === "") return dflt;
    const n = Number(v);
    if (Number.isInteger(n) && n >= 0) return n;
    console.warn(`Ignoring ${name}=${v}: not a non-negative integer, using ${dflt}`);
    return dflt;
}

// Init Factory+ service client (RxClient adds notify-v2 Observables on ConfigDB)
const fplus = await new RxClient({ env }).init();

const namespaceName = env.I3X_NAMESPACE_NAME || "Default";
const namespaceUri = env.I3X_NAMESPACE_URI || "https://example.com";

// The namespace and last values live in SQLite, not on the heap. The
// database is a cache of ConfigDB: a new namespace starts it afresh.
const store = new I3xStore({
    path: env.I3X_DB_PATH || "/data/i3x.db",
    cacheMb: positiveInt("I3X_DB_CACHE_MB", 64),
    fingerprint: JSON.stringify([namespaceName, namespaceUri]),
    log: fplus.debug.bound("store"),
});

// The engineering unit vocabulary, to give each metric's metadata the
// UNECE code of its Eng_Unit.
const units = new EngUnits({ log: fplus.debug.bound("units") }).run(fplus);

// The object tree. ConfigSync (below) fills it from ConfigDB.
const objectTree = await new ObjectTree({
    fplus,
    namespaceName,
    namespaceUri,
    store,
    units,
}).init();

// The value cache. Last values go to the same database, in batches.
const valueCache = new ValueCache({
    objectTree,
    store,
    staleThreshold: parseInt(env.I3X_STALE_THRESHOLD || "300000"),
    // After a restart or MQTT reconnect, stored values are caught up
    // from InfluxDB rather than cleared, unless the gap is too long.
    catchUpMargin: positiveInt("I3X_CATCHUP_MARGIN_MS", 60_000),
    catchUpMaxGap: positiveInt("I3X_CATCHUP_MAX_GAP_MS", 24 * 3600_000),
    // Values kept from InfluxDB are refreshed the same way while
    // connected: their devices may not publish to the UNS.
    refreshInterval: positiveInt("I3X_INFLUX_REFRESH_MS", 300_000),
    // Exit, so Kubernetes restarts the pod, if UNS messages stop once
    // they have started (STALL_TIMEOUT), or if MQTT is not connected
    // with a granted subscription (CONNECT_TIMEOUT). In seconds; 0
    // disables. See lib/watchdog.ts.
    stallTimeout: parseStallTimeout(env.STALL_TIMEOUT),
    connectTimeout: parseConnectTimeout(env.CONNECT_TIMEOUT),
});

// History module (InfluxDB)
const history = new History({
    influxUrl: env.INFLUX_URL || "http://localhost:8086",
    influxToken: env.INFLUX_TOKEN || "",
    influxOrg: env.INFLUX_ORG || "default",
    // The UNS historian's bucket: i3X serves the UNS.
    influxBucket: env.INFLUX_BUCKET || "uns",
    objectTree,
    // Flux queries in flight across the whole process.
    influxConcurrency: positiveInt("I3X_INFLUX_CONCURRENCY", 4),
    // Most values one history read returns per element.
    historyMaxValues: positiveInt("I3X_HISTORY_MAX_VALUES", 10_000),
    // History counts allowed to wait for a query slot; past this a
    // history request is refused with 503 and Retry-After.
    historyQueueMax: positiveInt("I3X_HISTORY_QUEUE_MAX", 256),
    // Elements one history count query plans together.
    historyPlanChunk: positiveInt("I3X_HISTORY_PLAN_CHUNK", 20),
    // Current values read from InfluxDB are kept for the next read.
    valueCache,
});

// Subscribe to UNS/v1/#, catching up stored values from InfluxDB.
await valueCache.init(fplus, history);

// The ISA-95 vocabulary, for grants on vocabulary nodes and to place
// devices.
const vocabulary = new Isa95Vocabulary({ log: fplus.debug.bound("isa95") });
vocabulary.run(fplus);

// Each device's ISA-95 position, from its placement.
const placements = new Isa95Placements({ vocabulary, log: fplus.debug.bound("isa95") })
    .run(fplus);

// What each caller may see: their ReadObject grants against the tree.
const access = new Access({
    auth: fplus.Auth,
    objectTree,
    vocabulary,
    aclTimeoutMs: positiveInt("I3X_ACL_TIMEOUT_MS", 10_000),
    log: fplus.debug.bound("access"),
});

// Subscription manager
const subscriptions = new SubscriptionManager({
    valueCache,
    objectTree,
    viewers: access,
    ttl: parseInt(env.I3X_SUBSCRIPTION_TTL || "300000"),
    maxQueue: positiveInt("I3X_SUBSCRIPTION_QUEUE_MAX", 10_000),
    log: fplus.debug.bound("subscriptions"),
});

const api = await new WebAPI({
    ping: {
        version: Version,
        service: UUIDs.Service.i3x,
        software: {
            vendor: "AMRC",
            application: "acs-i3x",
            revision: GIT_VERSION,
        },
    },
    debug: fplus.debug,
    realm: env.REALM,
    hostname: env.HOSTNAME,
    keytab: env.SERVER_KEYTAB,
    http_port: env.PORT,
    public: "/v1/info",
    routes: routes({
        objectTree,
        access,
        valueCache,
        history,
        subscriptions,
        maxDepthCap: parseInt(env.I3X_MAX_DEPTH_CAP || "0"),
        // Longest range one history read covers, in ms; 0 for no cap.
        // Seven days by default: the read stops at its value limit,
        // but the count before it scans the whole range.
        historyMaxRangeMs: nonNegativeInt("I3X_HISTORY_MAX_RANGE_MS", 7 * 86_400_000),
        debug: fplus.debug,
    }),
}).init();

api.run();

// Keep the tree in step with ConfigDB. The API answers 503 until the
// first sync completes, or at once with a database from an earlier run.
new ConfigSync({
    objectTree,
    store,
    ...configSyncFeeds(fplus),
    placements,
    valueCache,
    concurrency: positiveInt("I3X_SYNC_CONCURRENCY", 16),
    readyGrace: positiveInt("I3X_READY_GRACE_MS", 120_000),
    log: fplus.debug.bound("sync"),
}).run();
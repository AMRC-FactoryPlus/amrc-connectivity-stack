# acs-i3x technical design

`acs-i3x` is a read-only TypeScript ACS service that implements the [i3X](https://www.i3x.dev/) 1.0 REST and server-sent events (SSE) API on top of the Factory+ services. The service serves every endpoint i3X 1.0 requires, plus history and SSE streaming. To run or use i3X, follow the [i3X service guide](../../docs/services/i3x.md).

The [pitch](../../docs/design/2026-04-01-acs-i3x-pitch.md) explains why ACS offers i3X and how the Factory+ data model maps to it. [Known deviations and limits](to-improve.md) lists where the service differs from the specification.

## Components and data sources

```mermaid
graph TB
    Client["i3X client<br/>(i3X Explorer, aggregators)"]

    subgraph acs-i3x["acs-i3x service"]
        OT["ObjectTree + ConfigSync<br/>objects, types,<br/>ISA-95 levels, MetricMeta<br/>(SQLite)"]
        VC["ValueCache<br/>last values (SQLite)"]
        HI["History<br/>Flux queries"]
        SM["SubscriptionManager<br/>SSE and sync queues"]
    end

    ConfigDB["ConfigDB<br/>Device class members<br/>DeviceInformation, Info,<br/>Schema, ISA-95 Placement apps"]
    MQTT["MQTT broker<br/>UNS/v1/#"]
    InfluxDB["InfluxDB<br/>uns bucket"]

    Client -->|"REST / SSE"| acs-i3x
    OT -->|"ETag SEARCH, then GET on change"| ConfigDB
    VC -->|"continuous"| MQTT
    HI -->|"on request"| InfluxDB
    SM -->|"fed by ValueCache"| VC
```

| Data | Source | When |
|---|---|---|
| Object tree, types and ISA-95 levels | ConfigDB: DeviceInformation, Schema and ISA-95 Placement apps, and the ISA-95 vocabulary | At start, then on each change |
| Object names | ConfigDB Info app | At start, then on each change |
| Current values | MQTT `UNS/v1/#`, stored in the SQLite `last_value` table | Continuous |
| Current values not seen on the UNS | InfluxDB `uns` bucket, `last()`, kept in `last_value` for devices on the UNS | First read of a leaf |
| Catching up after a gap | InfluxDB `uns` bucket, `last()` since the values were last current | After a restart or an MQTT reconnect, and every refresh interval for values kept from InfluxDB |
| History | InfluxDB `uns` bucket, range query | On request |
| SSE updates | MQTT `UNS/v1/#`, through the value cache | Continuous |

The service does not use the Directory to build the tree, and it does not report whether a device is online.

## Project structure

```text
acs-i3x/
├── bin/
│   └── api.ts                 Entry point: builds and wires everything below
├── lib/
│   ├── constants.ts           UUIDs, relationship types, version
│   ├── git-version.ts         Generated at build
│   ├── routes.ts              Route factory for the Express app
│   ├── api-v1.ts              The i3X v1 routes
│   ├── store.ts               SQLite database (node:sqlite)
│   ├── object-tree.ts         The object graph, kept in the database
│   ├── sync.ts                ConfigSync: keeps the tree in step with ConfigDB
│   ├── placements.ts          Each device's ISA-95 position, from its placement
│   ├── isa95.ts               The ISA-95 vocabulary, for placements and grants
│   ├── access.ts              What each caller may see
│   ├── eng-units.ts           The engineering unit vocabulary, for metadata
│   ├── value-cache.ts         UNS messages into last values in the database
│   ├── history.ts             i3X value and history reads as Flux queries
│   ├── semaphore.ts           Process-wide limit on Flux queries
│   ├── slicer.ts              Splits long loops so the event loop keeps turning
│   ├── subscriptions.ts       Subscriptions, SSE and sync delivery
│   ├── sse-stream.ts          Writes an SSE stream with back-pressure
│   ├── watchdog.ts            Exits when UNS messages or MQTT stop
│   ├── mapping.ts             Factory+ to i3X translation helpers
│   ├── quality.ts             Quality codes
│   ├── middleware/envelope.ts The i3X response envelope
│   └── types/i3x.ts           i3X request and response types
├── docs/                      This page and the deviations list
├── test/                      Jest suites (see Test)
└── bench/                     Benchmarks against InfluxDB (see bench/README.md)
```

## Entry point (`bin/api.ts`)

`bin/api.ts` builds the components in this order:

1. `RxClient`, the Factory+ client with notify streams for ConfigDB.
2. `I3xStore`, which opens the database at `I3X_DB_PATH`.
3. `EngUnits`, which follows the engineering unit vocabulary.
4. `ObjectTree`, over the store.
5. `ValueCache` and `History`, then `valueCache.init`, which subscribes to `UNS/v1/#` and starts catching up stored values from InfluxDB.
6. `Isa95Vocabulary` and `Isa95Placements`, which follow the vocabulary and the ISA-95 Placement app.
7. `Access`, which checks each caller's grants, with a timeout of `I3X_ACL_TIMEOUT_MS` (10 seconds) on reading an ACL.
8. `SubscriptionManager`.
9. `WebAPI` from `@amrc-factoryplus/service-api`, which runs the HTTP server, sign-in and CORS, with `/v1/info` public.
10. `ConfigSync`, which fills the tree from ConfigDB, with up to `I3X_SYNC_CONCURRENCY` (16) fetches at once.

Every route except `/v1/info` answers 503 until the tree is ready. The tree is ready after the first sync, or at once when the database already holds a tree from an earlier run. If some fetches keep failing, the service serves the tree without them after `I3X_READY_GRACE_MS` (2 minutes) and logs a message. The sync keeps retrying the failed fetches.

## Storage (`store.ts`)

The object tree and the last values live in an embedded SQLite database, opened with Node's built-in `node:sqlite` module, not on the JavaScript heap. Measured on a heap-based tree, each device cost about 116 KB of heap, which would need about 8.6 GB for 74,000 devices.

- The path is `I3X_DB_PATH` (default `/data/i3x.db`), on a volume in the chart. `:memory:` also works.
- The journal is WAL with `synchronous=NORMAL`, and the page cache is limited to `I3X_DB_CACHE_MB` MiB (default 64).
- The database is a cache of ConfigDB and the UNS. Its schema version (currently 8) is in `PRAGMA user_version`, with a fingerprint of the namespace name and URI. On any mismatch the tables are dropped and rebuilt, and the next sync fills them again. A file that cannot be opened, or is shorter than its header says, is deleted with its WAL and created again, with a log message.
- Writes join one open transaction, which commits 250 ms after the first write, or as soon as it holds 2,000 changed rows. A commit costs more than one device's or one UNS message's writes, so grouping writes keeps the commit rate low. The size limit keeps each commit short. Nested `transaction()` calls are savepoints. The process sees its own writes at once, and a crash loses at most the open batch.
- WAL checkpoints run in a worker thread on its own connection (passive, every 100 ms), not inside a commit on the main thread. SQLite only goes back to the start of the WAL once a checkpoint has caught up with every frame. Once the WAL passes 64 MiB, the writers that can wait (the sync engine and background value writes) hold back until a checkpoint catches up. Writers that cannot wait (UNS messages that add objects) can still grow the WAL during a burst. At 16 times the limit (1 GiB) the main thread runs a checkpoint itself, which pauses the service but keeps the WAL bounded.
- Queued UNS values are written 1,000 at a time per turn of the event loop, and a read of a leaf answers from the queue.

| Table | Holds |
|---|---|
| `object` | Every i3X object: elementId, parent, type, display name, composition flag, its device, and its source (`config` or `uns`). `seq` keeps the order objects were added |
| `metric_meta` | What a leaf metric needs for InfluxDB queries, and its `Eng_Unit` |
| `object_type` | Object types: display name and JSON schema |
| `device_schema` | The `Schema_UUID`s each device in the tree uses |
| `sync_device`, `sync_schema` | The ConfigDB ETags each device and schema was last built from |
| `last_value` | The last value of each leaf metric, the object it is filed under (`anchor`), its device and its source (`uns`, `influx`, or `empty` for an InfluxDB "no data" marker) |
| `uns_device` | The device segment of each device's UNS topics, for the InfluxDB `path` tag. Its source is `uns` once a UNS message has been seen, or `config` when it comes from DeviceInformation's `sparkplugName` |
| `meta` | The fingerprint, whether a sync has finished, and when the stored values were last current (`values_current_until`) |

## The event loop

`node:sqlite` is synchronous, so any long loop over the tree holds the event loop, and with it every other request, MQTT and the UNS. Work that grows with the fleet runs in small steps, and pauses with `setImmediate` once 20 ms have passed (`lib/slicer.ts`):

- `GET /objects`, the related-object routes and composition values stream with pauses even when the client keeps up. These routes read their rows a page at a time from a snapshot.
- A composition's components are read by a depth-first walk over indexed pages of children, not by one sorted query.
- History expands compositions to leaves, matches series and writes values back in slices.
- ConfigSync reads the stored devices a page at a time when it compares them with ConfigDB, and removes orphaned UNS nodes a page of parents at a time.

## Measured scale

These figures come from a scale harness, kept outside this repository, run on 5 October 2026. The harness drives the compiled classes: the real `ObjectTree`, `I3xStore`, `ConfigSync`, `ValueCache`, `History` and routes, and the real rx-client NotifyV2 over a real WebSocket. ConfigDB is a fake in a separate process that answers the Device class WATCH, the ETag SEARCHes and the config GETs, which i3X makes through the service client's HTTP stack (`got-fetch`, `no-cache`). The devices are synthetic streetlights, each with 5.3 KB of DeviceInformation, 34 config objects and 35 UNS metrics. The harness ran on Node 22.23 in `node:22-alpine`, in Docker on an Apple silicon laptop, with a 64 MiB page cache and 16 fetches in flight.

With no heap limit:

| Devices | Cold sync | Peak RSS, cold sync | RSS / heap after sync | RSS / heap, steady (cold / warm start) | Warm restart | Database |
|---|---|---|---|---|---|---|
| 7,300 | 10 s | 270 MiB | 267 / 32 MiB | 267 / 32, 303 / 32 MiB | 0.2 s, 0 GETs | 233 MiB |
| 20,000 | 41 s | 268 MiB | 264 / 40 MiB | 264 / 40, 323 / 37 MiB | 0.3 s, 0 GETs | 599 MiB |
| 44,000 | 157 s | 435 MiB | 428 / 55 MiB | 385 / 55, 386 / 53 MiB | 0.8 s, 0 GETs | 1.2 GiB |
| 74,000 | 346 s | 551 MiB | 477 / 74 MiB | 478 / 74, 450 / 71 MiB | 1.4 s, 0 GETs | 2.0 GiB |

"Steady" is after every UNS metric of every device has arrived once. A warm restart serves the stored tree at once, and its time is the time to finish comparing the ETag snapshots. The database size includes the last values. At 74,000 devices `GET /objects` streams 586 MiB in about 4 seconds and raises RSS by about 14 MiB. A current-value read of 1,000 leaves that the value cache knows takes about 12 ms and no Flux query. UNS messages are taken in at 11,000 to 34,000 a second when they create nodes and 32,000 to 59,000 a second when they do not, slower as the database outgrows the page cache.

Most of the RSS above the heap is the SQLite page cache, and memory the allocator keeps after the churn of a cold sync. The live heap stays under 75 MiB. The cold-sync peak is V8 letting the heap grow between collections while 148,000 config bodies are parsed. Because of this peak, the chart limits the heap with `--max-old-space-size` from `i3x.maxHeapMB`. Memory limits for the pod are set separately. A smaller page cache (`I3X_DB_CACHE_MB=16`) made the sync slower and saved no memory.

At 74,000 devices with `--max-old-space-size=384`, the chart's default, a cold sync peaked at 306 MiB RSS, and the service settled at 277 MiB (331 MiB after a warm restart) with 74 MiB of heap. The WAL peaked at 1.5 GB during the cold burst and 77 MB on a warm start. The longest event-loop delays (from `monitorEventLoopDelay`) were:

| | Total time | Longest delay, cold start | Longest delay, warm start |
|---|---|---|---|
| `GET /objects` (586 MiB) | 4.4 s | 33 ms | 38 ms |
| Top ISA-95 level's cached value (300 MiB) | 30 s | 44 ms | 38 ms |
| `POST /objects/value`, 1,000 cached leaves | 15 to 17 ms | 0 | 0 |
| Initial sync (p99) | 366 s / 1.2 s | 276 ms (41 ms) | 287 ms (240 ms) |
| UNS burst, every metric of the fleet (p99) | 143 s / 89 s | 2.2 s (46 ms) | 560 ms (28 ms) |

The long delays that are left come from background work. One is the WAL hard limit's checkpoints on the main thread during a long burst of writes that cannot wait, such as a cold start that adds half a million UNS objects at full speed (the 2.2 seconds also includes the harness's own final write). The other is parsing the three ETag SEARCH snapshots, about 7 MB of JSON each, when the sync starts.

## Building the tree

### `ConfigSync` (`sync.ts`)

ConfigSync keeps the tree in step with ConfigDB with a fixed number of subscriptions, however many devices there are:

- one notify WATCH of the Device class members
- one notify SEARCH of `v2/app/:app/etag/` for each of the DeviceInformation, Info and Schema apps, whose children are each config entry's ETag rather than its body
- the ISA-95 Placement app and the ISA-95 vocabulary, through `Isa95Placements` and `Isa95Vocabulary`

```mermaid
sequenceDiagram
    participant CS as ConfigSync
    participant OT as ObjectTree (SQLite)
    participant CDB as ConfigDB

    CS->>CDB: WATCH v2/class/<Device>/member/
    CS->>CDB: SEARCH v2/app/<DeviceInformation>/etag/
    CS->>CDB: SEARCH v2/app/<Info>/etag/
    CS->>CDB: SEARCH v2/app/<Schema>/etag/
    CS->>CDB: ISA-95 Placement app and vocabulary (Isa95Placements)
    CDB-->>CS: members, and { uuid: etag } snapshots

    Note over CS: Compare with the stored ETags:<br/>remove devices no longer in the class,<br/>fetch only the configs that differ

    loop Each changed device (16 at a time)
        CS->>CDB: GET DeviceInformation and/or Info
        CDB-->>CS: config and ETag
        CS->>OT: replaceDeviceSubtree / updateDeviceName
        Note right of OT: From the originMap:<br/>Schema_UUID becomes the type,<br/>the metric tree is walked,<br/>the ISA-95 position comes from the placement
    end

    loop Each schema in use that changed
        CS->>CDB: GET Schema and/or Info
        CS->>OT: addObjectType
    end

    loop Afterwards, each SEARCH child update
        CDB-->>CS: { uuid: new etag }
        CS->>CDB: GET that one config
        CS->>OT: apply that one change
    end
```

The searches send a full snapshot at start and after every reconnect. ConfigSync compares the stored ETags with the snapshot and fetches only the configs that differ, so a warm restart with no changes fetches nothing. After the snapshot, each child update fetches the one config it names: a DeviceInformation change rebuilds the device, an Info change renames it (or renames an object type), and a Schema change updates an object type. A device that leaves the Device class is removed with its values, and an object type that no device uses any more is dropped.

Fetches use an uncached service client (`fplus.uncached()`), because the default HTTP cache keeps every response for ever. At most `I3X_SYNC_CONCURRENCY` (16) run at once, one for each device or schema. A config that changes again while its fetch is in flight is fetched again. Applying a result is synchronous, so writes never interleave. A failed fetch is retried after 10 seconds, and the sync is not recorded as complete while any fetch is failing or waiting to be retried. A group commit that fails, for example on a full disk, rolls back the applied changes, and the engine then compares everything with ConfigDB again after the retry delay. Errors while handling an update are logged and counted, and followed by a full comparison. A cold sync logs its progress every 1,000 devices.

### Which devices are in the tree

i3X serves the UNS, so the tree holds the devices that the UNS ingester publishes, the devices with an ISA-95 placement. `Isa95Placements` reads each device's entry in the ISA-95 Placement app. The entry names one node of the ISA-95 vocabulary, and `Isa95Placements` gives the device's position as the names from that node's Enterprise down to the node. The placement watcher renders the same placement into the device's Edge Agent configuration. The device's birth certificate then carries the placement, and the ingester publishes the device at that position. The tree never takes the position from the ISA-95 fields of the device's origin map.

A device with no placement, or one whose placement does not resolve, is left out of the tree, and ConfigSync drops it and its values when its placement is removed. A rename or a move in the vocabulary changes the position of every device placed at or under that node, and those devices are rebuilt.

### The DeviceInformation origin map

A device's DeviceInformation config holds the `originMap` that the Edge Agent also uses to build its Sparkplug birth certificate. For example:

```yaml
originMap:
  Schema_UUID: "481dbce2-..."         # the device schema, which becomes typeElementId
  Instance_UUID: "7192c247-..."       # the device identity, used in InfluxDB queries
  Device_Information:
    Schema_UUID: "2dd093e9-..."
    Manufacturer:
      Sparkplug_Type: "String"
  Phases:
    1:
      Schema_UUID: "d16b825d-..."
      Instance_UUID: "1231982e-..."
      True_RMS_Current:
        Sparkplug_Type: "FloatLE"     # a leaf metric
        Eng_Unit: "A"
```

The tree builder walks the map:

- A key that holds other keys becomes a composition object.
- A key with a `Sparkplug_Type` and no children becomes a leaf object.
- An object uses its `Instance_UUID` as its elementId where it has one, and a UUIDv5 made from its position otherwise.
- Each leaf gets a `MetricMeta` row for InfluxDB queries.

### `ObjectTree` (`object-tree.ts`)

`ObjectTree` holds the i3X object graph, read and written with synchronous SQL. Objects are listed in the order they were added.

- `addDevice`, `replaceDeviceSubtree`, `removeDevice`, `updateDeviceName`, `addObjectType`, `updateObjectType` and `removeObjectType` each make one change in one transaction.
- ISA-95 levels (Enterprise down to Work Unit) have fixed UUIDv5 ids, are shared by every device under them, and are removed with the last device under them.
- `addCompositionFromUns` adds the nodes a UNS message names but the config does not, with source `uns`. The method adds nothing for a device that is not in the tree. `replaceDeviceSubtree` keeps these nodes while their parent survives, and a node the new config defines becomes `config`.
- `refreshFromSnapshot` makes the tree hold exactly a given set of devices and schemas, through the same changes for each device.
- `iterateObjects` reads the tree a page at a time, and `GET /objects` streams from it rather than building one array. With a database file, the pages come from one read transaction on a separate read-only connection, so a stream sees one consistent view however long the client takes.
- `dropOrphans` removes UNS nodes whose parent has gone, and ISA-95 levels with nothing under them. ConfigSync runs it on every full comparison.
- `onChange` reports writes.

## Current values

### `ValueCache` (`value-cache.ts`)

The value cache subscribes to `UNS/v1/#`. For each message, the value cache:

1. Parses the UNS topic into the ISA-95 position and the metric path.
2. Reads the MQTT 5 user properties `InstanceUUIDPath` and `SchemaUUIDPath`. A trailing `:` (the UNS ingester sends `device:` for a metric directly under the device) does not add an empty segment.
3. Adds any new composition nodes to the tree. A message for a device that is not in the tree is dropped.
4. Tells the subscription manager.
5. Queues the value, quality and timestamp for the `last_value` table, filed under the leaf's parent in the tree. Queued values are written every 250 ms or every 1,000 values, and every read writes the queue first. A failed write keeps the values for the next one.

### Reading values

```mermaid
flowchart TD
    REQ["POST /objects/value"]
    CACHE{"ValueCache<br/>has a value?"}
    INFLUX["InfluxDB last()<br/>uns bucket, one query per 100 devices"]
    MQTT["MQTT UNS/v1/#<br/>(continuous)"]
    RESP_CACHE["Value from the cache"]
    RESP_INFLUX["Value from InfluxDB<br/>(kept for the next read)"]
    RESP_EMPTY["null, GoodNoData"]

    MQTT -->|"fills"| CACHE
    REQ --> CACHE
    CACHE -->|"yes"| RESP_CACHE
    CACHE -->|"no"| INFLUX
    INFLUX -->|"found"| RESP_INFLUX
    INFLUX -->|"nothing"| RESP_EMPTY
```

`POST /objects/value` looks up every id in the value cache first, then reads all the misses from InfluxDB in one batch (`History.getValues`). The batch reads every leaf it needs, including every leaf under a composition, with one Flux query for each 100 devices (by `topLevelInstance`), and runs at most `I3X_INFLUX_CONCURRENCY` (4) queries at once:

```text
from(bucket: "uns")
  |> range(start: -30d)
  |> filter(fn: (r) => r["_measurement"] == "<measurement 1>" or ...)
  |> filter(fn: (r) => r["topLevelInstance"] == "<device 1>" or ...)
  |> filter(fn: (r) => r["_field"] == "value")
  |> last()
```

The `_measurement` filter lists the measurements the chunk's leaves need. When a chunk needs more than 50, the filter is left out and the query reads every series of the chunk's devices. The InfluxDB client times out after 10 seconds. Each leaf takes the first row whose measurement, device and path match, so when a leaf has more than one series, for example after a device rename changed the `device` tag, the answer is the same as a query for that leaf alone.

Values read from InfluxDB are written back to the cache (`recordInfluxValues`), never over a newer UNS value, and answer later reads of that leaf. Values are only kept for devices in the tree (`ObjectTree.publishesToUns`). History checks that the device is still in the tree immediately before each write, so a device that leaves the tree during a read keeps nothing. A composition read whole from InfluxDB also leaves a "no data" marker for each leaf that InfluxDB had nothing for. Once every leaf of a composition has a value or a marker, the composition is complete and is built from its stored values. Until then it is built from UNS values only, and a composition with no UNS data at all is read from InfluxDB whole.

A composition's cached value holds the stored values in its subtree, in tree order, limited by `maxDepth`: 1 gives its direct leaves, and 0 gives the whole subtree. Near the top of the ISA-95 hierarchy a subtree can hold millions of components, so `getValueLazy` reads the components in steps over a read snapshot. The value routes stream them to the client rather than building the whole value. At `maxDepth` 1 a value read includes a composition's direct leaves. Deviation [D9](to-improve.md) records that this read goes one level further than i3X 1.0 defines.

### Catching up after a gap

UNS messages are QoS 0 and not retained, so any message sent while i3X was down or disconnected from MQTT is lost. After a restart or an MQTT reconnect, i3X catches up the stored values from InfluxDB rather than clearing them. Clearing the values would make every restart read every value again from InfluxDB, which takes tens of minutes for a large fleet.

1. While MQTT is connected and the values are trusted, `values_current_until` in the `meta` table records the earliest of these times, every 5 seconds and when the connection closes:
   - when the oldest UNS message not yet written arrived
   - when the last MQTT packet came (a dead link is only noticed by the keepalive, up to 90 seconds later)
   - when the oldest value dropped after failed writes came

   The record joins the group commit, so it is saved with the values before it.
2. At start and on a reconnect, every stored row up to the current highest `seq` is marked untrusted. Reads skip untrusted rows, so they behave as they would after a clear: InfluxDB answers and its values are kept. A UNS message, or a value read from InfluxDB, replaces an untrusted row and takes a new `seq`, so it is trusted.
3. Once MQTT is connected (the subscription is renewed on each connect), i3X waits `I3X_CATCHUP_MARGIN_MS` (default 60 seconds) for the historian to write what was published shortly before. i3X then reads, for the leaves the untrusted rows hold, the last point of every series since `values_current_until` less the same margin. The margin also covers devices whose clocks are behind i3X's, because InfluxDB filters on the metric's timestamp and has no time of arrival. The catch-up query is the bulk `last()` read over a bounded time range, using half the bulk concurrency under the shared Flux limit, a page of devices at a time with pauses for the event loop.
4. A point newer than the stored value replaces it, and any point replaces a "no data" marker, but a newer UNS value written in the meantime is kept. Rows are only updated, so the values of a device that the sync removes in the meantime stay gone. A row keeps its source, so a UNS leaf stays in the compositions built from UNS values. A leaf with no point since then has not changed. Rows that InfluxDB cannot vouch for (a leaf without `MetricMeta`, or with no device) are dropped, but a "no data" marker for a leaf without `MetricMeta` stays, because InfluxDB can never have data for it. Then every row is trusted again, and the counts and the time taken are logged.

The values are cleared instead when:

- there is no History to catch up from
- there is no record of when they were last current, or that record is in the future
- the gap is longer than `I3X_CATCHUP_MAX_GAP_MS` (default 24 hours, at most 30 days). Keep the setting below the retention of the InfluxDB bucket, or points from the gap may have gone
- the catch-up query still fails after three retries, 5, 15 and 45 seconds apart
- more than 1,000,000 stored values changed, which is a fixed limit

A failed group commit also clears the values. A clear that fails hides the rows it should have removed, and is tried again every 5 seconds. A reconnect during a catch-up starts the catch-up again from the same time. `values_current_until` does not move until a catch-up finishes, so a crash part way through is caught up again on the next start.

Values kept from InfluxDB, and "no data" markers, are refreshed in the same way while MQTT is connected, every `I3X_INFLUX_REFRESH_MS` (default 5 minutes). Each refresh runs the catch-up query over the time since the last refresh (less the margin), for the leaves those rows hold, which it finds through the partial index `last_value_kept_ix`. The first refresh after a catch-up covers the whole gap again, for values read from InfluxDB while the historian may still have been writing. i3X decides from ConfigDB which devices publish to the UNS, while the ingester decides from the birth certificate. Because the two can differ, a device can change only in InfluxDB while its values are kept here. A refresh keeps such values behind by at most one interval, plus the query time and the historian's write delay. A refresh that takes longer than the interval is logged. A failed refresh is logged, and the next one covers the same time again. After a gap longer than `I3X_CATCHUP_MAX_GAP_MS`, or more than 1,000,000 changes, those rows are dropped 500 at a time and read again when someone asks for them.

## History (`history.ts`)

History turns i3X value and history requests into Flux queries against the UNS historian's bucket (`uns`), using each leaf's `MetricMeta`. History is only served for leaf metrics. Every Flux query, for current values and history alike, waits for a place under the process-wide limit (`I3X_INFLUX_CONCURRENCY`, default 4).

```mermaid
sequenceDiagram
    participant Client
    participant API as api-v1
    participant HI as History
    participant OT as ObjectTree
    participant IDB as InfluxDB

    Client->>API: POST /objects/history { elementIds, startTime, endTime }
    API->>HI: history for each leaf
    HI->>OT: getMetricMeta(elementId), unsDeviceSegment(device)
    OT-->>HI: { topLevelInstanceUuid, metricPath, metricName, typeSuffix }, segment

    Note over HI: from(bucket: "uns")<br/>|> range(start, stop)<br/>|> filter(_measurement == "True_RMS_Current:d")<br/>|> filter(topLevelInstance == "7192c247-...")<br/>|> filter(path == "Meter 1/Phases/1")<br/>|> limit(n: 10000)

    HI->>IDB: Flux query
    IDB-->>HI: rows (streamed)
    HI-->>API: values
    API-->>Client: { success: true, results: [...] }
```

| MetricMeta field | InfluxDB | Example |
|---|---|---|
| `topLevelInstanceUuid` | `topLevelInstance` tag | `7192c247-573c-4e9d-89fe-618acdc99c2b` |
| Device segment and `metricPath` | `path` tag | `Meter 1/Phases/1` |
| `metricName` and `typeSuffix` | `_measurement` | `True_RMS_Current:d` |

A history read must never make InfluxDB hold a whole range in memory, so the query has no `sort()`, which is a blocking step. InfluxDB already returns each series in time order. Before the response starts, i3X counts each leaf's values in the range per series with `count()`, which InfluxDB answers from its storage engine. Each leaf then returns at most its earliest `I3X_HISTORY_MAX_VALUES` values (default 10,000) through `limit()`. i3X closes the InfluxDB request once it has them, because `limit()` stops InfluxDB sending but not reading.

A leaf has several series when a tag of its values changed over time, such as its unit, its schema or its device's place in the hierarchy. InfluxDB returns those series one after another, so i3X reads such a leaf one series at a time, each to the limit, and merges them in time order. The merge holds at most twice the limit.

`I3X_HISTORY_MAX_RANGE_MS` (default 7 days, 0 for no cap) caps the range one request reads, from its start. The read of each leaf stops at its value limit, but the count before it scans the whole range, so this bounds the work one request gives InfluxDB. A request that either limit cuts short gets HTTP 206 and a top-level `responseDetail`, as i3X 1.0 requires for a server-imposed limit. `/info` gives the limits in `capabilities.query`: `historyMaxValues`, and `historyMaxRangeMs` when it is set, beside `maxDepthCap`. A client that gets a 206 can then tell that an element with exactly `historyMaxValues` values was cut, and read on from its last timestamp. The read on starts at that timestamp and includes it, because a leaf of several series can hold several values at one instant and the cut can fall between them. The client leaves out as many values at that timestamp as it already has: i3X sends the values at one instant in the same order each time (by series, in the order InfluxDB lists them). Timestamps are sent at the precision InfluxDB holds, to the nanosecond, so a client must compare them at that precision and not as milliseconds.

The InfluxDB query slots (`I3X_INFLUX_CONCURRENCY`) are shared by every client, so history requests must not be able to hold them all:

- A request counts its leaves with one `count()` query for each chunk of `I3X_HISTORY_PLAN_CHUNK` leaves (default 20), filtered on each leaf's measurement, device and path, and InfluxDB labels each count row with those tags, so each leaf gets its own plan. A request for 100 elements makes 5 count queries instead of 100. The size of 20 keeps a chunk's count well inside the 10 s query timeout: a day of 1 Hz data is 86,400 values a leaf, so a chunk counts about 1.7 M values, and even the 7-day range limit at 1 Hz (about 12 M values) is a few seconds at the 3 M values a second InfluxDB counts. If a chunk's count fails or times out, i3X counts each of its leaves on its own, one after another, so each keeps its own result or error item.
- A request runs at most two chunk counts at once, so a request for many ids takes at most two places in the queue for a slot.
- A count is the first InfluxDB work of a request. When `I3X_HISTORY_QUEUE_MAX` (default 256) queries already wait for a slot, the count is refused at once and the request answers HTTP 503 with a `Retry-After` header (5 seconds) and the i3X error envelope, before any of it is read. Other queries, such as value reads and the catch-up, always wait, and they count towards the queue.
- Each leaf's values are read into memory before they are sent (`lib/prefetch.ts`), and its slot is freed as soon as they are read, so a client that reads its response slowly holds no slot. While one leaf is sent, the next two are read the same way. A leaf of more than 20,000 values, which only a `I3X_HISTORY_MAX_VALUES` above that allows, is not read ahead and streams at the client's pace instead, holding its slot. A failure while a leaf is in memory gives that leaf an error item, so the response stays valid JSON.
- Identical requests running at the same time share their InfluxDB work (`lib/share.ts`). Two requests share a chunk's count, or a leaf's read, when the caller's grants, the range and the leaves are the same, so callers whose grants differ never share. A shared read is read whole into memory whatever its clients do, so a slow client holds no slot for the others, and only reads that fit in memory (20,000 values) are shared. A client that goes away leaves the read running for the others, and the InfluxDB request is closed only when every client has gone. Nothing is kept once the work finishes: this is not a cache.

The UNS historian's `path` tag is every topic segment between `Edge` and the metric name, so a leaf's series has the path `<device segment>/<metricPath>`, or the device segment alone for a metric at the top level of the device, matched exactly. The device segment is the one on the device's latest UNS message (`ObjectTree.unsDeviceSegment`), with DeviceInformation's `sparkplugName` standing in until one arrives. A leaf that only a UNS message names gets its `MetricMeta` from that message, with the measurement suffix taken from its `Type` user property.

The type suffix comes from the leaf's `Sparkplug_Type`, after any trailing `LE` or `BE` is removed:

| Sparkplug type | Suffix | InfluxDB field type |
|---|---|---|
| `Float`, `Double` | `d` | float |
| `Int8`, `Int16`, `Int32`, `Int64` | `i` | integer |
| `UInt8`, `UInt16`, `UInt32`, `UInt64` | `u` | unsigned integer |
| `Boolean` | `b` | boolean |
| Anything else | `s` | string |

History from before a device was published to the UNS is only in the Sparkplug historian's `default` bucket, and i3X does not serve it.

## Subscriptions (`subscriptions.ts`)

```mermaid
sequenceDiagram
    participant Client as i3X client
    participant API as api-v1
    participant SM as SubscriptionManager
    participant VC as ValueCache
    participant MQTT as MQTT broker

    Client->>API: POST /subscriptions { clientId }
    API-->>Client: { subscriptionId }

    Client->>API: POST /subscriptions/register { elementIds, maxDepth }
    API->>SM: register

    Client->>API: POST /subscriptions/stream
    API->>SM: open the stream
    Note over SM: SSE headers sent,<br/>connection held open

    loop Continuous
        MQTT-->>VC: UNS/v1/... message
        VC->>VC: queue for last_value
        VC->>SM: value changed (elementId, value)
        SM->>SM: is a registration reached?
        SM-->>Client: data: [{ elementId, value, quality, timestamp }]
    end
```

Subscriptions are kept in memory. Each subscription belongs to the principal that created it and the `clientId` it was created with. While a stream is open, changes go to the stream only. While none is open, they are queued for `/sync`, which answers 409 while a stream is open. Opening a stream sends the queue and empties it, and a second stream replaces the first. The queue holds at most `I3X_SUBSCRIPTION_QUEUE_MAX` updates (default 10,000) and drops the oldest, and the next `/sync` reports the drops with a 206. A subscription with neither an open stream nor a call within `I3X_SUBSCRIPTION_TTL` is deleted.

Registering a composition (a device, or a branch inside one) delivers changes to the leaves inside the composition, each under the leaf's own elementId. Registration follows the i3X 1.0 `maxDepth` exactly:

- 1 is the element itself only, which for a composition is nothing because a composition has no value of its own.
- 2 adds the element's direct components.
- N reaches N-1 levels below the element.
- 0 reaches every level.

An ISA-95 level is not a composition, so registering one delivers nothing from the devices under it. The manager keeps an index from each registered elementId to its subscriptions. On each change, the manager walks up from the leaf to its device, one indexed lookup per level, and checks the index at each composition. Because of the index, the cost of a change does not grow with the number of subscriptions. A leaf reached by more than one registration is delivered once.

Only devices that publish to the UNS send updates. A device whose values come only from InfluxDB never sends an SSE event, as limit [L3](to-improve.md) records.

## Endpoints

The service implements i3X 1.0 (`specVersion: "1.0"` in `/info`) and serves exactly the endpoints 1.0 defines, all under `/v1/`. i3X 1.0 reads objects, types, values, history and relationships in bulk only, so there are no routes for a single object or type. Any other path under `/v1/` answers 404 in the i3X error shape.

| Method | Path | Served from |
|---|---|---|
| GET | `/info` | Fixed capabilities. No sign-in needed |
| GET | `/namespaces` | Object tree |
| GET | `/objecttypes` | Object tree (ConfigDB schemas and the service's own types) |
| POST | `/objecttypes/query` | Object tree |
| GET | `/relationshiptypes` | Object tree |
| POST | `/relationshiptypes/query` | Object tree |
| GET | `/objects` | Object tree, streamed |
| POST | `/objects/list` | Object tree |
| POST | `/objects/related` | Object tree relationships |
| POST | `/objects/value` | Value cache, then InfluxDB |
| POST | `/objects/history` | InfluxDB |
| POST | `/subscriptions` | Subscription manager |
| POST | `/subscriptions/list` | Subscription manager |
| POST | `/subscriptions/delete` | Subscription manager |
| POST | `/subscriptions/register` | Subscription manager |
| POST | `/subscriptions/unregister` | Subscription manager |
| POST | `/subscriptions/stream` | Subscription manager, as SSE |
| POST | `/subscriptions/sync` | Subscription manager, for polling |

### Response envelope

Middleware wraps every response in the i3X envelope:

```typescript
// Success
{ "success": true, "result": <data> }

// Success with no data
{ "success": true, "result": null }

// Error (RFC 9457 problem details)
{ "success": false, "responseDetail": { "title": "Not Found", "status": 404, "detail": "..." } }

// Bulk, with a partial failure
{
  "success": false,
  "results": [
    { "success": true, "elementId": "...", "result": { ... } },
    { "success": false, "elementId": "...",
      "responseDetail": { "title": "Not Found", "status": 404, "detail": "..." } }
  ]
}

// Partial (HTTP 206: depth limit reached, or sync updates dropped)
{ "success": true, "result": <data>, "responseDetail": { "title": "...", "status": 206, "detail": "..." } }
```

Bulk responses keep the order and length of the request array. Subscription bulk items are keyed by `subscriptionId` in place of `elementId`. Responses are compressed when the client sends `Accept-Encoding`.

### Address space rules

- Relationship types are `HasParent`, `HasChildren`, `HasComponent` and `ComponentOf`. A level of the ISA-95 hierarchy `HasChildren`, and what sits under it `HasParent`. A device, and each branch inside it, `HasComponent`, and what sits under it is a `ComponentOf` it. The tree stores only parents, so `/objects/related` makes the edges from them, and every edge has its reverse.
- `/objects/related` returns edges, `{ sourceRelationship, object }`, where `sourceRelationship` is the type that leads from the queried object to `object`. `relationshipType` filters on it.
- A level of the ISA-95 hierarchy is not a composition. The level organises the devices and levels under it, which are its children and not parts of its value. `isComposition` is true only for a device and the branches inside it. Reading a level's value gives `null` with `GoodNoData`, and `maxDepth` never follows `HasChildren`, so read the devices by their own ids.
- A root object has `parentId: null`.
- `includeMetadata` adds `metadata.typeNamespaceUri`, `metadata.sourceTypeId` and `metadata.relationships` (the ids at the other end of the object's edges, by relationship type). A leaf metric with an `Eng_Unit` also has `metadata.system.Eng_Unit`, the string as configured, and `metadata.engUnit`, the UNECE code of the unit that string means in the [engineering unit vocabulary](../../docs/services/engineering-units.md). A string the vocabulary does not know gives no `engUnit`, because the specification requires a UNECE code there. The vocabulary is part of the metadata, so a listing with metadata takes its ETag from both the tree revision and the vocabulary's.
- Every `typeElementId` names a listed type. The ConfigDB schemas are the types of devices and of branches that have a schema. The service adds `isa95-level`, `unknown`, and the leaf types `metric-number`, `metric-boolean`, `metric-string` and `metric`, whose schemas are scalar. Every leaf metric takes its type from its Sparkplug type, not from its `Schema_UUID`, because i3X requires a value to conform to its type's schema. A leaf's `Schema_UUID` names the Factory+ Metric schema, which describes the metric's configuration.
- An object with no data answers `/objects/value` with `value: null` and `quality: "GoodNoData"`. Only an id that is not in the tree, or that the caller may not see, is a 404. A composition's own value is `null` with `GoodNoData`, and its data is in `components`.
- History results are `{ isComposition, values }`. A composition has no history of its own, and `maxDepth` does not apply to history.
- Subscriptions belong to the `clientId` they were created with, as well as to the signed-in principal. A request without a `clientId` is a 400, and one with another `clientId` is a 404.
- `/subscriptions/sync` returns batches, `[{ sequenceNumber, updates: [...] }]`. The changes since the last sync become one batch, and a batch is sent again on every sync until the client acknowledges its number with `lastSequenceNumber`.

## Sign-in

The `FplusHttpAuth` middleware in `WebAPI` accepts Kerberos (`Negotiate`, or `Basic` with a principal name and password), an opaque bearer token from `POST /token`, or a Keycloak access token that carries `fp_principal_uuid` (when `OIDC_DISCOVERY_URL` is set). The middleware sets `req.auth` to the signed-in principal. `GET /v1/info` is outside the sign-in middleware, because the specification requires it to be public. i3X 1.0 asks for API keys as a minimum. ACS does not offer API keys, as deviation [D1](to-improve.md) records.

## Access control (`access.ts`, `isa95.ts`)

Each request reads the caller's ACL (`Auth.fetch_auth_acl`, which RxClient keeps current from the Auth service's notify interface) and keeps the targets of `ReadObject` (`d24495fd-72a3-41cd-8b9f-f4ebabdade44`). A caller sees a device, and every object below it, when a target is:

- the device's UUID
- a class the device is a member of, through a plural grant, which the Auth service expands to the members
- an ISA-95 vocabulary node that the device's position resolves through
- Wildcard, or the caller is `ROOT_PRINCIPAL`, in which case nothing is filtered at all

An ISA-95 level is seen when it is under a granted node, or when a device below it is seen. Everything else is hidden, and every route answers for a hidden object as for a missing one: 404 on its own, or for that item in a bulk call. A level's composition value leaves hidden devices out. Object types, relationship types and namespaces are not filtered.

The `object` table records each object's device (`device_uuid`, null for levels), and `ObjectTree.placement()` gives where every device and level sits, read again only after one moves. `isa95.ts` follows the vocabulary in ConfigDB and resolves a position one level at a time: at the top among the Enterprise nodes, then among the children of the node matched above, ignoring case, by name or alias. At 20,000 devices, filtering a full `GET /objects` costs about 10%.

Subscriptions follow their owner's ACL as it changes (`Access.track`), so a revoked grant stops delivery at once, including updates already queued. An Auth service that cannot be reached gives a 503, never a grant.

## Environment variables

The chart sets these from the `i3x` Helm values in `deploy/values.yaml` (`i3x.maxHeapMB` 384, `i3x.catchUp.*`, `i3x.stallTimeout` 600, `i3x.connectTimeout` 300 and `i3x.persistence.size` 10Gi, among others). Defaults are the code's own, used when a variable is not set.

| Variable | Default | Meaning |
|---|---|---|
| `DIRECTORY_URL` | Required | The Directory |
| `REALM`, `HOSTNAME`, `SERVER_KEYTAB`, `CLIENT_KEYTAB`, `KRB5_CONFIG` | Required | Kerberos sign-in for the server and the client |
| `ROOT_PRINCIPAL` | Not set | A principal that sees everything. The chart sets `admin@<realm>` |
| `OIDC_DISCOVERY_URL` | Not set | Turns on Keycloak tokens. The chart sets it to the Keycloak realm's discovery URL when `openid.enabled` is on |
| `PORT` | | The HTTP port. The chart sets 8080 |
| `DEVICE_UUID`, `SPARKPLUG_ADDRESS` | | The service's own device identity |
| `VERBOSE` | | Debug channels, for example `ALL,!query,!acl,!notify-msg` (`i3x.verbosity`) |
| `INFLUX_URL`, `INFLUX_ORG`, `INFLUX_TOKEN` | `http://localhost:8086`, `default`, empty | InfluxDB |
| `INFLUX_BUCKET` | `uns` | The UNS historian's bucket |
| `I3X_NAMESPACE_NAME` | `Default` | The namespace name. The chart sets `acs.organisation` |
| `I3X_NAMESPACE_URI` | `https://example.com` | The namespace URI. The chart sets `i3x.namespaceUri`, or `https://<acs.baseUrl>/i3x` |
| `I3X_SUBSCRIPTION_TTL` | 300000 | Milliseconds before an idle subscription is deleted |
| `I3X_SUBSCRIPTION_QUEUE_MAX` | 10000 | Updates queued for each subscription |
| `I3X_STREAM_IDLE_MS` | 60000 | The longest wait, in milliseconds, for a slow client to take more of a streamed response body |
| `I3X_STALE_THRESHOLD` | 300000 | Read and passed to the value cache, which does not use it |
| `I3X_MAX_DEPTH_CAP` | 0 | The largest `maxDepth` for compositions. 0 means no cap |
| `I3X_DB_PATH` | `/data/i3x.db` | The database file |
| `I3X_DB_CACHE_MB` | 64 | The SQLite page cache |
| `I3X_SYNC_CONCURRENCY` | 16 | ConfigDB fetches at once |
| `I3X_READY_GRACE_MS` | 120000 | How long failing fetches hold the API at 503 |
| `I3X_ACL_TIMEOUT_MS` | 10000 | How long to wait for a caller's ACL |
| `I3X_INFLUX_CONCURRENCY` | 4 | Flux queries at once, across the process |
| `I3X_HISTORY_MAX_VALUES` | 10000 | History values each element returns per request (`i3x.history.maxValues`) |
| `I3X_HISTORY_MAX_RANGE_MS` | 604800000 | The longest range one history request reads, 7 days by default. 0 means no cap (`i3x.history.maxRangeMs`) |
| `I3X_HISTORY_QUEUE_MAX` | 256 | History queries that may wait for an InfluxDB query slot before a history request is refused with 503 (`i3x.history.maxQueued`) |
| `I3X_HISTORY_PLAN_CHUNK` | 20 | Elements one history count query counts (`i3x.history.planChunk`) |
| `I3X_CATCHUP_MARGIN_MS` | 60000 | The catch-up margin (`i3x.catchUp.marginMs`) |
| `I3X_CATCHUP_MAX_GAP_MS` | 86400000 | The longest gap to catch up rather than clear (`i3x.catchUp.maxGapMs`) |
| `I3X_INFLUX_REFRESH_MS` | 300000 | How often values kept from InfluxDB are refreshed (`i3x.catchUp.refreshMs`) |
| `STALL_TIMEOUT` | 600 | Seconds without a UNS message, once they have started, before the service exits so Kubernetes restarts it. 0 turns it off (`i3x.stallTimeout`) |
| `CONNECT_TIMEOUT` | 300 | Seconds without a subscribed MQTT connection before the service exits. 0 turns it off (`i3x.connectTimeout`) |
| `NODE_OPTIONS` | | `--max-old-space-size` from `i3x.maxHeapMB` |

The chart also sets `LOG_LEVEL` from `i3x.logLevel`, which this service does not read. The i3X specification version and the UUID namespace for generated ids are constants in `lib/constants.ts`, not settings.

## Test

The Jest suites in `test/` need `node:sqlite`, so run them on Node 22 or later with `npm test`. No CI workflow runs the suites, so run them yourself before you open a pull request.

| Suite | Covers |
|---|---|
| `store.test.ts` | The database (schema rebuild, warm reopen, group commit, savepoints) and the tree's rows (shared ISA-95 levels and their removal, order, object types, `iterateObjects`) |
| `object-tree.test.ts`, `preserve-uns-nodes.test.ts` | The tree's public API, and UNS nodes across device rebuilds on random trees |
| `sync.test.ts`, `placements.test.ts` | ConfigSync against a fake ConfigDB (cold sync, warm restart, child updates, membership changes, reconnects, schemas, the concurrency limit, races, retries), and placement into the tree |
| `values.test.ts`, `composition-values.test.ts`, `value-cache.test.ts`, `value-cache-mqtt.test.ts` | UNS batching, InfluxDB write-back, composition values, device removal and the Flux limit, through the real API |
| `catch-up.test.ts` | Catching up and refreshing values from InfluxDB |
| `objects-stream.test.ts`, `sse-stream.test.ts` | `GET /objects` sends exactly the bytes `res.json` would, and waits for slow clients. SSE back-pressure |
| `api-v1.test.ts`, `e2e.test.ts`, `spec-1.0.test.ts` | Every endpoint and the i3X envelope over mocked components, and the i3X 1.0 rules |
| `access.test.ts` | Grants, hidden objects and live ACL changes |
| `history.test.ts`, `history-bulk.test.ts`, `history-stream.test.ts` | Flux query building, bulk reads and streamed history |
| `history-limits.test.ts`, `history-load.test.ts`, `prefetch.test.ts` | The value and range limits, the bounded queue for InfluxDB query slots, and slow clients holding no slot |
| `history-batch.test.ts` | One count per chunk of elements and the per-element fallback, reading on past the value limit at a shared timestamp, and identical requests sharing their InfluxDB work |
| `history-influx.test.ts` | Runs against a real InfluxDB when `I3X_TEST_INFLUX_URL` is set |
| `watchdog.test.ts`, `connection-watchdog.test.ts` | The stall and connection checks |
| `subscriptions.test.ts`, `mapping.test.ts`, `quality.test.ts`, `envelope.test.ts`, `eng-units.test.ts` | The remaining modules |

The [benchmarks](../bench/README.md) measure bulk value reads, long history reads and subscriptions against a real InfluxDB.

## Related

- [ACS and i3X design record](../../docs/design/2026-04-01-acs-i3x.md)
- [Incremental object tree refresh](../../docs/design/2026-05-14-i3x-incremental-object-tree-refresh.md)

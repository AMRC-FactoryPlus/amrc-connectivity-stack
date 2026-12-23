# Data Access

The Data Access service defines, finds and downloads datasets of device history for the Admin's Data Explorer and other API callers. To use datasets or call the API, start at the [Data Access reference](../docs/services/data-access.md) and the [Use datasets](../docs/guides/data/use-datasets.md) guide.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-data-access` |
| Helm values key | `dataAccess` in `deploy/values.yaml` |
| Factory+ service | `Data Access service` (`06cee697-29d3-4972-9479-bc392e24946e`) |

## What Data Access does

Data Access is a stateless WebAPI service. A dataset's definition and metadata live in ConfigDB, under the structural and metadata applications listed below. The dataset's data lives in the InfluxDB buckets the historians write: `default` for the Sparkplug historian and `uns` for the UNS historian. Data Access keeps an in-memory index of every dataset, fed by ConfigDB change notifications, and answers its read routes from that index.

On start, Data Access also:

- makes a default `UNS device` dataset for every device with an ISA-95 placement (`lib/default-datasets.js`), when the site has a `uns` bucket
- creates and maintains the coverage summary buckets and InfluxDB tasks (`lib/coverage.js`, `lib/coverage-service.js`)
- creates and maintains the minute rollup buckets and InfluxDB tasks, and reads means and counts from them (`lib/rollup.js`, `lib/rollup-service.js`)
- serves the change-notify API on `/notify/v2` (`lib/notify.js`)

The [reference](../docs/services/data-access.md) documents the routes, permissions, limits and Helm settings.

## Configuration

The chart template is `deploy/templates/data-access/data-access.yaml`. The service reads these environment variables (`bin/api.js`):

| Variable | Set by the chart | Meaning |
|---|---|---|
| `INFLUXDB_URL`, `INFLUXDB_ORG`, `INFLUXDB_TOKEN` | Yes | The InfluxDB the historians write. The token is the InfluxDB admin token from the `influxdb-auth` Secret |
| `INFLUXDB_BUCKET` | Yes, `default` | The Sparkplug historian's bucket (the `sparkplug` store) |
| `INFLUXDB_UNS_BUCKET` | `uns`, only when `historians.uns.enabled` | The UNS historian's bucket (the `uns` store). Without it the UNS kinds answer `503 uns_unavailable` and no default datasets are made |
| `COVERAGE_*` | Most, from `dataAccess.coverage` | Coverage summary settings, see the reference |
| `ROLLUP_*` | Most, from `dataAccess.rollups` | Minute rollup settings, see the reference |
| `SERIES_*` | Yes, from `dataAccess.series` | Series route limits, query queue, shared answers, closed chunks and worker threads, see the reference |
| `HTTP_COMPRESSION` | Yes, from `dataAccess.compression` | `false` sends JSON answers uncompressed. Default on, see the reference |
| `CALENDAR_TIME_ZONE` | Yes, from `dataAccess.timeZone`, default `Europe/London` | The IANA time zone of `1d` and `1w` steps, the coverage summary's days and the daily repair (`lib/calendar.js`). Read when `lib/series.js` loads, so an unknown zone or one that is not a whole number of hours from UTC stops the service at start-up |
| `WRITE_WAIT_MS` | No | How long a write waits for the index to show it, default 2000 |
| `REALM`, `HOSTNAME`, `SERVER_KEYTAB`, `CLIENT_KEYTAB`, `PORT`, `DIRECTORY_URL`, `ROOT_PRINCIPAL`, `VERBOSE`, `OIDC_DISCOVERY_URL` | Yes | The standard ACS service settings used by `RxClient` and `WebAPI` |

## Interfaces

- HTTP routes under `/v1`, and `POST /token`, which the [reference](../docs/services/data-access.md#http-api-v1) lists.
- Change-notify resources on `/notify/v2`, which the [reference](../docs/services/data-access.md#notify-interface) describes.
- ConfigDB objects and grants come from `acs-service-setup/dumps/data-access.yaml` (the service role, the Dataset manager role, the permissions and the `Device data` composite) and `acs-service-setup/dumps/everyone.yaml` (grants to every principal). Service setup loads both on every install and upgrade, and removes the retired `Dataset maker` role (`b7aa3036-fc1f-4869-b0f5-50f28b028905`) wherever it still exists (`acs-service-setup/lib/remove-dataset-maker.js`).

### ConfigDB objects

Every UUID below except the UUIDv5 namespace is defined in `acs-service-setup/lib/uuids.js`. `lib/constants.js` holds only the ones the service uses, and the namespace.

| Kind | Name | UUID |
|---|---|---|
| Class | `Dataset` | `c31d3cbd-01cd-4833-8014-c4512aef1e5c` |
| Class | `Measurement` | `cce0ac4e-b5ba-4837-b45d-c74df55aa2d7` |
| Class | `Published dataset` | `414d2d10-6be8-4c27-8e9f-c716ef5432b9` |
| Class | `Partial dataset` | `6c583d11-9a88-4bc1-b77c-81b01e9c9827` |
| Class | `MES dataset` | `586205bf-81c6-4091-9d2c-f3c0465ebdc4` |
| Class | `MES equipment` | `4c93ddc1-e610-4efe-91e3-a355f9ba1a09` |
| Class | `MES work order` | `b416e44c-c57e-4486-9431-64c425f1b2c6` |
| Class | `MES product` | `4a089748-b26b-4f12-8f1a-164bfba97809` |
| Class | `MES operation` | `bd0354eb-b8f7-4bd9-8407-0588e545603c` |
| Class | `MES` | `2c691583-89fe-4421-bf2c-64e34e663711` |
| Class | `Run` (a subclass of `MES dataset`) | `3c866b35-66a1-4cb8-8db2-dae284883cf8` |
| Group | `Dataset group` | `17e37253-8626-4031-b217-28c6a03e91c1` |
| Group | `Dataset role` | `56c52f70-0649-4962-8526-9ec9d1c85ca4` |
| Group | `Functional dataset group` | `86e5b048-e956-4820-939e-3abf3eda4e03` |
| Application | `Dataset definition` | `eae2d4ae-164d-4dc6-b646-7e0320057bd9` |
| Application | `Dataset metadata` | `e3b9fd2c-9de1-470b-9675-739e2a55b77f` |
| Application | `UNS device` | `0d4ac57f-76b5-45c9-9c2d-4b0812be08ff` |
| Application | `UNS device metrics` | `bd9550fb-ef75-4523-81d6-25dd32c22925` |
| Application | `Sparkplug source` | `f5d550c4-2831-11f1-b0b0-83fda3035799` |
| Application | `Sub-device` | `7f7d40cc-4075-4f06-90cf-aa6261d68f18` |
| Application | `Union components` | `1c4ca454-de38-44d9-92fb-aa5218bfa257` |
| Application | `Session limits` | `8754c000-3778-4ae6-b2b8-bbcd959bb775` |
| Application | `MES identifiers` | `af178f0c-3b1e-44f2-9724-5cf06e8fd056` |
| Application | `Dataset tags` * | `c95e372e-2fbe-45b9-9937-3235f94e22a3` |
| Application | `Equipment device labels` * | `dfc3983b-658c-4099-b76a-01ce7c18bde1` |
| Application | `Run metadata` * | `2b2b4dbc-e0a0-474e-93a8-257bbcbb7f7a` |
| Application | `Recording in progress` * | `cf3f6103-0f0e-4839-953a-ad2cedc78c30` |
| Application | `Release policy` * | `cb9b2307-3b82-4ffd-9665-0d214379ac21` |
| Client role | `Dataset manager` | `4ab8468a-166b-4c01-afa6-7bd558db806b` |
| Composite permission | `Device data` | `6abc1879-429d-4c0f-a5e4-00a655a09f26` |
| Service function | `Data Access service` | `06cee697-29d3-4972-9479-bc392e24946e` |
| Special | Structurally invalid dataset | `696396a0-2831-11f1-9b12-33d63b8c5115` |
| UUIDv5 namespace | Default device datasets | `21892bf2-0d9d-4496-a84e-37ff1829b94c` |

`lib/constants.js` leaves the five metadata applications marked * out of `App` on purpose, because an edit to an invalid dataset deletes the dataset's entries in every application listed in `App`. The entries in these five applications must survive that edit. The three of the five that the service writes are under `Metadata` instead. All five are members of `Dataset metadata`, so `v1/metadata` passes them through. The Admin writes `Recording in progress` straight to ConfigDB. `Release policy` holds the terms a `Published` dataset is released under, and its ConfigSchema is in the dump.

Every grant to the `Principal` class must live in `acs-service-setup/dumps/everyone.yaml`. Each dump file loads on its own, and a dump load replaces every grant of each principal it names. A second file that granted to `Principal` would therefore remove the first file's grants on every run. For the same reason, the Dataset manager holds `Read i3X objects` directly rather than through the `Device data` composite, so the role never loses the permission part way through a dump load. The role is a subclass of `Principal`, because Auth treats only subclasses of `Principal` as groups.

### Reads after writes

The read routes answer from the in-memory index (the dataset map, names, metadata and functional classes), which `lib/dataflow.js` updates from ConfigDB notifications a few milliseconds after each write. The functional classes come from a `watch_member_members` of `Functional dataset group`, so a dataset in a subclass of a functional class is reported in both. Every route that writes calls `DataFlow.caught_up` and waits, up to `WRITE_WAIT_MS`, until the index holds what it wrote. `parts` is not in the index, because `GET v1/metadata/:uuid` asks ConfigDB for the dataset's subclasses on every read (`DataFlow.allowed_dataset_parts`).

### Series queries and the InfluxDB storage engine

`POST v1/series` (`lib/series.js`, `lib/series-reader.js`, `lib/series-query.js`) is written so that InfluxDB does as much work as possible in its storage engine, where it is fast.

InfluxDB limits time in its storage engine only through the `range` of a query. A `_time` test in a filter runs in Flux. One query over several windows needs that test, so InfluxDB would then read every raw point between the first window and the last. To avoid that, the route reads each window of a dataset device with its own query, for counts, means and last times alike. The part-hours that a count reads from raw data at the two edges of a window are read the same way.

One query per window means more queries, so each request has a budget. Of each kind (counts, means, last times), a request makes at most 100 queries, or one per window set if the request has more window sets than that. A request that reads two stores gives each store half. When the windows do not all fit, the window sets with the fewest windows are split first. The windows left over are read together in one query with a `_time` filter, which is correct but slower because it reads raw points. Devices of a dataset that share the same windows run as one set of queries, so the 100 window-set limit bounds the queries one request makes.

InfluxDB works out each bucket of a `mean` in its storage engine, for any number of metrics in one request, when every part of the metric filter is a test that storage can run. A test of a tag against the empty string is not such a test, so a metric at the device root is matched with `not exists r.path`. The storage engine has no sum of booleans, so the mean of a boolean metric is worked out from two counts that storage can run: its number of true points over its number of points.

Steps of `1d` and `1w` follow the local calendar of `CALENDAR_TIME_ZONE`, but InfluxDB makes windows in its storage engine only in UTC: under a local `location` it streams every raw point through Flux, about 100 times slower. So the query never sets a location. `Calendar#segments` splits its range at each clock change, and each part reads with its own `from()` and UTC windows shifted by that part's offset (`every: 1d, offset: 23h` for British Summer Time, `every: 1w, offset: 3d23h` for its weeks), joined with `union()`. Within a part the offset is fixed, so every local midnight inside the part is a window boundary. A day that a clock change splits comes back as two rows, and `shape_counts` and `shape_means` add them up under the day's start. `tests/current/calendar.test.js` runs the Flux through a model of InfluxDB's windows and checks the answers against local days from `Intl`, across both UK clock changes and in Tokyo, Sydney and Santiago.

These cases still read raw points and are slower:

- windows that do not fit the budget

When a query fails after InfluxDB has begun to answer, InfluxDB reports the failure inside the result, as a table with the columns `error` and `reference`. The route reads that table as a failure, so a query that does not finish never answers `200`.

The series route's InfluxDB client waits 5 seconds longer than `SERIES_QUERY_TIMEOUT_MS`. InfluxDB sends an aggregate's rows only when it has them all, so without the extra time the client's own default timeout would end slow queries first.

### Query queue internals

`lib/fair-queue.js` holds the series queries that wait for one of the `SERIES_CONCURRENCY` slots. Each caller (the principal the request authenticated as) has its own line, and the lines are served in turn: one query from each caller with a query waiting, then round again. Within a line, queries run in the order they came. The route runs `SeriesReader#run_stores` inside `within_request({ caller, deadline })`, an `AsyncLocalStorage`, so `SeriesReader#query_rows` finds its caller without the route passing it down. Each task runs in the async context it was queued in (`AsyncResource.bind`), so the request log still finds the request a query waited for. A waiting query whose request aborts leaves its line at once.

The queue learns how long each kind of query (`counts`, `means`, `last`, `prior`) runs, as a moving average (`Durations`, each new time weighted 0.2). Queries stopped by their request teach it nothing. Before a query is queued, `FairQueue#refuse` estimates its wait:

1. The queries that would start before it: if it would be its caller's k-th waiting query, every caller served before it in the turns has up to k queries ahead of it, every caller served after it up to k - 1, and its own caller k - 1.
2. If a slot would be free for it, the wait is 0.
3. Otherwise the wait is the work ahead divided by the number of slots: what each running query has left (its kind's average less the time it has run, at least 0), plus the average of each query that would start before it.

The query is refused, and the request answers `503` with `Retry-After`, when that wait plus the query's own average is more than the time the request has left. `Retry-After` is the seconds by which it misses, between 1 and 30. A query is never refused when no query is waiting, when the queue has not yet seen a query finish, or outside a request (no deadline), so an idle Data Access always takes a request. The estimate assumes no new caller arrives ahead of the query, so it can be low but rarely high. `SERIES_REFUSE_EARLY=false` turns refusal off. The `SERIES_MAX_QUEUE` check comes first and still answers `503` with `Retry-After: 5`.

A query joined through `SharedAnswers#query` never reaches the queue, so it takes no place and is never refused. `tests/current/fair_queue.test.js` covers the turns, the estimate, the refusals and the interplay with shared queries on fake time.

### Shared answers internals

`lib/shared-answers.js` shares series work between requests, and `SeriesReader` calls it at two levels. `SeriesReader#query_rows` passes every query through `SharedAnswers#query`, so identical queries (store and Flux text) in flight run once. `SeriesReader#counts` and the means in `SeriesReader#run` pass through `SharedAnswers#piece`, so identical shaped pieces in flight are built once and, for a closed range, kept in `AnswerCache`. The `last` and `prior` reads depend on the request time or are small, so they share queries only.

Every key is a SHA-256 of the Flux text the piece runs, plus the shaping inputs (store, step, the `mean` list, the count source and `pending`). The reader builds the Flux only after the route's permission check and scope, so a key names exactly the devices, metrics and windows the caller may read. That is what makes sharing safe, and it also means a changed dataset makes new keys at once: the invalidation from `DataFlow#changes` (`SharedAnswers#follow`) only frees memory early. Entries are tagged with the requested dataset for that.

`InFlight` counts the callers of each piece of work. A caller whose signal aborts leaves on its own, and the work's own signal aborts only when the last caller leaves, so one closed browser tab does not cancel a query others wait for. Sharing wraps the query queue (`FairQueue`) without touching it: a joined query takes no slot and no queue place.

The request log learns how each request's work came through `SeriesReader#note_shared`, which `ObservedSeriesReader` overrides. `tests/current/shared_answers.test.js` covers coalescing, the cache rules, permission safety and a replay of the load-test pattern on fake time.

### Closed chunks internals

`lib/chunks.js` plans and joins the closed-chunk cache, and `SeriesReader#read_chunked` uses it for the counts and means of a request that is not closed (`SharedAnswers#closed`). `chunk_plan` cuts `[from, to)` on a grid of `chunk_ms(every)` from the epoch (an hour, or the step if longer, so chunk edges are bucket edges) into closed chunks, which end at or before `as_of - SERIES_CACHE_SETTLE_MS` and, where the rollups answer the step, at or before the rollups' `rolled_to`, and the open tail. `1d` and `1w` are not split. Counts from the coverage summary are not split.

Each closed chunk's key is a SHA-256 of the Flux that would read that chunk alone, so the key rules of shared answers hold here too. The reader looks every closed chunk up in `SharedAnswers#chunks` (an `AnswerCache` with its own time to live and budget), then reads each run of neighbouring missing slices with one set of queries as one shared piece, and splits the shaped answer at the slice edges (`split_piece`). A cold read is therefore as many queries as without the cache, and a warm refresh reads only the tail. Points are kept as `Float64Array`s, a third of the memory of arrays of arrays.

Means are split from `collect_means`, the first half of `shape_means`, which still carries each metric's unit row time. A slice knows its unit only when the read's newest point falls inside it. The join takes the unit of the newest slice holding a point of the metric, which is what a single read gives, and if that slice does not know its unit, `join_means` returns null and the reader reads the piece whole instead. `tests/current/chunk_cache.test.js` checks every cached answer against the same request read with no cache, on an in-memory model of InfluxDB.

### Worker threads internals

`SeriesReader#decode` runs the queries of a counts or means piece through `SeriesReader#query_raw`, which keeps InfluxDB's CSV bytes (`SeriesQuery#queryRaw`) and copies them into one `SharedArrayBuffer` per query, so a worker reads them without a copy and callers sharing the query share them. `WorkerPool#run` then runs `run_job` from `lib/series-decode.js`: parse with the client's own `chunksToLines` and `linesToTables`, then `shape_counts` or `shape_means`. Jobs under `SERIES_WORKER_MIN_KB` run inline, and the rest go to `lib/series-worker.js` threads. Error tables are found while decoding and become `SeriesQueryError`. A query API without `queryRaw` (the test fakes) gives rows, which are shaped inline. The request log counts a raw query's rows when they are decoded (`SeriesReader#note_rows`).

`tests/perf/series-cpu.mjs` measures each stage's main-thread CPU and longest event-loop block, and whole answers the old way and through the pool. `tests/current/worker_pool.test.js` covers equal results, the threshold, the pool size and aborts.

### Coverage summary internals

The [reference](../docs/services/data-access.md#coverage-summary) gives the operator's view of the coverage summary.

The summary bucket (`acs_coverage`, or `acs_coverage_uns` for the `uns` bucket) never expires and has 30-day shard groups. The bucket holds these measurements:

| Measurement | Field | Tags | One point per |
|---|---|---|---|
| `coverage` | `count` (integer) | `topLevelInstance` | Device per hour with data |
| `coverage_daily` | `count` (integer) | `topLevelInstance` | Device per local day (`CALENDAR_TIME_ZONE`) with data |
| `coverage_state` | Backfill marker | None | One point at time 0 |

The count rule is the same one `POST v1/series` uses on raw data: every point of the `value` field counts, except birth metadata (`Schema_UUID:s` and `Instance_UUID:s`). Each series is counted on its own and the counts are summed per device. Device names are not stored, because a renamed device would split its series.

On every start, Data Access:

1. Creates the bucket if the bucket is missing.
2. Creates the InfluxDB task if the task is missing, or replaces the task's Flux if the Flux differs from the version this image ships.
3. Starts the backfill and schedules the daily repair.

The task runs as the owner of `INFLUXDB_TOKEN`, and an inactive task is left inactive. If InfluxDB is unreachable, Data Access retries with backoff and the series route counts raw data meanwhile. The `uns` summary waits, retrying, until the UNS historian has created the `uns` bucket.

The task runs every hour at 5 minutes past. Each run recounts the last `COVERAGE_RECOUNT_HOURS` (6) closed hours and overwrites them. The run then rewrites the daily sums for the days those hours touch. A recount writes 0 for an hour or day the summary holds that no longer has any raw data, and reads skip zeros.

The **backfill** summarises one local day at a time, from today backwards. After each day the backfill writes the marker, so a restart resumes where it stopped and a day that failed runs again. A day too large to count in one query is counted an hour at a time and then summed. The marker records the calendar time zone. A marker with another zone (or a newer count rule, or a new `COVERAGE_REBUILD` value) starts the backfill again from today, and while the marker names another zone the read path does not use the summary. A marker written before the zone was recorded counts as `Europe/London`, so an upgrade with the default zone does not rebuild. Each rebuilt day writes 0 over the old zone's daily points inside it.

The backfill never looks up the oldest raw point, because that query reads every series over the whole history. Instead, when a day has no data, the backfill looks for the newest data in the 30 days below that day, with one `last()` query that InfluxDB runs in its storage engine. If the query finds data, the backfill jumps to that day. If not, the backfill skips the 30 days and looks in the next 30. The backfill stops after `COVERAGE_BACKFILL_EMPTY_DAYS` (365) empty days in a row below the oldest data it has found, or when it reaches `COVERAGE_BACKFILL_FROM` or `COVERAGE_MIN_TIME`. Each backfill query covers one day or 30 days, so its cost does not grow with the length of the history.

The backfill runs one query at a time, outside the series route's limiter. After each day, the backfill waits at least as long as that day took (and at least `COVERAGE_PAUSE_MS`), so the backfill uses no more than half of one query slot. Each backfill or repair query has a time limit (`COVERAGE_TIMEOUT_MS`), after which Data Access closes the connection so InfluxDB can cancel the query. A day counted hour by hour must finish within three times `COVERAGE_TIMEOUT_MS` in total, or the backfill gives the day up and tries again later.

The **daily repair** runs at 03:00 local time and re-summarises the last `COVERAGE_REPAIR_DAYS` (7) full days, to catch store-and-forward data that arrived after the task's recount.

When `count` is requested at `1h`, `6h`, `1d` or `1w` and the summary is ready, the series route reads the summary like this:

- `1h` and `6h` read `coverage`. `1d` and `1w` read `coverage_daily` for whole days, and `coverage` for part-days at the edges of the window.
- The hours after the newest summarised hour come from raw data.
- Hours older than the backfill marker come from raw data if all the raw parts fit within 14 days, and are otherwise listed in `pending`. The same rule applies after a backfill that stopped on a run of empty days, so everything below `backfill.backfilledTo` is read from raw data or listed in `pending`, never as zero from the summary. Only a backfill that reached `COVERAGE_BACKFILL_FROM` or `COVERAGE_MIN_TIME` covers all older time.
- The summary has nothing finer than an hour, so the part-hour at a window edge comes from raw data. Counts never include time outside the window, and they match raw counts.

If two replicas run, both backfill. The writes are idempotent, so the second backfill costs only duplicate work. If both replicas create the task at once, each start keeps the oldest task and deletes the others.

### Minute rollup internals

The [reference](../docs/services/data-access.md#minute-rollups) gives the operator's view. `Rollup` (`lib/rollup-service.js`) is a subclass of `Coverage`: it reuses the provisioning, the marker-driven backfill with its emptiness probes, the retries and the daily repair, and changes the bucket, the task, the chunks and the read state. `lib/rollup.js` holds the Flux and the planning and does no I/O.

The rollup bucket (`acs_rollup`, or `acs_rollup_uns`) takes the raw bucket's retention, with 30-day shard groups when that is for ever and InfluxDB's default for the retention otherwise. Each rollup point has the raw series' measurement and every tag, `_time` at the start of its UTC minute, and the fields `count` (integer, every type) and `sum` (the sum in the raw type for numbers, or the number of true points for booleans). The marker is measurement `rollup_state`, written at the current time so that it is inside the bucket's retention, and the newest one counts. It has the coverage marker's fields (no zone, because minutes do not depend on it) plus `rolled_to`.

The task and every chunk use one Flux stream (`rollup_stream`): three `from()` reads with the coverage summary's raw filters, each straight into `aggregateWindow(every: 1m)`, so InfluxDB works each minute out in its storage engine (`ReadWindowAggregateByTime` in the query profile), then `set()` names the field and `to()` writes every string column as a tag. Rolling a minute up again overwrites its points. Inside a task `now()` is the scheduled time, so a run scheduled at `t` rolls up `[t - 15m, t)`, or `[t - 6h, t)` at the top of the hour (`run_interval`).

Reads take whole minutes from the rollups only inside `[covered_from, rolled_to)`. `covered_from` is the backfill marker, as for the coverage summary. `rolled_to` starts at the minute the backfill started, and `Rollup#refresh` moves it on every minute over the intervals of successful task runs that join it (`advance`). A hole older than 2 hours, which the hourly run cannot reach, is rolled up by Data Access an hour at a time (`fill_gap`). Marker writes go through one chain and merge with the marker held (`merge_state`), so the backfill and the refresh never undo each other.

The backfill rolls up one local day at a time, newest first, an hour per query. Every backfill, repair and catch-up query of both stores goes through one `Lane`, which holds the lane for a pause at least as long as the query, so all rollup work together uses at most half of one query slot. The repair runs at 04:00 local time, an hour after the coverage repair. After the last 7 full days it compares raw and rolled-up counts per hour in older days (`check_script`) and rolls up the hours with late data: every night for days up to 30 days old, and every 30 days for each older day (`check_chunks`).

In `SeriesReader#run`, `with_rollups` splits each device group into a rollup half and a raw half (`split_rollup`) for steps of `1m` or more. The halves become ordinary queries (`count_query` and `mean_query` with `rollup: true` add up `count` and `sum` instead of counting and summing `value`) through `query_rows`, so they share the fair queue, shared answers and the request log, and `shape_counts` and `shape_means` add the rows of both halves into the same buckets. With the coverage summary in use, only the raw parts of its plan are split.

`tests/current/rollup.test.js` covers provisioning, the Flux, the backfill order, pacing and resume, the marker and the task-run follower. `tests/current/rollup_reads.test.js` runs the chunk Flux and `SeriesReader` against an in-memory Flux model (`tests/support/flux-model.js`) and checks that rollups plus raw data equal raw data at every step. `tests/influx/rollup.influx.test.js` runs the same checks against a real InfluxDB 2.x and is not part of `npm test` (see the file for how to run it).

## Develop

Read [the development guide](../docs/development/README.md) for the shared setup. The service depends on the shared libraries through `file:../lib/js-*` paths. CI installs with Node 22 and npm 11.6.0, because the npm that ships with Node 22 fails on `file:` dependencies. The GSSAPI module needs the Kerberos headers (`libkrb5-dev` on Debian and Ubuntu).

```bash
npm install -g npm@11.6.0
cd acs-data-access
npm install --save=false --install-links
```

The entry point is `bin/api.js`, which builds the collaborators and starts them. To run the service outside the cluster, you need a reachable ConfigDB, Auth, Directory and InfluxDB, a keytab and the variables in [Configuration](#configuration).

`make` targets come from `mk/acs.js.mk`, and the image builds from `Dockerfile` on the `acs-base` JS build and run images.

## Test

```bash
cd acs-data-access
npm test
```

`npm test` runs `vitest run ./tests/current`. The tests replay recorded ConfigDB and Auth histories through the real handlers. The tests then compare what clients see against golden files in `tests/current/__snapshots__`, so a change that alters an answer fails. CI runs the tests on pull requests into `dev` and `main` that change `acs-data-access/`, `lib/js-*/` or the workflow file (`.github/workflows/data-access-tests.yaml`).

## Related

- [Briefcase exporter](../docs/services/briefcase.md)
- [Change-notify API](../docs/reference/notify-v2.md)

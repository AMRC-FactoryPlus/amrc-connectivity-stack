# Data Access

The Data Access service defines, finds and downloads datasets of device history for the Admin's Datasets pages and other API callers. This README is for contributors. Operators and API users should start at the [Data Access reference](../docs/services/data-access.md) and the [Use datasets](../docs/guides/data/use-datasets.md) guide.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-data-access` |
| Helm values key | `dataAccess` in `deploy/values.yaml` |
| Factory+ service | `Data Access service` (`06cee697-29d3-4972-9479-bc392e24946e`) |

## What Data Access does

Data Access is a stateless WebAPI service. A dataset's definition and metadata live in ConfigDB, under the structural and metadata applications listed below, and its data lives in the InfluxDB buckets the historians write (`default` for the Sparkplug historian, `uns` for the UNS historian). Data Access keeps an in-memory index of every dataset, fed by ConfigDB change notifications, and answers its read routes from that index.

On start it also:

- makes a default `UNS device` dataset for every device with an ISA-95 placement (`lib/default-datasets.js`), when the site has a `uns` bucket
- creates and maintains the coverage summary buckets and InfluxDB tasks (`lib/coverage.js`, `lib/coverage-service.js`)
- serves the change-notify API on `/notify/v2` (`lib/notify.js`)

The routes, permissions, limits and Helm settings are documented in the [reference](../docs/services/data-access.md). The rest of this README covers what a contributor needs on top of that.

## Configuration

The chart template is `deploy/templates/data-access/data-access.yaml`. The service reads these environment variables (`bin/api.js`):

| Variable | Set by the chart | Meaning |
|---|---|---|
| `INFLUXDB_URL`, `INFLUXDB_ORG`, `INFLUXDB_TOKEN` | Yes | The InfluxDB the historians write. The token is the InfluxDB admin token from the `influxdb-auth` Secret |
| `INFLUXDB_BUCKET` | Yes, `default` | The Sparkplug historian's bucket (the `sparkplug` store) |
| `INFLUXDB_UNS_BUCKET` | `uns`, only when `historians.uns.enabled` | The UNS historian's bucket (the `uns` store). Without it the UNS kinds answer `503 uns_unavailable` and no default datasets are made |
| `COVERAGE_*` | Most, from `dataAccess.coverage` | Coverage summary settings, see the reference |
| `SERIES_*` | Yes, from `dataAccess.series` | Series route limits, see the reference |
| `WRITE_WAIT_MS` | No | How long a write waits for the index to show it, default 2000 |
| `REALM`, `HOSTNAME`, `SERVER_KEYTAB`, `CLIENT_KEYTAB`, `PORT`, `DIRECTORY_URL`, `ROOT_PRINCIPAL`, `VERBOSE`, `OIDC_DISCOVERY_URL` | Yes | The standard ACS service settings used by `RxClient` and `WebAPI` |

## Interfaces

- HTTP routes under `/v1`, and `POST /token`. See the [reference](../docs/services/data-access.md#http-api-v1).
- Change-notify resources on `/notify/v2`. See the [reference](../docs/services/data-access.md#notify-interface).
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

The five metadata applications marked * are left out of `App` in `lib/constants.js` on purpose, because an edit to an invalid dataset deletes the dataset's entries in every application listed in `App`, and these must survive that. The three the service writes are under `Metadata` instead. They are members of `Dataset metadata`, so `v1/metadata` passes them through. The Admin writes `Recording in progress` straight to ConfigDB, and `Release policy` holds the terms a `Published` dataset is released under (its ConfigSchema is in the dump).

Every grant to the `Principal` class must live in `acs-service-setup/dumps/everyone.yaml`. Each dump file loads on its own and a dump load replaces every grant of each principal it names, so a second file that granted to `Principal` would remove the first file's grants on every run. For the same reason the Dataset manager holds `Read i3X objects` directly rather than through the `Device data` composite, so it never loses it part way through a dump load. The role is a subclass of `Principal`, because Auth treats only subclasses of `Principal` as groups.

### Reads after writes

The read routes answer from the in-memory index (the dataset map, names, metadata and functional classes), which `lib/dataflow.js` updates from ConfigDB notifications a few milliseconds after each write. The functional classes come from a `watch_member_members` of `Functional dataset group`, so a dataset in a subclass of a functional class is reported in both. Every route that writes calls `DataFlow.caught_up` and waits, up to `WRITE_WAIT_MS`, until the index holds what it wrote. `parts` is not in the index, because `GET v1/metadata/:uuid` asks ConfigDB for the dataset's subclasses on every read (`DataFlow.allowed_dataset_parts`).

### Series queries and the InfluxDB storage engine

`POST v1/series` (`lib/series.js`, `lib/series-reader.js`, `lib/series-query.js`) is written so that InfluxDB does as much work as possible in its storage engine, where it is fast.

InfluxDB limits time in its storage engine only through the `range` of a query. A `_time` test in a filter runs in Flux, and one query over several windows needs that test, so InfluxDB would then read every raw point between the first window and the last. So the route reads each window of a dataset device with its own query, for counts, means and last times alike, and the part-hours that a count reads from raw data at the two edges of a window are read the same way.

One query per window means more queries, so each request has a budget. Of each kind (counts, means, last times), a request makes at most 100 queries, or one per window set if it has more window sets than that, and a request that reads two stores gives each store half. When the windows do not all fit, the window sets with the fewest windows are split first, and the windows left over are read together in one query with a `_time` filter. That query is correct but slower, because it reads raw points. Devices of a dataset that share the same windows run as one set of queries, so the 100 window-set limit bounds the queries one request makes.

InfluxDB works out each bucket of a `mean` in its storage engine, for any number of metrics in one request. This needs every part of the metric filter to be a test that storage can run. A test of a tag against the empty string is not one, so a metric at the device root is matched with `not exists r.path`. The storage engine has no sum of booleans, so the mean of a boolean metric is its number of true points over its number of points, which storage can work out as two counts.

Two cases still read raw points and are slower: windows that do not fit the budget, and a `mean` (or a `count` that reads raw data) at `1d` or `1w`, because those steps follow the calendar in `Europe/London` and InfluxDB makes windows in storage only in UTC.

InfluxDB reports a query that fails after it has begun to answer inside the result, as a table with the columns `error` and `reference`. The route reads that table as a failure, so a query that does not finish never answers `200`. The series route's InfluxDB client waits 5 seconds longer than `SERIES_QUERY_TIMEOUT_MS`, because InfluxDB sends an aggregate's rows only when it has them all and the client's own default timeout would otherwise end slow queries first.

### Coverage summary internals

The operator view is in the [reference](../docs/services/data-access.md#coverage-summary). This is how it works.

The summary bucket (`acs_coverage`, or `acs_coverage_uns` for the `uns` bucket) never expires and has 30-day shard groups. It holds:

| Measurement | Field | Tags | One point per |
|---|---|---|---|
| `coverage` | `count` (integer) | `topLevelInstance` | Device per hour with data |
| `coverage_daily` | `count` (integer) | `topLevelInstance` | Device per `Europe/London` day with data |
| `coverage_state` | Backfill marker | None | One point at time 0 |

The count rule is the same one `POST v1/series` uses on raw data, so every point of the `value` field counts, except birth metadata (`Schema_UUID:s` and `Instance_UUID:s`). Each series is counted on its own and the counts are summed per device. Device names are not stored, because a renamed device would split its series.

On every start Data Access creates the bucket if it is missing, creates the InfluxDB task if it is missing or replaces its Flux if it differs from the version this image ships, then starts the backfill and schedules the daily repair. The task runs as the owner of `INFLUXDB_TOKEN`, and an inactive task is left inactive. If InfluxDB is unreachable, Data Access retries with backoff and the series route counts raw data meanwhile. The `uns` summary waits, retrying, until the UNS historian has created the `uns` bucket.

The task runs every hour at 5 minutes past. Each run recounts the last `COVERAGE_RECOUNT_HOURS` (6) closed hours and overwrites them, then rewrites the daily sums for the days those hours touch. A recount writes 0 for an hour or day the summary holds that no longer has any raw data, and reads skip zeros.

The **backfill** summarises one `Europe/London` day at a time, from today backwards. After each day it writes the marker, so a restart resumes where it stopped and a day that failed runs again. A day too large to count in one query is counted an hour at a time and then summed. The backfill never looks up the oldest raw point, because that query reads every series over the whole history. Instead, when a day has no data, it looks for the newest data in the 30 days below that day with one `last()` query that InfluxDB runs in its storage engine. If it finds data it jumps to that day, and if not it skips the 30 days and looks in the next 30. It stops after `COVERAGE_BACKFILL_EMPTY_DAYS` (365) empty days in a row below the oldest data it has found, or when it reaches `COVERAGE_BACKFILL_FROM` or `COVERAGE_MIN_TIME`. So every backfill query covers one day or 30 days, and its cost does not grow with the length of the history.

The backfill runs one query at a time, outside the series route's limiter, and waits after each day at least as long as that day took (and at least `COVERAGE_PAUSE_MS`), so it uses no more than half of one query slot. Each backfill or repair query has a time limit (`COVERAGE_TIMEOUT_MS`), after which Data Access closes the connection so InfluxDB can cancel the query. A day counted hour by hour must finish within three times `COVERAGE_TIMEOUT_MS` in total, or the backfill gives it up and tries again later.

The **daily repair** runs at 03:00 `Europe/London` and re-summarises the last `COVERAGE_REPAIR_DAYS` (7) full days, to catch store-and-forward data that arrived after the task's recount.

When `count` is requested at `1h`, `6h`, `1d` or `1w` and the summary is ready, the series route reads it like this:

- `1h` and `6h` read `coverage`. `1d` and `1w` read `coverage_daily` for whole days, and `coverage` for part-days at the edges of the window.
- The hours after the newest summarised hour come from raw data.
- Hours older than the backfill marker come from raw data if all the raw parts fit within 14 days, and are otherwise listed in `pending`. This also applies after a backfill that stopped on a run of empty days, so everything below `backfill.backfilledTo` is read from raw data or listed in `pending`, never as zero from the summary. Only a backfill that reached `COVERAGE_BACKFILL_FROM` or `COVERAGE_MIN_TIME` covers all older time.
- The summary has nothing finer than an hour, so the part-hour at a window edge comes from raw data. Counts never include time outside the window, and they match raw counts.

If two replicas run, both backfill. The writes are idempotent, so this costs only duplicate work, and if both create the task at once, each start keeps the oldest task and deletes the others.

## Develop

Read [the development guide](../docs/development/README.md) for the shared setup. The service depends on the shared libraries through `file:../lib/js-*` paths. CI installs with Node 22 and npm 11.6.0, because the npm that ships with Node 22 fails on `file:` dependencies, and the GSSAPI module needs the Kerberos headers (`libkrb5-dev` on Debian and Ubuntu).

```bash
npm install -g npm@11.6.0
cd acs-data-access
npm install --save=false --install-links
```

The entry point is `bin/api.js`, which builds the collaborators and starts them. To run it outside the cluster you need a reachable ConfigDB, Auth, Directory and InfluxDB, a keytab and the variables in [Configuration](#configuration).

`make` targets come from `mk/acs.js.mk`, and the image builds from `Dockerfile` on the `acs-base` JS build and run images.

## Test

```bash
cd acs-data-access
npm test
```

`npm test` runs `vitest run ./tests/current`. The tests replay recorded ConfigDB and Auth histories through the real handlers and compare what clients see against golden files in `tests/current/__snapshots__`, so a change that alters an answer fails. CI runs them on every pull request that touches `acs-data-access/` or `lib/js-*/` (`.github/workflows/data-access-tests.yaml`).

## Related

- [Data Access reference](../docs/services/data-access.md)
- [Use datasets](../docs/guides/data/use-datasets.md)
- [Briefcase exporter](../docs/services/briefcase.md)
- [Change-notify API](../docs/reference/notify-v2.md)

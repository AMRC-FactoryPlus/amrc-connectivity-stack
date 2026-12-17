# i3X service

The i3X service serves ACS devices, their current values and their history through the [i3X 1.0](https://github.com/cesmii/i3X) REST and Server-Sent Events API. Tools outside Factory+ can then read ACS data without learning Sparkplug, MQTT or the Factory+ service APIs.

Operators and i3X client developers start at the [i3X reference](../docs/services/i3x.md). The [technical design](docs/design.md) explains how the service works inside.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | TypeScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-i3x` |
| Helm values key | `i3x` in `deploy/values.yaml` (on by default) |
| Factory+ service | `i3X REST API` (`018854a1-a312-46d3-b904-c274b59088c7`) |

## What the i3X service does

The service is read-only and builds an object tree from ConfigDB. Each device's origin map gives the device's type and metrics, its ISA-95 placement gives its place in the hierarchy, and its General Information gives its name.

The service keeps the tree in an embedded SQLite database, so with `i3x.persistence.enabled` on (the default) a restart serves the stored tree at once and then catches up with ConfigDB.

Current values come from the UNS over MQTT. History, and any value the service has not heard since it started, comes from the `uns` InfluxDB bucket that the UNS historian writes. A device therefore appears in i3X only when the device is on the UNS, which needs an ISA-95 placement.

Each caller sees only the objects their grants of `Read i3X objects` allow. `Read i3X objects` is a permission in the `i3X permission` group, and a grant on an ISA-95 node covers every device under the node. The reference explains [who sees what](../docs/services/i3x.md#who-sees-what) and lists [where ACS differs from i3X 1.0](../docs/services/i3x.md#differences-from-i3x-10).

The source is in `bin/` and `lib/` and compiles to `dist/`:

| File | Does |
|---|---|
| `bin/api.ts` | Entry point. Reads the environment and wires the parts together |
| `lib/routes.ts`, `lib/api-v1.ts`, `lib/middleware/envelope.ts` | The i3X routes under `/v1` and the i3X response envelope |
| `lib/store.ts` | The SQLite database that holds the object tree and last values |
| `lib/sync.ts`, `lib/object-tree.ts` | Keep the tree in step with ConfigDB |
| `lib/value-cache.ts`, `lib/watchdog.ts` | Follow the UNS over MQTT, and exit when it stalls |
| `lib/history.ts` | Turn value and history requests into InfluxDB queries |
| `lib/subscriptions.ts`, `lib/sse-stream.ts` | Subscriptions, by Server-Sent Events or by polling |
| `lib/access.ts`, `lib/isa95.ts`, `lib/placements.ts` | Which objects each caller may see |
| `lib/mapping.ts`, `lib/quality.ts`, `lib/eng-units.ts` | Translate Factory+ data into i3X objects, qualities and units |

## Configuration

The chart template is `deploy/templates/i3x/i3x.yaml`. The template fails the install when `historians.uns.enabled` is false, because i3X reads history from the UNS historian's bucket.

With `i3x.persistence.enabled` on (the default), the SQLite database is on the `i3x-data` claim. With persistence off, the database is on an `emptyDir`, so every new pod syncs from scratch. The [reference](../docs/services/i3x.md#configuration) lists the Helm values operators change, and `deploy/values.yaml` has the rest with a comment on each.

The service reads these environment variables (`bin/api.ts`):

| Variable | Set by the chart to | Meaning |
|---|---|---|
| `INFLUX_URL`, `INFLUX_ORG`, `INFLUX_BUCKET`, `INFLUX_TOKEN` | The ACS InfluxDB, `default`, `uns` and the `influxdb-auth` Secret | Where history comes from |
| `I3X_NAMESPACE_NAME`, `I3X_NAMESPACE_URI` | `acs.organisation`, and `i3x.namespaceUri` or `https://<acs.baseUrl>/i3x` | The i3X namespace |
| `I3X_DB_PATH` | `/data/i3x.db` | The SQLite database |
| `I3X_SUBSCRIPTION_TTL` | `300000` | Milliseconds before an unused subscription is dropped |
| `I3X_SUBSCRIPTION_QUEUE_MAX` | Not set (default `10000`) | The most updates a subscription queues for a client. When the queue is full the oldest is dropped |
| `I3X_CATCHUP_MARGIN_MS`, `I3X_CATCHUP_MAX_GAP_MS`, `I3X_INFLUX_REFRESH_MS` | `i3x.catchUp.*` | How stored values catch up from InfluxDB after a restart or MQTT reconnect |
| `I3X_MAX_DEPTH_CAP` | Not set (default `0`, no cap) | A cap on `maxDepth` in value reads |
| `I3X_DB_CACHE_MB` | Not set (default `64`) | The SQLite page cache, in MiB |
| `I3X_INFLUX_CONCURRENCY` | Not set (default `4`) | The most InfluxDB queries in flight at once |
| `I3X_HISTORY_MAX_VALUES`, `I3X_HISTORY_MAX_RANGE_MS` | `i3x.history.maxValues`, `i3x.history.maxRangeMs` | The most values one history request returns for each element (default 10,000), and the longest range it reads (default 7 days) |
| `I3X_HISTORY_QUEUE_MAX` | `i3x.history.maxQueued` | History queries that may wait for an InfluxDB query slot before a history request is refused with 503 (default 256) |
| `I3X_HISTORY_PLAN_CHUNK` | `i3x.history.planChunk` | Elements one history count query counts before a request is read (default 20) |
| `I3X_ACL_TIMEOUT_MS` | Not set (default `10000`) | How long to wait for a caller's ACL from Auth |
| `I3X_STREAM_IDLE_MS` | Not set (default `60000`) | How long a streamed response waits for a slow client |
| `STALL_TIMEOUT`, `CONNECT_TIMEOUT` | `i3x.stallTimeout`, `i3x.connectTimeout` | Seconds before the service exits so Kubernetes restarts it, when the UNS goes quiet or MQTT cannot connect |
| `NODE_OPTIONS` | `--max-old-space-size=<i3x.maxHeapMB>` | The JavaScript heap cap |
| `PORT`, `HOSTNAME`, `REALM`, `CLIENT_KEYTAB`, `SERVER_KEYTAB`, `ROOT_PRINCIPAL`, `DIRECTORY_URL`, `VERBOSE`, `KRB5_CONFIG` | Set by the chart | The standard ACS service settings |

The chart also sets `I3X_STALE_THRESHOLD`, `LOG_LEVEL`, `SPARKPLUG_ADDRESS` and `DEVICE_UUID`, which the current code does not use.

The service signs in as `sv1i3x`. The service role reads ConfigDB and the Directory and is a UNS reader. The role comes from `acs-service-setup/dumps/i3x.yaml`, which also defines the `i3X permission` group.

## Interfaces

- HTTP API: the i3X 1.0 routes under `/v1`, at `i3x.<acs.baseUrl>`. The [reference](../docs/services/i3x.md#endpoints) lists them, and [Signing in](../docs/services/i3x.md#signing-in) covers authentication.
- ConfigDB: the service reads origin maps, schemas, ISA-95 placements and the ISA-95 and engineering unit vocabularies, and follows their changes.
- MQTT: the service subscribes to the UNS for current values.
- InfluxDB: the service reads the `uns` bucket.
- Auth: the service reads each caller's ACL for the `i3X permission` group, which holds `Read i3X objects`.
- The Admin: **Data > Data Explorer** and **Data > Live Activity** are i3X clients, and the dataset builder lists devices from i3X.

## Develop

Read the [contributor tutorial](../docs/development/README.md) for the shared setup first. The service needs Node.js 22, because it uses `node:sqlite`. Install the dependencies with npm 11.6.0 and `--install-links`, as [Testing ACS](../docs/development/testing.md#install-the-dependencies-first) explains:

```sh
npm install -g npm@11.6.0
cd acs-i3x
npm install --install-links
```

To run the service from a checkout against a test install:

1. Copy `.env.example` to `.env`.
2. Fill in the Directory URL, a username and password, the realm, the InfluxDB address and token, and the namespace. Set `INFLUX_BUCKET=uns`, which is the bucket the chart uses.
3. Run `npm run dev`, which compiles the TypeScript with `npm run build` and then runs `npm start`. `npm start` reads `.env` when it exists.

`lib/git-version.ts` is checked in with the revision `dev`, and the image build overwrites it.

To build and push an image of your change, follow [Build and push a service image](../docs/development/README.md#step-6-build-and-push-a-service-image) with `make -C acs-i3x`. The Makefile sets `k8s.deployment` to `i3x` for `make deploy`.

Check any change to the API against the i3X 1.0 specification. [`docs/to-improve.md`](docs/to-improve.md) records each known deviation and limitation, so update it when you add or remove one.

## Test

```sh
cd acs-i3x
npm test
```

`npm test` runs Jest over `test/`. The tests build the service's parts in memory with test data in place of ConfigDB, MQTT and InfluxDB, so they need no running services. `test/spec-1.0.test.ts` and `test/e2e.test.ts` check the HTTP responses against the specification. The `i3X tests` CI workflow runs them on pull requests that change `acs-i3x` or a `lib/js-*` library. Three tests measure event-loop stalls and WAL growth, which depend on the machine, so they are skipped unless `I3X_TIMING_TESTS=1` is set. Run them that way on your own machine when you change the store or the read paths:

```sh
I3X_TIMING_TESTS=1 npm test
```

`test/history-influx.test.ts` runs only when `I3X_TEST_INFLUX_URL` points at an InfluxDB 2.x. The comment at the top of the file shows how to start one in Docker.

`bench/` holds benchmarks for bulk current values, history and subscriptions against a real InfluxDB. [`bench/README.md`](bench/README.md) explains how to run them.

## Related

- [ISA-95 placement](../docs/services/isa95-placement.md), which decides where each device sits in the tree
- [Engineering units](../docs/services/engineering-units.md)

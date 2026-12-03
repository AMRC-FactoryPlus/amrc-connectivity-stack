# i3X benchmarks

The i3X benchmarks measure the i3X service's bulk value reads, long history reads and live subscriptions against a real InfluxDB, and compare two builds of the service. Use them when you change how `acs-i3x` reads values or history and need to show the effect on speed and memory.

The benchmarks run the real i3X routes (`routes.js` and `APIv1`) with a real `ObjectTree`, `ValueCache` and `History`. Only these parts are replaced:

- Factory+ sign-in, with a fixed principal
- the ConfigDB, with a synthetic fleet loaded through `ObjectTree.refreshFromSnapshot`
- MQTT, with UNS messages passed straight into `ValueCache.onUnsMessage` for the runs with a warm cache

The fleet in `dataset.mjs` follows the shape of a real device class and the tags that the Sparkplug historian in [`acs-ingest`](../../acs-ingest/README.md) writes (`acs-ingest/lib/ingest/sparkplug_historian.ex`). The header of `dataset.mjs` lists the edge cases the fleet includes, such as renamed devices and devices with no data.

## Files

| File | Purpose |
|---|---|
| `dataset.mjs` | The synthetic fleet: its configuration (origin maps) and its InfluxDB line protocol. The same input always gives the same fleet |
| `seed.mjs` | Writes the fleet into an InfluxDB bucket |
| `server.mjs` | Runs one i3X build (any compiled `dist/`) on a port |
| `run.mjs` | Starts the servers, sends the requests, records the figures and prints a table |
| `compare.mjs` | Sends the same requests to two servers and compares the response bodies byte for byte |
| `history.mjs` | Seeds one fast metric and measures a long history read. See [History benchmark](#history-benchmark) |
| `subscription-load.mjs` | Registers a large subscription while UNS messages arrive and measures the live stream. See [Subscription load benchmark](#subscription-load-benchmark) |

## Bulk current-value benchmark

The bulk current-value benchmark measures `POST /v1/objects/value`.

1. Start an InfluxDB 2.x container. The example uses 2.3.0:

   ```bash
   docker run -d --name i3xbulk-influx -p 58086:8086 \
     -e DOCKER_INFLUXDB_INIT_MODE=setup -e DOCKER_INFLUXDB_INIT_USERNAME=bench \
     -e DOCKER_INFLUXDB_INIT_PASSWORD=benchbench123 -e DOCKER_INFLUXDB_INIT_ORG=default \
     -e DOCKER_INFLUXDB_INIT_BUCKET=default -e DOCKER_INFLUXDB_INIT_ADMIN_TOKEN=bench-token \
     influxdb:2.3.0-alpine
   ```

2. Seed 2,000 devices, which is about 2.6 million points in 105,800 series:

   ```bash
   cd acs-i3x
   node bench/seed.mjs --bucket default --devices 2000 --points 24
   ```

3. Build your working copy, and build the code you want to compare against into a scratch folder. Set `BASE` to the Git ref of that code, for example `origin/dev`:

   ```bash
   BASE=origin/dev
   npx tsc -p .
   mkdir -p /tmp/i3x-before && git archive "$BASE" acs-i3x | tar -x -C /tmp/i3x-before
   ln -s "$PWD/node_modules" /tmp/i3x-before/acs-i3x/node_modules
   (cd /tmp/i3x-before/acs-i3x && npx tsc -p .)
   ```

4. Run the benchmark:

   ```bash
   node bench/run.mjs --build before=/tmp/i3x-before/acs-i3x/dist --build after=./dist \
     --sizes 1,100,500,1000,2000 --runs 5 --warm 0,1 --out bench-results.json
   ```

On the macOS host, a build that opens one connection per Flux query fails sooner than it would in a pod (`ECONNRESET`, `EADDRNOTAVAIL`), because those connections go through Docker Desktop's port proxy and the macOS port range. In a container the path is plain Linux TCP and standard output is a pipe, as in Kubernetes. So on macOS, run the servers in a Linux container on the same Docker network as InfluxDB:

```bash
docker network create i3xbulk-net
docker network connect i3xbulk-net i3xbulk-influx
node bench/run.mjs --docker-network i3xbulk-net \
  --build before=/tmp/i3x-before/acs-i3x/dist --build after=./dist \
  --sizes 1,100,500,1000,2000 --runs 5 --warm 0,1 --out bench-results.json
```

To measure a request for a few fields of wide devices, seed a separate bucket with `--wide` extra tags for each device, and ask for the first `--fields` leaves of each device:

```bash
node bench/seed.mjs --bucket wide --devices 200 --points 4 --wide 1000
node bench/run.mjs --bucket wide --devices 200 --wide 1000 --fields 1 \
  --build before=/tmp/i3x-before/acs-i3x/dist --build after=./dist \
  --sizes 1,10,100,200 --runs 5 --warm 0
```

### Check that two builds give the same answers

```bash
node bench/server.mjs --dist ./dist --port 58101 &
node bench/server.mjs --dist /tmp/i3x-before/acs-i3x/dist --port 58102 &
node bench/compare.mjs --a http://127.0.0.1:58102 --b http://127.0.0.1:58101
```

For a part-warm cache, start both servers with the same warm fraction and UNS timestamp, for example `--warm 0.5 --uns-time 2026-09-30T18:00:00.000Z`, and run `compare.mjs` again.

The equivalence test in the test suite runs against the same InfluxDB, and creates and deletes its own bucket:

```bash
I3X_TEST_INFLUX_URL=http://127.0.0.1:58086 npm test -- history-influx
```

### Things to know

- `run.mjs` asks for the first N devices with `maxDepth: 0`, so every leaf of each device is read.
- Without `--docker-network`, the server's standard output goes to a file. Node writes files synchronously, as it writes pipes on Linux, so the cost of logging shows up as it does in a pod. On macOS, pipe writes are asynchronous, which would hide that cost.
- A build that opens one HTTP connection per Flux query can run out of local ports at a few thousand queries a second (`connect ETIMEDOUT`). Such a build can hit the InfluxDB client's 10-second query timeout (`Request timed out`). InfluxDB 2.x also refuses queries beyond its default limits of 1,024 running and 1,024 queued (`queue length exceeded`), and the ACS chart does not change those limits. `run.mjs` waits `--cooldown` seconds (default 35, longer than the 30-second macOS TIME_WAIT) after any run that sent more than 1,000 queries.

### Clean up

```bash
docker rm -f i3xbulk-influx i3xbulk-srv
docker network rm i3xbulk-net
```

## History benchmark

`history.mjs` measures one long history read: a single metric at 25 Hz for 24 hours (2,160,000 points), asked for whole through `POST /v1/objects/history`. The script runs the real routes and `History` from each build against a real InfluxDB, with a one-leaf object tree in place of the ConfigDB. For each request it records the time to the first byte of the body, the total time, the bytes sent and the server's peak resident memory.

1. Start InfluxDB as above, but on port 58087, which is the script's default (`--influx` changes it).
2. Seed the `history` bucket:

   ```bash
   node bench/history.mjs --seed --influx http://127.0.0.1:58087 --hours 24 --hz 25
   ```

3. Build the code to compare against as above, then run both builds:

   ```bash
   node bench/history.mjs --influx http://127.0.0.1:58087 \
     --build before=/tmp/i3x-before/acs-i3x/dist --build after=./dist --runs 3
   ```

Add `--gzip 0` to ask for a response without compression. `--get` uses `GET /v1/objects/:elementId/history` instead, which i3X 1.0 does not define, so only use it against a build that still has that route.

## Subscription load benchmark

`subscription-load.mjs` checks that live values keep flowing on a server-sent events (SSE) stream while a large subscription is registered, the way the i3X Explorer registers one. The script needs no InfluxDB, because a fake History streams synthetic points. The results therefore leave out the cost of Flux and of parsing its CSV. The server runs in a child process with the real routes, `ObjectTree`, `ValueCache` and `SubscriptionManager` on a SQLite file, and UNS messages go straight into `ValueCache.onUnsMessage`.

The tree is 700 ordinary devices plus two busy devices with 240 extra metrics each, about 24,000 objects in all. The stream watches one ordinary device from the start. At 10 seconds the script registers both busy devices at `maxDepth: 0` and each of their leaves at `maxDepth: 1`, reads the leaves' values, reads an hour of history for every leaf (16 requests at a time) and lists every object, all with `Accept-Encoding: br, gzip, deflate`.

```bash
npm run bench:subscriptions -- --hist-points 30000
```

The script compiles the service first. The output shows the server's event-loop delay, the longest gap between SSE events, how old the newest value is when each read of the stream arrives (for each second from the burst), the stream's events per second and any process warnings. `--json out.json` writes the full timeline, and the header of the script lists the other options.

## Related

- [`acs-i3x` design](../docs/design.md): how values, history and subscriptions work, with the measured figures
- [i3X service](../../docs/services/i3x.md)
- [Testing](../../docs/development/testing.md)

# ACS Ingest

`acs-ingest` is the Elixir service that stores and republishes device data: it runs the Sparkplug historian, the UNS ingester and the UNS historian as parts of one pod. This README is for contributors who change the service, and for operators who need to know what each part does and how to tune it.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | Elixir |
| Image | `ghcr.io/amrc-factoryplus/acs-ingest` |
| Helm values key | `ingest`, `historians.sparkplug`, `historians.uns` and `unsIngesters.sparkplug` in `deploy/values.yaml` |
| Factory+ service | None. It is a client of the Directory, ConfigDB, Auth and MQTT broker |

## What ACS Ingest does

The service has three parts, and each one is switched on by its own Helm value:

| Part | Helm value | What it does | Signs in as |
|---|---|---|---|
| Sparkplug historian | `historians.sparkplug.enabled` | Writes Sparkplug device data to the InfluxDB `default` bucket | `sv1warehouse` |
| UNS ingester | `unsIngesters.sparkplug.enabled` | Turns Sparkplug device data into UNS messages under `UNS/v1` and publishes them | `sv1sparkplugingester` |
| UNS historian | `historians.uns.enabled` | Writes the messages under `UNS/v1` to the InfluxDB `uns` bucket | `sv1historianuns` |

All three are on by default, and the chart runs the `acs-ingest` Deployment if any of them is on. The i3X service reads history from the `uns` bucket, so leave the UNS historian on while `i3x.enabled` is on. [Data and the UNS](../docs/concepts/data-and-the-uns.md) explains how the Sparkplug data, the UNS and the two buckets fit together.

Each part has its own Factory+ client ([`lib/ex-service-client`](../lib/ex-service-client)) with its own MQTT connection and keytab, so each signs in as its own principal.

- The Sparkplug historian and the UNS ingester each read Sparkplug through `Ingest.Sparkplug`, which keeps each edge node's birth certificates, asks a device it does not know to send a new birth, and resolves each data message against the birth. `Ingest.SparkplugHistorian` turns the result into InfluxDB points and `Ingest.UnsIngester` turns it into UNS messages.
- The UNS historian reads through `Ingest.Uns`, which spreads the messages across workers by topic, and `Ingest.UnsHistorian` turns them into points.
- Each historian writes through its own `Ingest.Writer`, which batches points and keeps them in a buffer while InfluxDB is slow or down. When the buffer is full the oldest points are dropped. The two writers share one HTTP connection pool.
- Each part has an `Ingest.StallMonitor`, which restarts that part's Factory+ client when messages stop arriving or the MQTT connection stays down. If two restarts do not help, the service stops so that Kubernetes restarts the pod.

When Kubernetes stops the pod, each writer writes the points it holds before the service exits.

When the UNS historian is on, an init container called `create-bucket` creates the `uns` bucket (with no retention limit) if it is missing, and maps it to the InfluxDB v1 database `uns` with retention policy `uns`, so that InfluxQL clients can read it.

## Configuration

### Helm values

| Value | Default | Meaning |
|---|---|---|
| `ingest.logLevel` | `info` | The minimum log level: `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent` |
| `ingest.image.repository` | `acs-ingest` | The image |
| `historians.sparkplug.batchSize`, `historians.uns.batchSize` | `5000` | Points per write to InfluxDB |
| `historians.sparkplug.flushInterval`, `historians.uns.flushInterval` | `10000` | Write what the buffer holds after this many milliseconds, even if the batch is not full |
| `stallTimeout` under each part | `600` | Seconds without a message, once data has started, before the part's client restarts. `0` turns the check off |
| `connectTimeout` under each part | `300` | Seconds without a subscribed MQTT connection before the part's client restarts. `0` turns the check off |

The comments in `deploy/values.yaml` explain when to change the two timeouts.

### Environment variables

The service reads its configuration from the environment when it starts. `Ingest.Config` (`lib/ingest/config.ex`) documents every variable. Shared variables have plain names, and a part's own variables start with the part's name: `SPARKPLUG_HISTORIAN`, `UNS_INGESTER` or `UNS_HISTORIAN`. An empty value counts as unset.

| Variable | Default | Meaning |
|---|---|---|
| `<PART>` | Off | `true` turns the part on. At least one part must be on |
| `<PART>_KEYTAB` | Required for each part that is on | The keytab of the part's principal |
| `DIRECTORY_URL` | Required | The Directory URL |
| `MQTT_URL`, `CONFIGDB_URL`, `AUTHN_URL` | Found through the Directory | Set these to skip the Directory lookup for that service |
| `KRB5_CONFIG` | The system file | The Kerberos configuration, which names the KDC |
| `INFLUX_URL`, `INFLUX_ORG`, `INFLUX_TOKEN` | Required when a historian is on | Where to write and how to sign in |
| `<PART>_BUCKET` | `default` for the Sparkplug historian, `uns` for the UNS historian | The bucket to write to |
| `<PART>_BATCH_SIZE` | `5000` | Points per write |
| `<PART>_FLUSH_INTERVAL` | `1000` | Milliseconds between writes of a part-full batch. The chart sets `10000` |
| `<PART>_BUFFER_LIMIT` | `100000` | The most points a writer holds. It must be at least the batch size |
| `<PART>_STALL_TIMEOUT` | `600` | Seconds, as for `stallTimeout` |
| `<PART>_CONNECT_TIMEOUT` | `300` | Seconds, as for `connectTimeout` |
| `LOG_LEVEL` | `info` | As for `ingest.logLevel` |

If a variable is missing or not valid, the service does not start and its log names the variable.

The chart mounts three keytabs: `sv1warehouse` from the `krb5-keytabs` Secret, `client` from `uns-ingester-sparkplug-keytabs` and `client` from `historian-uns-keytabs`.

## Develop

The project pins Elixir 1.20.5 on OTP 29 (Erlang 29.1.2) in `.tool-versions`. It depends on [`lib/ex-sparkplug`](../lib/ex-sparkplug), [`lib/ex-service-client`](../lib/ex-service-client) and [`lib/erl-kerlberos`](../lib/erl-kerlberos/FORK.md) through path dependencies.

The code is in `lib/ingest/`. `application.ex` reads the configuration from `config.ex` and starts each part that is on, and `part.ex` is the supervisor for one part: its stall monitor, its Factory+ client and the processes that work on that client. `js.ex` copies the few JavaScript rules for truth and string conversion that the data format depends on, so the stored values match what Node.js services write.

To run the service on your computer against a test install, give it a `krb5.conf` that names the install's KDC, and set the environment for the parts you want:

```bash
KRB5_CONFIG=/path/to/krb5.conf \
DIRECTORY_URL=https://directory.acs.example.com/ \
SPARKPLUG_HISTORIAN=true \
SPARKPLUG_HISTORIAN_KEYTAB=/path/to/sv1warehouse.keytab \
INFLUX_URL=https://influxdb.acs.example.com INFLUX_ORG=default INFLUX_TOKEN=<token> \
    mix run --no-halt
```

Put `udp_preference_limit = 1` in the `[libdefaults]` section of that `krb5.conf`, as the chart's own `krb5.conf` has. Without it the Kerberos library tries the KDC over UDP first, and because ACS only offers the KDC over TCP, each sign-in and ticket request then waits about 10 seconds for UDP to fail.

### Build the image

To build and push the image, run `make` in this folder (see [`mk/README.md`](../mk/README.md)). The build uses the Elixir base images from `acs-base-images`, at the version in `base_version`. That defaults to the current Git tag, which does not work, because the base images have their own versions, so set `base_version` to `BASE_EX_VERSION` from `.github/workflows/publish.yml` (`v1.0.0`), on the command line or in this folder's `config.mk`. To build into your local Docker without pushing:

```bash
docker buildx build --load -t acs-ingest:dev \
    --build-arg base_version=v1.0.0 --build-context lib=../lib .
```

The image runs `bin/acs_ingest start` as the `elixir` user, with Erlang distribution off, so it opens no network port.

## Test

```bash
mix deps.get
mix test
mix format --check-formatted
mix credo
mix compile --warnings-as-errors
```

`mix test` is set up as `test --no-start` in `mix.exs`, because the service reads its configuration when it starts, so each test starts only what it needs. `test/support/` holds a fake InfluxDB and Sparkplug helpers. CI runs these checks on every pull request (`.github/workflows/elixir.yaml`).

Tests tagged `:acs_local` need a running ACS install and are left out by default. They expect the install's services at `directory.acs.localhost`, `influxdb.acs.localhost` and `mqtt.acs.localhost:1883`, and its KDC at `127.0.0.1:88`. They sign in as `sv1warehouse`, so copy its keytab out of the `krb5-keytabs` Secret first, and delete the copy afterwards:

```bash
umask 077
kubectl -n <namespace> get secret krb5-keytabs \
    -o jsonpath='{.data.sv1warehouse}' | base64 -d > /tmp/sv1warehouse.keytab
ACS_LOCAL_KEYTAB=/tmp/sv1warehouse.keytab mix test --include acs_local
```

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| The pod restarts, and the log says that restarting the Factory+ client has not helped, so the service is stopping | The part stopped getting messages, or could not stay connected to the broker | Check the MQTT broker and the KDC. On a site with long quiet periods, raise that part's `stallTimeout` |
| The pod will not start, and the log names a variable | A required variable is missing, or a value is not valid | Fix the Helm value that sets it |
| Gaps in history while InfluxDB was down | The writer's buffer filled and dropped its oldest points | Raise `<PART>_BUFFER_LIMIT`, or bring InfluxDB back sooner |

## Related

- [Data and the UNS](../docs/concepts/data-and-the-uns.md)
- [`lib/ex-sparkplug`](../lib/ex-sparkplug) and [`lib/ex-service-client`](../lib/ex-service-client): the libraries it is built on
- [Helm values reference](../docs/reference/helm-values.md)

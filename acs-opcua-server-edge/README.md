# Edge OPC UA server

The edge OPC UA server runs on an edge cluster and publishes values from the ACS Unified Namespace (UNS) as read-only OPC UA variables. SCADA, HMI and other OPC UA clients at the edge can then read UNS values without speaking MQTT. Operators should start at [Serve UNS data over OPC UA](../docs/guides/edge/serve-uns-over-opc-ua.md).

| | |
|---|---|
| Type | Edge component |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-opcua-server-edge`, for amd64 only |
| Helm values key | Not in the central chart. The `opcua-server` edge chart runs it, and the Admin offers that chart as **OPC UA Server** when you create an edge deployment |
| Factory+ service | None |

## What the edge OPC UA server does

The server reads a list of MQTT topic filters from its config file and subscribes to them on the central MQTT broker with QoS 1. For each message on a matching UNS topic, the server takes `value` and `timestamp` from the JSON payload and keeps the last value of each topic. Each topic becomes an OPC UA variable under the server's Objects folder, with one folder for each level of the topic path. A variable appears when the first message on its topic arrives.

Values keep their type where OPC UA has one: booleans become Boolean, whole numbers Int64, other numbers Double and strings String. Objects and arrays become JSON strings. The guide's [How values appear](../docs/guides/edge/serve-uns-over-opc-ua.md#how-values-appear) section gives the full rules a client sees.

Every 5 seconds, the server writes the last values to `last-values.json` in its data folder. The server reads the file back when it starts, so its variables keep their values across a restart.

The code is split by job:

| File | Does |
|---|---|
| `bin/opcua-server.js` | Entry point. Reads the config file and credentials, and starts the other parts |
| `lib/mqtt-client.js` | Subscribes to the topics and passes each message to the data store |
| `lib/data-store.js` | Keeps the last value of each topic and saves them to disk |
| `lib/server.js` | The OPC UA server, built with [node-opcua](https://node-opcua.github.io/) |

## Configuration

The server reads these environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `CONFIG_FILE` | `/config/config.json` | The config file (see below) |
| `DATA_DIR` | `/data` | Where to keep `last-values.json` |
| `OPCUA_USERNAME`, `OPCUA_PASSWORD` | None. Both are required | The one username and password OPC UA clients sign in with |
| `SERVICE_USERNAME`, `SERVICE_PASSWORD` | None | The Factory+ account the server signs in to MQTT with |
| `DIRECTORY_URL` | None | The central Directory, which tells the server where the MQTT broker is |
| `VERBOSE` | None | Debug log tags for the Factory+ service client |

The config file looks like this:

```json
{
  "opcua": { "port": 4840 },
  "topics": [
    "UNS/v1/my-org/site-a/area-1/cell-01/#"
  ]
}
```

You can set `opcua.allowAnonymous` to `true` to let clients connect without a username. The chart never sets `opcua.allowAnonymous`, so anonymous access is off.

The server offers the security policies None and Basic256Sha256, with the security modes None and SignAndEncrypt, at the endpoint path `/UA/ACSEdge`. The server keeps its own certificate and trusted client certificates under the fixed paths `/data/pki/server` and `/data/pki/user`, and accepts any client certificate.

### The edge chart

The `opcua-server` edge chart (`edge-helm-charts/charts/opcua-server/`) deploys the server. The chart's [README](../edge-helm-charts/charts/opcua-server/README.md) lists every value, and these are the ones that matter to the server:

- `topics`, an object whose keys are the topic filters. The chart writes the keys into the config file.
- `opcua.port` (default `4840`) and `opcua.username` (default `opcua`). A `LocalSecret` makes a random password, and the chart passes the username and password to the server.
- `nodePort`, to fix the port the `NodePort` Service exposes on each node. Without `nodePort`, Kubernetes picks the port.
- `persistence.size` (default `64Mi`), the volume for the last values and certificates.

The chart creates the account `opcua1/<cluster>/<name>` with a `KerberosKey` and adds the account to the role that reads the UNS. [Edge Sync](../acs-edge-sync/README.md) passes the chart the cluster name, the realm and the Directory URL, so nobody types them. Service setup defines the chart template and its role as `Local.Chart.OPCUAServer` and `Local.Role.OPCUAServer` in `acs-service-setup/dumps/helm.yaml`.

## Interfaces

- MQTT: the server subscribes to the configured UNS topics on the central broker, found through the Directory.
- OPC UA: the server serves the variables on the configured port. Clients can browse and read but not write.

## Develop

Read the [contributor tutorial](../docs/development/README.md) for the shared setup first. Then install the dependencies with npm 11.6.0 and `--install-links`, as [Testing ACS](../docs/development/testing.md#install-the-dependencies-first) explains:

```sh
npm install -g npm@11.6.0
cd acs-opcua-server-edge
npm install --install-links
```

The server writes its certificates to `/data/pki`, whatever `DATA_DIR` says, so that folder must exist and be writable before you run the server.

To run the server from a checkout, write a config file like the one above and run:

```sh
export CONFIG_FILE=./config.json DATA_DIR=./data
export OPCUA_USERNAME=opcua OPCUA_PASSWORD=<a password>
export SERVICE_USERNAME=<an account that can read the UNS> SERVICE_PASSWORD=<its password>
export DIRECTORY_URL=https://directory.acs.example.com
npm start
```

Point an OPC UA client at `opc.tcp://localhost:4840/UA/ACSEdge`.

`docker-compose.yml` runs a locally built image the same way. The compose file mounts `test/config.json`, which is not in the repository, so create that file first.

To build and push an image, follow [Build and push a service image](../docs/development/README.md#step-6-build-and-push-a-service-image) with `make -C acs-opcua-server-edge`. The release workflow builds the image for amd64 only, so the server cannot run on arm64 edge nodes. The server runs on edge clusters, so the Makefile sets no `k8s.deployment` and `make deploy` does not apply.

## Test

The server has no automated tests. To test a change against a test install:

1. Deploy the server to an edge cluster with topics that have live data.
2. Connect an OPC UA client, and check that the variables appear with the right values and types.
3. Restart the pod, and check that the variables keep their values.

## Related

- [Data and the UNS](../docs/concepts/data-and-the-uns.md)
- [Manage edge deployments](../docs/guides/edge/manage-edge-deployments.md)

# Edge Monitor and central monitor

This component checks that Sparkplug nodes are alive and running their current configuration. It has two programs: the Edge Monitor, which runs on every edge cluster and watches that cluster's Edge Agents, and the central monitor, which runs on the central cluster and watches the Edge Monitors. This README is for contributors who change either one. For what operators see, read [Edge clusters](../docs/concepts/edge-clusters.md#how-acs-notices-a-quiet-edge-agent) and the [Edge Monitor timing](../docs/reference/edge-management.md#edge-monitor-timing) in the Edge management reference.

| | |
|---|---|
| Type | Central service and edge component |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-monitor`, for amd64 and arm64 |
| Helm values key | `monitor` in `deploy/values.yaml` (on by default) for the central monitor. The `edge-cluster` edge chart installs the Edge Monitor (`image.monitor` in `edge-helm-charts/charts/edge-cluster/values.yaml`) |
| Factory+ service | None. Each program is a Sparkplug node called `Monitor` |

## What the monitors do

Both programs are Sparkplug nodes. Each starts its Sparkplug node first, because that sets the MQTT will (the death message the broker publishes if the connection drops), and then starts watching. For each node it watches, it publishes a Sparkplug device named after the watched node's Node ID, which carries that node's `Offline` alert.

**The Edge Monitor** (`bin/edge-monitor.js`, `lib/edge.js`) runs on each edge cluster as `op1monitor/<cluster name>`, Sparkplug node `Monitor` in the cluster's group. It watches the `SparkplugNode` custom resources in its namespace (the CRD is `crd/sparkplug-node.yaml`, and the `edge-cluster` chart installs the same file from its own `crds/` folder). The `edge-agent` chart creates one of these for each Edge Agent. For every node it:

- asks the node to rebirth when it has not seen a birth for a while, backing off when the node stays quiet
- raises an `Offline` alert when it sees nothing from the node for three check intervals, and clears it when the node publishes again
- for an Edge Agent, compares the config revision the agent publishes with the current ETag of its Edge Agent config entry, and sends the `Node Control/Reload Edge Agent Config` command when they differ or when a sealed secret the agent uses has changed and synced

The check interval defaults to 3 minutes (`lib/nodespec.js`). The [reference](../docs/reference/edge-management.md#edge-monitor-timing) gives the exact timings.

It also watches the `SealedSecret` objects in its namespace, so it knows when a secret an Edge Agent reads has been updated.

**The central monitor** (`bin/central-monitor.js`, `lib/central.js`) runs on the central cluster as `sv1monitor`, Sparkplug node `<acs.organisation>-Service-Core/Monitor`. It lists every edge cluster that has an `Edge cluster status` entry, finds the `Monitor` node in that cluster's Sparkplug group, and runs the same liveness checks on it. So a whole edge cluster that goes quiet raises an `Offline` alert centrally. It reads the list again when a status entry changes and every 5 minutes.

The code is split by job:

| File | Does |
|---|---|
| `bin/edge-monitor.js`, `bin/central-monitor.js` | The two entry points. The image's default command runs the Edge Monitor |
| `lib/edge.js`, `lib/central.js` | Find the nodes to watch |
| `lib/nodespec.js` | One watched node and its check interval |
| `lib/monitor/node.js` | Rebirth and offline checks for any node |
| `lib/monitor/agent.js` | The extra config reload checks for an Edge Agent |
| `lib/sparkplug/` | The monitor's own Sparkplug node and devices |
| `lib/uuids.js` | The UUIDs the monitor uses, including its schemas and alert types |

## Configuration

**Central monitor.** The chart template is `deploy/templates/monitor/monitor.yaml`. It runs `bin/central-monitor.js` with the `Recreate` strategy. The Helm values are:

| Value | Default | Meaning |
|---|---|---|
| `monitor.enabled` | `true` | Run the central monitor |
| `monitor.image.repository` | `acs-monitor` | The image to run |
| `monitor.verbosity` | `ALL,!service,!token` | Debug log tags (`VERBOSE`) |
| `monitor.mqttWatchdogTimeout` | `300` | Seconds the MQTT client may go with no connection and no attempt to connect before the process exits so Kubernetes restarts it (`MQTT_WATCHDOG_TIMEOUT`). `0` turns the check off |

The `sv1monitor` principal comes from a `KerberosKey` in `deploy/templates/auth/principals/service-clients.yaml`.

**Edge Monitor.** The `edge-cluster` chart's `templates/monitor.yaml` runs `bin/edge-monitor.js` with the `CLUSTER_UUID` and `DIRECTORY_URL` from the `cluster-config` ConfigMap, and gives the `edge-monitor` service account read access to `SparkplugNode` and `SealedSecret` objects in its namespace. It has no settings of its own.

## Interfaces

- **MQTT.** Publishes the monitor's own Sparkplug node and devices, and reads the watched nodes' Sparkplug traffic.
- **Command Escalation.** Sends the `Node Control/Rebirth` and `Node Control/Reload Edge Agent Config` commands through the [Command Escalation service](../acs-cmdesc/README.md), which checks the monitor's permission and publishes the Sparkplug command.
- **ConfigDB.** The Edge Monitor reads Edge Agent configs (`aac6f843-cfee-4683-b121-6943bfdf9173`) for their ETags. The central monitor reads `Edge cluster status` (`747a62c9-1b66-4a2e-8dd9-0b70a91b6b75`) and the Sparkplug addresses of each cluster's group and `Monitor` node.
- **Kubernetes (edge only).** Watches `SparkplugNode` (`factoryplus.app.amrc.co.uk/v1`) and `SealedSecret` (`bitnami.com/v1alpha1`) objects in its namespace.

## Develop

Read the [contributor tutorial](../docs/development/README.md) for the shared setup first, then install the dependencies with npm 11.6.0 and `--install-links`, as [Testing ACS](../docs/development/testing.md#install-the-dependencies-first) explains:

```sh
npm install -g npm@11.6.0
cd acs-monitor
npm install --install-links
```

The image build writes `lib/git-version.js`. To run a monitor from a checkout, create it first:

```sh
echo 'export const GIT_VERSION="dev";' > lib/git-version.js
```

`npm start` runs the Edge Monitor, which needs a kubeconfig whose current context names its namespace, `CLUSTER_UUID`, `DIRECTORY_URL` and credentials for an account with a Sparkplug address. Run `node bin/central-monitor.js` for the central monitor, which needs only `DIRECTORY_URL` and credentials.

To build and push an image of your change, follow [Build and push a service image](../docs/development/README.md#step-6-build-and-push-a-service-image) with `make -C acs-monitor`. `make` runs ESLint over `bin` and `lib` first. The Makefile sets `k8s.deployment` to `monitor`, the Deployment name on both the central and the edge cluster, so `make deploy` restarts whichever one your current `kubectl` context points at.

## Test

```sh
cd acs-monitor
npm test
```

`npm test` runs the Node.js test runner over `test/`, which covers node liveness, Edge Agent config reloads and Sparkplug node errors. No CI workflow runs these tests, so run them before you open a pull request.

## Related

- [Edge clusters](../docs/concepts/edge-clusters.md)
- [Edge management reference](../docs/reference/edge-management.md)
- [Edge Sync](../acs-edge-sync/README.md), which runs beside the Edge Monitor on each edge cluster
- [Cluster Manager](../acs-cluster-manager/README.md)

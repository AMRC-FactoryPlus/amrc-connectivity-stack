# Edge Agent chart (`edge-agent`)

This Helm chart deploys one Edge Agent and its driver sidecars to an edge cluster. This README is for operators who need to change an agent's deployment beyond what the Admin sets, and for contributors who change the chart.

| | |
|---|---|
| Type | Edge chart |
| Status | Stable |
| Language | Helm templates |
| Image | None of its own. It runs `ghcr.io/amrc-factoryplus/acs-edge` and one driver image for each connection, and the chart reaches the Git server inside the `ghcr.io/amrc-factoryplus/edge-helm-charts` image |
| Helm values key | Not in the central chart. Edge Sync sets this chart's values, as [Values](#values) explains |

You do not install this chart yourself. When you select **Add Node** on an edge cluster's page in the Admin, ACS creates an **Edge deployment** entry that names the **Edge Agent** Helm chart template, and Edge Sync on the edge cluster turns it into a Flux HelmRelease of this chart. [Manage edge deployments](../../../docs/guides/edge/manage-edge-deployments.md) explains that path, and the [Edge Agent README](../../../acs-edge/README.md) explains what the agent does.

## What it deploys

All objects go in the release namespace, which is `fplus-edge` for clusters made in the Admin. `<node>` below is the `name` value in lowercase, with each run of characters other than letters, digits and hyphens replaced by a hyphen.

| Object | Name | Purpose |
|---|---|---|
| Deployment | `edge-agent-<node>` | One pod with the `edge-agent` container and one `driver-<id>` container for each driver that is not external. It has one replica and the `Recreate` strategy, so two copies of an agent never run at once. |
| KerberosKey | `edge-agent.<node>` | Makes the account `nd1/<cluster>/<name>@<realm>`, puts it in the `authGroup.edgeAgent` group with the Sparkplug node name `<name>`, and stores its password in the Secret `edge-agent-secrets.<node>`, key `keytab`. |
| LocalSecret | `driver-passwords.<node>.<driver>` | One for each entry in `drivers`, and one for `driverDebugUser`. Each makes a random password in the Secret `driver-passwords.<node>`, keyed by the driver id. |
| SparkplugNode | `edge-agent.<node>` | Tells the Edge Monitor to watch this node, and to tell the agent to reload its configuration when the sealed Secret `edge-agent-sensitive-information-<uuid>` changes. |
| Service | `edge-agent-<node>` | Only when `externalIPs` is set. Exposes the driver broker on port 1883 at those addresses. |

The agent container mounts the Secret `edge-agent-sensitive-information-<uuid>` at `/etc/secrets`, where the agent reads the secrets that replace `__FPSI__<uuid>` placeholders in its configuration, and the driver passwords at `/usr/app/driver-passwords`.

Every container has a startup probe that always passes, with a failure threshold of 9999999, and the pod has the annotation `factory-plus.app/disable-backoff: "true"`. The chart's comments say these are there so that Kubernetes restarts a failed agent or driver without a growing back-off delay. Each container also runs with the AppArmor profile `unconfined`.

## Values

Edge Sync merges three sets of values, the last one winning: its own (`cluster`, `realm`, `directory_url`), the **Edge Agent** Helm chart template's (`name`, `uuid`, `hostname`, `authGroup.edgeAgent`), and the Edge deployment entry's `values`. To set any other value, add it to the `values` of the node's entry in the **Edge deployment** ConfigDB application (in the Admin, **Platform > ConfigDB**, then the **Applications** tab). The entry is keyed by the node's UUID. The Admin keeps your other values when it updates the entry, but it rewrites `drivers` each time.

### Set by ACS

| Value | Set by | Meaning |
|---|---|---|
| `name` | Helm chart template | The node name, which is also its Sparkplug node ID. |
| `uuid` | Helm chart template | The node's UUID. |
| `hostname` | Helm chart template | The host to run on. When it is empty the pod is Floating, so Kubernetes chooses the host. |
| `authGroup.edgeAgent` | Helm chart template | The Auth group for the agent's account, the **Active Edge Agent** role. |
| `cluster`, `realm`, `directory_url` | Edge Sync | The cluster name (the second part of the account name), the Kerberos realm, and the central Directory URL. |
| `drivers` | The Admin, when a connection is saved | The driver sidecars, keyed by driver id. See [Drivers](#drivers). |
| `image.default.registry`, `image.default.tag`, `image.default.pullPolicy` | The `edge-helm-charts` image build | The registry, tag and pull policy for every image, filled in when the image is built, so an edge cluster runs the images of the ACS release whose charts it deploys. |

### Settings you can change

| Value | Default | Meaning |
|---|---|---|
| `debug` | `false` | Sets `DEBUG` in the agent. `true` prints its debug log. |
| `verbosity` | `ALL,!token,!service,!sparkplug` | Sets `VERBOSE` in the agent and in every driver. |
| `poll_interval` | Not set (the agent uses 30) | Sets `POLL_INT`, the seconds between the agent's retries while it cannot fetch its identity or configuration. `values.yaml` has `poll_int: 10`, which no template reads, so set `poll_interval` instead. |
| `driverFileLimit` | `10485760` | The largest file, in bytes, the agent fetches from the Files service for a driver to write (`edge-ftp`). The agent holds the file in memory several times while it sends it, so raise `limits.memory` with it. |
| `limits.cpu` | `100m` | The agent container's CPU request. The chart sets no CPU limit. |
| `limits.memory` | `200Mi` | The agent container's memory request and limit. |
| `tolerations.specific` | Tolerates the taint `factoryplus.app.amrc.co.uk/specialised` | Tolerations for a pod pinned to a host with `hostname`. |
| `tolerations.floating` | `[]` | Tolerations for a Floating pod. |
| `externalIPs` | Not set | A list of addresses. When set, the driver broker listens on every interface and a Service exposes it on port 1883 at these addresses, so a driver outside the pod can reach it. |
| `driverDebugUser` | Not set | A username for the driver broker that may publish and subscribe to every topic. The chart makes its password in `driver-passwords.<node>`, keyed by the username. |

The `limits` values apply to the agent container only. Driver containers get no resource requests or limits from the chart.

### Drivers

Each entry in `drivers` is keyed by a connection's driver id, which becomes the sidecar's container name (`driver-<id>` in lowercase), its `EDGE_USERNAME` and the key of its password. The Admin builds these entries from each connection's driver definition, so you do not normally write them yourself.

| Key | Meaning |
|---|---|
| `image` | Either the name of an entry under `image` (`bacnet`, `modbus`, `sim`, `test`, `tplink-smartplug`, `pathfindr` or `ftp`), or an image object such as `{ repository: edge-opcua }`, which takes its other fields from `image.default`. |
| `external` | `true` for a driver that runs outside the pod. It gets no container, but the chart still makes its password, which you give to the driver yourself, and it needs `externalIPs` to reach the broker. |
| `privileged` | `true` runs the container privileged, which removes a Kubernetes security feature but may be needed to use hardware such as a serial port. |
| `hostPaths` | A list of `{ hostPath, mountPath }` to mount from the host, such as `/dev/ttyUSB0`. |
| `hostPorts` | A list of `{ port, protocol }`, with `protocol` `UDP` or `TCP`, to open on the host for a driver that listens, such as the UDP driver. The chart refuses to render when two drivers of one agent open the same port and protocol. |
| `stateDir` | An absolute path. The driver gets an empty directory mounted there for as long as the pod lives, and `DRIVER_STATE_DIR` set to it. The OPC UA driver keeps its client certificate there. |

Every driver container gets `EDGE_MQTT=mqtt://localhost`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE`.

For example, these are the entries for an OPC UA driver, which keeps its client certificate in a state directory, and a UDP driver listening on port 5000, as the Admin writes them.

```yaml
drivers:
  press-opc:
    image:
      repository: edge-opcua
    stateDir: /var/lib/edge-driver
  robot-udp:
    image:
      repository: edge-udp
    hostPorts:
      - protocol: UDP
        port: 5000
```

## Develop and test

To see what the chart renders, run `helm template` with a values file from the test cases, from the repository root:

```sh
helm template t edge-helm-charts/charts/edge-agent -n edge \
    -f edge-helm-charts/test/edge-agent/cases/drivers.yaml
```

`edge-helm-charts/test/edge-agent/run.sh` renders the chart for each values file in `edge-helm-charts/test/edge-agent/cases/` and compares the result with the matching `.out.yaml`, or checks that a case with an `.error` file fails with that message. `UPDATE=1` rewrites the `.out.yaml` files, so use it only for an intended change and check the diff. `.github/workflows/edge-agent-chart.yaml` runs it with Helm 3.17.3 on pull requests that change the chart or its tests.

A change to the chart reaches edge clusters with the next ACS release, as the [edge-helm-charts README](../../README.md) explains.

## Related

- [Edge Agent](../../../acs-edge/README.md), the program this chart runs.
- [Edge Agent and drivers](../../../docs/concepts/edge-agent-and-drivers.md), sidecars, driver ids and external drivers.
- [Edge management reference](../../../docs/reference/edge-management.md), the Edge deployment and Helm chart template entries.
- [Writing a driver](../../../docs/development/writing-a-driver.md), including how to add an image alias to this chart.

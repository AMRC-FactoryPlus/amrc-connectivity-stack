# OPC UA server chart (`opcua-server`)

This chart deploys an OPC UA server on an edge cluster that serves selected UNS (Unified Namespace) topics as OPC UA variables, so that SCADA systems, HMIs and other OPC UA clients can read them. This README is the chart reference for operators and contributors. For the steps to deploy it and connect a client, follow [Serve UNS data over OPC UA](../../../docs/guides/edge/serve-uns-over-opc-ua.md).

## How it works

The server is the `acs-opcua-server-edge` image. It signs in to the ACS MQTT broker, which it finds through the Directory, with its own account `opcua1/<cluster>/<name>`, and subscribes to the topic filters in `topics`. Each topic becomes a variable, in folders that follow the topic's levels. The server keeps the last value of each topic on a persistent volume, so its variables keep their values over a restart. Clients sign in with a username and a generated password, and every variable is read-only.

## What it deploys

`<name>` below is the deployment name in lowercase, with each run of characters other than letters, digits and hyphens replaced by a hyphen.

| Object | Name | Purpose |
|---|---|---|
| Deployment | `opcua-server-<name>` | The server, with one replica. |
| Service | `opcua-server-<name>` | A NodePort Service for the OPC UA port, so clients outside the cluster can reach it. |
| ConfigMap | `opcua-server-<name>` | The server's port and topic list. |
| PersistentVolumeClaim | `opcua-server-data-<name>` | The last-value cache. |
| KerberosKey | `opcua-server.<name>` | Makes the account `opcua1/<cluster>/<name>@<realm>` in the `authGroup.unsReader` group, with its password in the Secret `opcua-server-mqtt-secrets.<name>`. |
| Secret | `opcua-server-opcua-username.<name>` | The OPC UA username, from `opcua.username`. |
| LocalSecret | `opcua-server-opcua-password.<name>.password` | Makes a random OPC UA password in the Secret `opcua-server-opcua-password.<name>`, key `password`. |

## Values

### Values you set

| Value | Default | Meaning |
|---|---|---|
| `topics` | `{}` | Set this, or the server serves nothing. An object whose keys are MQTT topic filters, such as `"UNS/v1/my-org/Site A/#": {}`. The values are not used yet, so give each one `{}`. |
| `nodePort` | Not set (Kubernetes picks one) | A fixed NodePort for clients to connect to. |
| `opcua.port` | `4840` | The port the server listens on inside the pod. |
| `opcua.username` | `opcua` | The username clients sign in with. |
| `persistence.size` | `64Mi` | The size of the last-value cache volume. |
| `persistence.storageClass` | Not set (the cluster's default) | The storage class of that volume. |
| `limits.cpu` | `100m` | The container's CPU request. The chart sets no CPU limit. |
| `limits.memory` | `128Mi` | The container's memory request and limit. |
| `tolerations.specific` | Tolerates the taint `factoryplus.app.amrc.co.uk/specialised` | Tolerations when the deployment is pinned to a host. |
| `tolerations.floating` | `[]` | Tolerations for a Floating deployment. |

For example:

```yaml
topics:
  "UNS/v1/my-org/Site A/Machining/#": {}
  "UNS/v1/my-org/Site A/Assembly/Cell 2/#": {}
nodePort: 30484
```

### Values ACS sets

| Value | Set by |
|---|---|
| `name`, `uuid`, `hostname` | The **OPC UA Server** Helm chart template, from the deployment. |
| `authGroup.edgeService`, `authGroup.unsReader` | The Helm chart template. `unsReader` is the **OPC UA Server** role, which can read the UNS. |
| `cluster`, `realm`, `directory_url` | Edge Sync on the edge cluster. |
| `image.default.registry`, `image.default.tag`, `image.default.pullPolicy` | The `edge-helm-charts` image build. |

Edge Sync merges the values in this order, the last one winning: its own values, the Helm chart template's values, then the values you gave the deployment.

## Limits

- A variable has no value until the server receives a message on its topic, or loads one from its cache.
- Clients sign in with a username and password only. The chart does not allow anonymous clients.
- The server reads its topic list when it starts, so after you change `topics`, restart the Deployment.

## Related

- [Serve UNS data over OPC UA](../../../docs/guides/edge/serve-uns-over-opc-ua.md), the operator guide.
- [Data and the UNS](../../../docs/concepts/data-and-the-uns.md), the UNS topics this server reads.
- [Edge Helm charts](../../README.md), how edge charts reach an edge cluster.

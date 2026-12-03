# Edge Sync

Edge Sync runs on every edge cluster and turns the cluster's edge deployments in ConfigDB into Flux resources, so the Helm charts an administrator assigns to the cluster get installed there. [Edge clusters](../docs/concepts/edge-clusters.md) explains how edge clusters work, and the [Edge management reference](../docs/reference/edge-management.md) describes the ConfigDB entries that Edge Sync reads.

| | |
|---|---|
| Type | Edge component |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-edge-sync`, for amd64 and arm64 |
| Helm values key | Not in the central chart. The `edge-cluster` edge chart installs it (`image.edgeSync` in `edge-helm-charts/charts/edge-cluster/values.yaml`) |
| Factory+ service | None |

## What Edge Sync does

The central chart does not run Edge Sync. Each edge cluster gets its own Edge Sync from the `edge-cluster` Helm chart, which Flux installs when the cluster is bootstrapped. Edge Sync signs in to the central ACS services as `op1sync/<cluster name>`, an account the cluster's Kerberos Keys operator creates. Edge Sync runs the loops below at once (`bin/edge-sync.js`).

### Deployments

The deployments loop (`lib/deployments.js`) follows the `Edge deployment` entries for its own cluster, and the `Helm chart template` and `K8s resource template` entries in ConfigDB. For each deployment, Edge Sync:

1. Fills in the chart template.
2. Fills in the `HelmRelease` template with the chart and the merged values.
3. Adds a `GitRepository` for the chart's source repository on the central Git server.
4. Applies those objects to its own namespace with server-side apply.

Edge Sync also deletes the `HelmRelease` and `GitRepository` objects it made earlier that are no longer wanted, and Flux does the rest. The objects Edge Sync manages carry the label `app.kubernetes.io/managed-by: edge-sync.factoryplus.app.amrc.co.uk`, and Edge Sync never touches objects without that label.

Every deployment gets three values added before its own: `cluster` (the cluster name), `realm` and `directory_url`. Edge Sync merges the chart values and the deployment's own values over them with JSON merge patch. Edge charts such as `opcua-server` learn the cluster name and realm this way, without anyone typing them.

Edge Sync looks up the Git server's base URL in the Directory when it starts and again every 2 hours.

### Nodes

The nodes loop (`lib/nodes.js`) watches the Kubernetes nodes and writes a `hosts` list into the cluster's `Edge cluster status` entry. For each host, the list gives the host name, architecture, Kubernetes and OS version, whether the host is a control-plane node, whether it is ready, and its `factoryplus.app.amrc.co.uk/specialised` taint. The Admin offers these hosts when you choose where a deployment runs.

### Sealed Secrets certificate

Five seconds after Edge Sync starts, and then once a day, the certificate loop (`lib/kubeseal.js`) fetches the Sealed Secrets controller's public certificate with `kubeseal --fetch-cert`. The loop writes the certificate to the same status entry as `kubeseal_cert`. The [Cluster Manager](../acs-cluster-manager/README.md) seals secrets for the cluster with this certificate.

## Configuration

Edge Sync reads its settings from the `cluster-config` ConfigMap that the `edge-cluster` chart creates (`edge-helm-charts/charts/edge-cluster/templates/cluster-config.yaml`), plus a few set on the container:

| Variable | Meaning |
|---|---|
| `CLUSTER_UUID` | The edge cluster's UUID. Edge Sync follows only deployments for this cluster |
| `CLUSTER_NAME` | The cluster name, passed to every chart as `cluster` |
| `DIRECTORY_URL` | The central Directory's URL, passed to every chart as `directory_url` |
| `REALM` | The Kerberos realm, passed to every chart as `realm` |
| `SEALED_SECRETS_NAMESPACE`, `SEALED_SECRETS_CONTROLLER` | Where to find the Sealed Secrets controller. Both are `sealed-secrets` by default |
| `VERBOSE`, `KRB5_CONFIG` | Debug log tags (`ALL,!service,!token`) and the Kerberos configuration |

The chart also sets `KUBESEAL_TEMP`, which the current code does not read. The namespace Edge Sync manages is the one in its in-cluster Kubernetes context, which is the namespace the chart is installed in.

The chart gives the `edge-sync` service account read access to nodes and `get` access to services across the cluster, and full access to `HelmRelease` and `GitRepository` objects in its own namespace.

## Interfaces

- ConfigDB, read: `Edge deployment` (`f2b9417a-ef7f-421f-b387-bb8183a48cdb`), `Helm chart template` (`729fe070-5e67-4bc7-94b5-afd75cb42b03`) and `K8s resource template` (`88436128-09a3-4c9c-b7f4-b0e495137265`).
- ConfigDB, write: the `hosts` and `kubeseal_cert` keys of the cluster's `Edge cluster status` entry (`747a62c9-1b66-4a2e-8dd9-0b70a91b6b75`), by merge patch.
- Directory: the Git server's URL.
- Kubernetes: Edge Sync watches `Node` objects, and creates, updates and deletes Flux `HelmRelease` and `GitRepository` objects in its namespace.

## Develop

Read the [contributor tutorial](../docs/development/README.md) for the shared setup first, then install the dependencies with npm 11.6.0 and `--install-links`, as [Testing ACS](../docs/development/testing.md#install-the-dependencies-first) explains:

```sh
npm install -g npm@11.6.0
cd acs-edge-sync
npm install --install-links
```

The image build writes `lib/git-version.js`. To run Edge Sync from a checkout, create the file first:

```sh
echo 'export const GIT_VERSION="dev";' > lib/git-version.js
```

`npm start` runs `node bin/edge-sync.js`. To run Edge Sync this way, you need:

- a kubeconfig whose current context names the namespace to manage
- `kubeseal` on the `PATH`
- credentials for an account in the edge sync role
- the variables above

The image adds `kubeseal` 0.21.0 to the ACS JavaScript run image.

To build and push an image of your change, follow [Build and push a service image](../docs/development/README.md#step-6-build-and-push-a-service-image) with `make -C acs-edge-sync`. The release workflow builds Edge Sync for amd64 and arm64. `make deploy` restarts a Deployment called `edge-sync` with `kubectl`, so it works only when your current context is the edge cluster, or when you point it there with `k8s.kubeconfig` and `k8s.namespace` in `config.mk`.

## Test

Edge Sync has no automated tests, and `npm test` fails with "no test specified". To test a change on an edge cluster of a test install:

1. Create, change and delete an edge deployment in the Admin.
2. Check that the matching `HelmRelease` appears, changes and goes, with `kubectl get helmreleases -n <namespace>` on the edge cluster.

## Related

- [Manage edge deployments](../docs/guides/edge/manage-edge-deployments.md)
- [Edge Monitor](../acs-monitor/README.md), which runs beside Edge Sync on each edge cluster

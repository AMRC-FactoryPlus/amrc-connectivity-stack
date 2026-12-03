# Edge Helm charts (`edge-helm-charts`)

This directory holds the Helm charts that ACS deploys to edge clusters, and the image that publishes them to the central Git server on every install and upgrade. This README is for contributors who change or add an edge chart, and for operators who want to know where the charts an edge cluster runs come from.

| | |
|---|---|
| Type | Edge charts, and the image that publishes them |
| Status | Stable |
| Language | Helm templates, with a JavaScript publish script |
| Image | `ghcr.io/amrc-factoryplus/edge-helm-charts` |
| Helm values key | `edgeHelm` in `deploy/values.yaml` |

## What the edge Helm charts do

Edge clusters often cannot reach the internet, so they deploy from Git repositories on the ACS Git server on the central cluster, using Flux. These charts reach them in three steps.

1. **Publish.** The `edge-helm-charts` image runs as an init container of the service-setup Job on every ACS install and upgrade. Its script, `bin/update.js`, commits the contents of `charts/` to the `acs` branch of the repository `shared/helm` (the `edgeHelm.repoPath` value). If nobody has committed to `main` by hand, it moves `main` to match `acs`. If `main` has commits of its own, it leaves `main` alone and logs a warning, so you then merge `acs` into `main` yourself.
2. **Choose.** A **Helm chart template** entry in ConfigDB names a chart directory and the values to give it. An **Edge deployment** entry names a template, a cluster and optionally a host, and you create one with **Add Node** (for an Edge Agent) or **New Edge Deployment** (for the other charts) on an edge cluster's page in the Admin.
3. **Deploy.** Edge Sync on each edge cluster turns the cluster's Edge deployment entries into Flux HelmReleases, and Flux installs the charts from `main` of `shared/helm`.

When the image is built, the `edge-agent`, `edge-cluster` and `opcua-server` charts have the ACS image registry, tag and pull policy written into their `values.yaml`, so an edge cluster runs the images of the release whose charts are on `main`.

[Edge clusters](../docs/concepts/edge-clusters.md) explains how the central cluster drives the edge, [Manage edge deployments](../docs/guides/edge/manage-edge-deployments.md) shows how to add a deployment or your own chart, and the [Edge management reference](../docs/reference/edge-management.md#helm-chart-template) lists the fields of the ConfigDB entries.

### The charts

| Chart | What it deploys | Offered in the Admin as | README |
|---|---|---|---|
| `edge-agent` | One Edge Agent and its driver sidecars. | **Add Node** (template **Edge Agent**) | [edge-agent](charts/edge-agent/README.md) |
| `edge-cluster` | The services every edge cluster runs: Edge Sync, the Kerberos keys operator, the edge monitor, sealed-secrets, the Kerberos configuration and the account Flux uses to read the Git server. | Not offered. Flux installs it from the cluster's own repository after bootstrap (template **Edge cluster**) | None |
| `uns-bridge` | A Mosquitto bridge that forwards UNS topics to a remote MQTT broker. | The **Bridges** page (template **UNS Bridge**) | [uns-bridge](charts/uns-bridge/README.md) |
| `opcua-server` | An OPC UA server that serves selected UNS topics as OPC UA variables. | **New Edge Deployment**, chart **OPC UA Server** | [opcua-server](charts/opcua-server/README.md) |
| `ntp-server` | A chrony NTP server on one host. | **New Edge Deployment**, chart **NTP Server** | [ntp-server](charts/ntp-server/README.md) |
| `mqtt-broker` | A Mosquitto MQTT broker at the edge. | **New Edge Deployment**, chart **Edge MQTT broker** | None |
| `modbus-rest` | A Modbus to REST adapter, from the image `edge-modbus-rest`, which nothing in this repository builds. | **New Edge Deployment**, chart **Modbus-REST adapter** | None |
| `node-red` | Node-RED, with an optional Mosquitto sidecar. | Not offered. No Helm chart template names it. | None |

`charts/flux-system` is not a Helm chart. It holds the Flux install manifest that edge clusters use to install and upgrade Flux, as [its README](charts/flux-system/README.md) explains.

## Configuration

| Value in `deploy/values.yaml` | Default | Meaning |
|---|---|---|
| `edgeHelm.image.repository` | `edge-helm-charts` | The image the service-setup Job runs to publish the charts. Its registry and tag follow the other ACS images. |
| `edgeHelm.repoPath` | `shared/helm` | The repository on the ACS Git server that the charts are committed to. |

The publish script reads `DIRECTORY_URL`, `SERVICE_USERNAME`, `SERVICE_PASSWORD`, `VERBOSE` and `GIT_REPO_PATH`, which the service-setup Job sets. It signs in as the `admin` account.

## Write a chart

Charts live in `charts/<chart name>/`, each a standard Helm chart with `Chart.yaml`, `values.yaml` and `templates/` (see the [Helm chart documentation](https://helm.sh/docs/topics/charts/)). Pick a chart name that does not clash with an ACS service. The existing charts follow these conventions, so follow them in a new chart.

- Put every object in `{{ .Release.Namespace }}`, which is the edge cluster's namespace.
- Name objects after the chart and the deployment's `name` or `uuid`, so that two deployments of one chart do not clash.
- Label objects with `factory-plus.app` (the chart name), `factory-plus.name` (the deployment name) and the deployment UUID. The `edge-agent`, `modbus-rest` and `node-red` charts use the label `factory-plus.nodeUuid` for the UUID, and `mqtt-broker`, `opcua-server`, `uns-bridge` and `ntp-server` use `factory-plus.uuid`.
- Pin a pod to its host when `hostname` is set, and give it the tolerations for that case. Some hosts, such as cell gateways, carry the taint `factoryplus.app.amrc.co.uk/specialised` to keep other pods off them, so a pinned pod must tolerate it.

  ```yaml
  {{- if .Values.hostname }}
        nodeSelector:
          kubernetes.io/hostname: {{ .Values.hostname | quote }}
        tolerations: {{ .Values.tolerations.specific | toYaml | nindent 8 }}
  {{- else }}
        tolerations: {{ .Values.tolerations.floating | toYaml | nindent 8 }}
  {{- end }}
  ```

  with these defaults in `values.yaml`:

  ```yaml
  tolerations:
    specific:
      - key: factoryplus.app.amrc.co.uk/specialised
        operator: Exists
    floating: []
  ```

- Give a Service that only local clients need `internalTrafficPolicy: Local`, so it only answers on the host the pod runs on.
- A chart that needs a Factory+ account makes it with a `KerberosKey` resource, as `edge-agent`, `opcua-server` and `uns-bridge` do, and takes the Auth group from its Helm chart template.

The values a chart receives come from three places, merged with the last one winning: Edge Sync's own (`cluster`, `realm`, `directory_url`), the Helm chart template's `values` with `{{name}}`, `{{uuid}}` and `{{hostname}}` filled in, and the Edge deployment entry's `values`.

A new chart in this directory reaches edge clusters with the next ACS release. To make it selectable in the Admin, add a Helm chart template for it to `acs-service-setup/dumps/helm.yaml`, in the **Helm chart** class to offer it in **New Edge Deployment**, or the **System Helm chart** class to hide it there. If the chart's `values.yaml` uses the `%%REGISTRY%%`, `%%TAG%%` and `%%PULLPOLICY%%` placeholders, add it to the `sed` command in the `Dockerfile`.

To run a chart of your own without changing ACS, put it in a separate shared repository on the ACS Git server, as [Deploy your own Helm chart](../docs/guides/edge/manage-edge-deployments.md#deploy-your-own-helm-chart) explains. Do not commit to `main` of `shared/helm`, because upgrades then stop moving `main` and your edge clusters keep the old ACS charts.

## Develop

To see what a chart renders, run `helm template` on it with a values file that sets the values ACS would set, for example from the repository root:

```sh
helm template t edge-helm-charts/charts/edge-agent -n edge \
    -f edge-helm-charts/test/edge-agent/cases/drivers.yaml
```

The image build needs the `lib` directory as a named build context, so build it with `make build` in this directory, which pushes the image to the registry in your `config.mk`. `edge.pull_policy` in `config.mk` sets the pull policy written into the charts. [The Makefile reference](../mk/README.md) lists the other settings.

## Test

Only the `edge-agent` chart has tests:

```sh
edge-helm-charts/test/edge-agent/run.sh
```

It renders the chart for each values file in `test/edge-agent/cases/` and compares the output with the matching `.out.yaml` file, or checks that a case with an `.error` file fails with that message. `.github/workflows/edge-agent-chart.yaml` runs it on pull requests that change the chart. `npm test` in this directory is a placeholder that fails.

## Related

- [Edge clusters](../docs/concepts/edge-clusters.md), how the central cluster drives the edge.
- [Manage edge deployments](../docs/guides/edge/manage-edge-deployments.md), adding deployments and your own charts.
- [Edge management reference](../docs/reference/edge-management.md), the ConfigDB entries and Kubernetes objects.
- [Git server](../docs/services/git-server.md), the `shared/helm` repository and how to clone it.

# Edge Helm charts (`edge-helm-charts`)

The edge Helm charts are the Helm charts that ACS deploys to edge clusters. The `edge-helm-charts` image publishes the charts to the central Git server on every install and upgrade.

| | |
|---|---|
| Type | Edge charts, and the image that publishes them |
| Status | Stable |
| Language | Helm templates, with a JavaScript publish script |
| Image | `ghcr.io/amrc-factoryplus/edge-helm-charts` |
| Helm values key | `edgeHelm` in `deploy/values.yaml` |

## What the edge Helm charts do

Edge clusters often cannot reach the internet, so Flux on each edge cluster deploys from Git repositories on the ACS Git server on the central cluster. A chart gets from this directory to an edge cluster like this:

1. Service setup publishes the charts. The `edge-helm-charts` image runs as an init container of the service-setup Job on every ACS install and upgrade. The image's script, `bin/update.js`, commits the contents of `charts/` to the `acs` branch of the repository `shared/helm` (the `edgeHelm.repoPath` value). If nobody has committed to `main` by hand, the script moves `main` to match `acs`. If `main` has commits of its own, the script leaves `main` alone and logs a warning, and you then merge `acs` into `main` yourself.
2. ConfigDB entries say what to deploy where. A **Helm chart template** entry in ConfigDB names a chart directory and the values to give the chart. An **Edge deployment** entry names a template, a cluster and optionally a host. You create an Edge deployment with **Add Node** (for an Edge Agent) or **New Edge Deployment** (for the other charts) on an edge cluster's page in the Admin.
3. Edge Sync and Flux deploy the charts. Edge Sync on each edge cluster turns the cluster's Edge deployment entries into Flux HelmReleases, and Flux installs the charts from `main` of `shared/helm`.

The image build writes the ACS image registry, tag and pull policy into the `values.yaml` of the `edge-agent`, `edge-cluster` and `opcua-server` charts, so an edge cluster runs the images of the release whose charts are on `main`.

The publish script also writes the content tags of the edge images (see `tools/content-tag.sh`) into those three charts as `content-tags.json`, which the service-setup Job passes in `CONTENT_TAGS`. A content tag names an image by its sources, so a release that doesn't change an Edge Agent or its drivers gives the same tags, Flux's upgrade renders the same pod, and the Edge Agent keeps running instead of losing data while it restarts. An image uses its content tag only if the Edge deployment's values set neither its own `tag` or `registry` nor a different `image.default` tag or registry, so a deployment pinned to another release keeps its pin. With no content tags the charts use the release tag, as before.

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

`charts/flux-system` is not a Helm chart. The directory holds the Flux install manifest that edge clusters use to install and upgrade Flux, as the [flux-system README](charts/flux-system/README.md) explains.

## Configuration

| Value in `deploy/values.yaml` | Default | Meaning |
|---|---|---|
| `edgeHelm.image.repository` | `edge-helm-charts` | The image the service-setup Job runs to publish the charts. Its registry and tag follow the other ACS images. |
| `edgeHelm.repoPath` | `shared/helm` | The repository on the ACS Git server that the charts are committed to. |

The publish script reads `DIRECTORY_URL`, `SERVICE_USERNAME`, `SERVICE_PASSWORD`, `VERBOSE` and `GIT_REPO_PATH`, which the service-setup Job sets. The script signs in as the `admin` account.

## Write a chart

Charts live in `charts/<chart name>/`, each a standard [Helm chart](https://helm.sh/docs/topics/charts/) with `Chart.yaml`, `values.yaml` and `templates/`. Pick a chart name that does not clash with an ACS service. The existing charts follow these conventions, so follow them in a new chart:

- Put every object in `{{ .Release.Namespace }}`, which is the edge cluster's namespace.
- Name objects after the chart and the deployment's `name` or `uuid`, so that two deployments of one chart do not clash.
- Label objects with `factory-plus.app` (the chart name), `factory-plus.name` (the deployment name) and the deployment UUID. The `edge-agent`, `modbus-rest` and `node-red` charts use the label `factory-plus.nodeUuid` for the UUID, and `mqtt-broker`, `opcua-server`, `uns-bridge` and `ntp-server` use `factory-plus.uuid`.
- Pin a pod to its host when `hostname` is set, and give it the tolerations for that case. Some hosts, such as cell gateways, carry the taint `factoryplus.app.amrc.co.uk/specialised` to keep other pods off them, so a pinned pod must tolerate the taint.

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

- Give a Service that only local clients need `internalTrafficPolicy: Local`, so the Service only answers on the host the pod runs on.
- A chart that needs a Factory+ account makes the account with a `KerberosKey` resource, as `edge-agent`, `opcua-server` and `uns-bridge` do, and takes the Auth group from its Helm chart template.

The values a chart receives come from three places, merged with the last one winning: Edge Sync's own (`cluster`, `realm`, `directory_url`), the Helm chart template's `values` with `{{name}}`, `{{uuid}}` and `{{hostname}}` filled in, and the Edge deployment entry's `values`.

A new chart in this directory reaches edge clusters with the next ACS release. To make the chart selectable in the Admin, add a Helm chart template for the chart to `acs-service-setup/dumps/helm.yaml`. Put the template in the **Helm chart** class to offer the chart in **New Edge Deployment**, or in the **System Helm chart** class to hide the chart there. If the chart's `values.yaml` uses the `%%REGISTRY%%`, `%%TAG%%` and `%%PULLPOLICY%%` placeholders, add the chart's `values.yaml` to the `sed` command in the `Dockerfile`.

To run a chart of your own without changing ACS, put the chart in a separate shared repository on the ACS Git server, as [Deploy your own Helm chart](../docs/guides/edge/manage-edge-deployments.md#deploy-your-own-helm-chart) explains. Do not commit to `main` of `shared/helm`, because upgrades then stop moving `main` and your edge clusters keep the old ACS charts.

## Develop

To see what a chart renders, run `helm template` on the chart with a values file that sets the values ACS would set. For example, from the repository root:

```sh
helm template t edge-helm-charts/charts/edge-agent -n edge \
    -f edge-helm-charts/test/edge-agent/cases/drivers.yaml
```

The image build needs the `lib` directory as a named build context, so build the image with `make build` in this directory. `make build` pushes the image to the registry in your `config.mk`. `edge.pull_policy` in `config.mk` sets the pull policy written into the charts. [The Makefile reference](../mk/README.md) lists the other settings.

## Test

```sh
edge-helm-charts/test/edge-agent/run.sh
edge-helm-charts/test/content-tags.sh
(cd edge-helm-charts && npm test)
```

`test/edge-agent/run.sh` renders the `edge-agent` chart for each values file in `test/edge-agent/cases/` and compares the output with the matching `.out.yaml` file. For a case with an `.error` file, the script checks that rendering fails with that message. `test/content-tags.sh` stamps the charts as the image build does, writes content tags with `lib/content-tags.js`, and checks that two releases with the same content tags render the same Edge Agent, edge cluster and OPC UA server pods. `npm test` runs the unit tests of `lib/content-tags.js`. `.github/workflows/edge-agent-chart.yaml` runs all three on pull requests that change the charts or the publish code.

## Related

- [Edge management reference](../docs/reference/edge-management.md), the ConfigDB entries and Kubernetes objects.
- [Git server](../docs/services/git-server.md), the `shared/helm` repository and how to clone it.

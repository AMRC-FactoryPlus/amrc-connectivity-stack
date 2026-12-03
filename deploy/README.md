# AMRC Connectivity Stack Helm chart

This chart installs the central cluster of the AMRC Connectivity Stack (ACS), the open-source implementation of the [Factory+](https://factoryplus.app.amrc.co.uk) framework. It is for operators who install and upgrade ACS. Edge clusters are not installed with this chart, because you add them from the ACS Admin once the central cluster is running.

| | |
|---|---|
| Chart name | `amrc-connectivity-stack` |
| Helm repository | `https://amrc-factoryplus.github.io/amrc-connectivity-stack/build` |
| Chart version | The same as the ACS release, without the `v` (release `v7.12.0` is chart `7.12.0`) |
| Release name | Must be `acs` |
| Images | `ghcr.io/amrc-factoryplus/<component>:v<chart version>` |

## What the chart installs

Everything runs in the namespace you install into, apart from a few cluster-wide objects with fixed names: the custom resource definitions in [`crds/`](crds/), the `kubegres-system` namespace that the Kubegres operator runs in, the ClusterRoles for the Kubegres and KerberosKey operators, the `acs-traefik` IngressClass, and the `coredns-custom` ConfigMap in `kube-system` when `coredns.traefikRedirect.enabled` is `true`.

| Group | Components | Values keys |
|---|---|---|
| Web front ends | The ACS Admin, the standalone Visualiser, Grafana | `admin`, `visualiser`, `grafana` |
| Identity and sign-in | Kerberos KDC and the KerberosKey operator, Keycloak (OpenID Connect), User Admin | `identity`, `openid`, `userAdmin` |
| Factory+ core services | Directory, Auth, ConfigDB, Command Escalation, Files, Git | `directory`, `auth`, `configdb`, `cmdesc`, `files`, `git` |
| Messaging | HiveMQ MQTT broker with the Factory+ authentication extension | `mqtt` |
| Data | `acs-ingest` (Sparkplug and UNS historians and the UNS ingester), InfluxDB 2, i3X, Data Access | `ingest`, `historians`, `unsIngesters`, `influxdb2`, `i3x`, `dataAccess` |
| Edge management | Cluster Manager, central monitor, ISA-95 placement watcher, Gateway Depot | `clusterManager`, `monitor`, `placementWatcher`, `gatewayDepot` |
| Platform | PostgreSQL through the Kubegres operator, Traefik ingress, the `service-setup` Job | `postgres`, `kubegres`, `traefik`, `serviceSetup` |
| Off by default | MetaDB, Briefcase, OpenMetadata | `metadb`, `briefcase`, `openmetadata` |

Third-party charts come in as dependencies: Traefik 23.1.0, Grafana 6.52.4, InfluxDB 2 2.1.1, cert-manager v1.14.4 (only with Let's Encrypt), and OpenMetadata 2.0.6 and the SMB CSI driver 1.20.4 (only when you turn them on). The full list of components is in the [component reference](../docs/reference/components.md).

## Before you install

Check the requirements in [Before you begin](../docs/getting-started/before-you-begin.md). In short, you need a Kubernetes cluster with amd64 nodes, a default StorageClass, a LoadBalancer for Traefik, DNS records for the ACS host names, Helm 3.14 or later (or Helm 4) and kubectl. The chart declares no minimum Kubernetes version.

Two limits come from the chart itself. The release must be called `acs`, because several templates name the `acs-influxdb2` and `acs-traefik` services directly. You can install only one ACS per cluster, because the chart creates cluster-wide objects with fixed names.

## Install

```sh
helm repo add acs https://amrc-factoryplus.github.io/amrc-connectivity-stack/build
helm repo update
helm install acs acs/amrc-connectivity-stack --version 7.12.0 \
  --namespace factory-plus --create-namespace \
  -f values.yaml --wait --timeout 30m
```

`helm install` can return before ACS is ready, because the `service-setup` Job that configures the services is a plain Job, not a Helm hook. Wait for it to complete:

```sh
kubectl -n factory-plus get jobs
```

Setup has finished when the `service-setup-<random>` Job shows `1/1` completions. Then read the admin password:

```sh
kubectl -n factory-plus get secret admin-password -o jsonpath='{.data.password}' | base64 --decode
```

Sign in to the Admin at `https://admin.<acs.baseUrl>` as `admin`.

For a first install on a test cluster, follow [Install ACS on a test cluster](../docs/getting-started/install-acs.md). For a site that people will rely on, follow [Install ACS for production](../docs/guides/operate/install-for-production.md).

## Values you must set

The chart ships placeholder values, and its `required` checks only catch empty ones, so nothing stops an install with the placeholders. Set these yourself:

| Value | Default | What it is |
|---|---|---|
| `acs.organisation` | `AMRC` | Your organisation's name. It is part of every Sparkplug group and service address, and it names the ISA-95 Enterprise that unplaced devices go into. Set it to your own name, for example `my-org`. |
| `acs.baseUrl` | `factoryplus.myorganisation.com` | The DNS domain ACS serves from. Every service gets a host name under it, such as `admin.acs.example.com`. |
| `identity.realm` | `FACTORYPLUS.MYORGANISATION.COM` | The Kerberos realm. Every user, service and edge account is created in it. By convention it is `acs.baseUrl` in capitals, for example `ACS.EXAMPLE.COM`. |
| TLS | `acs.secure: true`, `acs.letsEncrypt.enabled: false` | With the defaults you must create a TLS Secret called `factoryplus-tls` (or the name in `acs.tlsSecretName`) in the release namespace. The other choices are Let's Encrypt, or plain HTTP for a test install. |

Choose all three names before you install, because the chart has no step that renames them later.

The values an operator usually changes are described in the [Helm values reference](../docs/reference/helm-values.md). [`values.yaml`](values.yaml) is the full list, with a comment on each value, and it is the source of truth.

## Upgrade

```sh
helm repo update
helm upgrade acs acs/amrc-connectivity-stack --version <new version> \
  --namespace factory-plus -f values.yaml --wait --timeout 30m
```

- Read the [release notes](../docs/reference/release-notes.md) for every version between yours and the new one first.
- Pass your full values file with `-f`. Never use `--reuse-values`, because it replays the values saved with the old release, which lack any section the new chart added, and the upgrade fails. If you do not have your values file, use `--reset-then-reuse-values` (Helm 3.14 or later) instead.
- Before every upgrade a `pre-upgrade` hook dumps the ConfigDB database to the `configdb-backups` volume and keeps the newest 5 (`configdb.backup.retention`). It does not back up anything else.
- Wait for the new `service-setup` Job to complete, as after an install.

The full procedure is in [Upgrade ACS](../docs/guides/operate/upgrade.md). Upgrades from version 6 to version 7 have their own guide, [Upgrade to ACS 7](../docs/guides/operate/upgrade-to-v7.md).

## Uninstall

```sh
helm uninstall acs --namespace factory-plus
```

A `post-delete` hook removes the finalizers from the namespace's `KerberosKey` objects so that the namespace can be deleted. The uninstall leaves these behind:

- Volumes marked `helm.sh/resource-policy: keep`: `kdc-storage`, `git-storage`, `files-storage`, `gateway-depot-storage`, `acs-grafana` and `acs-influxdb2` (and `metadb-storage` if MetaDB was on).
- The PostgreSQL volumes (the main database and the unused `manager-database`), which the Kubegres operator created rather than Helm.
- Secrets marked `keep`: `keycloak-clients`, `grafana-admin-user`, `influxdb-auth`, `postgres-secret` and `manager-database-secret`, and Secrets made by the KerberosKey operator, such as `admin-password` and `krb5-keytabs`.
- The custom resource definitions in [`crds/`](crds/), `kerberos-keys.factoryplus.app.amrc.co.uk` and `kubegres.kubegres.reactive-tech.io`, because Helm never deletes CRDs.

The `configdb-backups` volume is not kept, so copy any backups you want off the cluster before you uninstall. To remove everything, delete the namespace and then the CRDs. [Install ACS for production](../docs/guides/operate/install-for-production.md#uninstall-acs) gives the commands.

## Installing from a Git checkout

`version` in [`Chart.yaml`](Chart.yaml) is a placeholder (`3.1.0`) that the release workflow replaces. Image tags default to `v<chart version>`, so a chart installed from a checkout pulls `v3.1.0` images unless you set `acs.defaultTag` to a real release tag, for example `v7.12.0`. You also need to run `helm dependency build deploy` first to fetch the subcharts.

[`build/`](build/README.md) is where the release workflow packages the chart, and [`test/`](test/) holds chart checks that CI runs. Neither changes what the chart installs.

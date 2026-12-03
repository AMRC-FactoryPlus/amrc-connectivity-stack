# OpenMetadata

[OpenMetadata](https://open-metadata.org/) is an open-source data catalogue that the ACS chart can install beside ACS as an optional add-on. The add-on is off by default.

OpenMetadata records what data assets exist (databases, files, pipelines), what is in them, who owns them and how they relate.

## What OpenMetadata is in ACS

OpenMetadata runs as a standalone catalogue inside the ACS release. Nothing in ACS sends metadata to OpenMetadata, and OpenMetadata is not connected to Factory+ identities, ConfigDB or Auth. You add the data sources you want catalogued from OpenMetadata's own web interface, using its connectors.

Turn on OpenMetadata if your site wants a catalogue of data held outside ACS, such as databases and file shares, and you want the catalogue deployed and upgraded with the rest of ACS. If you only need to find and share ACS data, use the Admin's Explorer and Datasets pages instead.

OpenMetadata needs its own database, search index and job scheduler, so it adds several pods and volumes to the release.

## What the chart deploys

The chart installs two upstream charts from `https://helm.open-metadata.org/`, both at version 2.0.6, as dependencies in `deploy/Chart.yaml`.

| Component | From | Does |
| --- | --- | --- |
| OpenMetadata server | `openmetadata` chart | The catalogue's web interface and API |
| MySQL | `openmetadata-dependencies` chart | OpenMetadata's own database, holding the `openmetadata_db` and `airflow_db` databases |
| OpenSearch | `openmetadata-dependencies` chart | The search index behind OpenMetadata's search. The upstream chart calls it `elasticsearch` in value and Secret names |
| Airflow | `openmetadata-dependencies` chart | Runs OpenMetadata's ingestion pipelines on a schedule |

The chart uses two ACS builds of upstream images, which replace the log4j libraries bundled in the upstream images:

* `ghcr.io/amrc-factoryplus/openmetadata-ingestion:2.0.6-patched` for Airflow
* `ghcr.io/amrc-factoryplus/opensearch:3.8.0-patched` for OpenSearch

[`acs-openmetadata/README.md`](../../acs-openmetadata/README.md) explains the patches and how the images are built.

OpenMetadata uses its own MySQL, not the ACS PostgreSQL database, because the ACS database only accepts Kerberos authentication and the upstream charts can only sign in to a database with a username and password.

The chart also adds these to the release:

* The host `openmetadata.<acs.baseUrl>`, routed to the OpenMetadata server. With Let's Encrypt, the chart adds the host to the certificate.
* A Directory entry for the OpenMetadata service at that address.
* Two persistent volume claims for Airflow, `manual-airflow-dags` and `manual-airflow-logs`.
* Generated passwords for MySQL, Airflow and OpenSearch, in the Secrets listed under [Secrets](#secrets).

## Before you begin

* DNS for `openmetadata.<acs.baseUrl>` must reach the ACS ingress. A wildcard record for `*.<acs.baseUrl>` covers the host.
* MySQL, OpenSearch and Airflow each claim a volume, so the cluster needs a default storage class, or you set `openmetadataStorage.storageClassName`.
* The chart's OpenMetadata values assume the Helm release is named `acs`. `deploy/values.yaml` sets the Airflow address the OpenMetadata server uses to `http://acs-api-server:8080`, and that name comes from the release name.

## Turn on OpenMetadata

### On a new install

Set both values in your values file before you install.

```yaml
openmetadata:
  enabled: true
openmetadata-dependencies:
  enabled: true
```

### On an existing release

Turning OpenMetadata on with `helm upgrade` fails with `PASSWORDS ERROR` unless one Secret exists first. A fresh install does not hit the error.

Helm renders every template before it creates anything, so on the first upgrade neither the ACS template nor the MySQL chart can see the MySQL Secret the other is about to create. The MySQL chart refuses to make up a password during an upgrade, so the upgrade fails.

1. Create the MySQL Secret by hand, in the release namespace, and mark it to be kept.

   ```sh
   kubectl create secret generic openmetadata-mysql-secrets \
     --namespace <namespace> \
     --from-literal=mysql-root-password="$(openssl rand -base64 24)" \
     --from-literal=mysql-password="$(openssl rand -base64 24)" \
     --from-literal=mysql-replication-password="$(openssl rand -base64 24)"

   kubectl annotate secret openmetadata-mysql-secrets -n <namespace> \
     helm.sh/resource-policy=keep
   ```

2. Set `openmetadata.enabled: true` and `openmetadata-dependencies.enabled: true` in your values file and [upgrade the release](../guides/operate/upgrade.md).

Check: the OpenMetadata, MySQL, OpenSearch and Airflow pods reach `Running` (`kubectl -n <namespace> get pods`), and `https://openmetadata.<acs.baseUrl>` shows the OpenMetadata sign-in page. On network block storage the first MySQL start can take several minutes.

## Sign in

The chart does not configure an authentication provider for OpenMetadata, so OpenMetadata uses its upstream default sign-in. OpenMetadata is not connected to Keycloak, and Factory+ accounts do not work there. The [OpenMetadata documentation](https://docs.open-metadata.org/) gives the default administrator account and shows how to connect OpenMetadata to an identity provider.

## Catalogue SMB file shares

OpenMetadata has no SMB connector. The chart can mount SMB shares read-only and serve them to OpenMetadata over SFTP inside the cluster, as [Catalogue SMB shares in OpenMetadata](openmetadata-smb.md) describes.

## Storage

Airflow's scheduler, triggerer and API server all mount the DAGs and logs volumes. By default those are `ReadWriteOnce` volumes on the cluster's default storage class. Only one node can attach a `ReadWriteOnce` volume, so the chart gives the three pods a required `podAffinity` that keeps them on the same node. The chart also runs Airflow with the `LocalExecutor` and no worker pods, so no other pod needs those volumes.

| Value | Default | Meaning |
| --- | --- | --- |
| `openmetadataStorage.storageClassName` | empty | Storage class for the Airflow volumes. Empty means the cluster default |
| `openmetadataStorage.accessMode` | `ReadWriteOnce` | Access mode for the Airflow volumes |
| `openmetadataStorage.dagsSize` | `1Gi` | Size of `manual-airflow-dags` |
| `openmetadataStorage.logsSize` | `10Gi` | Size of `manual-airflow-logs` |

On a cluster with a `ReadWriteMany` storage class (such as CephFS or NFS) you can set `accessMode: ReadWriteMany` and `storageClassName` to that class. The affinity is then not needed.

Neither field can change on an existing volume claim. To switch, delete the two claims and upgrade again, which loses their contents.

## Secrets

The chart generates these Secrets on first install. The chart creates each Secret only if the Secret does not already exist, and marks each with `helm.sh/resource-policy: keep`. Upgrades therefore never change the passwords, and `helm uninstall` does not delete the Secrets.

| Secret | Holds |
| --- | --- |
| `openmetadata-mysql-secrets` | MySQL root, user and replication passwords |
| `airflow-mysql-secrets` | The Airflow database user's password |
| `airflow-metadata-db` | Airflow's database connection string, built from the same password |
| `airflow-secrets` | The Airflow admin password, which OpenMetadata also uses to call Airflow |
| `airflow-fernet-key` | Airflow's encryption key |
| `elasticsearch-secrets` | The OpenSearch admin password |

## Troubleshooting

### MySQL keeps restarting on first install

On network block storage the first MySQL start can be slow. The chart allows about ten minutes (`startupProbe` with `initialDelaySeconds: 30` and `failureThreshold: 60`), against about two minutes in the upstream chart.

If MySQL was killed part way through its first start, MySQL finds a half-built data directory on every restart and never comes up. The events show `Container mysql failed startup probe, will be restarted`. A message about `Access denied for user 'root'@'localhost'` in the same events is not a credentials problem, because the message comes from the probe running while setup is still setting the root password.

> [!WARNING]
> The fix below deletes all OpenMetadata and Airflow data. Only use it on a new install.

```sh
kubectl -n <namespace> scale statefulset mysql --replicas=0
kubectl -n <namespace> delete pvc data-mysql-0
```

Then upgrade the release again, which creates the volume claim and starts MySQL. Leave `openmetadata-mysql-secrets` and `airflow-mysql-secrets` in place.

Check: the MySQL logs show `** MySQL setup finished! **`.

### Upgrade fails with `PASSWORDS ERROR`

You turned OpenMetadata on in an existing release without creating `openmetadata-mysql-secrets` first. Follow [On an existing release](#on-an-existing-release).

### Airflow pods fail with a `Multi-Attach` error

A `Multi-Attach` error means two of the Airflow scheduler, triggerer and API server pods are on different nodes, so the `ReadWriteOnce` volumes cannot attach to both. The pods end up on different nodes when they were already spread across nodes before the affinity applied.

To fix the error, scale all three to zero and back up once so that they start together on one node. You can also switch to a `ReadWriteMany` storage class, as [Storage](#storage) describes.

## Related

* [Helm values reference](../reference/helm-values.md)

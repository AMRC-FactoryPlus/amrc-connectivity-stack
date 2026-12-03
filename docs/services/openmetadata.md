# OpenMetadata

This page is for operators deciding whether to turn on the OpenMetadata add-on, and for those who run it. It explains what OpenMetadata is in an ACS install, what the chart deploys, how to turn it on, and how to fix the problems you are most likely to meet.

[OpenMetadata](https://open-metadata.org/) is an open-source data catalogue. It records what data assets exist (databases, files, pipelines), what is in them, who owns them and how they relate. The ACS chart can install it beside ACS as an optional add-on. It is off by default.

## What OpenMetadata is in ACS

OpenMetadata runs as a standalone catalogue inside the ACS release. Nothing in ACS sends metadata to it, and it is not connected to Factory+ identities, ConfigDB or Auth. You add the data sources you want catalogued from OpenMetadata's own web interface, using its connectors.

Turn it on if your site wants a catalogue of data held outside ACS, such as databases and file shares, and you want it deployed and upgraded with the rest of ACS. If you only need to find and share ACS data, the Admin's Explorer and Datasets pages do that without it.

OpenMetadata needs its own database, search index and job scheduler, so it adds several pods and volumes to the release.

## What the chart deploys

The chart installs two upstream charts from `https://helm.open-metadata.org/`, both at version 2.0.6, as dependencies in `deploy/Chart.yaml`.

| Component | From | Does |
| --- | --- | --- |
| OpenMetadata server | `openmetadata` chart | The catalogue's web interface and API |
| MySQL | `openmetadata-dependencies` chart | OpenMetadata's own database, holding the `openmetadata_db` and `airflow_db` databases |
| OpenSearch | `openmetadata-dependencies` chart | The search index behind OpenMetadata's search. The upstream chart calls it `elasticsearch` in value and Secret names |
| Airflow | `openmetadata-dependencies` chart | Runs OpenMetadata's ingestion pipelines on a schedule |

The chart uses two ACS builds of upstream images, `ghcr.io/amrc-factoryplus/openmetadata-ingestion:2.0.6-patched` for Airflow and `ghcr.io/amrc-factoryplus/opensearch:3.8.0-patched` for OpenSearch, which replace the log4j libraries bundled in the upstream images. [`acs-openmetadata/README.md`](../../acs-openmetadata/README.md) explains the patches and how the images are built.

OpenMetadata uses its own MySQL, not the ACS PostgreSQL database, because the ACS database only accepts Kerberos authentication and the upstream charts can only sign in to a database with a username and password.

The chart also adds these to the release.

* The host `openmetadata.<acs.baseUrl>`, routed to the OpenMetadata server. With Let's Encrypt, the chart adds it to the certificate.
* A Directory entry for the OpenMetadata service at that address.
* Two persistent volume claims for Airflow, `manual-airflow-dags` and `manual-airflow-logs`.
* Generated passwords for MySQL, Airflow and OpenSearch, in the Secrets listed under [Secrets](#secrets).

## Before you begin

* DNS for `openmetadata.<acs.baseUrl>` must reach the ACS ingress. A wildcard record for `*.<acs.baseUrl>` covers it.
* The cluster needs a default storage class, or set `openmetadataStorage.storageClassName`. MySQL, OpenSearch and Airflow each claim a volume.
* The chart's OpenMetadata values assume the Helm release is named `acs`. The Airflow address the OpenMetadata server uses is set to `http://acs-api-server:8080` in `deploy/values.yaml`, and that name comes from the release name.

## Turn it on

### On a new install

Set both values in your values file before you install.

```yaml
openmetadata:
  enabled: true
openmetadata-dependencies:
  enabled: true
```

### On an existing release

Turning OpenMetadata on with `helm upgrade` fails with `PASSWORDS ERROR` unless one Secret exists first. Helm renders every template before it creates anything, so on the first upgrade neither the ACS template nor the MySQL chart can see the MySQL Secret the other is about to create, and the MySQL chart refuses to make up a password during an upgrade. A fresh install does not hit this.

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

2. Set `openmetadata.enabled: true` and `openmetadata-dependencies.enabled: true` in your values file and upgrade the release (see [Upgrade ACS](../guides/operate/upgrade.md)).

**Check:** the OpenMetadata, MySQL, OpenSearch and Airflow pods reach `Running` (`kubectl -n <namespace> get pods`), and `https://openmetadata.<acs.baseUrl>` shows the OpenMetadata sign-in page. On network block storage the first MySQL start can take several minutes.

## Sign in

The chart does not configure an authentication provider for OpenMetadata, so OpenMetadata uses its upstream default sign-in. It is not connected to Keycloak, and Factory+ accounts do not work there. See the [OpenMetadata documentation](https://docs.open-metadata.org/) for the default administrator account and for how to connect OpenMetadata to an identity provider.

## Catalogue SMB file shares

OpenMetadata has no SMB connector. The chart can mount SMB shares read-only and serve them to OpenMetadata over SFTP inside the cluster. See [Catalogue SMB shares in OpenMetadata](openmetadata-smb.md).

## Storage

Airflow's scheduler, triggerer and API server all mount the DAGs and logs volumes. By default those are `ReadWriteOnce` volumes on the cluster's default storage class, which only one node can attach. The chart therefore gives the three pods a required `podAffinity`, so they always run on the same node. The chart also runs Airflow with the `LocalExecutor` and no worker pods, so no other pod needs those volumes.

| Value | Default | Meaning |
| --- | --- | --- |
| `openmetadataStorage.storageClassName` | empty | Storage class for the Airflow volumes. Empty means the cluster default |
| `openmetadataStorage.accessMode` | `ReadWriteOnce` | Access mode for the Airflow volumes |
| `openmetadataStorage.dagsSize` | `1Gi` | Size of `manual-airflow-dags` |
| `openmetadataStorage.logsSize` | `10Gi` | Size of `manual-airflow-logs` |

On a cluster with a `ReadWriteMany` storage class (such as CephFS or NFS) you can set `accessMode: ReadWriteMany` and `storageClassName` to that class, and the affinity is then not needed. Both fields cannot change on an existing volume claim, so to switch you delete the two claims and upgrade again, which loses their contents.

## Secrets

The chart generates these Secrets on first install. Each is created only if it does not already exist, and each carries `helm.sh/resource-policy: keep`, so upgrades never change the passwords and `helm uninstall` does not delete them.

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

On network block storage the first MySQL start can be slow. The chart allows about ten minutes (`startupProbe` with `initialDelaySeconds: 30` and `failureThreshold: 60`), against about two minutes in the upstream chart. If MySQL was killed part way through its first start, it finds a half-built data directory on every restart and never comes up. The events show `Container mysql failed startup probe, will be restarted`. A message about `Access denied for user 'root'@'localhost'` in the same events comes from the probe running while setup is still setting the root password, and is not a credentials problem.

> [!WARNING]
> The fix below deletes all OpenMetadata and Airflow data. Only use it on a new install.

```sh
kubectl -n <namespace> scale statefulset mysql --replicas=0
kubectl -n <namespace> delete pvc data-mysql-0
```

Then upgrade the release again, which creates the volume claim and starts MySQL. Leave `openmetadata-mysql-secrets` and `airflow-mysql-secrets` in place. A successful first start logs `** MySQL setup finished! **`.

### Upgrade fails with `PASSWORDS ERROR`

You turned OpenMetadata on in an existing release without creating `openmetadata-mysql-secrets` first. Follow [On an existing release](#on-an-existing-release).

### Airflow pods fail with a `Multi-Attach` error

Two of the Airflow scheduler, triggerer and API server pods are on different nodes, so the `ReadWriteOnce` volumes cannot attach to both. This happens when the pods were already spread across nodes before the affinity applied. Scale all three to zero and back up once so that they start together on one node, or switch to a `ReadWriteMany` storage class (see [Storage](#storage)).

## Related

* [Catalogue SMB shares in OpenMetadata](openmetadata-smb.md)
* [`acs-openmetadata/README.md`](../../acs-openmetadata/README.md), for maintainers who build the patched images.
* [Helm values reference](../reference/helm-values.md)

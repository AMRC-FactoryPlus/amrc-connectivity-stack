# ACS OpenMetadata

`acs-openmetadata` builds the patched OpenMetadata ingestion image, and this README records how the ACS chart configures the optional OpenMetadata deployment and why. It is for contributors who change that configuration or move it to a new upstream release. To turn OpenMetadata on and use it, see [OpenMetadata](../docs/services/openmetadata.md).

| | |
|---|---|
| Type | Support image, and configuration for an optional third-party service |
| Status | Stable |
| Language | Dockerfile, Helm values |
| Image | `ghcr.io/amrc-factoryplus/openmetadata-ingestion:2.0.6-patched` |
| Helm values key | `openmetadata`, `openmetadata-dependencies`, `openmetadataStorage` and `openmetadataSmb` in `deploy/values.yaml` |

## What ACS OpenMetadata does

[OpenMetadata](https://open-metadata.org/) is a data catalogue. ACS can deploy it from two upstream Helm charts, `openmetadata` and `openmetadata-dependencies` (version 2.0.6, from `https://helm.open-metadata.org/`), which `deploy/Chart.yaml` declares as dependencies. Both are off by default (`openmetadata.enabled` and `openmetadata-dependencies.enabled`).

| Part | Comes from | What it does |
|---|---|---|
| OpenMetadata server | `openmetadata` chart | The catalogue's web UI and API. It runs the upstream server image without changes |
| MySQL | `openmetadata-dependencies`, Bitnami `mysql` | Holds the `openmetadata_db` and `airflow_db` databases |
| OpenSearch | `openmetadata-dependencies`, `opensearch` | The search index. The upstream chart calls it "elasticsearch" in its value keys and secret names. It runs the patched image from [`acs-opensearch`](../acs-opensearch/README.md) |
| Airflow | `openmetadata-dependencies`, `airflow` | Runs OpenMetadata's ingestion pipelines on a schedule. OpenMetadata reaches it at `http://acs-api-server:8080` |
| Ingestion image | This folder | The image Airflow runs, with the log4j fix below |
| SMB bridge | `deploy/templates/openmetadata/smb-bridge.yaml` and the `csi-driver-smb` chart (1.20.4) | Serves SMB shares over SFTP so OpenMetadata can catalogue them, when `openmetadataSmb.enabled` is on. See [Catalogue SMB shares in OpenMetadata](../docs/services/openmetadata-smb.md) |

The `csi-driver-smb` dependency has the condition `csi-driver-smb.enabled,openmetadataSmb.enabled`, so it installs with the SMB bridge unless you set `csi-driver-smb.enabled` to `false` on a cluster that already has the driver.

### The patched ingestion image

The `Dockerfile` starts `FROM openmetadata/ingestion:2.0.6`. PySpark, inside that image, bundles `log4j-core` and `log4j-api` 2.20.0, which is affected by CVE-2025-68161, CVE-2026-34477 and CVE-2026-34480. The `Dockerfile` deletes those jars from PySpark's `jars/` folder and downloads 2.26.1 from Maven Central in their place. The log4j 2 API does not change between patch releases, so PySpark works unchanged, whether or not the Spark profiler is used.

The server image needs no patch, because the upstream server image for 2.0.x already carries log4j 2.25.5, which is past the fixed version. Check this again when you move to a new upstream release, and add a patch like this one if a release goes back to an older log4j.

`openmetadata-dependencies.airflow.images.airflow` in `deploy/values.yaml` points Airflow at `ghcr.io/amrc-factoryplus/openmetadata-ingestion` with tag `2.0.6-patched`.

## Configuration

These are the decisions in `deploy/values.yaml` and `deploy/templates/openmetadata/`. Each one works around something in the upstream charts, so keep them in mind when you upgrade.

### A separate MySQL

OpenMetadata has its own MySQL rather than using the ACS PostgreSQL. The ACS PostgreSQL only accepts Kerberos sign-in, and the upstream OpenMetadata and Airflow charts can only sign in to a database with a username and password.

### Generated secrets

The upstream charts expect their passwords (MySQL root and user, the Airflow MySQL user, the Airflow admin user and the OpenSearch admin user) and the Airflow Fernet key to exist as Secrets already. `deploy/templates/openmetadata/openmetadata-secrets.yaml` generates them on the first install:

- Each Secret is wrapped in `{{- if not (lookup "v1" "Secret" .Release.Namespace "<name>") }}`, so an upgrade never replaces an existing password.
- Each carries `helm.sh/resource-policy: keep`, so `helm uninstall` leaves it in place.
- The Airflow MySQL password has to appear in two places that must agree: the MySQL init script that creates `airflow_user`, and the SQLAlchemy connection string in `airflow-metadata-db`. The Airflow chart only accepts the whole connection string, so the template reads the password back from the first Secret, if it exists, to build the second.
- The OpenSearch admin password is made from `randAlpha` and `randNumeric` plus a fixed symbol, because OpenSearch requires upper case, lower case, a digit and a symbol, and Sprig has no single function for that.

`deploy/values.yaml` passes these Secrets to the charts through each chart's own `secretRef` or `existingSecret` setting.

Because Helm renders every template against the cluster as it was before the upgrade, turning OpenMetadata on in an existing release fails with `PASSWORDS ERROR` from the MySQL chart. The [OpenMetadata guide](../docs/services/openmetadata.md#on-an-existing-release) gives the one-off step that avoids it.

### MySQL init scripts

The `openmetadata-dependencies` chart's defaults include two init scripts under `mysql.initdbScripts` with fixed passwords. Helm merges maps rather than replacing them, so `deploy/values.yaml` sets both upstream keys to `null` (which deletes a key on merge) and adds `init_airflow_db_scripts.sh` instead. Because it is a shell script, not SQL, it can use `MYSQL_ROOT_PASSWORD` and `AIRFLOW_MYSQL_PASSWORD` from the container's environment. The `openmetadata_db` database and user need no script, because `mysql.auth.database` and `mysql.auth.username` make the Bitnami chart create them.

### MySQL startup probe

The Bitnami chart's default startup probe gives MySQL about two minutes to start. On network block storage the first `mysqld --initialize` can take longer, and a container killed part way through never recovers. `mysql.primary.startupProbe` sets `initialDelaySeconds: 30` and `failureThreshold: 60`, which allows about ten minutes.

### No runtime pip install

`openmetadata-dependencies.airflow.env` sets `_PIP_ADDITIONAL_REQUIREMENTS` to an empty string, so no Airflow container installs packages when it starts, even if a future upstream chart adds some. The ingestion image already has the Airflow providers it needs. If the Airflow scheduler or `airflow db migrate` fails against MySQL with a `CREATE INDEX IF NOT EXISTS` error, add a FAB provider version to the `Dockerfile` that matches the image's Airflow version.

### One node for Airflow

The Airflow chart's default `CeleryExecutor` needs its DAG and log folders on `ReadWriteMany` volumes, which most ACS clusters do not have. `deploy/values.yaml` uses `LocalExecutor` with `workers.replicas: 0` instead. The api-server, scheduler and triggerer still all mount the same `ReadWriteOnce` volumes, so they have a required `podAffinity` on each other that keeps them on one node.

`deploy/templates/openmetadata/openmetadata-logs.pvc.yaml` creates the `manual-airflow-logs` and `manual-airflow-dags` PVCs, and the chart uses them through `existingClaim`. Their storage class, access mode and sizes come from `openmetadataStorage`. On a cluster with a `ReadWriteMany` class you can set `openmetadataStorage.accessMode: ReadWriteMany` and remove the `podAffinity`. Both settings are fixed once a PVC exists, so changing them means deleting and recreating the PVCs.

The upstream chart also mounts its own `acs-dags` volume into the api-server through `apiServer.extraVolumes`, for the DAGs OpenMetadata generates. `deploy/values.yaml` replaces `apiServer.extraVolumes` to mount `manual-airflow-dags` there instead, so the scheduler reads the DAGs the api-server writes and no `acs-dags` PVC is created. If you remove that override, the api-server will not start until an `acs-dags` PVC exists.

## Develop

### Build the ingestion image

You need `docker buildx` and the [`crane`](https://github.com/google/go-containerregistry) command line tool. CI does not build this image, so build and push it by hand when it changes:

```bash
cd acs-openmetadata
make build
```

`make build` (from `mk/acs.docker.mk`) runs `docker buildx build --push --platform linux/amd64` with the tag `<registry>/openmetadata-ingestion:2.0.6-patched`, and then `crane flatten` on the pushed image. Deleting a file in a `Dockerfile` only hides it behind a whiteout, and the old jar is still in the base image's layer, where scanners that read a node's disk will find it. Flattening merges the layers through the registry API, so the old jar is gone. `crane` keeps the image's configuration (`ENV`, `ENTRYPOINT`, `CMD`, `USER` and so on). The `Makefile` turns this on with `flatten=1`, as the [`acs-opensearch`](../acs-opensearch/README.md) `Makefile` does, and no other ACS image sets it.

The `Makefile` sets `version=2.0.6` with `=` rather than `?=`, so the tag follows the upstream image, not the Git tag or a `version` line in `config.mk`.

### Move to a new upstream release

1. Change the `version` of both `openmetadata` and `openmetadata-dependencies` in `deploy/Chart.yaml`, and run `helm dependency update` in `deploy/`.
2. Change the `FROM` tag in this `Dockerfile` and `version` in this `Makefile`. Check which log4j PySpark bundles in the new image, and whether the patch is still needed.
3. Check the log4j version in the new server image. If it is older than the fixed version, add a patched server image.
4. Compare the new `openmetadata-dependencies` default values with the overrides above: the init scripts, the startup probe, `_PIP_ADDITIONAL_REQUIREMENTS`, the executor, `apiServer.extraVolumes` and the secret references.
5. Build and push the image, and change the tag in `openmetadata-dependencies.airflow.images.airflow`.
6. Do the same for [`acs-opensearch`](../acs-opensearch/README.md) if the OpenSearch version changes.

## Test

There are no automated tests. After a change, fetch the subcharts and render the chart with OpenMetadata on, using the values file of a test install, and check the output:

```bash
helm dependency update deploy
helm template acs deploy -f my-values.yaml \
    --set openmetadata.enabled=true --set openmetadata-dependencies.enabled=true
```

Then install it on a test cluster, sign in to OpenMetadata, and run one ingestion pipeline from its UI.

## Related

- [OpenMetadata](../docs/services/openmetadata.md): turning it on, signing in, and troubleshooting
- [Catalogue SMB shares in OpenMetadata](../docs/services/openmetadata-smb.md)
- [`acs-opensearch`](../acs-opensearch/README.md): the patched OpenSearch image
- [Components](../docs/reference/components.md): the optional third-party charts in ACS

# Upgrade ACS

Move an existing ACS install to a newer release with `helm upgrade`, then wait for setup to finish and check the result.

Upgrades between major versions have their own guide as well:

- From version 6 to version 7: [Upgrade to ACS 7](upgrade-to-v7.md).
- From version 5 to version 6: the "Upgrade procedure" in the v6.0.0 section of the [release notes](../../reference/release-notes.md#upgrade-procedure).

## Before you upgrade

1. Find the version you run now:

   ```sh
   helm list --namespace factory-plus
   ```

   The `CHART` column shows `amrc-connectivity-stack-<version>`.

2. Read the release notes for every version after yours, up to and including the one you are moving to. The notes for v7.21.0 and later are on the [GitHub releases page](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases), and the notes for v7.20.0 and earlier are on the [release notes page](../../reference/release-notes.md). Look for entries headed "Upgrading" or "Before you upgrade". Those entries say what to do before, during and after the upgrade, and which changes are one way.

3. Check DNS and your certificate. A new release can add a host name, which a wildcard DNS record and a wildcard certificate already cover. If you use separate records, or Let's Encrypt, add the record for the new name before you upgrade, because a name on the Let's Encrypt certificate that does not resolve stops the whole certificate from renewing.

4. Have your values file ready, because you pass it again on every upgrade. If you do not have the file, save the values the current release was installed with:

   ```sh
   helm get values acs --namespace factory-plus -o yaml > values.yaml
   ```

5. Take backups. The chart dumps the ConfigDB database automatically before every upgrade, but nothing else. If the release notes say a change is one way, or if you want to be able to go back, first take the backups described in [Back up and restore ACS](back-up-and-restore.md).

6. Expect a short interruption. Every upgrade restarts the MQTT broker and Keycloak once the `service-setup` Job has finished, so devices and clients reconnect. Pods restart onto their new images, and Edge Agents restart when their edge cluster picks up the new edge charts.

## Run the upgrade

1. Update the Helm repository and list the versions it has:

   ```sh
   helm repo update
   helm search repo acs/amrc-connectivity-stack --versions | head
   ```

2. Upgrade ACS. Helm upgrades to the newest full release. To move to a particular release instead, add `--version` with its chart version, for example `--version 7.13.0`.

   ```sh
   helm upgrade acs acs/amrc-connectivity-stack \
     --namespace factory-plus -f values.yaml --wait --timeout 30m
   ```

### Pass your values with `-f`, never `--reuse-values`

`--reuse-values` replays the values saved with the old release. When a new release adds a section to the chart's values, the saved values do not have that section. The upgrade then fails with a nil pointer error that names the new section, for example `.Values.placementWatcher.enabled`.

Pass your full values file with `-f values.yaml` instead, and the new chart's defaults apply to everything your file does not set. If you have no values file and do not want to save one, use `--reset-then-reuse-values` (Helm 3.14 or later). That flag starts from the new chart's defaults and applies the old release's values over them.

## What happens during an upgrade

1. A `pre-upgrade` hook Job, `configdb-pre-upgrade-backup`, backs up ConfigDB. The Job waits for the KDC, then dumps the ConfigDB database to the `configdb-backups` volume and deletes the oldest dumps beyond 5 (`configdb.backup.retention`). If the Job fails, Helm stops the upgrade before it changes anything. The hook only runs when that volume already exists, so Helm skips it on the first upgrade after you turn `configdb.backup.enabled` on.
2. Helm updates the Deployments and other Kubernetes objects, and each pod whose image changed restarts on the new image. Every ACS service uses a content tag, which changes only when its sources change, so an upgrade restarts only the services it changes (see [Content tags](#content-tags)). When the broker does change, Kubernetes starts the new broker and stops the old one only once the new one is listening, so clients reconnect straight away.
3. A new `service-setup` Job, called `service-setup-<random>`, loads this release's configuration and runs any migrations. The Job also sets up Keycloak, publishes this release's edge Helm charts to the central Git server, and (since version 7) moves Edge Agent connections to split drivers. Last, the Job restarts Keycloak, and restarts the MQTT broker if the permissions it gives clients have changed, so connected clients reconnect with the new permissions.
4. The edge charts go to the `acs` branch of the `shared/helm` repository on the central Git server. Edge clusters deploy from the `main` branch and check it for new commits every 3 minutes. If nobody has committed to `main`, the Job moves `main` to the new charts too, and the edge clusters pick them up from there. If your site has committed its own changes to `main`, the Job leaves `main` alone, and your edge clusters keep the old release until you merge `acs` into `main`. [Upgrade to ACS 7](upgrade-to-v7.md#edge-charts) explains how.
5. Flux on each edge cluster upgrades every edge deployment to the new charts. An Edge Agent restarts only if its pod changed, which happens when the release changed the Edge Agent image, one of its drivers' images, or the `edge-agent` chart's pod template. The edge images use content tags too, so most upgrades leave Edge Agents running and they lose no data. The first upgrade to a release with edge content tags restarts every Edge Agent once, because its images move from the release tag to a content tag.

### Content tags

A released chart points every ACS service image at a content tag, such as `src-7a979a5a3178`, instead of the release tag. A content tag names an image by its sources, so a release that doesn't change an image gives the same tag and Kubernetes leaves its pods running. Only the service-setup Job's own images use the release tag. Setting `acs.defaultTag`, or an image's own `tag`, overrides the content tag.

So after an upgrade, some services run images built for an earlier release. The Admin shows the release that is installed: it reads the number from a ConfigMap, which Kubernetes updates within a minute or so of the upgrade without restarting the pod.

The service-setup Job also writes the content tags of the edge images into the edge charts it publishes: the Edge Agent (`acs-edge`), its drivers (`edge-*`), Edge Sync, the edge monitor and the edge OPC UA server. An edge deployment uses a content tag for an image only if the deployment doesn't set that image's `tag` or `registry`, or the `image.default` tag or registry, in its values. A deployment that pins an older release with `image.default.tag` keeps that release. The Job writes no edge content tags if you set `acs.contentTags: false`, `acs.defaultTag` or `edgeHelm.image.tag`.

If your site copies images into its own registry (`acs.defaultRegistry`) by release tag, either copy the `src-*` tags too, or set `acs.contentTags: false` in your values. Without one of these, the new pods can't pull their images, and Kerberos authentication stops until the KDC can.

## Wait for setup to finish

`helm upgrade` can report success before ACS is configured, because the `service-setup` Job is a plain Job, not a Helm hook. Wait for the new Job:

```sh
JOB=$(kubectl -n factory-plus get jobs -o name --sort-by=.metadata.creationTimestamp \
  | grep service-setup | tail -n 1)
kubectl -n factory-plus wait --for=condition=complete "$JOB" --timeout=30m
```

Check: the wait command prints `condition met`.

The Job retries until it succeeds, and each retry restarts the failed container in the same pod. A pod that shows `Init:Error` or `Init:CrashLoopBackOff` and some restarts while services restart is therefore normal.

Each step runs in its own init container, in this order: `service-setup`, `edge-helm-charts`, `split-drivers`, `load-schemas`, `mqtt-acl`, then the `restart-mqtt` container. The `restart-mqtt` log says whether it restarted the broker. To read the log of one container:

```sh
kubectl -n factory-plus logs "$JOB" -c service-setup
kubectl -n factory-plus logs "$JOB" -c edge-helm-charts
```

## Check the upgrade

1. `helm list --namespace factory-plus` shows the new chart version.
2. Every pod is `Running` or `Completed`: `kubectl -n factory-plus get pods`.
3. The Admin's Home page shows the new ACS version.
4. Your edge clusters show **Reporting** on their pages in the Admin, and their devices publish data again once the Edge Agents have restarted on the new charts.
5. The `edge-helm-charts` log has no line starting `WARNING: branch main of shared/helm has commits of its own`. If the log has that line, your edge clusters are still on the old release, so merge `acs` into `main` as described in [Edge charts](upgrade-to-v7.md#edge-charts).

## If the upgrade fails

| Symptom | Cause and fix |
|---|---|
| `nil pointer evaluating interface {}.enabled` (or similar) naming a values section | You used `--reuse-values`. Run the upgrade again with `-f values.yaml`, or with `--reset-then-reuse-values`. |
| `pre-upgrade hooks failed` | The ConfigDB backup Job failed, so nothing was changed. Read its log with `kubectl -n factory-plus logs job/configdb-pre-upgrade-backup` (the Job is deleted 5 minutes after it finishes). Fix the cause, for example a full `configdb-backups` volume, and run the upgrade again. |
| Helm 4 reports a conflict with the `kubectl-patch` field manager | Someone patched an object by hand, and Helm 4's server-side apply will not overwrite their change. Run the upgrade once with `--force-conflicts`. Later upgrades need no flag. |
| `helm upgrade` times out | Usually a pod that cannot start. Look for pods that are not `Running` with `kubectl -n factory-plus get pods`, and see [Troubleshoot ACS](troubleshooting.md). |
| The `service-setup` Job never completes | See [Troubleshoot ACS](troubleshooting.md#the-service-setup-job-never-completes). |

## Going back to an earlier release

`helm rollback acs <revision> --namespace factory-plus` puts the Kubernetes objects back as they were at an earlier revision, and `helm history acs --namespace factory-plus` lists the revisions. A rollback does not undo changes to data. Several services migrate their databases or volumes when they first start on a new release, and the older release may not start against the migrated data.

The release notes say which upgrades are one way, for example:

- Version 7 moves Edge Agent connections to split drivers, and going back to version 6 is not supported. Fix forward instead, as described in [Upgrade to ACS 7](upgrade-to-v7.md).
- Version 6 migrated Grafana's database and the Directory database one way.

To go back across a one-way change, you need the backups you took before the upgrade. The automatic ConfigDB dump alone is not enough, because other services keep their own data. [Back up and restore ACS](back-up-and-restore.md) describes how to restore.

## Next steps

- [Upgrade to ACS 7](upgrade-to-v7.md), if you are moving from version 6
- [Troubleshoot ACS](troubleshooting.md)

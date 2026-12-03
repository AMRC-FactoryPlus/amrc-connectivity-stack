# Upgrade ACS

This guide is for operators who move an existing ACS install to a newer release. It covers what to read and check first, the upgrade command, how to tell the upgrade has finished, and what you can and cannot undo.

Upgrades between major versions have their own guide as well:

- From version 6 to version 7: [Upgrade to ACS 7](upgrade-to-v7.md).
- From version 5 to version 6: the "Upgrade procedure" in the v6.0.0 section of the [release notes](../../reference/release-notes.md#upgrade-procedure).

## Before you upgrade

1. **Find the version you run now.**

   ```sh
   helm list --namespace factory-plus
   ```

   The `CHART` column shows `amrc-connectivity-stack-<version>`.

2. **Read the release notes** for every version after yours, up to and including the one you are moving to, in the [release notes](../../reference/release-notes.md). Look for entries headed "Upgrading" or "Before you upgrade". They say what to do before, during and after the upgrade, and which changes are one way.

3. **Check DNS and your certificate.** A new release can add a host name. A wildcard DNS record and a wildcard certificate cover it already. With separate records, or with Let's Encrypt, add the record before you upgrade, because a name on the Let's Encrypt certificate that does not resolve stops the whole certificate from renewing.

4. **Have your values file.** You pass it again on every upgrade. If you do not have it, save the values the current release was installed with:

   ```sh
   helm get values acs --namespace factory-plus -o yaml > values.yaml
   ```

5. **Take backups.** Before every upgrade the chart dumps the ConfigDB database automatically, but nothing else. If the release notes say a change is one way, or if you want to be able to go back, take the backups described in [Back up and restore ACS](back-up-and-restore.md) first.

6. **Expect a short interruption.** Every upgrade restarts the MQTT broker and Keycloak once the `service-setup` Job has finished, so devices and clients reconnect. Pods restart onto their new images, and Edge Agents restart when their edge cluster picks up the new edge charts.

## Run the upgrade

1. Update the Helm repository and check the version you want is there:

   ```sh
   helm repo update
   helm search repo acs/amrc-connectivity-stack --versions | head
   ```

2. Upgrade, pinned to that version:

   ```sh
   helm upgrade acs acs/amrc-connectivity-stack --version 7.12.0 \
     --namespace factory-plus -f values.yaml --wait --timeout 30m
   ```

### Pass your values with `-f`, never `--reuse-values`

`--reuse-values` replays the values saved with the old release. When a new release adds a section to the chart's values, the saved values do not have it, and the upgrade fails with a nil pointer error that names the new section (for example `.Values.placementWatcher.enabled`).

Pass your full values file with `-f values.yaml` instead. The new chart's defaults then apply to everything your file does not set. If you have no values file and do not want to save one, use `--reset-then-reuse-values` (Helm 3.14 or later), which starts from the new chart's defaults and applies the old release's values over them.

## What happens during an upgrade

1. **ConfigDB backup.** A `pre-upgrade` hook Job, `configdb-pre-upgrade-backup`, waits for the KDC, then dumps the ConfigDB database to the `configdb-backups` volume and deletes the oldest dumps beyond 5 (`configdb.backup.retention`). If the Job fails, Helm stops the upgrade before it changes anything. The hook only runs when that volume already exists, so it is skipped on the first upgrade after you turn `configdb.backup.enabled` on.
2. **Kubernetes objects.** Helm updates the Deployments and other objects, and each pod restarts on the new image.
3. **The `service-setup` Job.** A new Job called `service-setup-<random>` loads this release's configuration, runs any migrations, sets up Keycloak, publishes this release's edge Helm charts to the central Git server, and (since version 7) moves Edge Agent connections to split drivers. It then restarts the MQTT broker and Keycloak.
4. **Edge clusters.** The edge charts go to the `acs` branch of the `shared/helm` repository on the central Git server. If nobody has committed to its `main` branch, the Job moves `main` to the new charts too, and edge clusters, which deploy from `main` and check it for new commits every 3 minutes, pick them up from there. If your site has committed its own changes to `main`, the Job leaves it alone and your edge clusters keep the old release until you merge `acs` into `main`. [Upgrade to ACS 7](upgrade-to-v7.md#edge-charts) explains how.

## Wait for setup to finish

`helm upgrade` can report success before ACS is configured, because the `service-setup` Job is a plain Job, not a Helm hook. Wait for the new Job:

```sh
JOB=$(kubectl -n factory-plus get jobs -o name --sort-by=.metadata.creationTimestamp \
  | grep service-setup | tail -n 1)
kubectl -n factory-plus wait --for=condition=complete "$JOB" --timeout=30m
```

The Job retries until it succeeds, restarting the failed container in the same pod, so a pod that shows `Init:Error` or `Init:CrashLoopBackOff` and some restarts while services restart is normal. Each step runs in its own init container, in this order: `service-setup`, `edge-helm-charts`, `split-drivers`, `load-schemas`, then the `restart-mqtt` container. To read one:

```sh
kubectl -n factory-plus logs "$JOB" -c service-setup
kubectl -n factory-plus logs "$JOB" -c edge-helm-charts
```

**Check:** the wait command prints `condition met`.

## Check the upgrade

1. `helm list --namespace factory-plus` shows the new chart version.
2. Every pod is `Running` or `Completed`: `kubectl -n factory-plus get pods`.
3. The Admin's Home page shows the new ACS version.
4. Your edge clusters show **Reporting** on their pages in the Admin, and their devices publish data again once the Edge Agents have restarted on the new charts.
5. The `edge-helm-charts` log has no line starting `WARNING: branch main of shared/helm has commits of its own`. If it has one, your edge clusters are still on the old release. Merge `acs` into `main` as described in [Edge charts](upgrade-to-v7.md#edge-charts).

## If the upgrade fails

| Symptom | Cause and fix |
|---|---|
| `nil pointer evaluating interface {}.enabled` (or similar) naming a values section | You used `--reuse-values`. Run the upgrade again with `-f values.yaml`, or with `--reset-then-reuse-values`. |
| `pre-upgrade hooks failed` | The ConfigDB backup Job failed, so nothing was changed. Read its log with `kubectl -n factory-plus logs job/configdb-pre-upgrade-backup` (the Job is deleted 5 minutes after it finishes). Fix the cause, for example a full `configdb-backups` volume, and run the upgrade again. |
| Helm 4 reports a conflict with the `kubectl-patch` field manager | Someone patched an object by hand, and Helm 4's server-side apply will not overwrite their change. Run the upgrade once with `--force-conflicts`. Later upgrades need no flag. |
| `helm upgrade` times out | Usually a pod that cannot start. Look for pods that are not `Running` with `kubectl -n factory-plus get pods`, and see [Troubleshoot ACS](troubleshooting.md). |
| The `service-setup` Job never completes | See [Troubleshoot ACS](troubleshooting.md#the-service-setup-job-never-completes). |

## Going back to an earlier release

`helm rollback acs <revision> --namespace factory-plus` puts the Kubernetes objects back as they were at an earlier revision (`helm history acs --namespace factory-plus` lists them). It does not undo changes to data. Several services migrate their databases or volumes when they first start on a new release, and the older release may not start against the migrated data. The release notes say which upgrades are one way, for example:

- Version 7 moves Edge Agent connections to split drivers, and going back to version 6 is not supported. Fix forward instead, as described in [Upgrade to ACS 7](upgrade-to-v7.md).
- Version 6 migrated Grafana's database and the Directory database one way.

To go back across a one-way change, you need the backups you took before the upgrade. The automatic ConfigDB dump alone is not enough, because other services keep their own data. Restoring is described in [Back up and restore ACS](back-up-and-restore.md).

## Next steps

- [Upgrade to ACS 7](upgrade-to-v7.md), if you are moving from version 6
- [Troubleshoot ACS](troubleshooting.md)
- [Release notes](../../reference/release-notes.md)

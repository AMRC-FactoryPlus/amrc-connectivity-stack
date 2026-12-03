# Back up and restore ACS

An ACS central cluster keeps its state in PostgreSQL databases, volumes and Secrets. ACS backs up only the ConfigDB database by itself, before every `helm upgrade`, so everything else needs a backup that you set up yourself.

The commands below use the namespace `factory-plus`. Set `NS` to the namespace you installed into:

```sh
NS=factory-plus
```

## Where ACS keeps its state

| Data | Where it is stored | Backed up by ACS |
|---|---|---|
| ConfigDB: devices, schemas, edge clusters, connections and almost all other configuration | PostgreSQL database `configdb` | Yes, before every upgrade |
| Auth: groups, grants and the identities of every principal | PostgreSQL database `auth` | No |
| Directory: device online status and history, service registrations, alerts | PostgreSQL database `directory` | No |
| Keycloak: the realm, its clients and sessions | PostgreSQL database `keycloak` | No |
| Kerberos: every user, service and edge account, with its keys, and the KDC's master key stash | Volume `kdc-storage` | No |
| Git: the edge Helm charts and each edge cluster's repository | Volume `git-storage` | No |
| Files uploaded to the Files service (their details are in ConfigDB) | Volume `files-storage` | No |
| Historian data (the `default` and `uns` buckets) | InfluxDB, volume `acs-influxdb2` | No |
| Grafana: dashboards you made, users and preferences | Volume `acs-grafana` | No |
| Generated passwords and keys | Secrets such as `admin-password`, `krb5-keytabs`, `keycloak-clients`, `influxdb-auth`, `grafana-admin-user` and `postgres-secret` | No |

Two volumes hold nothing you need to back up. `i3x-data` is a cache that i3X rebuilds from ConfigDB and the UNS, and `gateway-depot-storage` holds the Ubuntu image and depot stick that the Gateway Depot rebuilds on the next install or upgrade.

The four PostgreSQL databases and the Kerberos database refer to each other. For example, an edge cluster created after a ConfigDB backup can have Kerberos accounts and Auth grants that the restored ConfigDB knows nothing about. Back them up at the same time, and restore them together.

ACS has no backup tooling for the volumes. Use the snapshot or backup tools that your cluster's storage provides, and include the Secrets above.

## The automatic ConfigDB backup

Before every `helm upgrade`, a `pre-upgrade` hook runs a Job called `configdb-pre-upgrade-backup`. The Job waits for the KDC, signs in to PostgreSQL with Kerberos, and runs `pg_dump` of the `configdb` database to a file called `configdb-backup-<UTC time>.sql` on the `configdb-backups` volume. The Job then deletes the oldest files beyond the number set in `configdb.backup.retention`. If the Job fails, Helm stops the upgrade before it changes anything.

| Value | Default | Meaning |
|---|---|---|
| `configdb.backup.enabled` | `true` | Run the backup before every upgrade |
| `configdb.backup.retention` | `5` | How many dumps to keep |
| `configdb.backup.storageSize` | `1Gi` | Size of the `configdb-backups` volume |

The hook runs only when the `configdb-backups` volume already exists, so it is skipped on the first upgrade after you turn `configdb.backup.enabled` on. `helm template` and `--dry-run` do not show the hook for the same reason.

The hook runs as an ordinary Kubernetes Job, so the backup works on clusters where you are not allowed to `kubectl exec` into the database pod. An upgrade with the same version and values also runs the hook. Such an upgrade runs the `service-setup` Job as well, and that Job restarts the MQTT broker and Keycloak.

> [!WARNING]
> `helm uninstall` deletes the `configdb-backups` volume. Copy the dumps you want to keep off the cluster, as described in [Copy a dump off the backup volume](#copy-a-dump-off-the-backup-volume).

## Back up the databases by hand

You need `kubectl exec` rights in the namespace. The Kubegres operator names the PostgreSQL pod `postgres-<n>-0`, which is `postgres-1-0` on a new install.

1. Find the PostgreSQL pod:

   ```sh
   kubectl -n "$NS" get pods | grep '^postgres-'
   PG=postgres-1-0
   ```

2. Dump each database to a file on your machine:

   ```sh
   STAMP=$(date -u +%Y-%m-%dT%H-%M-%SZ)
   for db in configdb auth directory keycloak; do
     kubectl -n "$NS" exec "$PG" -- su postgres -c "pg_dump -d $db" > "$db-$STAMP.sql"
   done
   ```

Check: each file is not empty and starts with a `-- PostgreSQL database dump` comment.

## Copy a dump off the backup volume

The `configdb-backups` volume is mounted only while the backup Job runs. To read the volume, start a pod that mounts it:

```sh
kubectl -n "$NS" apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: backup-reader
spec:
  containers:
    - name: reader
      image: busybox
      command: ["sleep", "3600"]
      volumeMounts:
        - name: backups
          mountPath: /backups
  volumes:
    - name: backups
      persistentVolumeClaim:
        claimName: configdb-backups
EOF
kubectl -n "$NS" wait --for=condition=Ready pod/backup-reader
kubectl -n "$NS" exec backup-reader -- ls -lh /backups
```

Copy the file you want, then delete the pod:

```sh
kubectl -n "$NS" cp backup-reader:/backups/configdb-backup-2026-12-01T09-00-00Z.sql \
  ./configdb-backup-2026-12-01T09-00-00Z.sql
kubectl -n "$NS" delete pod backup-reader
```

## Restore a database

Restoring replaces the whole database with the dump, so every change made since the dump is lost. Stop the services that use the database first, so that nothing writes to it while you restore.

| Database | Deployments that use it |
|---|---|
| `configdb` | `configdb` |
| `auth` | `auth` |
| `directory` | `directory-webapi`, `directory-mqtt` |
| `keycloak` | `openid` |

These steps restore the ConfigDB. For another database, change `DB` and the Deployments.

1. Set the database, the dump file and the PostgreSQL pod:

   ```sh
   DB=configdb
   FILE=configdb-backup-2026-12-01T09-00-00Z.sql
   PG=postgres-1-0
   ```

2. Stop the services that use the database:

   ```sh
   kubectl -n "$NS" scale deployment/configdb --replicas=0
   ```

3. Drop the database and create it again empty, with the same owner as before:

   ```sh
   kubectl -n "$NS" exec -i "$PG" -- su postgres -c "psql -v ON_ERROR_STOP=1 -d postgres" <<EOF
   select pg_get_userbyid(datdba) as owner from pg_database where datname = '$DB' \gset
   drop database $DB with (force);
   create database $DB owner :"owner";
   revoke all on database $DB from public;
   EOF
   ```

4. Load the dump:

   ```sh
   kubectl -n "$NS" exec -i "$PG" -- su postgres -c "psql -v ON_ERROR_STOP=1 -d $DB" < "$FILE"
   ```

5. Start the services again:

   ```sh
   kubectl -n "$NS" scale deployment/configdb --replicas=1
   ```

   Each of these services runs a `db-init` container when it starts, which sets the database permissions its account needs again.

Check: `kubectl -n "$NS" get pods` shows the `configdb` pod `Running`, and the Admin shows the configuration you expect.

If you restore the ConfigDB on its own, check the edge clusters and devices you changed after the dump was taken, because their Kerberos accounts and Auth grants may no longer match.

## Back up InfluxDB

InfluxDB has its own backup command, which needs the admin token. The token is in the Secret `influxdb-auth`, key `admin-token`, and in the pod's environment.

These commands write a backup inside the pod, copy it to your machine, and then delete it from the pod. The node needs free space for the backup while it is inside the pod.

```sh
kubectl -n "$NS" exec acs-influxdb2-0 -c influxdb2 -- \
  sh -c 'influx backup /tmp/influx-backup -t "$DOCKER_INFLUXDB_INIT_ADMIN_TOKEN"'
kubectl -n "$NS" cp -c influxdb2 acs-influxdb2-0:/tmp/influx-backup ./influx-backup
kubectl -n "$NS" exec acs-influxdb2-0 -c influxdb2 -- rm -rf /tmp/influx-backup
```

To restore, use `influx restore` as described in the InfluxDB 2 documentation.

## Restore the Kerberos database

The KDC keeps its database and its master key stash on the `kdc-storage` volume, and you need both. When the KDC starts on an empty volume, its `kdb-init` container creates a new database with a new master key, and every existing account is lost.

To restore the volume's contents into a new install, the chart setting `identity.identity.manualInit: true` stops the KDC from creating a database. With that setting, the `kdb-init` init container of the `kdc` Deployment mounts the volume at `/var/lib/krb5kdc` and waits until you create the file `/tmp/KDB-INIT-COMPLETE` inside that container. Only then does the KDC start.

1. Set `identity.identity.manualInit: true` in your values.
2. While the `kdb-init` container waits, copy the restored files onto the volume with `kubectl cp` to the `kdb-init` container.
3. Create the file that lets the KDC start:

   ```sh
   kubectl exec <pod> -c kdb-init -- touch /tmp/KDB-INIT-COMPLETE
   ```

4. The setting stops the KDC every time its pod starts, so set `identity.identity.manualInit` back to `false` once the restore is done.

## Next steps

- [Upgrade ACS](upgrade.md)
- [Install ACS for production](install-for-production.md#plan-storage), which lists every volume and its size
- [Troubleshoot ACS](troubleshooting.md)

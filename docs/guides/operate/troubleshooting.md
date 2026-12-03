# Troubleshoot ACS

Find the symptom your ACS install, upgrade, edge cluster or device shows, run the check to confirm the cause, then apply the fix.

The commands use the namespace `factory-plus` for the central cluster. Edge clusters run their ACS components in the namespace `fplus-edge`.

## Install and upgrade

### `helm install` times out and pods stay `Pending`

Check:

```sh
kubectl -n factory-plus get pvc
kubectl get storageclass
```

Cause: the volumes are `Pending` because the cluster has no default StorageClass to provision them.

Fix: mark a StorageClass as the default with the `storageclass.kubernetes.io/is-default-class: "true"` annotation, then run the install again. The PVCs bind once a default exists.

### The `service-setup` Job never completes

Check:

```sh
kubectl -n factory-plus get jobs
JOB=$(kubectl -n factory-plus get jobs -o name --sort-by=.metadata.creationTimestamp \
  | grep service-setup | tail -n 1)
kubectl -n factory-plus logs "$JOB" -c service-setup
```

Cause: the Job waits for the Directory, Auth, ConfigDB and Keycloak, and retries until it succeeds, up to 9999 times. On a first install, Keycloak can take several minutes to start, so a pod that shows `Init:Error` or `Init:CrashLoopBackOff` for the first minutes is normal. If the Job keeps failing, its log names the service it is waiting for, and that service is the problem.

Fix: look at the service the log names with `kubectl -n factory-plus get pods` and `kubectl -n factory-plus logs deployment/<name>`.

The Job's steps run in init containers in this order: `service-setup`, `edge-helm-charts`, `split-drivers`, `load-schemas`. A step that has not started has no log yet. The `service-setup` step logs `Finished setup` when it is done.

### Pods wait in the `wait-for-kdc` init container, then restart

Cause: the KDC has not started yet. The KDC runs three init containers and attaches its volume before it listens. Services wait up to 5 minutes for the KDC (`acs.kdcWait`) before Kubernetes restarts them.

Fix: check the KDC with `kubectl -n factory-plus get pods | grep kdc` and `kubectl -n factory-plus logs deployment/kdc -c kdc`. Once the KDC runs, the other pods start on their next attempt.

### Images fail to pull with the tag `v3.1.0`

Cause: the chart was installed from a Git checkout. The `version` in `deploy/Chart.yaml` is a placeholder (`3.1.0`), and image tags default to the chart version.

Fix: install from the Helm repository, or set `acs.defaultTag` to a release tag, for example `v7.12.0`.

### Pods fail with `exec format error`

Cause: the pod is on an arm64 node, and the central ACS images are built for amd64 only.

Fix: run the central cluster on amd64 nodes.

### InfluxDB, Grafana, i3X or the ingester cannot reach InfluxDB, or the CoreDNS redirect does nothing

Check: `helm list --all-namespaces` shows the release name.

Cause: the release is not called `acs`. Several templates name the `acs-influxdb2` and `acs-traefik` services directly.

Fix: uninstall and install again with the release name `acs`.

### A second ACS install on the same cluster fails

Cause: the chart creates cluster-wide objects with fixed names, such as the `kubegres-system` namespace, the `krb-keys-operator` ClusterRole and the `coredns-custom` ConfigMap.

Fix: use one cluster for each ACS install.

### `helm upgrade` fails with a nil pointer error

Cause: the upgrade used `--reuse-values`, which replays the old release's values without the sections the new chart added.

Fix: run the upgrade with your values file (`-f values.yaml`), or with `--reset-then-reuse-values`, as described in [Upgrade ACS](upgrade.md).

### `helm upgrade` fails with `pre-upgrade hooks failed`

Check:

```sh
kubectl -n factory-plus logs job/configdb-pre-upgrade-backup
```

The Job is deleted 5 minutes after it finishes, so read its log straight away.

Cause: the ConfigDB backup that runs before every upgrade failed, and Helm stopped before changing anything. Common causes are a full `configdb-backups` volume, or a KDC that did not answer during all three attempts.

Fix: lower `configdb.backup.retention` or raise `configdb.backup.storageSize`, or wait for the KDC to run, then upgrade again.

### Helm 4 reports a conflict with the `kubectl-patch` field manager

Cause: someone changed an object by hand with `kubectl patch`, and Helm 4's server-side apply will not overwrite their change.

Fix: run the upgrade once with `--force-conflicts`.

### The `gateway-depot-stick-r<n>` Job fails on a cluster with no internet access

Cause: the Job downloads Ubuntu Server from `releases.ubuntu.com` on every install and upgrade.

Fix: do one of these:

- Set `gatewayDepot.stick.ubuntuIsoUrl` to a mirror.
- Set `gatewayDepot.stick.enabled: false`.
- Set `gatewayDepot.enabled: false` if you do not use the Gateway Depot.

## Sign-in and certificates

### The browser warns about the certificate

Check:

```sh
kubectl -n factory-plus get secret factoryplus-tls
curl -sv https://admin.acs.example.com -o /dev/null 2>&1 | grep -E 'subject|SSL certificate'
```

Cause: Traefik cannot find the certificate, so Traefik serves its own. The `factoryplus-tls` Secret, or the Secret named in `acs.tlsSecretName`, has one of these problems:

- The Secret does not exist.
- The Secret is in another namespace.
- The certificate does not cover the host name you opened.

Fix: create the Secret in the release namespace with a certificate for `acs.example.com` and `*.acs.example.com`, as described in [Install ACS for production](install-for-production.md#choose-how-to-provide-tls).

### The Let's Encrypt certificate never becomes ready

Check:

```sh
kubectl -n factory-plus get certificate
kubectl -n factory-plus get challenges
```

Cause: one of the names on the certificate cannot be reached from the internet on port 80, often because the name has no public DNS record. Let's Encrypt checks every name, and one failure stops the whole certificate. If `kubectl` reports `no matches for kind "Certificate"`, the cert-manager CRDs are not installed.

Fix: add the missing DNS record, or turn off the service whose name is failing. A wildcard record covers all names, including `data.<baseUrl>`, which 7.12.0 puts on the certificate although nothing is served there (releases after 7.12.0 leave `data` off). For the CRDs, apply `https://github.com/cert-manager/cert-manager/releases/download/v1.14.4/cert-manager.crds.yaml`.

### Sign-in fails, and services log `Auth unavailable: OIDC discovery failed`

API calls answer `503` with `Authentication is temporarily unavailable`.

Check:

```sh
kubectl run dns-check --rm -it --restart=Never --image=busybox -- nslookup openid.acs.example.com
```

Cause: services fetch Keycloak's signing keys from `openid.<baseUrl>`, and they cannot resolve or reach that name from inside the cluster. A service that cannot check a token answers 503 rather than 401.

Fix: make `openid.<baseUrl>` resolve inside the cluster to an address that reaches Traefik. On clusters with no suitable DNS, set `coredns.traefikRedirect.enabled: true`, as described in [Install ACS for production](install-for-production.md#resolution-inside-the-cluster).

### Grafana has no username and password form

Cause: Grafana is designed to sign people in through Keycloak only, with its Factory+ sign-in button. Grafana's local `admin` account cannot sign in while `grafana.grafana.ini.auth.disable_login_form` is `true`, the default.

Fix: sign in with the Factory+ button. Set `grafana.grafana.ini.auth.disable_login_form: false` only to recover when Keycloak is down. The local account's password is in the Secret `grafana-admin-user`.

## Edge clusters

### The Admin says "The bootstrap script is not ready yet"

Cause: the Cluster Manager is still creating the cluster's Git repository and accounts.

Fix: wait a minute and press **Bootstrap** again.

### The bootstrap script stops with `I don't appear to have access to a cluster.`

Cause: the script runs `kubectl get nodes` first, and that command failed. The shell that runs the script needs `kubectl` and a working kubeconfig for the edge cluster.

Fix: check `kubectl get nodes` works in the same shell, setting `KUBECONFIG` if needed, then run the bootstrap command again.

### The bootstrap script stops with `Cluster join failed! (wrong password or expired token?)`

Cause: one of these:

- The account you gave has no kadmin rights.
- The account's password was wrong.
- An enrolment token had expired or been replaced by a newer one.
- The bootstrap pod on the edge cluster could not reach the KDC and kadmin.

Fix: use `admin` or a principal listed in `identity.kadminUsers`, because an ordinary Admin user has no kadmin rights, even an administrator. For `admin`, read the password again from the `admin-password` Secret. For a token, ask for a new one as in [Enrolment tokens](../edge/add-an-edge-cluster.md#enrolment-tokens). Check the edge cluster can resolve `kdc.<baseUrl>` and `kadmin.<baseUrl>` and reach TCP ports 88 and 749 on them. Then run the bootstrap command again.

### The edge cluster page shows "Stopped reporting", or its hosts tab says "No Hosts"

Check, on the edge cluster:

```sh
kubectl -n fplus-edge get pods
kubectl get helmreleases --all-namespaces
```

Cause: the edge cluster's components cannot reach the central cluster, or Flux has not installed them. The components need ports 443, 8883, 88 and 749 on the central cluster, and the central host names must resolve on the edge.

Fix: read the logs of the pods that are not running. [Manage edge deployments](../edge/manage-edge-deployments.md) describes how edge clusters are deployed.

## Devices and data

### A device on a driver connection publishes no data

Check: read the Edge Agent's log on the edge cluster, where `<node>` is the node's name in lower case, with any character other than a letter, digit or hyphen changed to a hyphen:

```sh
kubectl -n fplus-edge logs deployment/edge-agent-<node> -c edge-agent
```

Cause: the connection's or device's **Payload Format** is "Defined by Protocol", which is the default in the connection form (releases after 7.12.0 default to JSON). A driver sends a payload for the Edge Agent to decode, and with that format the Edge Agent has no decoder, so the agent drops every value. The log has a line saying the device "will produce no data".

Fix: set the payload format to the format the driver sends. For the Test driver the format is **Buffer**, and for most other drivers **JSON**.

### A device publishes numbers that make no sense

Cause: the metric's type does not match the byte order the device sends. With the Buffer payload format, the type decides the byte order:

- A type ending `BE` reads big-endian.
- A type ending `LE` reads little-endian.
- A type with neither reads little-endian.

Fix: pick the type that matches the device, for example **DoubleBE** for the Test driver address `sin:10000:50:bd`.

### The Edge Agent logs `ERROR: Connection '<name>' was not started`

The node also raises the alert "Edge Agent: Connection problem".

Cause: the connection is on a driver the Edge Agent no longer runs, usually a built-in REST, MQTT, OPC UA or UDP connection that the version 7 upgrade did not move. The log line says why.

Fix: follow [If a connection has no data afterwards](upgrade-to-v7.md#if-a-connection-has-no-data-afterwards).

### A `driver-<name>` container is in `ImagePullBackOff`

Cause: the edge cluster runs an older release's edge charts, so the cluster asks for a driver image at an older tag that does not exist. The edge charts stay old when your site has committed its own changes to the `main` branch of the central `shared/helm` repository.

Fix: merge the `acs` branch into `main`, as described in [Edge charts](upgrade-to-v7.md#edge-charts).

### A device is missing from Live Activity, Explorer or its dataset

Cause: Live Activity and Explorer read from i3X, which only lists devices that have an ISA-95 placement. Data Access makes a default dataset only for placed devices. Live Activity also lists a device only once the device sends an update after the page opens.

Fix: give the device a placement on its page in the Admin, or on **Data > ISA-95** (**Configuration > ISA-95** after v7.12.0).

### Data appears in Live Activity but not in Grafana

Check: on the device's page in the Admin, **Allow historian writes** is on, and the metric's **Record** setting is on.

Cause: the historian only writes metrics that are set to record. The provisioned dashboards in Grafana's **Factory+** folder read the Sparkplug data in the `default` bucket.

Fix: turn recording on, and check the dashboard's time range. If nothing is written at all, read the ingester's log with `kubectl -n factory-plus logs deployment/acs-ingest`.

## Permissions

### A new user signs in but sees nothing

Cause: a new user has no permissions until someone grants them. Each part of the Admin shows only what the user is allowed to use.

Fix: add the user to a group or grant them permissions, as described in [Manage users and permissions](../access/manage-users-and-permissions.md).

### `admin` is refused with a token but allowed with a password

Cause: the `admin` account bypasses every permission check only when it calls a service with Kerberos or a username and password. When `admin` signs in through Keycloak, as in the Admin, Grafana or a JWT from a script, services identify the account by its UUID, and the account gets the permissions of the Administrator group instead.

Fix: grant the permission the call needs to the Administrator group or to a named user, or call with Kerberos or a password as described in [Call the APIs](../access/call-the-apis.md).

## Still stuck

Collect the output of `helm list --namespace factory-plus`, `kubectl -n factory-plus get pods` and the logs of the failing pod, and open an issue in the [ACS repository](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/issues).

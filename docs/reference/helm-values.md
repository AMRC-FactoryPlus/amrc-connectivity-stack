# Helm values

An operator usually sets or tunes the ACS Helm chart values below for an install or an upgrade.

[`deploy/values.yaml`](../../deploy/values.yaml) has the full list, with a comment on most keys, and is the source of truth. Where `values.yaml` and the tables below disagree, `values.yaml` is right. Values for the upstream charts that ACS installs (Traefik, Grafana, InfluxDB 2, cert-manager and OpenMetadata) sit under their own top-level keys, and those projects document them.

## Values you must set

The chart ships placeholders for the base domain and the Kerberos realm. The chart's checks stop an install only when a value is empty, so an install with the placeholders goes ahead with hostnames and a realm that are not yours. Set these values before your first install:

| Key | Default | What to set |
|---|---|---|
| `acs.baseUrl` | `factoryplus.myorganisation.com` | The base domain. Every service is served at `<name>.<baseUrl>`. |
| `identity.realm` | `FACTORYPLUS.MYORGANISATION.COM` | The Kerberos realm for every principal. By convention, the realm is the base domain in capitals. |
| `acs.organisation` | `AMRC` | Your organisation's name, which becomes part of Sparkplug group names (see the `acs` table below). |

You also need to choose how ACS gets its TLS certificate, as [TLS and certificates](#tls-and-certificates) describes.

A minimal values file for a site with its own wildcard certificate looks like this:

```yaml
acs:
  organisation: my-org
  baseUrl: acs.example.com
identity:
  realm: ACS.EXAMPLE.COM
```

## acs

Settings that apply to the whole stack.

| Key | Default | Meaning |
|---|---|---|
| `acs.organisation` | `AMRC` | The organisation's name. Each edge cluster's Sparkplug group is `<organisation>-<cluster name>`, the central services publish under `<organisation>-Service-Core`, and i3X uses the name as its namespace name. Service-setup also places devices that have no ISA-95 placement under an Enterprise of this name, and each briefcase records the name as its source. Because the name is part of Sparkplug addresses, set it before the first install. |
| `acs.baseUrl` | `factoryplus.myorganisation.com` | The base domain for every hostname, certificate and sign-in URL. [Hostnames and ports](hostnames-and-ports.md) lists the names. |
| `acs.secure` | `true` | Serve every web host over HTTPS and MQTT over TLS on port 8883. With `false`, web hosts use plain HTTP and MQTT uses port 1883. |
| `acs.tlsSecretName` | `factoryplus-tls` | The Secret, in the release namespace, that holds the certificate for every host. Most services also accept their own `<service>.tlsSecretName`. |
| `acs.letsEncrypt.*` | off | [TLS and certificates](#tls-and-certificates) lists these keys. |
| `acs.defaultRegistry` | `ghcr.io/amrc-factoryplus` | The registry every ACS image is pulled from, unless a component sets its own `image.registry`. |
| `acs.defaultTag` | not set | An image tag for every ACS image. When it is not set, images use `v<chart version>`. Set it when you install from a Git checkout, because the chart in the repository carries a placeholder version (`3.1.0`), not the release version. |
| `acs.defaultPullPolicy` | `IfNotPresent` | The image pull policy, unless a component sets its own `image.pullPolicy`. |
| `acs.imagePullSecrets` | `[]` | Pull secrets for a private registry or mirror. |
| `acs.cacheMaxAge` | `300` | The `Cache-Control: max-age` in seconds that Auth, ConfigDB, the Directory, Command Escalation, Files, Data Access and Gateway Depot send. Each can override it with `<service>.cacheMaxAge`. |
| `acs.kdcWait.attempts`, `acs.kdcWait.interval` | `60`, `5` | How many times, and how many seconds apart, Kerberos clients check for the KDC before they give up and let Kubernetes restart them. The default allows five minutes. |
| `acs.probes.startup`, `.readiness`, `.liveness` | startup 10 s × 30, readiness 10 s × 3, liveness 20 s × 3 | `periodSeconds` and `failureThreshold` for the TCP probes on services that listen on a port. The startup allowance (five minutes by default) must cover the slowest start, which is a ConfigDB schema migration. |
| `acs.schemas.load` | `true` | Load the schema library into ConfigDB on every install and upgrade. |
| `acs.schemas.image.tag` | `v1.6.0` | The version of the schema library image (`ghcr.io/amrc-factoryplus/acs-schemas`). |

Every ACS component has an `image` block with `repository`, and accepts `registry`, `tag` and `pullPolicy` to override the defaults above for that image only.

## TLS and certificates

Pick one of these ways to give ACS its TLS certificate.

| Choice | Values | What you provide |
|---|---|---|
| Your own certificate (default) | `acs.secure: true`, `acs.letsEncrypt.enabled: false` | A TLS Secret named by `acs.tlsSecretName` (default `factoryplus-tls`) in the release namespace. The certificate must cover every host you turn on, in practice `*.<baseUrl>` and `<baseUrl>`. Traefik also uses the Secret as its default certificate. |
| Let's Encrypt | `acs.secure: true`, `acs.letsEncrypt.enabled: true`, `acs.letsEncrypt.email` | Public DNS for every name on the certificate, and port 80 reachable from the internet for the HTTP-01 challenge. `acs.letsEncrypt.enabled` also turns on the cert-manager subchart. [Install ACS for production](../guides/operate/install-for-production.md) covers what cert-manager needs on the cluster. |
| No TLS | `acs.secure: false` | Nothing. Every host is served over plain HTTP, and MQTT moves to port 1883, which is closed until you set `traefik.ports.mqtt.expose: true`. |

| Key | Default | Meaning |
|---|---|---|
| `acs.letsEncrypt.enabled` | `false` | Request a certificate from Let's Encrypt through cert-manager. |
| `acs.letsEncrypt.email` | `''` | The email address for the Let's Encrypt account. The chart passes it to the cert-manager `Issuer` as it is, and does not check that it is set. |
| `acs.letsEncrypt.staging` | `false` | Use the Let's Encrypt staging server, for testing the set-up. Browsers do not trust the staging server's certificates. |
| `acs.letsEncrypt.additionalDnsNames` | `[]` | Extra full host names to add to the certificate, as a list, for example `[portal.acs.example.com]`. Each one must pass the HTTP-01 challenge like the names the chart adds. |

The certificate the chart requests lists a fixed set of names plus one for each optional service you turn on. [Hostnames and ports](hostnames-and-ports.md#hostnames) shows which names are on the certificate. Every name on the certificate must resolve publicly, because one name that fails the challenge stops the whole certificate from being issued or renewed.

## identity

The Kerberos KDC and the KerberosKey operator.

| Key | Default | Meaning |
|---|---|---|
| `identity.enabled` | `true` | Run the KDC and the KerberosKey operator. |
| `identity.realm` | `FACTORYPLUS.MYORGANISATION.COM` | The Kerberos realm. |
| `identity.kadminUsers` | `[]` | Extra kadmin access, as a list of objects with `principal`, `permission` and optional `restrictions`, which are added to the KDC's kadmin ACL. The MIT Kerberos `kadm5.acl` documentation gives their meaning. |
| `identity.crossRealm` | `[]` | Other Kerberos realms to trust. Each entry has `realm`, `domain` and optional `otherDomains`. The chart writes them into `krb5.conf`, with the KDC at `kdc.<domain>` and the admin server at `kadmin.<domain>`. |
| `identity.identity.manualInit` | `false` | When `true`, the KDC's database setup container waits instead of creating the database, so you can restore a backup first. The container waits on every pod start until you set the value back. |
| `identity.krbKeysOperator.namespaces` | `""` | Namespaces the KerberosKey operator watches, as a comma-separated list that may use glob patterns. Every `addon-*` namespace is always watched. When the list is empty, the operator watches the release namespace. When you set the list, it replaces the release namespace, so include the release namespace in it. |

## openid

Keycloak, which handles browser sign-in for the Admin, Grafana and the Visualiser, and issues the tokens that scripts can use.

| Key | Default | Meaning |
|---|---|---|
| `openid.enabled` | `true` | Run Keycloak. When Keycloak is off, the Admin falls back to its own username and password form. |
| `openid.realm` | `factory_plus` | The Keycloak realm that service-setup creates. Grafana's sign-in URLs and every service's OpenID Connect discovery URL are built from it. |
| `openid.loginTheme` | `factory-plus` | The sign-in page theme. `factory-plus` is the ACS theme in the `acs-keycloak` image. `""` keeps Keycloak's stock theme. |
| `openid.rememberMe.enabled` | `true` | Show "Remember me" on the sign-in page. |
| `openid.rememberMe.idle`, `openid.rememberMe.max` | `604800` (7 days), `2592000` (30 days) | With "Remember me" ticked, how long in seconds a person stays signed in while idle, and in all. Without it, Keycloak's defaults apply (30 minutes idle, 10 hours in all). |
| `openid.trustedRealms` | `[]` | Kerberos realms whose users may sign in without an administrator creating a principal for them first. Each entry has `realm`, and optionally `authUrl`. The comment in `values.yaml` explains the choice between the two forms, which is hard to reverse once users have signed in. [Set up cross-realm sign-in](../guides/access/cross-realm-sign-in.md) covers trusted realms. |
| `openid.image.repository` | `acs-keycloak` | The Keycloak image. Upstream Keycloak runs, but without the Factory+ user storage provider. |

The OpenID Connect clients that service-setup creates in Keycloak are under `serviceSetup.config`:

| Key | Default | Meaning |
|---|---|---|
| `serviceSetup.config.openidClients` | `grafana`, `visualiser`, `admin` and `acs-cli` | One entry per client, keyed by name. Each has `enabled` and `name`, and may set `publicClient`, `redirectPath`, `redirectUris`, `webOrigins`, `postLogoutRedirectUris`, `rootUrl`, `baseUrl`, `standardFlowEnabled`, `serviceAccountsEnabled` and `accessTokenLifespan`. By default a client's URLs are `<scheme>://<name>.<baseUrl>`. The chart keeps a generated client secret for each client in the Secret `keycloak-clients`, under a key with the client's name. [Connect a web app](../guides/access/connect-a-web-app.md) shows how to add one. |
| `serviceSetup.config.grafanaPermissions.admin`, `.editor` | two fixed UUIDs | The UUIDs that give a person the Grafana Admin or Editor role. Everyone else who signs in to Grafana gets Viewer. Do not change them once grants that use them exist, because existing grants keep the old UUIDs. |

## traefik

Traefik is the ingress for every web host and the TCP entry point for MQTT and Kerberos. These keys go to the Traefik subchart (version 23.1.0).

| Key | Default | Meaning |
|---|---|---|
| `traefik.enabled` | `true` | Install Traefik. Every ACS route is a Traefik `IngressRoute` or `IngressRouteTCP`, so ACS needs a Traefik that serves them. |
| `traefik.ports.mqttsecure` | port 8883, exposed | MQTT over TLS. |
| `traefik.ports.mqtt` | port 1883, `expose: false` | Plain MQTT, used when `acs.secure` is `false`. Set `expose: true` to open it. |
| `traefik.ports.kdc`, `.kpasswd`, `.kadmin` | 88, 464 and 749, exposed | Kerberos, password changes and kadmin, over TCP. |
| `traefik.additionalArguments` | `--metrics.prometheus=true`, `--serverstransport.insecureskipverify=true` | Traefik serves Prometheus metrics, and does not verify the certificates of the services behind it. |
| `traefik.logs.general.level` | `DEBUG` | Traefik's log level. Set a higher level, such as `INFO`, for less output. |
| `traefik.providers.kubernetesCRD.allowCrossNamespace` | `true` | Lets routes refer to services and middlewares in other namespaces. |

`values.yaml` also carries an Azure load balancer example (`loadBalancerIP` and a resource group annotation) under `traefik.ingressRoute.service`. The example sits under `ingressRoute`, not under the Traefik chart's `service` key, so check the Traefik 23.1.0 chart's own values before you copy it.

## coredns

| Key | Default | Meaning |
|---|---|---|
| `coredns.traefikRedirect.enabled` | `false` | Write a `coredns-custom` ConfigMap in `kube-system` that makes `*.<baseUrl>` resolve to the `acs-traefik` Service inside the cluster. Turn the redirect on when the cluster cannot resolve its own external names. The ConfigMap only works where CoreDNS reads `coredns-custom`, and the redirect assumes the release is named `acs`. [Hostnames and ports](hostnames-and-ports.md#how-hostnames-are-formed) explains why services need those names. |

## Components

Each line turns a component on or off. [Components](components.md) says what each one is.

| Key | Default | Notes |
|---|---|---|
| `admin.enabled` | `true` | ACS Admin. |
| `auth.enabled` | `true` | The Auth service. |
| `briefcase.enabled` | `false` | The briefcase exporter. The Admin shows a dataset's Release tab only when this is on. |
| `clusterManager.enabled` | `true` | The Cluster Manager, needed for edge clusters. |
| `cmdesc.enabled` | `true` | Command Escalation. |
| `configdb.enabled` | `true` | ConfigDB. |
| `dataAccess.enabled` | `true` | Data Access. |
| `directory.enabled` | `true` | The Directory. |
| `files.enabled` | `true` | The Files service. |
| `gatewayDepot.enabled` | `true` | Gateway Depot, which adds the host `gateway-depot.<baseUrl>`. That host must resolve. |
| `git.enabled` | `true` | The Git server, needed for edge clusters. |
| `grafana.enabled` | `true` | Grafana. |
| `historians.sparkplug.enabled` | `true` | The Sparkplug historian in `acs-ingest`, which writes to the InfluxDB bucket `default`. |
| `historians.uns.enabled` | `true` | The UNS historian in `acs-ingest`, which writes to the bucket `uns`. The chart refuses to install with this off while `i3x.enabled` is on, because i3X reads its history from that bucket. |
| `i3x.enabled` | `true` | The i3X API. Needs `historians.uns.enabled`. |
| `identity.enabled` | `true` | The KDC and the KerberosKey operator. |
| `influxdb2.enabled` | `true` | InfluxDB 2. |
| `metadb.enabled` | `false` | MetaDB (experimental). With `metadb.asConfigDB: true` it also stands in as the ConfigDB service, and the chart refuses to install if `configdb.enabled` is also on. |
| `monitor.enabled` | `true` | The central monitor. |
| `mqtt.enabled` | `true` | The MQTT broker. |
| `openid.enabled` | `true` | Keycloak. |
| `openmetadata.enabled`, `openmetadata-dependencies.enabled` | `false` | [OpenMetadata](../services/openmetadata.md) and the services it needs. |
| `openmetadataSmb.enabled` | `false` | Serves SMB shares to OpenMetadata over SFTP. Needs `openmetadata.enabled`. |
| `placementWatcher.enabled` | `true` | The ISA-95 placement watcher, which is how devices reach the UNS. Leave it on. |
| `postgres.enabled` | `true` | The Postgres database for Auth, ConfigDB, the Directory and Keycloak. |
| `unsIngesters.sparkplug.enabled` | `true` | The UNS ingester in `acs-ingest`, which republishes Sparkplug data on the UNS. |
| `userAdmin.enabled` | `true` | User Admin, which the Admin uses to create users. |
| `visualiser.enabled` | `true` | The standalone Visualiser. |

The `acs-ingest` pod runs when any of `historians.sparkplug.enabled`, `historians.uns.enabled` and `unsIngesters.sparkplug.enabled` is on.

## Storage

The chart's volumes are `ReadWriteOnce`. Unless a storage class key is listed, each one uses the cluster's default StorageClass, so the cluster needs one.

| Volume | Size | Values key | Storage class key |
|---|---|---|---|
| Postgres | 10Gi | fixed | none |
| KDC database (`kdc-storage`) | 2Gi | fixed | none |
| Git repositories (`git-storage`) | 2Gi | fixed | none |
| Files (`files-storage`) | 20Gi | `files.storage` | none |
| ConfigDB backups (`configdb-backups`) | 1Gi | `configdb.backup.storageSize` | none |
| i3X cache (`i3x-data`) | 10Gi | `i3x.persistence.size` | `i3x.persistence.storageClass` |
| Gateway Depot stick | 10Gi | `gatewayDepot.stick.storage` | `gatewayDepot.stick.storageClass` |
| Grafana | subchart default | the subchart's `grafana.persistence` keys | same |
| InfluxDB 2 | subchart default | the subchart's `influxdb2.persistence` keys | same |
| MetaDB, only when `metadb.enabled` | 10Gi | fixed | none |
| Airflow DAGs and logs, only with OpenMetadata | 1Gi and 10Gi | `openmetadataStorage.dagsSize`, `.logsSize` | `openmetadataStorage.storageClassName` |

The chart also creates a 1Gi Postgres cluster named `manager-database`, which no current component uses.

The volumes for the KDC, Git, Files, Gateway Depot and MetaDB have the `helm.sh/resource-policy: keep` annotation, and Grafana's volume gets the same annotation through `grafana.persistence.annotations`. Because of the annotation, `helm uninstall` leaves these volumes in place.

## Component settings

The settings below are the ones most often changed. Each component's section in `values.yaml` has the rest, with comments.

### ConfigDB

| Key | Default | Meaning |
|---|---|---|
| `configdb.bodyLimit` | `100kb` | The largest request body ConfigDB accepts, which limits the size of one configuration entry. |
| `configdb.resources` | `{}` | Resource requests and limits for the `webapi` container. With none, the pod is the first candidate for eviction under memory pressure. The comment in `values.yaml` gives measured memory use at about 40,000 devices. |
| `configdb.classLookupInterval` | `1000` | The shortest time in milliseconds between the class lookups ConfigDB runs for change-notify watchers when classes change. |
| `configdb.backup.enabled` | `true` | Create the `configdb-backups` volume, and run a `pg_dump` of ConfigDB to it in a `pre-upgrade` hook Job before every `helm upgrade`. The hook only runs once the volume exists, so the first upgrade after you turn this on takes no backup. |
| `configdb.backup.retention` | `5` | How many dumps to keep. The hook deletes the oldest beyond this number. |
| `configdb.backup.storageSize` | `1Gi` | The size of the `configdb-backups` volume. |

To use the backups, follow [Back up and restore](../guides/operate/back-up-and-restore.md).

### MQTT broker

| Key | Default | Meaning |
|---|---|---|
| `mqtt.javaOpts` | `-Xmx512m` | JVM options for HiveMQ, passed as `JAVA_OPTS`. The default caps the heap at 512 MB. `""` lets the JVM size the heap from the node's memory. |
| `mqtt.resources` | `{}` | Resource requests and limits for the broker. Allow about 300 MB above the heap limit. |

### Files

| Key | Default | Meaning |
|---|---|---|
| `files.bodyLimit` | `3gb` | The largest file that can be uploaded. |
| `files.storage` | `20Gi` | The size of the Files volume. |

### i3X

| Key | Default | Meaning |
|---|---|---|
| `i3x.resources` | `{}` | Resource requests and limits for the `i3x` container. The comment in `values.yaml` gives measured memory use. |
| `i3x.persistence.enabled` | `true` | Keep i3X's SQLite cache on a volume, so a restart serves the stored tree at once. With `false`, every start syncs from ConfigDB again. |
| `i3x.maxHeapMB` | `384` | The cap on i3X's JavaScript heap in MiB. `0` means no cap. |
| `i3x.namespaceUri` | `https://<baseUrl>/i3x` | The i3X namespace URI. |
| `i3x.history.maxValues` | `10000` | The most history values one request returns for each element, the earliest in the range. A longer read answers `206`, and the client asks again from the last timestamp. |
| `i3x.history.maxRangeMs` | `604800000` (7 days) | The longest time range, in milliseconds, that one history request reads, from its start. A longer read answers `206`, and the client asks again from where it stopped. `0` means no cap. |
| `i3x.history.planChunk` | `20` | Elements whose values one InfluxDB count query counts before a history request is read. If a count fails or times out, i3X counts each of its elements on its own. |
| `i3x.history.maxQueued` | `256` | The most history queries that may wait for one of i3X's InfluxDB query slots. A history request that arrives when the queue is full answers `503` with a `Retry-After` header. |
| `i3x.catchUp.marginMs`, `.maxGapMs`, `.refreshMs` | `60000`, `86400000`, `300000` | How i3X catches up its stored values from InfluxDB after a restart or reconnect. |

### Data Access

`dataAccess.timeZone` (default `Europe/London`) is the time zone whose calendar day and week steps follow. `dataAccess.coverage.*` controls the coverage summary that timelines read, and `dataAccess.series.*` sets the limits on series reads. Each key is passed to Data Access as the environment variable named in its comment in `values.yaml`, and [Data Access](../services/data-access.md) explains each setting.

### Briefcase

| Key | Default | Meaning |
|---|---|---|
| `briefcase.retryInterval` | `300` | Seconds to wait before trying a failed build or delivery again. |
| `briefcase.delivery.enabled` | `false` | Deliver each briefcase to a container over the Azure Blob Storage API. |
| `briefcase.delivery.secretName` | `briefcase-delivery` | A Secret you create in the release namespace, holding the container URL and the credentials. [Briefcase exporter](../services/briefcase.md) lists the Secret's keys. |

### Gateway Depot

| Key | Default | Meaning |
|---|---|---|
| `gatewayDepot.gateway.adminUser` | `fplusadmin` | The admin user created on each gateway. |
| `gatewayDepot.gateway.locale`, `.keyboard`, `.timezone` | `en_GB.UTF-8`, `gb`, `Europe/London` | Locale, keyboard layout and time zone for each gateway. Change them for a site outside the UK. |
| `gatewayDepot.gateway.registryMirror` | `""` | A container registry mirror for K3s on the gateways. |
| `gatewayDepot.gateway.aptMirror` and the `aptMirrorKey*` keys | `""` | An apt mirror for the gateways, with its signing key. |
| `gatewayDepot.gateway.privateCA`, `.privateCASecret` | `false`, `""` | Use these when ACS has a certificate from a private CA, so the gateways trust it. |
| `gatewayDepot.stick.enabled` | `true` | Build the depot stick image on every install and upgrade. The Job downloads Ubuntu Server, so it needs internet access or `gatewayDepot.stick.ubuntuIsoUrl`. |
| `gatewayDepot.stick.ubuntuIsoUrl` | `""` | Where to download the Ubuntu Server image from, if not `releases.ubuntu.com`. The download is checked against a pinned checksum. |
| `gatewayDepot.stick.bootOverHttp` | `true` | Build the small depot stick, which downloads the full stick at boot, and serve `/v1/boot/` on port 80 for it, even when `acs.secure` is `true`. |

[Gateway Depot](../services/gateway-depot.md) explains the other Gateway Depot settings.

### Visualiser

| Key | Default | Meaning |
|---|---|---|
| `visualiser.idleFade.after` | `120` | Seconds a device can go without a birth or data before it starts to fade. |
| `visualiser.idleFade.duration` | `600` | Seconds a device takes to fade fully. |
| `visualiser.idleFade.opacity` | `0.4` | Opacity of a fully faded device. `1` turns fading off. |

### Placement watcher and User Admin

| Key | Default | Meaning |
|---|---|---|
| `placementWatcher.debounceMs` | `500` | Milliseconds to wait for a burst of placement or vocabulary changes to finish before writing Edge Agent configs. |
| `placementWatcher.resources`, `userAdmin.resources` | `{}` | Resource requests and limits. |

### Ingest (historians and UNS ingester)

| Key | Default | Meaning |
|---|---|---|
| `ingest.logLevel` | `info` | The `acs-ingest` log level: `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`. |
| `historians.sparkplug.batchSize`, `historians.uns.batchSize` | `5000` | Messages to batch before writing to InfluxDB. |
| `historians.sparkplug.flushInterval`, `historians.uns.flushInterval` | `10000` | Milliseconds after which a part-full batch is written anyway. |

### Service-setup

| Key | Default | Meaning |
|---|---|---|
| `serviceSetup.config.splitDrivers` | `{}` | Controls the move of Edge Agent connections from the built-in REST, MQTT, OPC UA and UDP drivers that ACS 7 removed to their split drivers. Each key is a protocol, `REST`, `MQTT`, `OPCUA` or `UDP`. Unset or `true` moves that protocol's connections on every install and upgrade. `hold` leaves them on the built-in driver, for a site whose Edge Agents still run version 6, and service-setup logs an error on every run that counts them. `false` is refused with an error and treated as unset, because there is no move back. `dryRun: true` logs what would move and changes nothing. [Upgrade to ACS 7](../guides/operate/upgrade-to-v7.md) explains when to use `hold`. |
| `serviceSetup.config.repoMirror` | one repository, `helm` | Git repositories that service-setup creates in the Git server, as `shared/<key>`. Each has a `name`, and a `pull` setting to mirror an external repository. [Git server](../services/git-server.md) describes the shared repositories. |
| `edgeHelm.repoPath` | `shared/helm` | The Git repository that the edge Helm charts are loaded into. |

### Third-party images

| Key | Default | Meaning |
|---|---|---|
| `postgres.image.tag` | `16.1` | The Postgres version. Do not change the major version on an existing install unless you are ready to dump and restore the database by hand. |
| `grafana.image.tag` | `12.4.5` | The Grafana version. The comment in `values.yaml` explains why it is not 13. |
| `grafana.grafana.ini.auth.disable_login_form` | `true` | Hides Grafana's own login form, so the only way in is through Keycloak. To get in when Keycloak is down, set it to `false` and restart the Grafana pod. |
| `influxdb2.resources` | requests 250m CPU, 1Gi memory | Requests only, so InfluxDB is not the first pod evicted under memory pressure. |
| `influxdb2.startupProbe`, `influxdb2.livenessProbe`, `influxdb2.readinessProbe` | startup up to 10 minutes, 5 s timeouts | Lets a large InfluxDB open its shards at start-up before the liveness probe can restart it, and stops a busy InfluxDB failing its checks. The subchart treats a `0` as unset, so give each value at least `1`. |
| `influxdb2.env` | InfluxDB's query limits | Makes InfluxDB refuse a query that grows too big: 512 MiB for each Flux query and 1.5 GiB for all of them, 10 running and 100 waiting, and 100 million points for one InfluxQL `SELECT`. The value is a list, so a list of your own replaces these entries. Copy them from `values.yaml` into your list. |

## Logging and watchdogs

Most services take a `verbosity` value, passed to them as the `VERBOSE` environment variable. The value is a comma-separated list of log tags: `ALL` or `1` turns on every tag, `!tag` turns one off again, and `""` turns off debug logging. Errors and warnings are logged whatever the value says.

| Key | Default |
|---|---|
| `configdb.verbosity`, `directory.verbosity`, `i3x.verbosity` | `ALL,!query,!acl,!notify-msg` |
| `auth.verbosity` | `ALL,!service,!token,!query` |
| `monitor.verbosity`, `placementWatcher.verbosity`, `dataAccess.verbosity`, `briefcase.verbosity`, `git.verbosity`, `clusterManager.verbosity`, `gatewayDepot.verbosity` | `ALL,!service,!token` |
| `cmdesc.verbosity` | `1` |
| `mqtt.verbosity` | `0` |

Several services also restart themselves when their MQTT connection stops working. To turn the check off for a service, set its key to `0`.

| Key | Default | Meaning |
|---|---|---|
| `configdb.mqttWatchdogTimeout`, `directory.mqttWatchdogTimeout`, `monitor.mqttWatchdogTimeout`, `cmdesc.mqttWatchdogTimeout`, `git.mqttWatchdogTimeout` | `300` | Seconds with no connection to the broker and no attempt to connect before the service exits so Kubernetes restarts it. |
| `historians.sparkplug.stallTimeout`, `historians.uns.stallTimeout`, `unsIngesters.sparkplug.stallTimeout`, `i3x.stallTimeout` | `600` | Seconds with no messages, once data has started to flow, before the service restarts its MQTT client (i3X restarts its pod). Raise it on a site with long quiet periods. |
| `historians.sparkplug.connectTimeout`, `historians.uns.connectTimeout`, `unsIngesters.sparkplug.connectTimeout`, `i3x.connectTimeout` | `300` | Seconds without a connected, subscribed MQTT client before the service restarts that client (i3X restarts its pod). |

## Values that have no effect

These keys are in `values.yaml`, but changing them changes nothing:

- `serviceSetup.enabled`. No template reads it, and the service-setup Job runs on every install and upgrade.
- `edgeHelm.enabled`. No template reads it, and the edge Helm charts are always loaded.
- `serviceSetup.config.helmChart`. The chart passes it to service-setup, which does not read it.
- `curl.image`. No template reads it.
- `i3x.logLevel`. The chart passes it to i3X, but i3X does not read it. Use `i3x.verbosity`.

## Related

- [Install ACS](../getting-started/install-acs.md)
- [Upgrade ACS](../guides/operate/upgrade.md)

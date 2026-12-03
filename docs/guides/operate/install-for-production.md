# Install ACS for production

Install the ACS central cluster on Kubernetes for a site that people will rely on. A production install needs decisions about DNS, TLS certificates, storage, memory and what the cluster exposes, which a test install skips.

If you have not used ACS before, follow [Install ACS on a test cluster](../../getting-started/install-acs.md) first. That tutorial uses plain HTTP and a DNS shortcut so you can see ACS working within one session. The steps here assume you know the steps the tutorial walks through.

## How a production install differs from the test install

| | Test install | Production install |
|---|---|---|
| Web traffic | Plain HTTP (`acs.secure: false`) | HTTPS with a certificate that covers every ACS host name |
| MQTT | Plain MQTT on port 1883 (`traefik.ports.mqtt.expose: true`) | MQTT over TLS on port 8883, the chart default |
| DNS | The CoreDNS redirect (`coredns.traefikRedirect.enabled: true`) answers inside the cluster only | Real DNS records that browsers, edge clusters and pods can all resolve |
| Storage and memory | Defaults | Sized for your site |
| Backups | None | Planned before you start, see [Back up and restore ACS](back-up-and-restore.md) |

## Before you begin

Work through the checklist in [Before you begin](../../getting-started/before-you-begin.md). In brief, you need:

- A Kubernetes cluster where you have cluster-admin rights. The chart declares no minimum Kubernetes version.
- amd64 (x86_64) nodes. The central ACS images are built for amd64 only, so arm64 nodes cannot run them.
- A default StorageClass, because the chart's volumes use the cluster default unless you name another class.
- A LoadBalancer implementation (for example a cloud load balancer, MetalLB or K3s ServiceLB) that can give the ACS Traefik Service one external address with TCP ports 80, 443, 8883, 88, 464 and 749.
- Helm 3.14 or later, or Helm 4, and kubectl, on the machine you install from.
- Outbound internet access from the cluster, or mirrors. Images come from `ghcr.io`, `docker.io` and `registry.k8s.io`, and the Gateway Depot downloads an Ubuntu Server image from `releases.ubuntu.com` on every install and upgrade.

The release must be called `acs`, because several templates name the `acs-influxdb2` and `acs-traefik` services directly. You can install only one ACS per cluster, because the chart creates cluster-wide objects with fixed names.

> [!NOTE]
> The chart's Traefik creates an IngressClass called `acs-traefik` and marks it as the cluster's default IngressClass. If your cluster already has an ingress controller, check that its LoadBalancer Service does not already hold ports 80 and 443 on the address you plan to give ACS:
>
> ```sh
> kubectl get services --all-namespaces | grep LoadBalancer
> ```

## Choose your organisation name, domain and realm

Your organisation name, domain and realm name everything ACS creates. Choose them before you install, because the chart has no step that renames them afterwards.

| Value | Example | What it does |
|---|---|---|
| `acs.organisation` | `my-org` | Becomes part of every Sparkplug group ID (`my-org-<cluster>`) and service address (`my-org-Service-Core/...`), and names the ISA-95 Enterprise that devices with no placement are put into. The chart default, `AMRC`, is one organisation's name, so always set your own. |
| `acs.baseUrl` | `acs.example.com` | The DNS domain. Every service gets a host name under it, such as `admin.acs.example.com`. |
| `identity.realm` | `ACS.EXAMPLE.COM` | The Kerberos realm. Every user, service and edge account is created in it. By convention it is the domain in capitals. |

## Set up DNS

Create two DNS records that point at the external address of the ACS Traefik Service:

- a wildcard record for `*.acs.example.com`
- a record for `acs.example.com` itself, which redirects to the Admin

Once Traefik is running, `kubectl -n factory-plus get service acs-traefik` shows the address. If your load balancer lets you reserve an address in advance, create the records before you install.

If you cannot use a wildcard record, create one record for each host name the chart serves with your values. With the defaults these are `admin`, `auth`, `clusters`, `cmdesc`, `configdb`, `data-access`, `directory`, `files`, `gateway-depot`, `git`, `grafana`, `i3x`, `influxdb`, `mqtt`, `openid`, `user-admin` and `visualiser`, plus `kdc` and `kadmin`, which edge clusters use to reach Kerberos. The [hostnames and ports reference](../../reference/hostnames-and-ports.md) says which service each name belongs to. Release notes list any host a new version adds, so check them before each upgrade.

### Resolution inside the cluster

ACS services also call some of these names from inside the cluster. Every service fetches Keycloak's signing keys from `openid.acs.example.com`, so a pod that cannot resolve and reach that name rejects every sign-in. Check the name from a pod once the cluster can pull images:

```sh
kubectl run dns-check --rm -it --restart=Never --image=busybox -- nslookup openid.acs.example.com
```

Check: the answer is the external address of the ACS Traefik Service.

If pods cannot resolve the name, or cannot reach the external address from inside the cluster, set `coredns.traefikRedirect.enabled: true`. The chart then writes a `coredns-custom` ConfigMap in `kube-system` that answers every `*.acs.example.com` query inside the cluster with the in-cluster Traefik Service. The redirect works only on clusters whose CoreDNS reads that ConfigMap, such as K3s.

## Choose how to provide TLS

With the chart defaults (`acs.secure: true`, `acs.letsEncrypt.enabled: false`), ACS serves every host over HTTPS with a certificate you supply. Choose one of these options.

### Option 1: bring your own certificate

Your own certificate is the default. You need a certificate and key that cover `acs.example.com` and `*.acs.example.com` (or every host name in the DNS list above).

1. Create the namespace and put the certificate in a TLS Secret called `factoryplus-tls` in it:

   ```sh
   kubectl create namespace factory-plus
   kubectl -n factory-plus create secret tls factoryplus-tls \
     --cert=fullchain.pem --key=privkey.pem
   ```

   The Secret must be in the release namespace. Traefik uses the Secret for every host and also as its default certificate. To use another name, set `acs.tlsSecretName`. A single service can use its own Secret through `<service>.tlsSecretName`, for example `admin.tlsSecretName`.

2. Renew the certificate by replacing the Secret before it expires. ACS does not renew it for you.

If your cluster already runs cert-manager, you can have it issue a certificate into the `factoryplus-tls` Secret and use this option.

If the certificate comes from a private certificate authority, every browser, edge host and client that connects to ACS must trust that authority. The Gateway Depot has its own settings for a private authority, `gatewayDepot.gateway.privateCA` and `gatewayDepot.gateway.privateCASecret`, described in `deploy/values.yaml`.

### Option 2: Let's Encrypt

The chart can request one certificate from Let's Encrypt with an HTTP-01 challenge. The challenge needs every name on the certificate to resolve in public DNS and to be reachable on port 80 from the internet. If one name fails its challenge, the whole certificate fails to issue or renew.

1. Install the cert-manager custom resource definitions. The chart installs cert-manager v1.14.4 as part of the release but does not install its CRDs:

   ```sh
   kubectl apply -f https://github.com/cert-manager/cert-manager/releases/download/v1.14.4/cert-manager.crds.yaml
   ```

2. Set these values:

   ```yaml
   acs:
     letsEncrypt:
       enabled: true
       email: acs-admin@example.com
       additionalDnsNames:
         - user-admin.acs.example.com
   ```

   While you test DNS, you can add `staging: true` to use the Let's Encrypt staging service.

The certificate lists `acs.example.com` and the `visualiser`, `auth`, `admin`, `clusters`, `cmdesc`, `configdb`, `data`, `directory`, `git`, `grafana` and `mqtt` host names, plus `files`, `gateway-depot`, `influxdb`, `openid`, `i3x`, `data-access` and `openmetadata` while each of those services is enabled. These names need attention:

- `user-admin.acs.example.com` is not on the list, although the Admin's **Create User** dialog calls it from the browser. The example above adds it with `acs.letsEncrypt.additionalDnsNames`.
- `data.acs.example.com` is on the list although no service uses it, so it needs a public DNS record too. A wildcard record covers it.

Releases after 7.12.0 put `user-admin` on the list while User Admin is enabled, and `metadb` while the MetaDB is enabled, and leave `data` off. On those releases, leave `user-admin.acs.example.com` out of `additionalDnsNames`.

The chart installs cert-manager into the ACS namespace under the name `cert-manager`. If your cluster already runs cert-manager, use Option 1 instead.

Check, after the install: `kubectl -n factory-plus get certificate` shows the certificate as `READY` `True`.

## Decide what to expose

The ACS Traefik Service exposes these ports on its external address:

| Port | Used by | Default |
|---|---|---|
| 80, 443 | Web front ends and HTTP APIs | Exposed |
| 8883 | MQTT over TLS, for edge clusters and other clients | Exposed |
| 1883 | Plain MQTT | Not exposed (`traefik.ports.mqtt.expose: false`) |
| 88, 464 | Kerberos KDC and password changes | Exposed |
| 749 | Kerberos administration (kadmin) | Exposed |

Edge clusters need 443, 8883, 88 and 749. If the load balancer faces a network you do not trust, restrict who can reach these ports with your network or load balancer controls, because the chart has no setting for it.

Some services are on by default and each adds a host name:

- The Gateway Depot (`gatewayDepot.enabled`) provisions cell gateways and adds `gateway-depot.acs.example.com`, a 10Gi volume, and a Job that downloads Ubuntu Server on every install and upgrade. On a cluster with no internet access, set `gatewayDepot.stick.ubuntuIsoUrl` to a mirror or set `gatewayDepot.stick.enabled: false`. If you will not provision gateways, set `gatewayDepot.enabled: false`.
- i3X (`i3x.enabled`) serves the Unified Namespace over the i3X API at `i3x.acs.example.com`, and the Admin's Explorer and Live Activity pages read from it.
- Data Access (`dataAccess.enabled`) serves datasets at `data-access.acs.example.com`, and the Admin's Datasets pages use it.
- InfluxDB has its own web interface at `influxdb.acs.example.com`.

## Plan storage

Every volume the chart creates is ReadWriteOnce on the default StorageClass. With the defaults the claims add up to 116Gi:

| Volume | Size | Values key | Kept after `helm uninstall` |
|---|---|---|---|
| PostgreSQL (ConfigDB, Auth, Directory and Keycloak databases) | 10Gi | fixed in the chart | Yes, because the Kubegres operator created it, not Helm |
| `manager-database` (an unused PostgreSQL that the chart still creates) | 1Gi | fixed in the chart | Yes, because the Kubegres operator created it, not Helm |
| `kdc-storage` (Kerberos database) | 2Gi | fixed in the chart | Yes |
| `git-storage` (edge Helm charts and edge cluster repositories) | 2Gi | fixed in the chart | Yes |
| `files-storage` (Files service) | 20Gi | `files.storage` | Yes |
| `configdb-backups` (pre-upgrade ConfigDB dumps) | 1Gi | `configdb.backup.storageSize` | No |
| `i3x-data` (i3X cache, rebuilt from ConfigDB and the UNS) | 10Gi | `i3x.persistence.size` | No |
| `gateway-depot-storage` (Ubuntu image and depot stick) | 10Gi | `gatewayDepot.stick.storage` | Yes |
| `acs-grafana` | 10Gi | `grafana.persistence.size` | Yes |
| `acs-influxdb2` (historian data) | 50Gi | `influxdb2.persistence.size` | Yes |

InfluxDB holds every value ACS records, so its volume is the one that grows with your site. Set the sizes before you install. A claim can grow later only if your StorageClass allows volume expansion.

## Plan memory

Most ACS pods set no resource requests, so Kubernetes treats them as BestEffort. BestEffort pods are the first to be stopped when a node runs short of memory. Only InfluxDB (250m CPU and 1Gi memory) and the Kubegres operator set requests, so the sum of the chart's requests (265m CPU and about 1.1Gi memory) says little about what the install uses.

The comments in `deploy/values.yaml` give these figures from large sites:

| Component | Observed use | Values key |
|---|---|---|
| ConfigDB | About 0.9 GiB at rest and 1.5 GiB during i3X's first sync, with about 40,000 devices | `configdb.resources` |
| i3X | About 370 MiB during the first sync of about 40,000 devices | `i3x.resources` |
| MQTT broker | About 800 MB resident with the default 512 MB Java heap, with about 44,000 devices | `mqtt.resources`, `mqtt.javaOpts` |

Setting a memory request moves a pod out of BestEffort. If you also set a limit, keep it above the normal working set, because a limit that is too low turns memory pressure into a restart loop. The example values file below uses the examples from those comments.

## Write the values file

This example uses your own certificate (Option 1). Keep the file under version control, because you pass it again on every upgrade.

```yaml
acs:
  organisation: my-org
  baseUrl: acs.example.com

identity:
  realm: ACS.EXAMPLE.COM

configdb:
  resources:
    requests:
      memory: 1Gi
    limits:
      memory: 4Gi

i3x:
  resources:
    requests:
      memory: 512Mi
    limits:
      memory: 1Gi

mqtt:
  resources:
    requests:
      memory: 1Gi
    limits:
      memory: 1536Mi

influxdb2:
  persistence:
    size: 200Gi   # choose a size for your site

traefik:
  logs:
    general:
      level: INFO
```

The chart's default Traefik log level, `DEBUG`, logs every request, so the last block lowers it to `INFO`. For Let's Encrypt, add the `acs.letsEncrypt` block from Option 2.

The [Helm values reference](../../reference/helm-values.md) describes the values an operator usually changes. `deploy/values.yaml` is the full list and the source of truth.

Check: the values render without errors. The command needs the Helm repository from the next section.

```sh
helm template acs acs/amrc-connectivity-stack --version 7.12.0 \
  --namespace factory-plus -f values.yaml > /dev/null
```

## Install the chart

1. Add the ACS Helm repository:

   ```sh
   helm repo add acs https://amrc-factoryplus.github.io/amrc-connectivity-stack/build
   helm repo update
   ```

2. Install ACS, pinned to the release you have chosen:

   ```sh
   helm install acs acs/amrc-connectivity-stack --version 7.12.0 \
     --namespace factory-plus --create-namespace \
     -f values.yaml --wait --timeout 30m
   ```

   The timeout is long because Keycloak's startup probe allows it up to 15 minutes on a busy node, and services wait up to 5 minutes for the KDC.

3. Wait for the `service-setup` Job. The Job loads the configuration, creates the Keycloak realm and publishes the edge charts. `helm install` can return before ACS is configured, because the Job is a plain Job, not a Helm hook. Each install and upgrade creates a new Job called `service-setup-<random>`.

   ```sh
   JOB=$(kubectl -n factory-plus get jobs -o name --sort-by=.metadata.creationTimestamp \
     | grep service-setup | tail -n 1)
   kubectl -n factory-plus wait --for=condition=complete "$JOB" --timeout=30m
   ```

   The Job retries until it succeeds, restarting the failed container in the same pod, so a pod that shows `Init:Error` or `Init:CrashLoopBackOff` and some restarts while other services start is normal. To follow the Job's progress:

   ```sh
   kubectl -n factory-plus logs "$JOB" -c service-setup -f
   ```

   Check: the wait command prints `condition met`, and the `service-setup` log ends with `Finished setup`.

## Check the install

1. Every pod is `Running` or `Completed`:

   ```sh
   kubectl -n factory-plus get pods
   ```

2. Your certificate is served. The command below prints the certificate's names and dates, and fails if the browser would warn:

   ```sh
   curl -sv https://admin.acs.example.com -o /dev/null 2>&1 | grep -E 'subject|expire|SSL certificate'
   ```

3. MQTT answers over TLS on port 8883:

   ```sh
   openssl s_client -connect mqtt.acs.example.com:8883 -servername mqtt.acs.example.com </dev/null | head -n 5
   ```

4. Read the admin password, then open `https://admin.acs.example.com` and sign in as `admin` on the Keycloak page:

   ```sh
   kubectl -n factory-plus get secret admin-password -o jsonpath='{.data.password}' | base64 --decode; echo
   ```

   Check: the Admin's Home page says you are signed in as `admin` and shows the ACS version you installed.

[Troubleshoot ACS](troubleshooting.md) covers what to do when a check fails.

## After the install

- Stop using `admin` day to day. The `admin` account bypasses every permission check for Kerberos and password callers, and is meant for setup and recovery. Create named users and give them the permissions they need, following [Manage users and permissions](../access/manage-users-and-permissions.md).
- Plan backups. ACS backs up only the ConfigDB database, and only before an upgrade. [Back up and restore ACS](back-up-and-restore.md) lists everything else that holds state.
- [Add an edge cluster](../edge/add-an-edge-cluster.md) to start collecting data.

## Uninstall ACS

```sh
helm uninstall acs --namespace factory-plus
```

A `post-delete` hook removes the finalizers from the namespace's `KerberosKey` objects so that the namespace can be deleted. Helm leaves these behind:

- every volume in the storage table above except `configdb-backups` and `i3x-data`, so the PostgreSQL, Kerberos and InfluxDB data stay on the cluster
- the Secrets `keycloak-clients`, `grafana-admin-user`, `influxdb-auth`, `postgres-secret` and `manager-database-secret`, and Secrets made by the KerberosKey operator, such as `admin-password` and `krb5-keytabs`
- the custom resource definitions `kerberos-keys.factoryplus.app.amrc.co.uk` and `kubegres.kubegres.reactive-tech.io`, because Helm never deletes CRDs

The `configdb-backups` volume is deleted with the release, so copy any backups you want to keep off the cluster first, as described in [Back up and restore ACS](back-up-and-restore.md).

To remove everything, delete the namespace and then the CRDs.

> [!WARNING]
> These commands delete all ACS data on the cluster, and you cannot undo them.

```sh
kubectl delete namespace factory-plus
kubectl delete crd kerberos-keys.factoryplus.app.amrc.co.uk kubegres.kubegres.reactive-tech.io
```

Once an edge cluster has been added, the central cluster may also have the `localsecrets.factoryplus.app.amrc.co.uk` CRD, which arrives with the edge cluster chart. Delete it too if nothing else uses it.

## Next steps

- [Upgrade ACS](upgrade.md)

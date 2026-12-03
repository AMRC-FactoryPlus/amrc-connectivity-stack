# Install ACS

This page installs ACS on a test Kubernetes cluster with Helm and ends with you signed in to the ACS Admin web console as `admin`. It is the second page of the [getting-started path](README.md), for an operator who has worked through [Before you begin](before-you-begin.md).

This guide is written for ACS 7.12.0. The examples use the base URL `acs.example.com`, the realm `ACS.EXAMPLE.COM` and the organisation `my-org`, so put your own values in their place.

> [!WARNING]
> This install serves every page, API and MQTT connection over plain HTTP, with no TLS. It is for a test network only. To install ACS for real use, follow [Install ACS for production](../guides/operate/install-for-production.md).

## Step 1: Write a values file

Create a file called `values.yaml` in your working directory with this content:

```yaml
acs:
  organisation: my-org
  baseUrl: acs.example.com
  secure: false
  letsEncrypt:
    enabled: false
identity:
  realm: ACS.EXAMPLE.COM
traefik:
  ports:
    mqtt:
      expose: true
coredns:
  traefikRedirect:
    enabled: true
```

Each key does one thing:

- `acs.organisation` names your site. The chart's default is `AMRC`, so always set your own.
- `acs.baseUrl` is the DNS name that every service is served under, such as `admin.acs.example.com`.
- `acs.secure: false` serves everything over plain HTTP, so you need no certificate.
- `acs.letsEncrypt.enabled: false` keeps Let's Encrypt off, because it needs HTTPS and public DNS.
- `identity.realm` is the Kerberos realm of every account.
- `traefik.ports.mqtt.expose: true` opens MQTT on port 1883, which the chart leaves closed by default. With `acs.secure: false` the broker advertises `mqtt://mqtt.acs.example.com`, so the Edge Agent on your edge cluster publishes its data through this port.
- `coredns.traefikRedirect.enabled: true` makes the ACS host names resolve inside the cluster to the ACS Traefik, so the services can reach each other by name, for example to fetch sign-in keys from `openid.acs.example.com`.

Check: `values.yaml` holds your organisation, base URL and realm from [Before you begin](before-you-begin.md#the-three-values-that-name-your-install).

[Helm values](../reference/helm-values.md) describes the other values you can set, and `deploy/values.yaml` is the full list.

## Step 2: Add the Helm repository

```sh
helm repo add acs https://amrc-factoryplus.github.io/amrc-connectivity-stack/build
helm repo update
```

Check:

```sh
helm search repo acs/amrc-connectivity-stack
```

The `CHART VERSION` column shows `7.12.0` or later.

## Step 3: Install the chart

```sh
helm install acs acs/amrc-connectivity-stack --version 7.12.0 \
  --namespace factory-plus --create-namespace \
  -f values.yaml --wait --timeout 30m
```

The release name must be `acs`, because several templates refer to the Traefik and InfluxDB services by the names Helm gives them under that release name. The namespace can be any name, and this guide uses `factory-plus`.

The timeout is long because the services start in a chain. Keycloak, which runs sign-in, is allowed up to 15 minutes to start, and services wait up to 5 minutes for the Kerberos KDC.

Check: Helm prints `STATUS: deployed`, followed by the chart's notes.

> [!NOTE]
> `--wait` makes Helm wait for the ACS services to start. Helm can still return before ACS is configured, because the setup Job is a plain Job and not a Helm hook, so step 5 waits for that Job.

> [!NOTE]
> To install from a git checkout of this repository instead of the Helm repository, also set `acs.defaultTag` to the image tag you want, such as `v7.12.0`. The chart version in `deploy/Chart.yaml` is a placeholder that the release workflow replaces, and the image tags follow it.

## Step 4: Point DNS at ACS

You can do this step in a second terminal while Helm is still waiting.

Find the address of the ACS load balancer:

```sh
kubectl -n factory-plus get service acs-traefik
```

The `EXTERNAL-IP` column shows an address, such as `192.0.2.10`. If it shows `<pending>`, see [If something went wrong](#if-something-went-wrong).

In your DNS zone, create two records that point at that address:

- `*.acs.example.com`
- `acs.example.com`

Check, from your computer:

```sh
nslookup admin.acs.example.com
```

The answer is the load balancer address.

## Step 5: Wait for setup to finish

A Job called `service-setup-` followed by eight random characters loads the configuration that the Admin and the other services need: the service registrations, the default permissions, the schema library and the sign-in settings. ACS is ready to use only when this Job has finished. Each install and upgrade creates a new Job, so these commands pick the newest one and wait for it:

```sh
JOB=$(kubectl -n factory-plus get jobs -o name --sort-by=.metadata.creationTimestamp \
  | grep service-setup | tail -n 1)
kubectl -n factory-plus wait --for=condition=complete "$JOB" --timeout=30m
```

Check: the wait command prints `condition met`.

The Job waits for the Directory, Auth, ConfigDB and Keycloak to start, and it retries until it succeeds (up to 9999 times), restarting the failed container in the same pod. So a setup pod that shows `Init:Error` or `Init:CrashLoopBackOff`, and some restarts, during the first minutes is normal.

To follow the setup log while you wait, run this in a second terminal after setting `JOB` there in the same way:

```sh
kubectl -n factory-plus logs "$JOB" -c service-setup -f
```

That part of the setup logs `Finished setup` when it is done. The Job then runs a few shorter steps, such as loading the schema library, before it completes.

## Step 6: Get the admin password

The chart creates a user called `admin` with a random password, which it stores in a Secret:

```sh
kubectl -n factory-plus get secret admin-password -o jsonpath='{.data.password}' | base64 --decode; echo
```

Check: the command prints a password. If it says the Secret is not found, the Kerberos services are still starting, so wait a minute and try again.

The `admin` user is the global administrator account, with every permission in ACS. Use it to set ACS up, and create named users for daily work later.

## Step 7: Sign in to the Admin

Open `http://admin.acs.example.com` in your browser. The bare `http://acs.example.com` also takes you there.

The browser goes to the ACS sign-in page, titled **Welcome to ACS!**, which Keycloak serves at `openid.acs.example.com`. Type `admin` in **Username** and the password from step 6 in **Password**, then select **Sign In**.

Check: the Admin Home page opens. Its heading is your base URL, and the line under it starts **Signed in as** and gives the ACS version. The **Edge clusters** list says **No edge clusters yet.**

## Step 8: Find your way around the Admin

The icon rail down the left edge has one icon per area. Hold the pointer over an icon to see its name, and select it to open the area's first page. A panel beside the rail lists the area's pages.

| Area | Pages |
|---|---|
| Home | An overview of the install, its edge clusters and active alerts |
| Monitor | **Explorer**, **Visualiser**, **Live Activity**, **Alerts** |
| Data | **Datasets**, **Schemas**, **ISA-95**, **Units** |
| Edge | **Gateway Depot**, **Bridges**, **Cassettes**, and the **Edge Clusters & Devices** tree |
| Platform | **Access Control**, **ConfigDB**, **Files** |

Releases after 7.12.0 group these pages differently. Their **Data** area holds **Explorer**, **Datasets**, **Visualiser**, **Live Activity** and **Alerts**, and a **Configuration** area holds **Schemas**, **ISA-95** and **Units**. Where a page moves, this guide gives the 7.12.0 place first and the newer place in brackets.

A user sees only the areas and pages they have permission to use, and `admin` sees them all. The panel is hidden on windows narrower than 768 pixels, and some **Add** buttons are hidden below 1024 pixels, so use a browser window at least 1024 pixels wide for this path.

This guide writes a place in the Admin as **Area > Page**, so **Data > ISA-95** means the **ISA-95** page in the **Data** area.

## If something went wrong

| What you see | What to check |
|---|---|
| Helm times out, and pods or volumes stay `Pending` | `kubectl -n factory-plus get pvc`. Volumes that stay `Pending` mean the cluster has no default StorageClass. |
| `acs-traefik` shows `<pending>` under `EXTERNAL-IP` | The cluster has no load balancer, or another service holds ports 80 and 443. On K3s, the bundled Traefik holds them unless K3s was installed with `--disable traefik`. |
| Pods show `ImagePullBackOff` or `exec format error` | The central images are built for amd64 only. Check the node architecture as in [Before you begin](before-you-begin.md#a-central-cluster-you-can-install-into). |
| The `service-setup-` Job keeps retrying for a long time | `kubectl -n factory-plus get pods` for pods that are not `Running`, then read their logs. |
| Service logs contain `OIDC discovery failed` | Pods cannot resolve `openid.acs.example.com`. Check that `coredns.traefikRedirect.enabled` is `true` and that your cluster's CoreDNS reads the `coredns-custom` ConfigMap. |
| The browser cannot open `admin.acs.example.com` | `nslookup admin.acs.example.com` from your computer, as in step 4. |

[Troubleshooting](../guides/operate/troubleshooting.md) covers more problems.

## Remove the test install

When you have finished with the test install, remove it with these commands.

> [!WARNING]
> These commands delete every piece of ACS data on the cluster, including the user accounts, the configuration and the history, and you cannot get it back.

```sh
helm uninstall acs -n factory-plus
kubectl delete namespace factory-plus
kubectl delete crd --ignore-not-found kerberos-keys.factoryplus.app.amrc.co.uk \
  kubegres.kubegres.reactive-tech.io localsecrets.factoryplus.app.amrc.co.uk
```

`helm uninstall` keeps some volumes and Secrets on purpose, such as the KDC database, the Git repositories, the stored files and the Grafana volume, so that they survive an uninstall. Deleting the namespace removes them. Helm never deletes the custom resource definitions that the chart installed, so the last command removes them, together with the `LocalSecret` definition that appears on the central cluster once you have added an edge cluster.

To remove K3s from the edge machine as well, run `/usr/local/bin/k3s-uninstall.sh` on it.

Next: [Connect an edge cluster](connect-an-edge-cluster.md).

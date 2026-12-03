# Add an edge cluster

This guide connects a Kubernetes cluster near your machines to ACS as an edge cluster, so that you can run Edge Agents on it. It is for operators who already have ACS installed and a Kubernetes cluster ready at the edge.

ACS sets up its own components on the edge cluster, but it does not install Linux or Kubernetes, join machines into a cluster, or configure firewalls, so you do those first. For a first trial on one machine, [Connect an edge cluster](../../getting-started/connect-an-edge-cluster.md) installs K3s and runs these steps for you. [Edge clusters](../../concepts/edge-clusters.md) explains what bootstrap sets up and why.

This page describes ACS v7.12.0. The edge pages of the Admin are the same on `dev`.

## Before you begin

You need:

- An ACS install, and an Admin account that can create edge clusters and holds the Manage clusters permission. Administrators, including the `admin` account, can do both.
- Either the password of a Kerberos account with kadmin rights, or an [enrolment token](#enrolment-tokens). The `admin` account has kadmin rights, and so does any principal listed in the `identity.kadminUsers` value of the central install. An ordinary Admin user does not, even an administrator.
- A Kubernetes cluster on Linux hosts, running a Kubernetes version that Flux 2.7 supports (1.32 to 1.34). K3s works.
- A shell on a machine where `kubectl` reaches the edge cluster with cluster-admin rights, and where `curl` and a POSIX shell (`sh`) are installed. This is usually one of the edge hosts.

Every edge host needs outbound access to the central cluster. Nothing needs to reach the edge from outside.

| Port (TCP) | Used for |
|---|---|
| 8883, or 1883 on an install without TLS | Sparkplug data and notifications through the MQTT broker. An install without TLS opens 1883 only when `traefik.ports.mqtt.expose` is `true` |
| 443, or 80 on an install without TLS | The ACS HTTP services, and Flux pulling from the Git server |
| 88 | Kerberos tickets from the KDC |
| 749 | Kerberos admin (kadmin), used by bootstrap and by the edge Kerberos Keys operator |

Each edge host also needs:

- DNS that resolves the ACS host names, such as `clusters.acs.example.com`, `kdc.acs.example.com` and `kadmin.acs.example.com`, to the central load balancer.
- Access to the container registries, which are `ghcr.io` for the ACS and Flux images and `docker.io` for Sealed Secrets, unless your site uses a mirror.

[Hostnames and ports](../../reference/hostnames-and-ports.md) lists every endpoint.

## Create the cluster in the Admin

1. Sign in to the Admin and select **Edge** in the icon rail.
2. In the **Edge Clusters & Devices** panel, select **New Cluster**.
3. In **Cluster Name**, type a name such as `Cell 01`. Names may contain letters, numbers, spaces and underscores. The Admin stores the name in a Sparkplug-safe form, which capitalises each word and turns spaces into underscores, so `Cell 01` becomes `Cell_01`.
4. Leave **Show advanced options** closed, unless the cluster already runs Flux and Sealed Secrets. In that case open it and tick **Bare Deployment**.
5. Select **Create Edge Cluster**.

Check: the cluster appears in the panel, and its page says **Bootstrap Required for Cell 01**.

Choose the name with care, because you cannot rename a cluster after you bootstrap it. ACS names the cluster's Kerberos accounts and its Sparkplug group after it, and the group ID is the `acs.organisation` value of your install, a hyphen and the cluster name (for example `my-org-Cell_01`).

## Bootstrap the cluster

Bootstrap installs Flux on the edge cluster, links it to a Git repository on the central cluster that ACS made for this cluster, and creates the edge cluster's Kerberos keys. After that, Flux installs the edge components from Git.

1. On the cluster page, select **Bootstrap**.

   Check: the Admin says **The bootstrap script has been copied to clipboard!**. If it says **The bootstrap script is not ready yet**, the Cluster Manager is still setting up the cluster's repository, so wait a moment and select **Bootstrap** again. On an install without TLS the browser cannot write to the clipboard, so the Admin shows the command in a warning instead, and you copy it from there.

2. On the machine with `kubectl` access to the edge cluster, check that `kubectl` points at the right cluster:

   ```sh
   kubectl get nodes
   ```

   Check: the list shows the edge hosts and nothing else.

3. Paste and run the command you copied. It has this form:

   ```sh
   curl https://clusters.acs.example.com/v1/cluster/<cluster uuid>/bootstrap | sh -
   ```

   The script prints `Deploying to edge cluster:` and the node list.

4. Check the node list again, then press Return at `Press Return to continue or Ctrl-C to abort:`.
5. The script prints `Joining edge cluster to central cluster...` and starts a bootstrap Pod. Press Return when the Pod says `Press Return to continue...`.
6. At `ACS admin user:`, type `admin` or another account with kadmin rights.
7. At `Password:`, type that account's password. [Install ACS](../../getting-started/install-acs.md#step-6-get-the-admin-password) shows how to read the `admin` password.

   Check: the script prints `Installing Flux...`, then `Installing edge cluster components...`, then `Done.`.

You can download the script and read it before you run it, because the bootstrap URL needs no authentication. The [Edge management reference](../../reference/edge-management.md#bootstrap-script) lists every step it takes.

## Check the cluster has joined

Flux now pulls the `edge-cluster` chart and installs the edge components. Edge Sync, Edge Monitor and the Kerberos Keys operator go into the `fplus-edge` namespace, and Sealed Secrets goes into the `sealed-secrets` namespace.

1. On the edge cluster, watch the Flux objects:

   ```sh
   kubectl -n fplus-edge get gitrepositories,kustomizations,helmreleases
   ```

   Check: `self-link` and `helm-charts` show `READY` as `True`, and a HelmRelease named `edge-cluster-<cluster uuid>` shows `READY` as `True`.

2. Check the pods:

   ```sh
   kubectl -n fplus-edge get pods
   kubectl -n sealed-secrets get pods
   ```

   Check: the Edge Sync, Edge Monitor and Kerberos Keys pods in `fplus-edge`, and the Sealed Secrets pod in `sealed-secrets`, are `Running`.

3. In the Admin, open the cluster page.

   Check: the page now has tabs for nodes, deployments and hosts, each named with its count (for example **No Nodes** or **1 Host**), the hosts tab lists each edge host as **Online**, and the side panel shows **Status** as **Reporting**.

The Admin shows the host list once Edge Sync has reported it, so the page stays on **Bootstrap Required** until the edge components are running, even when the script itself finished.

## Enrolment tokens

An enrolment token lets someone bootstrap a cluster without knowing an administrator's password. The token joins one named cluster only, works for 30 minutes, and carries no permissions in ACS beyond setting the keys of that cluster's two bootstrap accounts. The Admin does not issue tokens, so you ask the Cluster Manager's HTTP API for one. The [Gateway Depot](../../services/gateway-depot.md) uses the same tokens to onboard gateways.

1. Find the cluster's UUID. It is the **Edge Cluster UUID** in the side panel of the cluster page.
2. On your workstation, get a Kerberos ticket as described in [Call the APIs](../access/call-the-apis.md#call-a-service-with-a-kerberos-ticket). Your account needs the Manage clusters permission on the cluster.
3. Ask for a token:

   ```sh
   curl -s --negotiate -u : -X POST \
       https://clusters.acs.example.com/v1/cluster/<cluster uuid>/enrol | jq
   ```

   Check: the reply holds `token`, `expires` (milliseconds since 1970) and `bootstrap` (the bootstrap URL).

4. Pass the token and URL to the person at the edge. On the machine with `kubectl` access to the edge cluster, they run:

   ```sh
   curl https://clusters.acs.example.com/v1/cluster/<cluster uuid>/bootstrap \
       | ACS_ENROL_TOKEN='<token>' sh -
   ```

   With a token, the script asks no questions and does not wait for Return.

   Check: the script prints `Done.`.

Asking for a new token for a cluster makes the earlier one stop working. To withdraw a token before it expires, send the same request with `-X DELETE`, which answers `204`. Treat a token like a password for its 30 minutes, because anyone who has it can join a cluster under that name.

## Bootstrap again

Run bootstrap again when the edge cluster lost its Flux or Kerberos secrets, or when you rebuilt the edge cluster from scratch under the same name. Running the script again is safe, because it first removes anything a failed run left behind.

1. On the cluster page, select the **Re-Bootstrap** icon (a circular arrow) in the side panel.
2. Run the copied command on the edge cluster as in [Bootstrap the cluster](#bootstrap-the-cluster).

If Flux is already installed, the script skips installing it and only checks that its version suits ACS.

## Troubleshooting

| Message or symptom | Cause | Fix |
|---|---|---|
| `I don't appear to have access to a cluster. Maybe you need to set KUBECONFIG?` | `kubectl get nodes` failed in the shell that ran the script | Set `KUBECONFIG`, or run the script on an edge host where `kubectl` works |
| `Cluster join failed! (wrong password or expired token?)` | The account has no kadmin rights, the password is wrong, the token expired or was replaced, or the bootstrap pod could not reach the KDC and kadmin | Use `admin` or a principal in `identity.kadminUsers` and check its password, or ask for a new token. Check the edge cluster resolves `kdc.<baseUrl>` and `kadmin.<baseUrl>` and reaches TCP ports 88 and 749 on them |
| `Flux version is incompatible with ACS edge cluster!` | The cluster already runs a Flux that ACS cannot use | Upgrade or remove the existing Flux, then run bootstrap again |
| **The bootstrap script is not ready yet** in the Admin | The Cluster Manager has not finished setting the cluster up | Wait and select **Bootstrap** again. If it never becomes ready, read the logs of the `cluster-manager` deployment on the central cluster |
| The script finished but the Admin still says **Bootstrap Required** | The edge components are not running yet | Check the Flux objects and pods as in [Check the cluster has joined](#check-the-cluster-has-joined). A HelmRelease that is not ready names its problem in `kubectl -n fplus-edge describe helmrelease <name>` |
| Pods stay in `ImagePullBackOff` | The hosts cannot reach the container registries | Open access to `ghcr.io` and `docker.io`, or configure the registry mirror your site uses |
| Edge pods log Kerberos errors | The hosts cannot reach the KDC on TCP port 88 or kadmin on TCP port 749, or cannot resolve their names | Open the ports and check DNS from an edge host |

[Troubleshooting](../operate/troubleshooting.md) covers problems across the whole install.

## Next steps

- [Connect a device](connect-a-device.md) adds an Edge Agent and reads data from a machine.
- [Provision a cell gateway](provision-a-cell-gateway.md) uses the Gateway Depot to install and bootstrap blank PCs as edge clusters.
- [Manage edge deployments](manage-edge-deployments.md) covers moving, removing and adding deployments, and deleting clusters.
- [Edge management reference](../../reference/edge-management.md) lists the Cluster Manager API, the ConfigDB applications and the Kubernetes objects on an edge cluster.

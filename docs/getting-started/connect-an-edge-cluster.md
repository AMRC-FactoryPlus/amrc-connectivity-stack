# Connect an edge cluster

This page joins a Linux machine to your test ACS install as an edge cluster, which is where the Edge Agent and its drivers run, close to the devices. It is the third page of the [getting-started path](README.md), for an operator who is signed in to the Admin as `admin` after [Install ACS](install-acs.md).

You first create an ISA-95 Enterprise, because every device needs a place in the ISA-95 hierarchy and the next page creates a device. Then you install K3s on the edge machine, create the edge cluster in the Admin and run its bootstrap command on the machine.

## Step 1: Create an ISA-95 Enterprise

ACS places every device in an ISA-95 hierarchy of Enterprise, Site, Area, Work Center and Work Unit, and a device's place becomes the address of its data in the Unified Namespace (UNS). A fresh install has no hierarchy, and the Admin does not let you create a device until an Enterprise exists.

On a fresh install the **ISA-95** page shows **No ISA-95 hierarchy yet**, and its **Enterprise** button does not open anything while the hierarchy is empty, so create the first Enterprise as a ConfigDB object instead:

1. Open **Platform > ConfigDB** and select the **Objects** tab.
2. Select **Create Object**. The **Create a new object** dialog opens.
3. In **Name**, type `my-org`.
4. Under **Type**, select **Select a type**. In the **Select Class** dialog that opens, find and select **ISA-95 Enterprise**.
5. Leave **Configuration** empty and select **Create Object**.

Use the same name as `acs.organisation` in your values file. The setup Job, which runs on every install and upgrade, places any device that has no placement under an Enterprise with that name, so the two stay together.

Check: open **Data > ISA-95** (**Configuration > ISA-95** in releases after 7.12.0). The hierarchy shows `my-org` with the level **Enterprise**. From now on you can add Sites and lower levels on this page.

[ISA-95 placement](../services/isa95-placement.md) explains the hierarchy and the UNS addresses it gives.

## Step 2: Install K3s on the edge machine

The bootstrap in step 4 joins an existing Kubernetes cluster to ACS, but it does not install Kubernetes. On the edge machine, install K3s:

```sh
curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION="v1.34.13+k3s1" sh -
```

This guide pins K3s 1.34, because ACS installs Flux 2.7 on edge clusters, which supports Kubernetes 1.32 to 1.34. It is also the K3s version that the Gateway Depot installs on cell gateways.

Check, on the edge machine:

```sh
sudo kubectl get nodes
```

One node is listed, with the status `Ready`.

Then check that the edge machine can reach ACS by name:

```sh
curl -sI http://admin.acs.example.com
```

The first line of the answer starts with `HTTP/`. If `curl` cannot resolve the name, fix DNS for the edge machine as in [Before you begin](before-you-begin.md#dns-records-you-can-create).

## Step 3: Create the edge cluster in the Admin

1. Select the **Edge** icon in the rail. The panel shows the Edge pages, and below them the **Edge Clusters & Devices** tree.
2. Select **New Cluster** at the bottom of the tree. The **Create a New Edge Cluster** dialog opens.
3. In **Cluster Name**, type `Cell 01`. A cluster name can hold letters, numbers, spaces and underscores.
4. Select **Create Edge Cluster**.

Leave **Show advanced options** closed. Its **Bare Deployment** option is for a cluster that already runs Flux and Sealed Secrets.

Check: `Cell 01` appears in the tree. Select it, and its page says **Bootstrap Required for Cell 01**.

ACS then gives the cluster its own Sparkplug group (`my-org-Cell_01`), a Git repository and service accounts, which takes a short while.

## Step 4: Get the bootstrap command

On the `Cell 01` page, select **Bootstrap**.

The Admin asks ACS for the cluster's bootstrap command and tries to copy it to your clipboard. Browsers allow that copy only on HTTPS pages, so on the test install the Admin shows a warning message instead, which contains the whole command. The message closes after a few seconds, so copy the command from it straight away. Holding the pointer over the message keeps it open. If it closes first, select **Bootstrap** again.

The command looks like this, with your cluster's UUID in it:

```sh
curl http://clusters.acs.example.com/v1/cluster/<cluster-uuid>/bootstrap | sh -
```

If you cannot copy the command from the message, you can type it yourself. The UUID is the **Edge Cluster UUID** shown in the panel on the right of the `Cell 01` page.

If the Admin says **The bootstrap script is not ready yet**, ACS is still setting up the cluster. Wait a minute and select **Bootstrap** again. Wait for the Admin to show the command before you run it, even if you type it yourself, because the address returns nothing until the cluster is ready.

## Step 5: Run the bootstrap on the edge machine

The bootstrap script needs `kubectl` access to the edge cluster. On K3s only root can read the cluster's kubeconfig, so run the command from a root shell.

1. On the edge machine, open a root shell:

   ```sh
   sudo -i
   ```

2. Paste the bootstrap command from step 4 and run it.
3. The script lists the cluster's nodes and asks you to press Return to continue. Press Return.
4. The script starts a pod called `edge-bootstrap` and connects your terminal to it. The pod asks you to press Return, but your terminal may not show that prompt, because the pod prints it before the terminal connects. Press Return again.
5. At `ACS admin user:`, type `admin`. At `Password:`, type the admin password from [Install ACS](install-acs.md#step-6-get-the-admin-password).

The bootstrap pod uses the admin password once, to create two Kerberos accounts for this cluster (`op1krbkeys/<cluster>` and `op1flux/<cluster>`), and stores their keys as Secrets on the edge cluster. It does not store the admin password. The script then installs Flux, which pulls the rest of the edge cluster's components from the ACS Git server and keeps them in step with that repository from then on.

Check: the script ends with `Done.` If it says `Cluster join failed! (wrong password or expired token?)`, run the command again and check the password.

## Step 6: Check that the edge cluster reports in

Flux now installs the edge cluster's components, which report back to ACS. The Admin warns that this can take a few minutes.

Check, in the root shell on the edge machine:

```sh
kubectl get pods -A
```

Pods in the `flux-system` and `fplus-edge` namespaces reach the `Running` status.

Check, in the Admin: the `Cell 01` page changes from **Bootstrap Required** to a page with tabs for nodes, deployments and hosts (they read **No Nodes**, **No Deployments** and **1 Host** at first), and the panel on its right shows **Status** as **Reporting**. On the Home page, **Edge clusters reporting** shows `1 of 1`.

If the page still says **Bootstrap Required** after several minutes, look for pods that are not `Running` on the edge machine and read their logs. The edge pods reach ACS on ports 80, 88, 749 and 1883, so check that no firewall between the two machines blocks those ports.

[Add an edge cluster](../guides/edge/add-an-edge-cluster.md) covers adding edge clusters in more detail. [Edge clusters](../concepts/edge-clusters.md) explains how ACS manages them.

Next: [See your first live data](first-live-data.md).

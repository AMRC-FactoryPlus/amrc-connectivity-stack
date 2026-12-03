# Connect an edge cluster

Join a Linux machine to your test ACS install as an edge cluster, where the Edge Agent and its drivers run, close to the devices. Start signed in to the Admin as `admin`, as at the end of [Install ACS](install-acs.md), the previous step of the [getting-started path](README.md).

You create an ISA-95 Enterprise first, because every device needs a place in the ISA-95 hierarchy and the next page creates a device. Then you install K3s on the edge machine, create the edge cluster in the Admin and run its bootstrap command on the machine.

## Step 1: Create an ISA-95 Enterprise

ACS places every device in an ISA-95 hierarchy of Enterprise, Site, Area, Work Center and Work Unit. A device's place becomes the address of its data in the Unified Namespace (UNS). A fresh install has no hierarchy, and the Admin does not let you create a device until an Enterprise exists.

On a fresh install the **ISA-95** page shows **No ISA-95 hierarchy yet**, and its **Enterprise** button does not open anything while the hierarchy is empty. Create the first Enterprise as a ConfigDB object instead. (In releases after 7.12.0 the **Enterprise** button opens a name field for the first Enterprise, so you can create the Enterprise on the ISA-95 page.)

Give the Enterprise the same name as `acs.organisation` in your values file. The setup Job, which runs on every install and upgrade, places any device that has no placement under an Enterprise with that name, so the matching name keeps those devices in the Enterprise you create.

1. Open **Platform > ConfigDB** and select the **Objects** tab.
2. Select **Create Object**. The **Create a new object** dialog opens.
3. In **Name**, type `my-org`.
4. Under **Type**, select **Select a type**. In the **Select Class** dialog that opens, find and select **ISA-95 Enterprise**.
5. Leave **Configuration** empty and select **Create Object**.

Check: open **Data > ISA-95** (**Configuration > ISA-95** in releases after 7.12.0). The hierarchy shows `my-org` with the level **Enterprise**. From now on you can add Sites and lower levels on this page.

[ISA-95 placement](../services/isa95-placement.md) explains the hierarchy and the UNS addresses the hierarchy gives.

## Step 2: Install K3s on the edge machine

The bootstrap command from step 4 joins an existing Kubernetes cluster to ACS but does not install Kubernetes. This guide pins K3s 1.34, because ACS installs Flux 2.7 on edge clusters and Flux 2.7 supports Kubernetes 1.32 to 1.34. The Gateway Depot installs the same K3s version on cell gateways.

On the edge machine, install K3s:

```sh
curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION="v1.34.13+k3s1" sh -
```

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

Leave **Show advanced options** closed in the dialog below, because its **Bare Deployment** option is for a cluster that already runs Flux and Sealed Secrets.

1. Select the **Edge** icon in the rail. The panel shows the Edge pages, and below them the **Edge Clusters & Devices** tree.
2. Select **New Cluster** at the bottom of the tree. The **Create a New Edge Cluster** dialog opens.
3. In **Cluster Name**, type `Cell 01`. A cluster name can hold letters, numbers, spaces and underscores.
4. Select **Create Edge Cluster**.

Check: `Cell 01` appears in the tree. Select `Cell 01`, and the cluster's page says **Bootstrap Required for Cell 01**.

ACS then gives the cluster its own Sparkplug group (`my-org-Cell_01`), a Git repository and service accounts, which takes a short while.

## Step 4: Get the bootstrap command

When you select **Bootstrap**, the Admin asks ACS for the cluster's bootstrap command and tries to copy the command to your clipboard. Browsers allow that copy only on HTTPS pages, so on the test install the Admin shows the whole command in a warning message instead. The message closes after a few seconds, and holding the pointer over the message keeps it open.

1. On the `Cell 01` page, select **Bootstrap**.
2. Copy the command from the message straight away. If the message closes first, select **Bootstrap** again.

The command looks like this, with your cluster's UUID in it:

```sh
curl http://clusters.acs.example.com/v1/cluster/<cluster-uuid>/bootstrap | sh -
```

If you cannot copy the command from the message, type the command yourself, with the **Edge Cluster UUID** shown in the panel on the right of the `Cell 01` page as the UUID.

If the Admin says **The bootstrap script is not ready yet**, ACS is still setting up the cluster. Wait a minute and select **Bootstrap** again. Wait for the Admin to show the command before you run it, even if you type the command yourself, because the address returns nothing until the cluster is ready.

## Step 5: Run the bootstrap on the edge machine

The bootstrap script needs `kubectl` access to the edge cluster. On K3s only root can read the cluster's kubeconfig, so run the command from a root shell.

1. On the edge machine, open a root shell:

   ```sh
   sudo -i
   ```

2. Paste the bootstrap command from step 4 and run it.
3. The script lists the cluster's nodes and asks you to press Return to continue. Press Return.
4. The script starts a pod called `edge-bootstrap` and connects your terminal to it. The pod asks you to press Return. Your terminal may not show that prompt, because the pod prints the prompt before the terminal connects. Press Return again.
5. At `ACS admin user:`, type `admin`. At `Password:`, type the admin password from [Install ACS](install-acs.md#step-6-get-the-admin-password).

The bootstrap pod uses the admin password once, to create two Kerberos accounts for this cluster (`op1krbkeys/<cluster>` and `op1flux/<cluster>`), and stores the accounts' keys as Secrets on the edge cluster. The pod does not store the admin password. The script then installs Flux. Flux pulls the rest of the edge cluster's components from the ACS Git server and keeps them in step with that repository from then on.

Check: the script ends with `Done.` If it says `Cluster join failed! (wrong password or expired token?)`, run the command again and check the password.

## Step 6: Check that the edge cluster reports in

Flux now installs the edge cluster's components, which report back to ACS. The Admin warns that the install can take a few minutes.

Check, in the root shell on the edge machine:

```sh
kubectl get pods -A
```

Pods in the `flux-system` and `fplus-edge` namespaces reach the `Running` status.

Check, in the Admin: the `Cell 01` page changes from **Bootstrap Required** to a page with tabs for nodes, deployments and hosts (the tabs read **No Nodes**, **No Deployments** and **1 Host** at first), and the panel on the right shows **Status** as **Reporting**. On the Home page, **Edge clusters reporting** shows `1 of 1`.

If the page still says **Bootstrap Required** after several minutes, look for pods that are not `Running` on the edge machine and read their logs. The edge pods reach ACS on ports 80, 88, 749 and 1883, so check that no firewall between the two machines blocks those ports.

[Add an edge cluster](../guides/edge/add-an-edge-cluster.md) covers adding edge clusters in more detail. [Edge clusters](../concepts/edge-clusters.md) explains how ACS manages edge clusters.

Next: [See your first live data](first-live-data.md).

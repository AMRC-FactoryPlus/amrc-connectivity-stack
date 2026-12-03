# Manage edge deployments

On an edge cluster that is already running, add a deployment, move one to another host, delete nodes and clusters, deploy your own Helm chart and check what Flux is doing.

An edge deployment is anything ACS runs on an edge cluster from a Helm chart. Most are nodes (Edge Agents), which you add with **Add Node**, and the rest are other charts such as the OPC UA Server or an edge MQTT broker. [Edge clusters](../../concepts/edge-clusters.md) explains how the central cluster drives the edge, and the [Edge management reference](../../reference/edge-management.md) lists the routes, ConfigDB applications and Kubernetes objects involved.

The steps are written for ACS v7.12.0, and the edge pages of the Admin are the same on `dev`.

## Before you begin

You need:

- An edge cluster that has been bootstrapped. [Add an edge cluster](add-an-edge-cluster.md) shows how.
- An Admin account with the permission for each task. Administrators hold all of these permissions.
  - Adding and moving nodes and deployments needs ConfigDB write rights to the edge deployment entries, and to connection configuration for a node with connections.
  - Deleting a node needs Manage clusters on the cluster.
  - Deleting a cluster needs Delete clusters.
- For the Flux checks, `kubectl` access to the edge cluster.

Every task starts from the cluster page. To open it, select **Edge** in the icon rail of the Admin, then select the cluster in the **Edge Clusters & Devices** panel.

## Add an edge deployment

Add an edge deployment for a chart other than the Edge Agent, such as **OPC UA Server**, **Edge MQTT broker**, **NTP Server** or **Modbus-REST adapter**. To add an Edge Agent, use **Add Node** on the nodes tab instead, which [Connect a device](connect-a-device.md) covers.

1. On the cluster page, open the deployments tab, which is named with its count (for example **No Deployments**), and select **New Edge Deployment**.
2. In **Name**, type a name for the deployment. Names may contain letters, numbers, spaces and underscores.
3. In **Host**, choose the host to run on, or leave it as **Floating** to let Kubernetes choose any host.
4. In **Chart**, choose the chart.
5. In **Values**, type the Helm values the chart needs, as JSON. Tick **Edit as Yaml** if you prefer YAML. [Serve UNS data over OPC UA](serve-uns-over-opc-ua.md) shows the values for the OPC UA Server.
6. Select **Create Edge Deployment**.

Check: the deployment appears in the deployments tab, and on the edge cluster `kubectl -n fplus-edge get helmreleases` lists a HelmRelease whose name starts with the chart name.

To change a deployment's values later, select its row in the deployments tab to open its entry in the ConfigDB editor. Edit the `values` and select **Save Changes**, and Flux applies the change on the edge cluster.

## Move a deployment to another host

A node or deployment that is pinned to a host only runs on that host. If the host dies or leaves the cluster, the deployment cannot be scheduled anywhere else until you move it. The Admin marks this case with a **Not in cluster** warning next to the host name, which means the cluster no longer reports that host.

Moving keeps the node's UUID, its Sparkplug identity, and its connections and devices, so its history stays joined up. This example moves a node from `gateway-old`, which has died, to `gateway-new`, which has joined the same Kubernetes cluster.

1. Make sure the new host has joined the edge cluster. On the cluster page, open the hosts tab.

   Check: `gateway-new` is listed and **Online**.

2. Open the nodes tab and select the **Move to another host** icon on the node's row. On a node's own page, the same action is the **Move** button next to **Host** under **Cluster Details**. For deployments that are not nodes, the icon is on the deployments tab.
3. In **Move \<name\> to another host**, step 1 shows **Currently on** `gateway-old`. Under **Hosts reported by this cluster**, select `gateway-new`. Each host shows how many deployments it already runs. Select **Floating** instead if the node may run on any host.
4. Select **Next**.
5. In step 2, read **Connections moving with this node**. Each connection that reads hardware through a host path (such as a serial port at `/dev/ttyUSB0`) shows the paths it will use on the new host, and you can edit them here.

   The Admin copies host paths across unchanged and cannot see the new host's devices, so check that the same hardware is attached to `gateway-new` at the same paths before you continue.

6. Select **Move to gateway-new**.

   Check: the Admin says **\<name\> moved to gateway-new**, and the node page shows `gateway-new` as its host. The Edge Agent goes offline while Kubernetes starts it on the new host, then publishes its birth again.

If the Admin says **\<name\> moved to gateway-new, with problems**, the node has moved but the connections it names still refer to the old host. The usual cause is that your account cannot edit those connections. Fix the permission and run the move again to bring those connections across. If the Admin says **Unable to move \<name\>**, the move failed and the node stays on its old host.

The Admin will not apply a move that would clash on a host port, for example two UDP drivers listening on the same port on one host, and names the clash in step 2. The Admin also warns when the deployment's own Helm values set `hostname`, because those values are applied after the host you chose. Remove `hostname` from the values, or the move has no effect.

If the replacement gateway came from the [Gateway Depot](provision-a-cell-gateway.md) and kept the dead gateway's hostname, the deployments start on it without a move.

## Delete a node

Deleting a node removes the Edge Agent from the edge cluster, together with its connections, its devices, the sealed secret that holds its connection passwords, its account and its grants. You cannot undo a node delete.

1. Open the node's page from the nodes tab.
2. At the bottom of the side panel, select **Delete node**. The button only shows if you have Manage clusters on the cluster.
3. Read the confirmation, which names the node's connections and devices, and select **Delete node**.

Check: the Admin says **Deleting \<name\>** and goes back to the cluster page, and the node leaves the nodes tab.

The Cluster Manager removes the deployment first and waits up to 5 minutes for the edge cluster to remove the Edge Agent's account. If the account is still there after that, for example because the cluster is offline, the Cluster Manager removes it itself and carries on. A delete that stopped part way can be started again, and it skips what is already done.

## Remove a deployment that is not a node

The Admin has no delete button for deployments that are not nodes, such as an OPC UA Server. Remove its Edge deployment entry in the ConfigDB instead, and Edge Sync removes the HelmRelease from the edge cluster.

1. Select **Platform > ConfigDB**, open the **Applications** tab and select **Edge deployment**.
2. Find the row with the deployment's name and select its trash icon.
3. Select **Remove**.

Check: on the edge cluster, `kubectl -n fplus-edge get helmreleases` no longer lists the deployment, and its pods have gone.

Removing the entry leaves the deployment's ConfigDB object behind with no configuration.

## Delete a cluster

Deleting a cluster removes everything ACS knows about it: its nodes and deployments, its accounts and Kerberos principals, its Git repository, its Sparkplug group and its grants. The Cluster Manager only deletes a cluster that is offline, because a running cluster would go on using the accounts being removed and its Kerberos Keys operator would put some of them back. You cannot undo a cluster delete.

1. Shut down every host of the edge cluster. If you want to keep a host for other work, uninstall Kubernetes from it instead, which stops the ACS components on it.
2. Open the cluster page in the Admin.

   Check: the side panel shows **Status** as **Stopped reporting**. While any part of the cluster is online, the **Delete cluster** button is disabled and the Admin says **This cluster is still online. Shut down its hosts, or remove ACS from them, then try again.**

3. At the bottom of the side panel, select **Delete cluster**. The button only shows if you have the Delete clusters permission.
4. Read the confirmation, which names the cluster's nodes and deployments, and select **Delete cluster**.

   Check: the button reads **Deleting cluster**, and the line under it shows each step as it runs, from **Revoking enrolment** to **Removing cluster**. When it finishes, the cluster leaves the **Edge Clusters & Devices** panel.

If a step fails, the button changes to **Retry delete** and the Admin names the step and the error. Fix the cause and select **Retry delete**, which carries on from where it stopped.

To use the same hosts again, reinstall Kubernetes on them, then create and bootstrap a new cluster.

## Deploy your own Helm chart

An edge cluster can run any Helm chart that ACS can reach in one of its Git repositories. Put the chart in a shared repository on the ACS Git server and describe it in a Helm chart template. The chart then appears in the **Chart** list of **New Edge Deployment** on every cluster.

Do not commit your chart to the `main` branch of `shared/helm`, the repository that holds the ACS edge charts. Upgrades stop moving `main` once it has commits of its own, so your edge clusters would stay on old ACS charts.

### Put the chart in a shared repository

1. Add a repository to the `serviceSetup.config.repoMirror` value of your ACS install. Keep the `helm` entry that is already there.

   ```yaml
   serviceSetup:
     config:
       repoMirror:
         helm:
           name: Edge Helm charts
           pull: {}
         my-charts:
           name: My edge charts
           pull: {}
   ```

   To mirror the chart from your own Git host instead of pushing it, give `pull` a branch as described in [Mirror an external repository](../../services/git-server.md#mirror-an-external-repository).

2. Upgrade the ACS release with that value, as in [Upgrade ACS](../operate/upgrade.md).

   Check: `git ls-remote https://git.acs.example.com/git/shared/my-charts` answers without an error.

3. From a local Git repository that holds your chart in a directory of its own (for example `my-chart/Chart.yaml`), push your `main` branch to the new repository. Git asks for your ACS username and password. You need the Push to repo permission, which administrators have.

   ```sh
   git remote add acs https://git.acs.example.com/git/shared/my-charts
   git push acs main
   ```

   Check: `git ls-remote https://git.acs.example.com/git/shared/my-charts` lists `refs/heads/main`.

Edge clusters always deploy from the `main` branch. Their Flux accounts can already read every shared repository, so no grant is needed.

### Add a Helm chart template

1. Select **Platform > ConfigDB**, open the **Applications** tab and select **Git repository configuration**.
2. Find the row named **My edge charts** (the `name` you gave in `repoMirror`) and copy the UUID shown under the name.
3. Go back to **Applications** and select **Helm chart template**.
4. Select **Create Entry**, then open the **New Object** tab.
5. In **Type**, choose **Helm chart**. Do not choose **System Helm chart**, because the Admin hides those from **New Edge Deployment**.
6. In **Name**, type the name to show in the **Chart** list, such as `My chart`.
7. In **Configuration**, enter the template, with the repository UUID from step 2 as `source`:

   ```json
   {
     "chart": "my-chart",
     "source": "<repository uuid>",
     "values": {
       "name": "{{name}}",
       "uuid": "{{uuid}}",
       "hostname": "{{hostname}}"
     }
   }
   ```

   `chart` is the chart's directory in the repository. If the directory path contains a slash, also give a `prefix`, such as `"prefix": "my-chart"`, which names the HelmRelease. Edge Sync replaces `{{name}}`, `{{uuid}}` and `{{hostname}}` with the deployment's name, UUID and host. For a Floating deployment, `hostname` is empty. Your chart decides what to do with these values. The charts in `edge-helm-charts/charts/` show how the ACS charts use them, for example to set a node selector from `hostname`.

8. Select **Create Entry**.

Check: **New Edge Deployment** on a cluster page now offers **My chart** in its **Chart** list. After you add a deployment of it, `kubectl -n fplus-edge get gitrepositories` on that edge cluster lists a GitRepository named `helm-<repository uuid>`.

Edge Sync merges the Helm values in this order, and the later ones win:

1. the values Edge Sync adds itself (`cluster`, `realm` and `directory_url`)
2. the template's `values`
3. the deployment's own values from the **Values** box

## Check Flux on an edge cluster

Flux on the edge cluster turns ACS configuration into running pods, so it is the first place to look when a deployment does not start. Run these commands against the edge cluster, not the central one.

1. List the Flux objects in the ACS namespace:

   ```sh
   kubectl -n fplus-edge get gitrepositories,kustomizations,helmreleases
   ```

   Check: every object shows `READY` as `True`.

2. Find the HelmRelease of one deployment by its UUID, which is the UUID on its node page or in its ConfigDB entry:

   ```sh
   kubectl -n fplus-edge get helmreleases -l factoryplus.app.amrc.co.uk/uuid=<deployment uuid>
   ```

3. For an object that is not ready, read its conditions and events:

   ```sh
   kubectl -n fplus-edge describe helmrelease <name>
   ```

   The `Message` of the `Ready` condition says why it failed, for example a chart that cannot be found or a values error.

4. Check that Flux itself is running:

   ```sh
   kubectl -n flux-system get pods
   ```

   Check: the `source-controller`, `kustomize-controller` and `helm-controller` pods are `Running`.

| Symptom | Cause | Fix |
|---|---|---|
| `helm-charts` or `self-link` is not ready | The edge cluster cannot reach the Git server on port 443 (or 80), or the Flux credentials were lost | Check network access from the edge host, then [bootstrap again](add-an-edge-cluster.md#bootstrap-again) |
| A HelmRelease is not ready and names a missing chart | The template's `chart` path or `source` is wrong, or the chart is not on `main` | Fix the Helm chart template, or push the chart to `main` |
| No HelmRelease exists for a deployment | Edge Sync has not seen it, or it is for another cluster | Check the deployment's `cluster` in its ConfigDB entry, and read the logs of the Edge Sync pod in `fplus-edge` |
| A pod stays `Pending` | The pod is pinned to a host that is not in the cluster | [Move the deployment](#move-a-deployment-to-another-host) to a host that is |

If the cluster was bootstrapped with **Bare Deployment**, you installed Flux yourself, so look for its controllers wherever you installed them. The ACS objects are still in `fplus-edge`.

## Next steps

- [Connect a device](connect-a-device.md) adds an Edge Agent, connections and devices.
- [Serve UNS data over OPC UA](serve-uns-over-opc-ua.md) deploys the OPC UA Server chart.
- [Edge management reference](../../reference/edge-management.md) lists the Cluster Manager routes, ConfigDB applications and Kubernetes objects.
- [Troubleshooting](../operate/troubleshooting.md) covers problems across the whole install.

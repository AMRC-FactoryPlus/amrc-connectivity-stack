# Provision a cell gateway

Turn a blank PC into a cell gateway that runs as an ACS edge cluster, using the Gateway Depot in the Admin.

The Gateway Depot installs Ubuntu Server and K3s on the PC, sets up its network and firewall and onboards the PC as an edge cluster with an [enrolment token](add-an-edge-cluster.md#enrolment-tokens). Nobody types anything on the gateway itself, and nobody installs Linux, Kubernetes or the edge bootstrap by hand. The [Gateway Depot](../../services/gateway-depot.md) reference explains how the service works, its trust model and its Helm values.

## Before you begin

You need:

- An ACS install with the Gateway Depot enabled. The depot is on by default (`gatewayDepot.enabled: true`), and its host `gateway-depot.acs.example.com` must resolve.
- An Admin account with the Provision gateways permission. Administrators have this permission.
- A USB stick of at least 2 GB.
- A gateway PC, which is a small amd64 (x86_64) PC with a disk the install may erase and, usually, two wired network ports.

The *northbound* port connects to the site network, and the *southbound* port connects to the machine's own network. The gateway never routes between the two ports.

The northbound network needs:

- A DHCP server, because the northbound port takes its address by DHCP. The gateway's edge cluster records the address the gateway had when it was onboarded, so give the gateway a DHCP reservation.
- Access to the ACS load balancer on the ports in [Add an edge cluster](add-an-edge-cluster.md#before-you-begin).
- Access to the Ubuntu package archive and the container registry, or to the mirrors your site set in `gatewayDepot.gateway.aptMirror` and `gatewayDepot.gateway.registryMirror`.

The gateway only makes outbound connections, so nothing needs to reach it from outside.

The gateway's locale, keyboard and timezone come from the `gatewayDepot.gateway` Helm values, which default to United Kingdom settings. Change them in your ACS values before you provision gateways at a site elsewhere. If your site runs its own time servers, list them in `gatewayDepot.gateway.ntpServers`, because otherwise the gateways use Ubuntu's default, `ntp.ubuntu.com`.

## Step 1: Make the depot stick

ACS builds one depot stick that serves every gateway. The stick holds no settings or secrets, so you only need to make it once.

1. In the Admin, select **Edge** in the icon rail, then **Gateway Depot**.
2. Download the stick. While the depot has no gateways, the page says **No gateways yet** and has a **Download depot stick** button. Once there are gateways, the download is in the **More actions** menu (the three dots) of the first group of gateways.

   If the button says **Building the depot stick** or **No depot stick yet**, or the menu item is greyed out with **The depot stick is being built** or **There is no depot stick yet**, the install's stick Job has not finished, so try again later.

3. Write the downloaded image to the USB stick with an image writer such as balenaEtcher, or `dd` on Linux or macOS.

Check: your image writer reports that it wrote and verified the image.

## Step 2: Boot the gateway from the stick

A PC booted from the depot stick does not touch its disk until someone approves the PC in the Admin.

1. Plug a network cable from the site network into the PC.
2. Plug in the depot stick and boot the PC from it. On most PCs you choose the boot device from a key pressed at power-on, such as F12.

Check: the gateway appears on the **Gateway Depot** page under **Needs you**, in the state **Waiting for approval**.

## Step 3: Approve the gateway

Approving a gateway tells it how to install itself and erases the disk you choose.

1. On the **Gateway Depot** page, select the gateway.
2. Compare **Serial number** with the label on the PC. If they differ, select **Reject** and check which machine you booted.
3. Under **Does this gateway take the place of another?**, leave **No, this is a new gateway** selected. [Replace a gateway that has died](#replace-a-gateway-that-has-died) and [Move an edge cluster onto Gateway Depot gateways](#move-an-edge-cluster-onto-gateway-depot-gateways) cover the other choices.
4. Under **Network ports**, find out which port is which by plugging or unplugging a cable and watching which port changes on the page.
5. In **Northbound port**, choose the port connected to the site network.
6. In **Southbound port**, choose the port for the machine network, or **No southbound port** if the gateway reads only devices on the site network.
7. In **Southbound address**, type the gateway's address on the machine network with its prefix length, such as `192.168.1.200/24`, or type `dhcp`.

   With `dhcp`, the gateway takes only an address from the machine network, so it looks up names through the northbound port alone. If the machine network's DHCP server also hands out DNS servers for names of its own, tick **Also use DNS from the southbound DHCP**. The gateway never takes a route from the southbound port.

   Under **K3s node address**, keep **Northbound port** unless the cluster's nodes reach each other over the machine network.

   Under **Northbound firewall**, list any extra ports other machines must reach on the gateway's site-network address, one per line, such as `udp 123 from 192.0.2.0/24`. Most gateways need none.

8. In **Disk to install on**, choose the disk. The install erases everything on it.
9. In **Admin username**, keep `fplusadmin` or type another name for the login to the gateway's console and SSH.
10. Optionally, type **Time servers** for this gateway alone, separated by spaces. Leave it empty to use the depot's time servers, which the field shows in grey.
11. Optionally, type a **Note** to tell this gateway apart from others, such as its location, and paste **SSH public keys** for the admin user, one per line.
12. Select **Erase disk and install**, then confirm with **Erase disk and install** in **Erase this disk and install?**.
13. The Admin shows **Admin login for this gateway** with a username and password. The dialog says **This password will not be shown again once you hide it**, so copy the password to your password manager now, then select **I have recorded it**.

Check: the gateway moves to **Working...** in the state **Installing**, and its page says that it powers off when the install finishes. You can follow the install in **Log from the installer**.

## Step 4: Install the gateway at the edge

When the install finishes, the gateway powers off and its state becomes **Installed**.

1. Remove the USB stick.
2. Carry the gateway to its place at the edge.
3. Plug the site network cable into the northbound port, and the machine's cable into the southbound port.
4. Power on the gateway.

Check: the gateway's state becomes **Ready to onboard**, and the page shows it as in contact.

Onboard the gateway only once it is in its final place, because its edge cluster permanently records its northbound address.

## Step 5: Onboard the gateway

1. Select the gateway on the **Gateway Depot** page.
2. Under **How to onboard**, choose **Create a new edge cluster**.
3. In **Cluster name**, keep the gateway's hostname, which is made from its serial number, or type a name such as `Cell 01`. If the Admin says **Factory+ already has a cluster with this name**, choose another name, unless you mean to use that cluster.
4. Optionally, open **K3s settings** and set **Finished pods to keep**, which is how many finished pods K3s keeps before it deletes the oldest. Leave it empty for the K3s default of 12500.
5. Select **Start onboarding**.

Check: the gateway moves to **Working...** in the state **Onboarding**, then to **In service**. Its page says **Listed as a host of its cluster** and shows the K3s version.

Then open the cluster under **Edge** in the **Edge Clusters & Devices** panel.

Check: the cluster's hosts tab lists the gateway as **Online**. While the depot is still setting the cluster up, the cluster page names the gateway and links to it with **Open in the Gateway Depot**.

The gateway is now an ordinary edge cluster, so carry on with [Connect a device](connect-a-device.md).

## Add a gateway to an existing cluster

A second gateway can join the cluster of one that is already in service, for example to share the load in one cell. Most sites give each gateway its own cluster, which is why the Admin calls joining **Rare**.

1. Provision the new gateway with Steps 1 to 4.
2. In Step 5, choose **Join an existing edge cluster**.
3. Under **Which edge cluster is this gateway joining?**, choose the cluster. One of its control plane gateways must be in service and in contact.
4. Under **Join as**, choose **Worker**, unless you are giving the cluster more control planes as [Make a cluster that survives losing a gateway](#make-a-cluster-that-survives-losing-a-gateway) describes. **Join as** only appears for a cluster that the Gateway Depot created.

   For a cluster that the Gateway Depot did not make, choose **A cluster that is not listed**, type the Kubernetes API address in **Address of the cluster** (such as `https://192.0.2.10:6443`), and paste the **Join token**. To get the token, run this on the cluster's control plane host:

   ```sh
   sudo cat /var/lib/rancher/k3s/server/node-token
   ```

   A gateway joins a cluster that is not listed as a worker.

5. Select **Start onboarding**.

Check: the gateway reaches **In service**, and the cluster's hosts tab lists both gateways. The gateway's page shows its **Role**.

## Make a cluster that survives losing a gateway

A cluster's *control plane* runs Kubernetes itself and keeps the cluster's datastore, which holds every deployment, secret and sealing key. A gateway that creates a cluster is its only control plane, and the other gateways join it as workers. If that one gateway's disk dies, the cluster's datastore goes with it, and its replacement has to start the cluster again from the sealing keys you saved.

A cluster with three control plane gateways keeps running when any one of them dies. The Gateway Depot creates every cluster with embedded etcd, which keeps a copy of the datastore on each control plane and carries on while more than half of the control planes are running. That is why the number matters.

| Control planes | Can lose | Notes |
| --- | --- | --- |
| 1 | 0 | The usual single gateway |
| 2 | 0 | Worse than one: the cluster stops when either gateway stops |
| 3 | 1 | The recommended number |
| 4 | 1 | No better than three, and one more gateway to fail |
| 5 | 2 | Only for a cluster that must survive two failures at once |

Making every gateway a control plane wastes memory and slows the datastore down, because every write goes to every control plane, so add workers beyond three.

To give a cluster three control planes:

1. Onboard the first gateway with **Create a new edge cluster**, as in Step 5.
2. Provision a second gateway and [add it to the cluster](#add-a-gateway-to-an-existing-cluster), choosing **Control plane** under **Join as**. The form warns that two is an even number. Carry on, because the third gateway fixes it.
3. Add a third gateway in the same way, choosing **Control plane**.

Check: all three gateways reach **In service**, each gateway's page shows **Role: Control plane**, and the cluster's hosts tab lists the three of them as control planes.

The control planes reach each other on the northbound network, so they must be on the same site network, and each one opens the etcd ports, TCP 2379 and 2380, on its northbound port as well as the Kubernetes API on 6443. Give each northbound port a DHCP reservation, because etcd records each control plane's address.

Workers and new gateways join through whichever control plane is in contact, so the cluster takes new gateways while one control plane is down.

## Replace a gateway that has died

A replacement takes over the dead gateway's edge cluster. You can replace a gateway that runs a control plane. A dead worker needs no replacement in the depot, so add a new gateway to the cluster instead. By default it also takes the old gateway's hostname, so the deployments pinned to that host start on the new machine without being moved. This example replaces `gateway-old` with a new PC.

1. Boot the new PC from the depot stick, as in Step 2.
2. When you approve it, under **Does this gateway take the place of another?**, choose `gateway-old`. The form now starts from the old gateway's settings, so check the ports before you continue.
3. Leave **Keep the hostname gateway-old** ticked. If you untick it, the new gateway gets its own hostname and you must [move each deployment](manage-edge-deployments.md#move-a-deployment-to-another-host) to it.
4. Finish the approval and install as in Steps 3 and 4.
5. Onboard the new gateway. The form says **This gateway replaces another** and needs no cluster choice, so select **Start onboarding**.

Check: the new gateway reaches **In service**, and the old one moves to **Out of service** in the state **Replaced**.

When the dead gateway was one of several control planes and another of them is in contact, the cluster is still running, so the replacement rejoins it as a control plane instead of starting it again. The onboarding form says which gateway it joins through and asks for no sealing keys, because the keys are still in the cluster. The depot first asks that gateway to remove the dead gateway from the cluster, which takes it out of etcd and frees its hostname. If two of three control planes have died, the cluster has stopped, so replace one of them with its sealing keys and then add the others again.

When the dead gateway was the cluster's only control plane, passwords and other secrets that were saved in connections are sealed with keys that only the cluster's control plane holds. To carry them across, [save the sealing keys](#save-a-clusters-sealing-keys) while the old gateway is in service, and choose the file under **Sealing keys** when you onboard the new gateway. Without the keys, the new gateway's page says **Enter the connection secrets again**, so open each connection on the cluster's nodes and type its passwords again.

## Save a cluster's sealing keys

A cluster's sealing keys open the passwords and other secrets saved for it. They live in the cluster, so any of its control plane gateways can send them, and a gateway that takes over a cluster with one control plane needs them. Save them before you re-image or replace that gateway, and keep the file as safe as a password.

1. Open the page of one of the cluster's control plane gateways. It must be in service and in contact.
2. Select **Download sealing keys**.

Check: the file has one Secret for each key. Sealed Secrets adds a key every 30 days, so an older cluster has several.

For a cluster that the Gateway Depot did not build, run this on the cluster's control plane host instead:

```sh
sudo k3s kubectl -n sealed-secrets get secret -l sealedsecrets.bitnami.com/sealed-secrets-key -o json > sealing-keys.json
```

## Move an edge cluster onto Gateway Depot gateways

A gateway can take the place of a host in an edge cluster that the Gateway Depot did not build. It keeps that host's hostname, so the deployments pinned to the host start on the gateway without being moved. Use this to bring a cluster that was set up by hand under the depot, one host at a time. The PC can be a new one, or the old host itself after you have saved what you need from it.

The cluster's control plane goes first. A gateway that takes its place starts the Kubernetes cluster again. Factory+ keeps the edge cluster, with its name, deployments and secrets, but every other host must then join the new control plane, so the whole cluster is out of service until each host has been through the depot.

1. On the old control plane, [save the cluster's sealing keys](#save-a-clusters-sealing-keys). If you may want to go back, also save an etcd snapshot with `sudo k3s etcd-snapshot save` and the token in `/var/lib/rancher/k3s/server/token`.
2. Switch the old control plane off, and boot its replacement from the depot stick.
3. When you approve it, under **Does this gateway take the place of another?**, choose **A host in an existing edge cluster**. Choose the cluster, then the host marked **Control plane**, and leave **Keep the hostname** ticked.
4. Finish the approval and install as in Steps 3 and 4.
5. Onboard the gateway. Under **Sealing keys**, choose the file from step 1, then select **Start onboarding**.
6. For each other host of the cluster, approve its replacement in the same way, choosing that host. Onboarding then joins it to the new control plane gateway.

Check: each gateway reaches **In service**, the cluster's hosts tab lists every hostname as before, and the cluster's connections are online.

The host list also shows hosts that the cluster no longer reports, as long as a deployment is pinned to them. A host that is already a Gateway Depot gateway is chosen under the gateways instead.

If you take the place of only a worker while the old control plane keeps running, remove the old host from Kubernetes on the control plane before you onboard its replacement, because K3s refuses a host that comes back under the same name:

```sh
sudo k3s kubectl delete node <hostname>
```

```sh
sudo k3s kubectl -n kube-system delete secret <hostname>.node-password.k3s
```

## If something goes wrong

| What you see | What to do |
|---|---|
| The gateway never appears on the page | Check that the northbound cable is in, that the site network has DHCP, and that `gateway-depot.acs.example.com` resolves from the site network. The page lists a gateway soon after its scout calls in |
| **The install failed.** | Read **Journal from the installer**, then [install again](#if-the-install-fails) |
| **This gateway is not in contact, so it cannot be onboarded yet.** | Check that the gateway is powered on and its northbound cable is plugged in |
| **Onboarding failed.** | Read **Log from the gateway**, correct the details and select **Try again** |
| An in-service gateway is not in contact | If the hardware has failed, [replace it](#replace-a-gateway-that-has-died) |
| The gateway's page warns about its default routes | The gateway should have one default route, through the northbound port. Log in to the gateway, run `ip route show default` and find which port has the extra route or why there is none. Check that the cables are in the right ports |

### If the install fails

The cause of a failed install is usually a few lines above the end of **Journal from the installer**, on a line starting `E:` or containing `error`.

1. Fix the cause.
2. Select **Remove this entry**.
3. With the USB stick in, power the gateway off and on.

Check: the gateway appears again as a new gateway waiting for approval.

### Take a gateway off the list

To take a gateway off the list, select it and select **Reject** (while it waits for approval) or **Remove from list**. Either action removes the record only and does not change the gateway or its edge cluster. To retire the cluster as well, shut the gateway down and [delete the cluster](manage-edge-deployments.md#delete-a-cluster).

## Next steps

- [Connect a device](connect-a-device.md) adds an Edge Agent to the new cluster and reads data from a machine.
- [Manage edge deployments](manage-edge-deployments.md) covers moving deployments between gateways and deleting clusters.
- [Gateway Depot](../../services/gateway-depot.md) is the reference for the service, its API and its Helm values.

# Connect a device

Read data from a real machine or system into ACS, through an Edge Agent on an edge cluster. You need a running edge cluster and the details to reach the device on the network (its address, port and any credentials).

In the Admin you build these objects, each on top of the one before:

- a **node**, which is an Edge Agent on the edge cluster and appears in Sparkplug as a Node
- a **connection**, which runs one driver for the Edge Agent and holds the settings to reach one device or system
- a **device**, which has a place in the ISA-95 hierarchy and appears in Sparkplug as a Device
- a **schema** and an **origin map** for the device, which say what metrics it has and which driver address each one reads

To try these steps with made-up data first, follow [See your first live data](../../getting-started/first-live-data.md), which uses the Test driver. [Edge Agent and drivers](../../concepts/edge-agent-and-drivers.md) explains how the Edge Agent and its drivers work together.

The steps are written for ACS v7.12.0, and a step says so where `dev` differs.

## Before you begin

You need:

- A bootstrapped edge cluster whose page shows its hosts as **Online**. [Add an edge cluster](add-an-edge-cluster.md) shows how.
- An edge host that can reach the device over the network, or that has the device attached (for example on a serial port).
- An Admin account that can create nodes, connections and devices. Administrators can.
- At least one Enterprise on the **ISA-95** page, because every device needs a place in the hierarchy. [ISA-95 placement](../../services/isa95-placement.md) explains the hierarchy.
- The driver for your device. [Drivers](../../reference/drivers.md) lists every driver with its protocol and status, and links to each driver's README, which describes its connection settings and address format.

## Step 1: Add a node

A node can have many connections and devices, so one node per edge host or per cell is usual. If the cluster already has a node that should read this device, skip this step.

1. Select **Edge** in the icon rail, then select the cluster in the **Edge Clusters & Devices** panel.
2. On the nodes tab, select **Add Node**. Each tab is named with its count, for example **No Nodes** or **2 Nodes**.
3. In **Name**, type a name such as `Cell Gateway`. The name becomes the node's Sparkplug Node ID, in the same Sparkplug-safe form as cluster names (`Cell Gateway` becomes `Cell_Gateway`).
4. In **Host**, choose the edge host that can reach the device. Choose **Floating** only if every host can reach it and nothing is attached to a host by cable.
5. Select **Create Node**.

Check: the nodes tab lists the node. On the edge cluster, `kubectl -n fplus-edge get pods` shows a pod whose name starts with `edge-agent-` reaching `Running`.

## Step 2: Add a connection

1. On the nodes tab, select the node to open its page.
2. Open the connections tab and select **Add Connection**.
3. In **Connection Name**, type a name such as `Press PLC`.
4. In **Driver**, choose the driver. Drivers tagged **Split** run in their own container beside the Edge Agent. Drivers tagged **Retired** are kept only for existing connections, so do not choose them for new ones. Releases after 7.12.0 tag a driver that has not been released yet, such as **Test (Rust)**, as **Hidden** instead, and those are not for new connections either.
5. Fill in the driver's own fields, such as the host, port or endpoint. These fields come from the driver, and its README describes each one.

   Password fields are write-only. The Admin sends what you type to the Cluster Manager. The Cluster Manager seals the value for the edge cluster, so nobody can read it back later. If the Admin says **You can't save passwords on this cluster**, your account lacks the Create secrets permission on the cluster.

6. In **Payload Format**, choose the format the driver's data arrives in. The driver's README says which one:

   - Drivers that read structured values, such as OPC-UA, FANUC FOCAS and FTP, need **JSON**.
   - Drivers that return raw bytes, such as Modbus and Test, need **Buffer**.
   - Drivers that pass on what the device sends, such as MQTT, REST and UDP, need the format your device uses.

   **Payload Format** starts as **Defined by Protocol**, which gives the Edge Agent no decoder for the data the driver sends. With no decoder the connection produces no data, so always change the setting. Releases after 7.12.0 start on **JSON**, which suits most drivers but not those that need **Buffer** or the device's own format.

7. If the driver polls, set **Poll Interval (ms)**. The default is `1000`, so the Edge Agent reads the device once a second.
8. If the driver reads a device attached to the host, such as a serial port, open **Host paths** and add the path, for example `/dev/ttyUSB0`.
9. Select **Create Connection**.

Check: the connections tab lists the connection. For a split driver, the Edge Agent pod on the edge cluster gains a container for the driver.

## Step 3: Add a device

1. Open the devices tab on the node page and select **Add Device**.
2. In **Device Name**, type a name such as `Press 1`. The Edge Agent publishes the device under this name, unchanged, as its Sparkplug device ID and in its UNS topics, so the name must be unique on the node and may use only letters, numbers, spaces, hyphens, underscores and dots.
3. Under **ISA-95 Placement**, choose where the device sits, from the Enterprise down as far as you need. If the Admin says **There is no ISA-95 vocabulary yet**, create an Enterprise on the **ISA-95** page first. That page is **Data > ISA-95** (**Configuration > ISA-95** after v7.12.0). In 7.12.0 the page's **Enterprise** button does nothing while the hierarchy is empty, so create the first Enterprise as a ConfigDB object, as step 1 of [Connect an edge cluster](../../getting-started/connect-an-edge-cluster.md#step-1-create-an-isa-95-enterprise) does.
4. Select **Create Device**.

Check: the Admin says **Created Press 1**, and the devices tab lists the device.

## Step 4: Choose a schema

A schema lists the metrics a device has and the type of each one. ACS loads a library of schemas at install, and you can write your own in the [Schema Editor](../../services/schema-editor.md).

1. Select the device in the devices tab. Its page says **Configure Press 1**.
2. Select **Choose Schema**.
3. Search for a schema that matches your device, select it, then select **Set schema**.

Check: the button now reads **Schema Configured**.

## Step 5: Choose the connection

1. Select **Choose Connection**.
2. Choose the connection from Step 2. Only connections on the same node are listed.
3. Select **Save**.

Check: the page shows the origin map editor, with the schema's metrics in a tree on the left and **No Metric Selected** on the right.

## Step 6: Map each metric to an address

The origin map says where each metric's value comes from. For each metric you give the driver's address (for example an OPC UA node ID or a Modbus register) and, for structured data, a path into the value the driver returns.

1. Select a metric in the tree.
2. Fill in the address field. Its label comes from the driver, and the driver's README gives the format.
3. Fill in the path field if the driver's README says one is needed.
4. In **Type**, choose the data type. For binary data, the type also sets the byte order (for example **Int32BE** or **Int32LE**), which must match the device.
5. Fill in any of **Unit**, **Low Limit**, **High Limit** and **Deadband** that you need. With a **Deadband**, the Edge Agent only publishes a numeric value once it differs from the last value it published by at least the deadband.
6. Leave **Record** (**Record this metric in the historian**) ticked to keep the metric's history. **Record** is ticked by default for metrics from the schema library. Untick it for a value that only matters live.
7. Repeat for each metric, then select **Save Changes**.

Check: the Admin says **Origin Map updated successfully**.

For many metrics, select **Download CSV**, fill in the addresses in a spreadsheet and select **Upload CSV**.

### Find addresses with Edge Scout

Some drivers can browse the device and list the addresses it offers, so you do not need to type them. The **Edge Scout** column of the [Drivers](../../reference/drivers.md) page shows which drivers can.

With one of those drivers, select **Addresses** in the origin map editor to scan the device. Then drag an address onto a metric, or select a metric and use **Pick from scan**.

[Scan device addresses](scan-device-addresses.md) covers scanning in full. Scanning needs the Scan device addresses permission, which only administrators have by default.

## Step 7: Check the data

1. Open **Monitor > Live Activity** (**Data > Live Activity** after v7.12.0).

   Check: a card for the device appears and its update count rises. The page lists a device only after it sends an update, so wait for the next change or poll.

2. Open **Monitor > Explorer** (**Data > Data Explorer** after v7.12.0) and expand the ISA-95 hierarchy down to the device.

   Check: each metric shows a current value that matches the machine.

## If you see no data

| What you see | What to check |
|---|---|
| No card in Live Activity | The connection's **Payload Format**. Open the connection on the connections tab, choose the right format and select **Save Connection** |
| The device appears, but values are wrong by a large factor | The metric's **Type** has the wrong size or byte order for the device |
| The device appears, but some metrics never update | The address or path of those metrics. Check the format in the driver's README, or use Edge Scout |
| The Edge Agent pod is `Pending` | The node is pinned to a host that is not in the cluster. [Move it](manage-edge-deployments.md#move-a-deployment-to-another-host) to a host that is |
| Anything else | The logs on the edge cluster, as below |

To read the logs, find the Edge Agent pod and its containers on the edge cluster:

```sh
kubectl -n fplus-edge get pods | grep edge-agent-
kubectl -n fplus-edge get pod <pod> -o jsonpath='{.spec.containers[*].name}'
kubectl -n fplus-edge logs <pod> -c edge-agent
```

The `edge-agent` container logs what the Edge Agent does with each connection and device. Each split driver has its own container, whose name starts with `driver-`, and its log shows whether it reached the device.

## Next steps

- [Scan device addresses](scan-device-addresses.md) covers Edge Scout in full.
- [Connect UDP devices](connect-udp-devices.md) covers devices that send UDP datagrams.
- [Manage edge deployments](manage-edge-deployments.md) covers moving and deleting nodes.
- [Use datasets](../data/use-datasets.md) shares the device's data with people and programs.

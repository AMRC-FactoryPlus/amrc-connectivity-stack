# Connect a device

Read data from a real machine or system into ACS, through an Edge Agent on an edge cluster. You need a running edge cluster and the details to reach the device on the network (its address, port and any credentials).

In the Admin you build these objects, each on top of the one before:

- a **node**, which is an Edge Agent on the edge cluster and appears in Sparkplug as a Node
- a **connection**, which runs one driver for the Edge Agent and holds the settings to reach one device or system
- a **device**, which has a place in the ISA-95 hierarchy and appears in Sparkplug as a Device
- a **schema** and an **origin map** for the device, which say what metrics it has and which driver address each one reads

To try these steps with made-up data first, follow [See your first live data](../../getting-started/first-live-data.md), which uses the Test driver. [Edge Agent and drivers](../../concepts/edge-agent-and-drivers.md) explains how the Edge Agent and its drivers work together.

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
4. In **Driver**, choose the driver. Drivers tagged **Split** run in their own container beside the Edge Agent. Drivers tagged **Retired** are kept only for existing connections, and drivers tagged **Hidden**, such as **Test (Rust)**, have not been released yet, so do not choose either for a new connection.
5. Fill in the driver's own fields, such as the host, port or endpoint. These fields come from the driver, and its README describes each one.

   Password fields are write-only. The Admin sends what you type to the Cluster Manager. The Cluster Manager seals the value for the edge cluster, so nobody can read it back later. If the Admin says **You can't save passwords on this cluster**, your account lacks the Create secrets permission on the cluster.

6. In **Payload Format**, choose the format the driver's data arrives in. The driver's README says which one:

   - Drivers that read structured values, such as OPC-UA, FANUC FOCAS and FTP, need **JSON**.
   - Drivers that return raw bytes, such as Modbus and Test, need **Buffer**.
   - Drivers that pass on what the device sends, such as MQTT, REST and UDP, need the format your device uses.

   **Payload Format** starts on **JSON**, which suits most drivers but not those that need **Buffer** or the device's own format. Never choose **Defined by Protocol**, which gives the Edge Agent no decoder for the data the driver sends, so the connection produces no data.

7. If the driver polls, set **Poll Interval (ms)**. The default is `1000`, so the Edge Agent reads the device once a second.
8. If the driver reads a device attached to the host, such as a serial port, open **Host paths** and add the path, for example `/dev/ttyUSB0`.
9. Select **Create Connection**.

Check: the connections tab lists the connection. For a split driver, the Edge Agent pod on the edge cluster gains a container for the driver.

## Step 3: Add a device

1. Open the devices tab on the node page and select **Add Device**.
2. In **Device Name**, type a name such as `Press 1`. The Edge Agent publishes the device under this name, unchanged, as its Sparkplug device ID and in its UNS topics, so the name must be unique on the node and may use only letters, numbers, spaces, hyphens, underscores and dots.
3. Under **ISA-95 Placement**, choose where the device sits, from the Enterprise down as far as you need. If the Admin says **There is no ISA-95 vocabulary yet**, open **Configuration > ISA-95**, select **Enterprise** and name the first Enterprise, as [Connect an edge cluster](../../getting-started/connect-an-edge-cluster.md) does. Then come back to this step.
4. Select **Create Device**.

Check: the Admin says **Created Press 1**, and the devices tab lists the device.

## Step 4: Choose a schema

A schema lists the metrics a device has and the type of each one. ACS loads a library of schemas at install, and you can write your own in the [Schema Editor](../../services/schema-editor.md).

1. Select the device in the devices tab. Its page says **Configure Press 1**.
2. Select **Choose Schema**.
3. Search for a schema that matches your device, select it, then select **Set schema**.

Check: the page shows the origin map editor, with the schema's metrics in a tree on the left and **No Metric Selected** on the right.

## Step 5: Add the connection to the device

1. In the **Connections** section of the device page's sidebar, select the **+** button. On a narrow window, where the sidebar is hidden, select a metric in the tree and choose **Add connection** in its **Connection** field.
2. Choose the connection from Step 2. Only connections on the same node are listed. If no other device on the node uses the connection, the dialog says that the Edge Agent's pod restarts, because the driver starts.
3. Select **Add**.

Check: the **Connections** section lists the connection with **0 metrics**.

A device can read through more than one connection. Add each connection the same way. Each metric then has a **Connection** field above its address, which starts on the connection you last used on this device. For a connection the device cannot do without, choose **Mark as required** from the **...** menu on its row in the **Connections** panel: if that connection is down, the whole device goes offline. The line at the top of the panel says when the device goes offline, or why it is offline.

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

For many metrics, select **Download CSV**, fill in the addresses in a spreadsheet and select **Upload CSV**. The file has **Address** and **Path** columns for every driver, and a **Connection** column that holds the connection's name, left empty for the device's first connection. A row whose connection name matches none of the device's connections, or more than one, is reported and not applied. A file downloaded before the **Connection** column existed still loads. The **Preferred_Connection**, **Preferred_Address** and **Preferred_Path** columns hold a metric's preferred source, with the connection named in full even when it is the first one. A file without them leaves preferred sources as they are, and a row with a preferred address and no preferred connection is reported and not applied.

### Give a metric a preferred source

Some equipment has two sources for the same value: a slow one that always publishes, such as a controller, and a fast one that publishes only during a capture, such as a high-speed stream. Map the metric to the slow source as above, then give it the fast source as its preferred source. The Edge Agent takes the value from the preferred source while it publishes and returns to the address when it stops, so the metric has one series and the schema needs no second metric.

1. Add the fast source's connection to the device, as in Step 5.
2. Select the metric, then select **Add preferred source** under its address.
3. Choose the connection, and fill in the address and path for that connection's driver.
4. Select **Save Changes**.

Check: the device's **Connections** section shows the connection with its count of preferred uses, and a marker that says **In use** during a capture and **Not in use** otherwise.

The connection's **Preferred timeout (ms)**, in its dialog on the connections tab, sets how long the metric stays on the preferred source after its last reading. It starts at 1000 ms. Make it longer than the poll interval of the slow source's connection, or the save warns you. **Pause preferred values** in the connection's **...** menu on the device page pauses that connection's preferred sources for the device, and a connection used only for preferred sources cannot be marked as required. **Remove** under the block takes the preferred source away, and so does making the metric static or derived. The [preferred source reference](../../reference/preferred-sources.md) lists the faults the connection's row can show and the checks a save makes.

### Find addresses with Edge Scout

Some drivers can browse the device and list the addresses it offers, so you do not need to type them. The **Edge Scout** column of the [Drivers](../../reference/drivers.md) page shows which drivers can.

With one of those drivers, select **Addresses** in the origin map editor to scan the device. Then drag an address onto a metric, or select a metric and use **Pick from scan**.

[Scan device addresses](scan-device-addresses.md) covers scanning in full. Scanning needs the Scan device addresses permission, which only administrators have by default.

## Step 7: Check the data

1. Open **Data > Live Activity**.

   Check: a card for the device appears and its update count rises. The page lists a device only after it sends an update, so wait for the next change or poll.

2. Open **Data > Data Explorer** and expand the ISA-95 hierarchy down to the device.

   Check: each numeric metric shows a latest value that matches the machine.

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

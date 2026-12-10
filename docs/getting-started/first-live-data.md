# See your first live data

Make a device on your edge cluster that sends a sine wave, then watch its data in the Admin and in Grafana. Start once your edge cluster `Cell 01` reports in, as at the end of [Connect an edge cluster](connect-an-edge-cluster.md).

The data comes from the Test driver, which makes up values, so you need no device hardware. In the Admin you add these, each built on the one before:

- a **node**, which is an Edge Agent on the edge cluster and appears as a Sparkplug node
- a **connection**, which runs a driver for the Edge Agent, here the Test driver
- a **device**, which has a place in the ISA-95 hierarchy and appears as a Sparkplug device
- a **schema** and an **origin map** for the device, which say what metrics it has and which driver address each one reads

## Step 1: Add a node

1. Open the `Cell 01` page from the **Edge Clusters & Devices** tree in the **Edge** area.
2. On the **Nodes** tab, which reads **No Nodes** until you add one, select **Add Node**.
3. In the **Create a New Node** dialog, type `Cell Gateway` as the name. Leave **Host** on **Floating**, which lets the node run on any host in the cluster.
4. Select **Create Node**.

Check: the **Nodes** tab lists `Cell Gateway`. ACS writes the node's deployment to the cluster's Git repository, and Flux on the edge cluster installs the deployment. On the edge machine, as root:

```sh
kubectl get pods -A | grep edge-agent
```

A pod whose name starts with `edge-agent-` reaches the `Running` status, which can take a few minutes.

## Step 2: Add a Test connection

A new connection starts on the **JSON** payload format, but the Test driver sends each value as raw bytes, so its connection needs **Buffer**.

1. Select `Cell Gateway` in the **Nodes** tab to open its page.
2. Open the **Connections** tab, which reads **No Connections** until you add one, and select **Add Connection**.
3. In the **Create a New Connection** dialog, fill in:
   - **Connection Name**: `Test Connection`
   - **Driver**: **Test**
   - **Payload Format**: **Buffer**
   - **Poll Interval (ms)**: leave it at `1000`, so the Edge Agent reads the driver once a second
4. Select **Create Connection**.

Check: the tab now reads **1 Connection** and lists `Test Connection`.

The Test driver runs in its own container in the Edge Agent's pod, next to the Edge Agent.

## Step 3: Add a device

1. Open the **Devices** tab on the `Cell Gateway` page, and select **Add Device**.
2. In the **Create a New Device** dialog, type `Sine Wave` in **Device Name**.
3. Under **ISA-95 Placement**, choose the `my-org` Enterprise. You can stop at the Enterprise for this test.
4. Select **Create Device**.

Check: the Admin says **Created Sine Wave**, and the **Devices** tab lists `Sine Wave`.

The device's Sparkplug device ID is its name, `Sine Wave`. On windows at least 1280 pixels wide, the device's page shows the ID as **Sparkplug Device ID** in the panel on the right.

## Step 4: Give the device a schema

A schema lists the metrics a device has and the data types each metric may use. The schema library that ACS loads at install has a testing schema with one metric, `Value`, which holds a double. The testing schema is marked as a part rather than a whole machine, so the schema list hides it until you tick **Show schemas that are parts of a machine**.

1. Select `Sine Wave` in the **Devices** tab to open its page, which says **Configure Sine Wave**.
2. Select **Choose Schema**. The **Select a schema** dialog opens.
3. Tick **Show schemas that are parts of a machine**.
4. Type `Double` in the search box, and select **Testing/Double**, whose line under the name reads `v1 · AMRC library`.
5. Select **Set schema**.

Check: the page changes to the origin map editor, with the schema's metrics in a tree on the left and **No Metric Selected** on the right.

[Schema Editor](../services/schema-editor.md) covers making your own schemas.

## Step 5: Connect the device to the Test connection

1. In the **Connections** section of the device page's sidebar, select the **+** button. The **Add a connection** dialog opens. On a narrow window, where the sidebar is hidden, select **Value** in the tree and choose **Add connection** in its **Connection** field.
2. Choose `Test Connection`.
3. Select **Add**.

Check: the **Connections** section lists `Test Connection` with **0 metrics**.

## Step 6: Map the metric to a test address

The origin map says which driver address each metric reads. A Test driver address has four parts, `function:period:amplitude:packing`:

- `function` is `sin`, `saw` or `const`
- `period` is the length of one cycle, in milliseconds
- `amplitude` is the peak value
- `packing` is how the driver sends the value: `bd` or `ld` for a big-endian or little-endian double, `bf` or `lf` for a big-endian or little-endian float

For example, `sin:10000:50:bd` is a sine wave that goes from 50 to -50 and back every 10 seconds, sent as a big-endian double.

The driver sends each value on its own, so the value starts at byte 0, the offset you enter in **Path**. The metric's **Type**, **DoubleBE**, must match the `b` in `bd`, because the type tells the Edge Agent which byte order to read.

1. Select **Value** in the tree on the left.
2. In **Test Address**, type `sin:10000:50:bd`.
3. In **Path**, type `0`.
4. In **Type**, choose **DoubleBE**.
5. Select **Save Changes**.

Check: the Admin says **Origin Map updated successfully**.

## Step 7: Watch the data in Live Activity

Open **Data > Live Activity**.

Check: a card named `Sine Wave` appears, with `my-org` under the name, and the number of updates at the bottom of the card rises as the device sends. If the page says **Waiting for a device to send**, wait a few seconds, because the page shows a device only once the device sends after you open the page.

## Step 8: Browse the data in the Data Explorer

The Data Explorer reads the ISA-95 hierarchy and live values through the i3X API, signed in as you. In the tree, each name is a link that opens the Data view over the tree, so open a row with the arrow to the left of its name.

1. Open **Data > Data Explorer**. The page opens on the **Hierarchy** view, with `Sine Wave` under `my-org`.
2. Select the arrow to the left of `Sine Wave`. The device's `Value` metric appears under it.

Check: the `Value` row shows a number between -50 and 50 at the right of the names column, and the number changes as the wave moves.

## Step 9: See the history in Grafana

1. Open `http://grafana.acs.example.com` and select **Sign in with Factory+**. If you are still signed in to the Admin, Grafana signs you in without asking for the password again.
2. Open **Dashboards**, then the **Factory+** folder, then **By Device**.
3. In the **Device** list at the top, choose `Sine Wave`.

Check: the dashboard draws the sine wave. The historian writes to InfluxDB in batches at least every 10 seconds, so the newest points can take that long to appear.

## If you see no data

| What you see | What to check |
|---|---|
| Live Activity still says **Waiting for a device to send**, and the `Value` row in the Data Explorer has no value | The connection's **Payload Format**. Select `Test Connection` on the **Connections** tab, set **Buffer**, then select **Save Connection**. |
| Values that are far too large or too small | The metric's **Type** does not match the packing in the address. `bd` needs **DoubleBE**, and `ld` needs **DoubleLE**. |
| No `edge-agent-` pod on the edge machine | `Cell 01` reports in, as in [Connect an edge cluster](connect-an-edge-cluster.md#step-6-check-that-the-edge-cluster-reports-in), and its **Nodes** tab lists `Cell Gateway`. |
| Anything else | The Edge Agent log, on the edge machine as root: `kubectl logs -n <namespace> <pod> -c edge-agent`, with the namespace and pod name from `kubectl get pods -A`. |

## What to do next

With the [getting-started path](README.md) done, you have a working ACS with one edge cluster and one device. From here you can:

- connect a real device with one of the other drivers, in [Connect a device](../guides/edge/connect-a-device.md)
- add users for daily work, so that you stop using `admin`, in [Manage users and permissions](../guides/access/manage-users-and-permissions.md)
- share data with a dataset, in [Use datasets](../guides/data/use-datasets.md)
- call the ACS APIs from scripts and tools, in [Call the APIs](../guides/access/call-the-apis.md)
- learn how the parts fit together, in [How ACS works](../concepts/how-acs-works.md)
- install ACS for real use, with TLS, in [Install ACS for production](../guides/operate/install-for-production.md)

# Serve UNS data over OPC UA

This guide deploys an OPC UA server on an edge cluster that publishes values from the ACS Unified Namespace (UNS), so that SCADA, HMI and other OPC UA clients at the edge can read them without speaking MQTT. It is for operators who already have UNS data flowing and an OPC UA client that needs it.

The server runs from the `opcua-server` edge chart, which ACS offers as **OPC UA Server** in **New Edge Deployment**. It subscribes to the UNS topics you choose on the central MQTT broker and turns each topic into an OPC UA variable. It is read-only, so clients cannot write back to devices through it. [Data and the UNS](../../concepts/data-and-the-uns.md) explains the UNS topics and messages.

This page describes ACS v7.12.0. The chart is the same on `dev`.

## Before you begin

You need:

- A bootstrapped edge cluster. [Add an edge cluster](add-an-edge-cluster.md) shows how.
- Devices placed in the ISA-95 hierarchy, because only placed devices publish on the UNS. [Connect a device](connect-a-device.md) shows how.
- An Admin account that can create edge deployments on the cluster. Administrators can.
- `kubectl` access to the edge cluster, to read the server's password and port.
- An OPC UA client that supports username and password sign-in with the Basic256Sha256 security policy.

## Choose the UNS topics

The server needs a list of MQTT topic filters, and it serves every UNS topic that matches one. A UNS topic has this shape:

```text
UNS/v1/<enterprise>/<site>/<area>/<work center>/<work unit>/Edge/<device>/<metric name>
```

The ISA-95 levels stop at the deepest level the device is placed at, and the metric name may add several levels. The filters may use the MQTT wildcards `+` (one level) and `#` (all levels below). For example:

| Filter | Serves |
|---|---|
| `UNS/v1/my-org/#` | Everything in the `my-org` enterprise |
| `UNS/v1/my-org/Site A/Machining/Cell 1/#` | Every device placed in `Cell 1` |
| `UNS/v1/my-org/Site A/Machining/Cell 1/Edge/press-01/Coolant/Temperature` | One metric |

Choose filters as narrow as your clients need, because the server keeps a variable for every topic it has seen. The topic levels are the ISA-95 names you see in the Explorer and the device's Sparkplug device ID, which is the device's name exactly as you typed it in the Admin, such as `press-01`. To list the exact topics, subscribe to `UNS/v1/#` with an MQTT client that has UNS read access.

## Deploy the server

1. In the Admin, select **Edge** in the icon rail, then select the cluster in the **Edge Clusters & Devices** panel.
2. Open the deployments tab, which is named with its count (for example **No Deployments**), and select **New Edge Deployment**.
3. In **Name**, type a name such as `UNS OPC UA`.
4. In **Host**, choose the host that clients will connect to. **Floating** also works, because the server's port is open on every host of the cluster.
5. In **Chart**, choose **OPC UA Server**.
6. Tick **Edit as Yaml**, and in **Values** list your topic filters under `topics`. Each filter is a key with an empty object as its value. Quote any filter that contains a space or a `#`.

   ```yaml
   topics:
     "UNS/v1/my-org/Site A/Machining/Cell 1/#": {}
   nodePort: 30484
   ```

   `nodePort` fixes the port that clients connect to. It must be free on the cluster and in the Kubernetes NodePort range, which is 30000 to 32767 unless your cluster changes it. Leave it out and Kubernetes chooses a port.

7. Select **Create Edge Deployment**.

Check: on the edge cluster, the server's pod reaches `Running`:

```sh
kubectl -n fplus-edge get pods -l factory-plus.app=opcua-server
```

Its log ends with `OPC UA server ready.` and the number of topic filters:

```sh
kubectl -n fplus-edge logs -l factory-plus.app=opcua-server
```

## Get the address and password

The chart names its Kubernetes objects after the deployment name in lower case, with every run of characters other than letters, digits and hyphens turned into one hyphen. For a deployment named `UNS OPC UA`, which the Admin stores as `UNS_OPC_UA`, that is `uns-opc-ua`.

1. Read the port:

   ```sh
   kubectl -n fplus-edge get service opcua-server-uns-opc-ua
   ```

   Check: the `PORT(S)` column shows `4840:30484/TCP`. The number after the colon is the port clients use.

2. Read the username, which is `opcua` unless you set `opcua.username`:

   ```sh
   kubectl -n fplus-edge get secret opcua-server-opcua-username.uns-opc-ua \
       -o jsonpath='{.data.username}' | base64 --decode; echo
   ```

3. Read the password, which ACS generated when it deployed the server:

   ```sh
   kubectl -n fplus-edge get secret opcua-server-opcua-password.uns-opc-ua \
       -o jsonpath='{.data.password}' | base64 --decode; echo
   ```

The endpoint URL is `opc.tcp://<host address>:<port>/UA/ACSEdge`, for example `opc.tcp://192.0.2.10:30484/UA/ACSEdge`, where the host address is the address of any edge host that your client can reach.

## Connect a client

1. In your OPC UA client, add a server with the endpoint URL.
2. Choose the security policy **Basic256Sha256** with the mode **Sign and Encrypt**, so that the password is encrypted on the way to the server.
3. Choose username and password sign-in, and enter the username and password from the steps above. The server does not accept anonymous clients.
4. Connect. The server accepts any client certificate, so you do not need to trust the client's certificate on the server.
5. Browse to **Objects**.

Check: under **Objects** there is a folder for each level of the UNS topics, starting with `UNS`, and a variable at the end of each topic. A variable's description is `UNS topic:` followed by the full topic, and its value changes when the device publishes.

## How values appear

- The server takes `value` from each UNS message and uses the message's `timestamp` as the source timestamp. If a message is JSON without a `value`, the server uses the whole object, and if it is not JSON, the raw text.
- Booleans stay booleans and strings stay strings. Whole numbers become Int64 and other numbers become Double. Objects and arrays become JSON strings.
- A variable appears once the server has received a message on its topic, so a quiet metric may take a while to appear.
- The server keeps the last value of each topic on a small volume, so after a restart its variables come back with their last values before new messages arrive. A variable with no value yet reads as Null with the status UncertainInitialValue.
- Every variable is read-only.

## Other values

You can set these in the deployment's **Values** as well as `topics` and `nodePort`.

| Value | Default | Meaning |
|---|---|---|
| `opcua.port` | `4840` | The port the server listens on inside the pod. Clients use `nodePort`, so you rarely need to change this |
| `opcua.username` | `opcua` | The username clients sign in with |
| `persistence.size` | `64Mi` | The size of the volume that holds the last-value cache |
| `persistence.storageClass` | empty (the cluster's default) | The storage class for that volume |
| `limits.cpu` | `100m` | The pod's CPU request. The chart sets no CPU limit |
| `limits.memory` | `128Mi` | The pod's memory limit and request. Raise it for many thousands of topics |

To change the topics later, select the deployment's row on the deployments tab, edit `values.topics` in the ConfigDB editor and select **Save Changes**. Flux updates the server's configuration, but the server reads its topic list only when it starts, so restart it on the edge cluster:

```sh
kubectl -n fplus-edge rollout restart deployment opcua-server-uns-opc-ua
```

The last-value cache keeps topics you have removed from the list, so their variables still show their last values after the restart.

## Troubleshooting

| What you see | What to check |
|---|---|
| The client cannot connect | The host address and the port from the Service, and that a firewall between the client and the edge host allows that TCP port |
| The client connects but sign-in fails | The username and password from the Secrets, and that the client uses Basic256Sha256 with Sign and Encrypt |
| No folders under **Objects** | The topic filters. They are case-sensitive, and must match the UNS topics exactly, including spaces. Also check that the devices are placed in the ISA-95 hierarchy and are publishing |
| The pod restarts and its log shows Kerberos or MQTT errors | The edge cluster's access to the central MQTT broker and KDC, as listed in [Add an edge cluster](add-an-edge-cluster.md#before-you-begin) |

## Next steps

- [Manage edge deployments](manage-edge-deployments.md) covers moving and removing deployments.
- [Data and the UNS](../../concepts/data-and-the-uns.md) explains the UNS topics and messages.
- [Edge management reference](../../reference/edge-management.md) lists the Helm chart templates that ship with ACS.

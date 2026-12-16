# Edge Agent and drivers

The Edge Agent collects data from devices through drivers, one for each protocol, and publishes the data as Sparkplug. In the Admin, you configure an Edge Agent as a node with connections, devices and origin maps. To connect a device step by step, follow [Connect a device](../guides/edge/connect-a-device.md).

## The Edge Agent

The Edge Agent (`acs-edge`) is the program that turns readings from devices into Sparkplug messages. Each Edge Agent is one Sparkplug node, runs in its own Kubernetes pod on an [edge cluster](edge-clusters.md), and signs in to the central services with its own Kerberos account, `nd1/<cluster>/<node name>`.

When the Edge Agent starts, it reads its configuration from ConfigDB. The configuration lists the agent's connections, the devices on each connection, and the metrics of each device with the address to read each one from. After that, the agent:

- asks its drivers for the values at those addresses, or receives the values that the drivers push to it
- decodes each value and converts it to the metric's Sparkplug type
- publishes Sparkplug births for its devices, then publishes a metric only when its value changes, or, for a metric with a deadband, when the value has moved by at least the deadband
- passes writes and commands from Sparkplug back to the driver that owns the device

The Edge Agent speaks no device protocol itself, and a driver handles every protocol (Modbus, OPC UA, REST and the others).

## Nodes, connections, devices and metrics

The Admin organises an Edge Agent's configuration as a chain of objects, each stored in ConfigDB.

```mermaid
flowchart LR
    cluster["Edge cluster"] --> node["Node<br/>(an Edge Agent)"]
    node --> conn["Connection<br/>(one driver instance)"]
    conn --> device["Device<br/>(schema + origin map)"]
    device --> metric["Metrics"]
```

- A **node** is one Edge Agent, deployed to one edge cluster. The node's name is its Sparkplug node ID.
- A **connection** is one instance of a driver talking to one endpoint, such as one PLC or one OPC UA server. The connection names the driver and holds the driver's settings (address, port, credentials) and the payload format. For a polled driver, the connection also holds the poll interval, which defaults to 1000 ms in the Admin.
- A **device** is one Sparkplug device, published under its node. Each device belongs to one connection and names a schema, which fixes the device's metrics and their types.
- An **origin map** is the part of a device that says where each metric comes from. The map gives the driver address for every metric in the schema, and the path inside the value where the driver needs one. Each metric also has settings that the Admin labels **Unit**, **Deadband** and **Record** (record this metric in the historian).

The Admin turns these objects into the single Edge Agent configuration entry that the agent reads, and the ISA-95 placement watcher (`acs-placement-watcher`) adds each device's place in the ISA-95 hierarchy to the same entry. When the entry changes, the Edge Monitor tells the agent to reload the entry, as [Edge clusters](edge-clusters.md#how-configuration-and-secrets-reach-an-edge-agent) explains. [Data and the UNS](data-and-the-uns.md) covers schemas and ISA-95 placement.

## Drivers

A driver is a small program that talks one protocol to a device and hands what it reads to the Edge Agent. Each driver runs in its own container, so a driver is built, released and fixed separately from the Edge Agent and from the other drivers. If a driver container stops, Kubernetes restarts the container without restarting the Edge Agent.

```mermaid
flowchart LR
    plc["Device<br/>(PLC, server, sensor)"]
    subgraph pod["Edge Agent pod"]
        drv["Driver container<br/>driver-ID"]
        broker["Driver broker<br/>(MQTT, inside the agent)"]
        agent["Edge Agent"]
    end
    mqtt["Central MQTT broker"]
    plc <-- "device protocol" --> drv
    drv <-- "fpEdge1/ID/..." --> broker
    broker --- agent
    agent -- "Sparkplug" --> mqtt
```

Each connection whose driver has a container image runs as a **sidecar**, an extra container in the Edge Agent's pod named `driver-<id>`, where `<id>` is the connection's driver id. The Admin adds the sidecar to the Edge Agent's deployment when the connection is saved, so a new connection needs no separate deployment.

The Edge Agent runs a small MQTT 3.1.1 broker of its own (Aedes, `acs-edge/lib/driverBroker.ts`) for its drivers to connect to. This driver broker is separate from the central MQTT broker and by default only listens inside the pod. Each driver signs in to the driver broker with its driver id as the username. The password comes from the edge Kerberos keys operator, which generates it from a `LocalSecret` resource in the edge-agent chart. The broker only lets a driver publish and subscribe under its own topics, `fpEdge1/<id>/...`.

The driver id is the connection name when that name is a valid container name. Any other name, such as `api.example.org`, gets an id made from the name and the start of the connection's UUID, such as `api-example-org-1a2b3c4d`.

The **External driver** choice in the Admin is for a driver that runs outside the Edge Agent's pod, for example on a machine that has the hardware the driver needs. An external driver has no sidecar and signs in under the connection name. The driver broker must then be reachable from outside the pod, which the edge-agent chart's `externalIPs` value allows.

### How a value travels from a device to Sparkplug

When the Edge Agent starts a connection, it sends the driver its settings and the list of addresses it needs, giving each address a short data topic name. A polled driver then reads those addresses each time the agent asks, at the connection's poll interval. A driver for a device that pushes data (an MQTT subscription, UDP datagrams or OPC UA subscriptions) sends values as they arrive. Either way, the driver publishes each value on the address's data topic, and the agent decodes the value and publishes the changes. Before publishing, the agent gathers the values that arrive together for up to 10 ms, so that a device publishes one Sparkplug data message for them.

Writes go the other way. When a Sparkplug command for a metric reaches the Edge Agent, the agent sends the command to the driver as raw bytes. A driver that supports typed writes gets a typed value instead, and must confirm the write (within 10 seconds by default) before the agent reports the new value. The [Edge Agent driver protocol](../reference/edge-driver-protocol.md) gives the full protocol.

### Payload formats

A driver sends each value as a data packet, and the Edge Agent decodes the packet with the payload format set on the connection and the path set on each metric. The right payload format depends on the kind of driver:

- **Pass-through drivers** (such as REST and MQTT) send the bytes they received from the device unchanged, so the payload format matches what the device sends (JSON, JSON (Batched), XML, Delimited String or Buffer) and each metric's path picks a value out of it.
- **Decoded-value drivers** (such as OPC UA) send one JSON object per address, `{"value": ..., "timestamp": ...}`, so the payload format is JSON and the metric paths are empty.

The connection form starts a new connection on **JSON**. The form also offers **Defined by Protocol**, which an existing connection with no stored format opens on. Defined by Protocol gives the Edge Agent nothing to decode for a driver, so the device publishes no values. The agent logs a warning at startup that names the device, but only when the edge-agent chart's `debug` value is on, and `debug` is off by default. A connection must use the format its driver sends. [Drivers](../reference/drivers.md) gives the format for each driver.

## Drivers that ship with ACS

Service-setup loads a driver definition for each driver in the table, and the Admin offers these definitions when you create a connection. Each definition names the container image and describes the driver's settings form.

| Name in the Admin | Directory | Talks to |
|---|---|---|
| ADS | `edge-ads` | Beckhoff TwinCAT PLCs over ADS |
| Bacnet | `edge-bacnet` | BACnet/IP building devices |
| FANUC FOCAS | `edge-focas` | FANUC CNC controllers over FOCAS Ethernet |
| FTP / SFTP | `edge-ftp` | FTP, FTPS and SFTP file servers |
| Modbus | `edge-modbus` | Modbus TCP devices |
| MQTT | `edge-mqtt` | A device's own MQTT broker |
| OPC-UA | `edge-opcua` | OPC UA servers |
| Pathfindr | `edge-pathfindr` | The Pathfindr asset-tracking cloud API |
| REST | `edge-rest` | HTTP and REST endpoints |
| RTDE | `edge-rtde` | Universal Robots controllers |
| Simulator | `edge-sim` | Nothing. It replays recorded device traffic (cassettes) for demonstrations and tests. |
| Test | `edge-test` | Nothing. It generates test waveforms, so it produces data with no hardware. |
| TP-Link smart plug | `edge-tplink-smartplug` | TP-Link Kasa smart plugs |
| UDP | `edge-udp` | Devices that send UDP datagrams |
| External driver | none | A driver that runs outside the Edge Agent pod |

The repository also has `edge-test-rs`, a Rust version of the Test driver whose definition is hidden from the Admin. The `edge-openprotocol` driver, for Open Protocol tightening controllers, has an image but no driver definition, so the Admin does not offer it. [Drivers](../reference/drivers.md) gives the address syntax and settings for each driver.

### Built-in connections and retired drivers

Every connection runs through a driver, and the Edge Agent only accepts connections of the driver type (`acs-edge/lib/translator.ts`). ACS 6 and earlier also had REST, MQTT, OPC UA and UDP connections built into the Edge Agent, and in ACS 7 these are the `edge-rest`, `edge-mqtt`, `edge-opcua` and `edge-udp` drivers. When a site upgrades from ACS 6, service-setup moves each built-in connection to its driver, and the move cannot be undone. [Upgrade to ACS 7](../guides/operate/upgrade-to-v7.md) covers the move.

The MTConnect, S7, EtherNet/IP and Websocket connection types are retired and have no driver. The Admin does not offer them for new connections, and service-setup logs a warning on every run for each connection that still uses one, because the devices on such a connection publish nothing (`acs-service-setup/lib/retired-drivers.js`).

### Driver versions

The Edge Agent and its driver sidecars take their image tag from the edge Helm charts. Every image of one ACS release shares that tag, so an edge cluster runs the drivers of whichever release its charts come from. An edge cluster whose charts were not updated after a central upgrade keeps running the older Edge Agent and drivers. [Edge clusters](edge-clusters.md#how-the-central-cluster-controls-an-edge-cluster) explains how the charts reach the edge.

## Derived metrics

A metric in an origin map can take its value from a rule instead of an address. The rule calculates the metric from other metrics of the same device, such as a part count from a cycle-complete bit, a machine state from several signals or a speed in another unit. A rule can also read a value that is not a metric of the device, which is called a direct read. The Edge Agent runs the rules, so a derived metric is published, recorded and read like any other metric, and no consumer needs to change.

In the Edge Agent configuration a derived metric is a tag with a `derived` key that holds the rule, and with no address, path or value, because the metric reads nothing itself. The Admin writes the tag from the `Derived` rule in the origin map, as it writes a read metric from its `Address`.

- The Edge Agent works out each rule's results as the device's readings arrive. A result leaves in the same data message as the readings that caused it.
- A derived metric is in the device birth with two extra properties, `derived` (true) and `derivedRev`, which changes whenever the rule or the source of one of its inputs changes. A direct read is never published.
- A result is null, published once, when an input is missing, its last reading failed, or its connection is down. The Edge Agent writes one line to its log saying which input and why.
- A command to write to a derived metric is refused.
- Rule state such as counts and window values survives a configuration reload, and starts again when the Edge Agent's pod restarts.
- An Edge Agent that runs rules publishes the node metric `Derived_Metrics`, the version of its rule engine. The origin map editor warns when you save a rule for a node whose Edge Agent does not publish it, because that Edge Agent ignores the rule.

The [derived metrics rule reference](../reference/derived-metrics.md) lists what a rule can say and how to make one in the origin map editor.

## Optional driver features

Some drivers do more than read and write values.

- **Edge Scout** lets a driver list the addresses its device offers, so that you can pick them in the origin map editor instead of typing them. The person scanning needs the **Scan device addresses** permission. [Scan device addresses](../guides/edge/scan-device-addresses.md) has the steps.
- A driver definition can ship a custom settings panel, which the Admin shows in the origin map editor in place of the standard address fields. The Pathfindr driver has one. [Driver custom UI](../development/driver-custom-ui.md) describes the panel.
- A connection can pass host hardware, such as a serial port, through to a driver container as a host path. A driver that listens for devices can open a port on the host.

## Writing a driver

A driver can be written in any language that has an MQTT client, because the protocol between the Edge Agent and a driver is plain MQTT. The repository has driver libraries for JavaScript (`lib/js-edge-driver`), Python (`lib/py-edge-driver`) and Rust (`lib/rs-edge-driver`) that handle the protocol. [Writing a driver](../development/writing-a-driver.md) and [Rust drivers](../development/rust-drivers.md) explain how to build a driver.

## Where to go next

- [Connect a device](../guides/edge/connect-a-device.md) walks through adding a connection, a device and its origin map.
- [Drivers](../reference/drivers.md) lists each driver's settings and address syntax.
- [Edge Agent driver protocol](../reference/edge-driver-protocol.md) is the full specification for driver authors.

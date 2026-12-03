# Edge Agent and drivers

This page explains how ACS collects data from a device: what the Edge Agent does, what a driver is, and how the node, connection, device and origin map that are configured in the Admin fit together. It is for operators who connect devices and for evaluators who want to know how ACS talks to equipment. The steps are in [Connect a device](../guides/edge/connect-a-device.md).

## The Edge Agent

The Edge Agent (`acs-edge`) is the program that turns readings from devices into Sparkplug messages. Each Edge Agent is one Sparkplug node, runs in its own Kubernetes pod on an [edge cluster](edge-clusters.md), and signs in to the central services with its own Kerberos account, `nd1/<cluster>/<node name>`.

When it starts, the Edge Agent reads its configuration from ConfigDB. The configuration lists the agent's connections, the devices on each connection, and the metrics of each device with the address to read each one from. After that the agent does four jobs.

- It asks its drivers for the values at those addresses, or receives the values that the drivers push to it.
- It decodes each value and converts it to the metric's Sparkplug type.
- It publishes Sparkplug births for its devices, and after that publishes a metric only when its value changes, or, for a metric with a deadband, when it has moved by at least the deadband.
- It passes writes and commands from Sparkplug back to the driver that owns the device.

The Edge Agent speaks no device protocol itself. Every protocol (Modbus, OPC UA, REST and the others) is handled by a driver.

## Nodes, connections, devices and metrics

The Admin organises an Edge Agent's configuration as a chain of objects, each stored in ConfigDB.

```mermaid
flowchart LR
    cluster["Edge cluster"] --> node["Node<br/>(an Edge Agent)"]
    node --> conn["Connection<br/>(one driver instance)"]
    conn --> device["Device<br/>(schema + origin map)"]
    device --> metric["Metrics"]
```

| Object | What it is |
|---|---|
| Node | One Edge Agent, deployed to one edge cluster. Its name is its Sparkplug node ID. |
| Connection | One instance of a driver talking to one endpoint, such as one PLC or one OPC UA server. It names the driver, holds the driver's settings (address, port, credentials), the payload format, and for a polled driver the poll interval, which defaults to 1000 ms in the Admin. |
| Device | One Sparkplug device, published under its node. It belongs to one connection and names a schema, which fixes the device's metrics and their types. |
| Origin map | The part of a device that says where each metric comes from: the driver address (and path inside the value, where the driver needs one) for every metric in the schema, with per-metric settings that the Admin labels **Unit**, **Deadband** and **Record** (record this metric in the historian). |

The Admin turns these objects into the single Edge Agent configuration entry that the agent reads, and the ISA-95 placement watcher (`acs-placement-watcher`) adds each device's place in the ISA-95 hierarchy to the same entry. When the entry changes, the Edge Monitor tells the agent to reload it, as [Edge clusters](edge-clusters.md#how-configuration-and-secrets-reach-an-edge-agent) explains. Schemas and ISA-95 placement are covered in [Data and the UNS](data-and-the-uns.md).

## Drivers

A driver is a small program that talks one protocol to a device and hands what it reads to the Edge Agent. Each driver runs in its own container, so it is built, released and fixed separately from the Edge Agent and from the other drivers, and Kubernetes restarts a driver container that stops without restarting the Edge Agent.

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

The Edge Agent runs a small MQTT 3.1.1 broker of its own (Aedes, `acs-edge/lib/driverBroker.ts`) for its drivers to connect to. This driver broker is separate from the central MQTT broker, and by default it only listens inside the pod. Each driver signs in to it with its driver id as the username and a password that the edge Kerberos keys operator generates from a `LocalSecret` resource in the edge-agent chart, and the broker only lets a driver publish and subscribe under its own topics, `fpEdge1/<id>/...`. The driver id is the connection name when that name is a valid container name. Any other name, such as `api.example.org`, is given an id made from the name and the start of the connection's UUID, such as `api-example-org-1a2b3c4d`.

The **External driver** choice in the Admin is for a driver that runs outside the Edge Agent's pod, for example on a machine that has the hardware the driver needs. Such a driver has no sidecar, signs in under the connection name, and needs the driver broker to be reachable from outside the pod, which the edge-agent chart's `externalIPs` value allows.

### How a value travels from a device to Sparkplug

When the Edge Agent starts a connection, it sends the driver its settings and the list of addresses it needs, giving each address a short data topic name. A polled driver then reads those addresses each time the agent asks, at the connection's poll interval. A driver for a device that pushes data (an MQTT subscription, UDP datagrams or OPC UA subscriptions) sends values as they arrive. Either way, the driver publishes each value on the address's data topic, and the agent decodes it, gathers the values that arrive together for up to 10 ms so that a device publishes one Sparkplug data message for them, and publishes the changes.

Writes go the other way. A Sparkplug command for a metric reaches the Edge Agent, which sends it to the driver either as raw bytes or, for a driver that supports typed writes, as a typed value that the driver must confirm (within 10 seconds by default) before the agent reports the new value. The full protocol is in the [Edge Agent driver protocol](../reference/edge-driver-protocol.md).

### Payload formats

A driver sends each value as a data packet, and the Edge Agent decodes the packet with the payload format set on the connection and the path set on each metric. Drivers fall into two kinds.

- **Pass-through drivers** (such as REST and MQTT) send the bytes they received from the device unchanged, so the payload format matches what the device sends (JSON, JSON (Batched), XML, Delimited String or Buffer) and each metric's path picks a value out of it.
- **Decoded-value drivers** (such as OPC UA) send one JSON object per address, `{"value": ..., "timestamp": ...}`, so the payload format is JSON and the metric paths are empty.

The connection form also offers **Defined by Protocol**, which is its default. That format gives the Edge Agent nothing to decode for a driver, so the device publishes no values. The agent logs a warning at startup that names the device, but only when the edge-agent chart's `debug` value is on, which it is not by default. A connection must use the format its driver sends. [Drivers](../reference/drivers.md) gives the format for each driver.

## Drivers that ship with ACS

Service-setup loads a driver definition for each driver below, which is what the Admin offers when a connection is created. The definition names the container image and describes the driver's settings form.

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

The repository also has `edge-test-rs`, a Rust version of the Test driver whose definition is hidden from the Admin, and `edge-openprotocol`, a driver for Open Protocol tightening controllers that has an image but no driver definition, so the Admin does not offer it. [Drivers](../reference/drivers.md) gives the address syntax and settings for each driver.

### Built-in connections and retired drivers

Every connection runs through a driver, and the Edge Agent only accepts connections of the driver type (`acs-edge/lib/translator.ts`). ACS 6 and earlier also had REST, MQTT, OPC UA and UDP connections built into the Edge Agent, and in ACS 7 these are the `edge-rest`, `edge-mqtt`, `edge-opcua` and `edge-udp` drivers. When a site upgrades from ACS 6, service-setup moves each built-in connection to its driver, and the move cannot be undone. [Upgrade to ACS 7](../guides/operate/upgrade-to-v7.md) covers it.

The MTConnect, S7, EtherNet/IP and Websocket connection types are retired and have no driver. The Admin does not offer them for new connections, and service-setup logs a warning on every run for each connection that still uses one, because the devices on such a connection publish nothing (`acs-service-setup/lib/retired-drivers.js`).

### Driver versions

The Edge Agent and its driver sidecars take their image tag from the edge Helm charts, which every image of one ACS release shares, so an edge cluster runs the drivers of whichever release its charts come from. An edge cluster whose charts were not updated after a central upgrade keeps running the older Edge Agent and drivers. [Edge clusters](edge-clusters.md#how-the-central-cluster-controls-an-edge-cluster) explains how the charts reach the edge.

## Optional driver features

Some drivers do more than read and write values.

- **Edge Scout** lets a driver list the addresses its device offers, so that they can be picked in the origin map editor instead of typed. The person scanning needs the **Scan device addresses** permission. See [Scan device addresses](../guides/edge/scan-device-addresses.md).
- **A custom settings panel** can be shipped in a driver definition, and the Admin shows it in the origin map editor in place of the standard address fields. The Pathfindr driver has one. See [Driver custom UI](../development/driver-custom-ui.md).
- **Host hardware** such as a serial port can be passed through to a driver container as a host path, set on the connection, and a driver that listens for devices can open a port on the host.

## Writing a driver

A driver can be written in any language that has an MQTT client, because the protocol between the Edge Agent and a driver is plain MQTT. The repository has driver libraries for JavaScript (`lib/js-edge-driver`), Python (`lib/py-edge-driver`) and Rust (`lib/rs-edge-driver`) that handle the protocol. [Writing a driver](../development/writing-a-driver.md) and [Rust drivers](../development/rust-drivers.md) explain how to build one.

## Where to go next

- [Connect a device](../guides/edge/connect-a-device.md) walks through adding a connection, a device and its origin map.
- [Drivers](../reference/drivers.md) lists each driver's settings and address syntax.
- [Edge Agent driver protocol](../reference/edge-driver-protocol.md) is the full specification for driver authors.

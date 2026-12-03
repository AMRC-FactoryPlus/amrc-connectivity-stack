# Drivers

This page lists the edge drivers in this repository, so an operator can choose one for a device and a contributor can see which drivers exist and how far each has been tested. It describes ACS v7.12.0.

A driver is the program that talks to a device in its own protocol and hands the values to the Edge Agent. Since ACS 7.0.0 every driver is a split driver, which runs as its own container beside the Edge Agent, in the Edge Agent's pod, and talks to the Edge Agent over a local MQTT broker on topics under `fpEdge1/<connection>/`. The Edge Agent has no protocols built in. [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md) explains the arrangement, and the [Edge Agent driver protocol](edge-driver-protocol.md) is the contract between the two.

## The drivers

"Name in the Admin" is the driver you pick when you add a connection in the Admin. "First release" is the first ACS release that contained the driver's directory. "Edge Scout" says whether the driver can list its device's addresses and read their live values (see [Scan a device for addresses](../guides/edge/scan-device-addresses.md)). The status column is explained below the table.

| Directory | Name in the Admin | Protocol or device | Language | Edge Scout | First release | Status |
|---|---|---|---|---|---|---|
| [`edge-ads`](../../edge-ads/README.md) | ADS | Beckhoff ADS (TwinCAT PLCs) | JavaScript | No | v4.2.0 | Beta |
| [`edge-bacnet`](../../edge-bacnet/README.md) | Bacnet | BACnet/IP | JavaScript | No | v3.3.0 | Experimental |
| [`edge-focas`](../../edge-focas/README.md) | FANUC FOCAS | FANUC CNC controllers over FOCAS Ethernet | Rust | No | v7.6.0 | Experimental |
| [`edge-ftp`](../../edge-ftp/README.md) | FTP / SFTP | FTP, FTPS and SFTP file servers | JavaScript | No | v6.13.0 | Stable |
| [`edge-modbus`](../../edge-modbus/README.md) | Modbus | Modbus TCP | JavaScript | No | v3.2.1 | Beta |
| [`edge-mqtt`](../../edge-mqtt/README.md) | MQTT | Devices that publish to their own MQTT broker | Rust | Scan and live values | v7.0.0 | Stable |
| [`edge-opcua`](../../edge-opcua/README.md) | OPC-UA | OPC UA servers | Rust | Scan and live values | v7.0.0 | Stable |
| [`edge-openprotocol`](../../edge-openprotocol/README.md) | None | Atlas Copco and Desoutter Open Protocol tightening controllers | JavaScript | No | v6.0.0 | Experimental |
| [`edge-pathfindr`](../../edge-pathfindr/README.md) | Pathfindr | Pathfindr asset-tracking REST API | JavaScript | No | v6.7.0 | Stable |
| [`edge-rest`](../../edge-rest/README.md) | REST | HTTP and REST endpoints | Rust | No | v7.0.0 | Stable |
| [`edge-rtde`](../../edge-rtde/README.md) | RTDE | Universal Robots controllers | JavaScript | No | v4.3.2 | Experimental |
| [`edge-sim`](../../edge-sim/README.md) | Simulator | Replays recorded data (cassettes) as if a device were live | JavaScript | Scan and live values | v6.8.0 | Stable |
| [`edge-test`](../../edge-test/README.md) | Test | Generated test waveforms | JavaScript | Scan and live values | v3.2.1 | Stable, for testing |
| [`edge-test-rs`](../../edge-test-rs/README.md) | Test (Rust), hidden | Generated test waveforms, and the reference layout for a Rust driver | Rust | Scan and live values | v7.0.0 | Stable, for testing |
| [`edge-tplink-smartplug`](../../edge-tplink-smartplug/README.md) | TP-Link smart plug | TP-Link Kasa smart plugs | JavaScript | No | v3.3.4 | Beta |
| [`edge-udp`](../../edge-udp/README.md) | UDP | Devices that send UDP datagrams | Rust | No | v7.0.0 | Stable |

The Test (Rust) driver definition is hidden (`hidden: true` in `acs-service-setup/dumps/edge.yaml`), so the Admin does not offer it for new connections.

The JavaScript drivers are built on [`lib/js-edge-driver`](../../lib/js-edge-driver/README.md) and the Rust drivers on [`lib/rs-edge-driver`](../../lib/rs-edge-driver/README.md). There is a Python driver library, [`lib/py-edge-driver`](../../lib/py-edge-driver/README.md), but no driver in this repository uses it.

### Payload format for each driver

The Edge Agent decodes what a driver sends with the **Payload Format** set on the connection in the Admin, so the format must match what the driver publishes. The Admin's new-connection form starts on **Defined by Protocol**, which no driver uses, and a device left on it gets no values. The [Edge Agent driver protocol](edge-driver-protocol.md#data-packet-formats) explains how the Edge Agent decodes each format.

| Driver | Payload Format | Why |
|---|---|---|
| ADS, Bacnet, FANUC FOCAS, OPC-UA, Pathfindr, RTDE, Simulator, TP-Link smart plug | JSON | The driver sends each value as JSON. |
| `edge-openprotocol` | JSON | The driver sends each controller event as JSON. |
| FTP / SFTP | JSON | Every address except `file:` gives a JSON object. A `file:` address gives the file unchanged, so use the format of the file. |
| Modbus, Test, Test (Rust) | Buffer | The driver sends the raw bytes it read or generated, and each metric's path is a byte offset into them. |
| MQTT, REST, UDP | The format the device uses (JSON, XML, Delimited String, Buffer and so on) | The driver passes the message, reply body or datagram on unchanged. |

Each driver's README gives the metric path that goes with its format.

### What the status means

| Status | Meaning in this table |
|---|---|
| Stable | Released, offered in the Admin (apart from the hidden Test (Rust) driver), and covered by automated tests in this repository. |
| Beta | Released and offered in the Admin, but with no automated tests in this repository (its `npm test` script is a placeholder). |
| Experimental | Released, but with a known gap that stops it working as the Admin describes, or not tested against a real device. Each one is listed below. |

The Experimental drivers and the reason for each:

- **edge-bacnet.** The Admin's address hints for BACnet ask for a device ID and an object ID such as `analog-value:1`, but the driver reads the address as numbers in the form `type,instance[,propertyId]` and takes the device from the connection's host. Follow the driver's form, not the hints.
- **edge-focas.** It has not been tested against a real FANUC controller.
- **edge-openprotocol.** An image is built, but there is no driver definition for it, so it is not offered in the Admin's driver list.
- **edge-rtde.** The driver connects to the controller and parses the state stream it sends, but it never sends the RTDE set-up handshake, and the port descriptions in its driver definition do not match Universal Robots' numbering (on a UR controller 30001 is the primary interface and 30004 is RTDE). Check it against a controller before you rely on it.

## Other entries in the driver list

- **External driver.** A connection on this driver has no container in the Edge Agent's pod. Use it for a driver you run somewhere else that connects to the Edge Agent's driver broker. The driver logs in with the connection's name.
- **Retired drivers.** The Edge Agent does not run MTConnect, S7, EtherNet/IP or Websocket connections, and there is no split driver for them. The MTConnect and S7 driver definitions are hidden (EtherNet/IP and Websocket never had one), so the Admin does not offer them for new connections, and an existing connection that uses one publishes no data. service-setup logs a warning for each such connection on every run.

## Related

- [Connect a device](../guides/edge/connect-a-device.md) walks through adding a connection and a device in the Admin.
- [Connect a UDP device](../guides/edge/connect-udp-devices.md) covers the network set-up the UDP driver needs.
- [Writing a driver](../development/writing-a-driver.md) and [Rust drivers](../development/rust-drivers.md) are for contributors who want to add a driver.
- [Edge Agent driver protocol](edge-driver-protocol.md) is the contract a driver from outside this repository must follow.

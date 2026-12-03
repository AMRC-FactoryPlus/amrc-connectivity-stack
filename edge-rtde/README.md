# RTDE driver (edge-rtde)

The RTDE driver reads the robot state stream from Universal Robots (UR) controllers, so you can bring joint, tool and safety data from a UR robot into ACS. Check the driver against your controller before you rely on it, because of the [known gaps](#known-gaps).

| | |
|---|---|
| Type | Edge driver |
| Status | Experimental |
| Language | JavaScript, on [`lib/js-edge-driver`](../lib/js-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-rtde` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **RTDE** |

## What the RTDE driver does

The driver opens a TCP connection to the controller's host and port and passes everything the controller sends to the parser in the [`ur-rtde`](https://www.npmjs.com/package/ur-rtde) package. Each time the parser decodes a robot state message, the driver publishes the whole state, and each section of it, to the Edge Agent as JSON. The driver never sends anything to the controller, so the driver only receives what the controller streams to any client that connects. The driver is read-only and never writes to the robot.

## Configuration

The driver reads the standard driver environment variables, which the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE` (see [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication)).

## Interfaces

- TCP to the controller, on the port set on the connection.
- Edge Agent driver protocol over the Edge Agent's driver broker. The driver pushes values on `data` as they arrive, and ignores `poll`, `cmd` and `write`.

## Driver connection and addresses

### Connection

| Field in the Admin | Key | Default | Meaning |
|---|---|---|---|
| **Hostname/IP** | `host` | | The controller's IP address. Required. |
| **Port** | `port` | 30001 | The controller port to connect to. Required. |

Set the connection's **Payload Format** to **JSON**.

On a UR controller, the ports are:

- 30001, the primary client interface
- 30002, the secondary client interface
- 30003, the real-time interface
- 30004, the RTDE interface
- 29999, the dashboard server

The section names the parser produces (`jointData`, `cartesianInfo`, `masterboardData` and the rest) are the sub-packages of the robot state message that the primary and secondary interfaces send, so use 30001 or 30002. The driver definition defaults to 30001, and the port description on the Admin's form names both. The real-time interface on 30003 sends another format, which the parser cannot read. Do not use 30004 either, because the RTDE interface only streams after the client sends a set-up handshake, and this driver sends nothing.

The connection reports `UP` once the TCP connection is open, and `CONN` when the socket reports an error. After an error the driver tries again every 5 seconds.

### Addresses

The address is one of the nine fixed names below, and each name is a section of the parsed robot state, sent as JSON.

| Address | What it holds |
|---|---|
| `json/state` | The whole robot state, every section below together |
| `json/jointData` | An array of 6 joints, with positions, velocities, currents and temperatures |
| `json/cartesianInfo` | The tool centre point position and orientation |
| `json/robotModeData` | Robot mode, control mode, speeds and emergency stop status |
| `json/toolData` | Tool I/O, voltage, current and temperature |
| `json/masterboardData` | Master board I/O, safety mode, voltage and current |
| `json/forceModeFrame` | Force mode data |
| `json/additionalInfo` | Freedrive button status |
| `json/toolCommunicationInfo` | Tool communication settings, such as baud rate and parity |

A section is only sent when the parsed state has it. Any other address is accepted but never gets a value.

Set each metric's path, in the field the Admin labels **JSON Path**, to a JSONPath into the section. The field names come from the `ur-rtde` parser, for example:

| Address | Path | Meaning |
|---|---|---|
| `json/jointData` | `$[0].positionActual` | Joint 0 position |
| `json/jointData` | `$[0].speedActual` | Joint 0 speed |
| `json/cartesianInfo` | `$.toolVectorX` | Tool centre point X position |
| `json/robotModeData` | `$.robotMode` | Robot mode |
| `json/toolData` | `$.toolVoltage48V` | Tool voltage |
| `json/additionalInfo` | `$.freedriveButtonPressed` | Freedrive button status |

### Edge Scout

The driver cannot scan for addresses. A scan from the **Addresses** panel ends with the answer that the driver does not support scanning.

## Known gaps

- The port and the data rate are unconfirmed. Nobody has checked against a controller which port gives data that the `ur-rtde` parser decodes, or how often. Check a few values against the robot's own screens.
- The driver does not notice a clean disconnect, because the driver reconnects only when the socket reports an error. If the controller closes the connection cleanly, the connection stays `UP` and sends no data until the driver restarts.
- Data after a reconnect is not reliable. Each connection attempt adds another data handler to the same socket and parser. After a reconnect, the parser therefore reads each chunk the controller sends more than once, and values may be repeated or wrong until the driver restarts.

## Develop

The shared setup is in the [contributor tutorial](../docs/development/README.md). From this directory:

```sh
npm ci --install-links
docker buildx build --build-context lib=../lib -t edge-rtde:dev --load .
```

`bin/test.rtde.js` connects the handler to a controller without an Edge Agent and prints each decoded state. Set `conf.host` and `conf.port` in the file, then run `node bin/test.rtde.js`.

## Test

The driver has no automated tests (`npm test` is a placeholder that fails), and no CI workflow runs it.

## Troubleshooting

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase. The driver id is the connection name when the name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long. Otherwise the driver id is the name in lowercase, with a hyphen for each run of other characters and the first 8 hex digits of the connection's UUID on the end, such as `line-1-plc-1a2b3c4d` for a connection named `Line 1 PLC`. On the edge host, as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

If the connection is `UP` but no metric has a value, check that the **Payload Format** is **JSON**, then try another controller port.

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver
- [Connect a device](../docs/guides/edge/connect-a-device.md)
- [Edge Agent and drivers](../docs/concepts/edge-agent-and-drivers.md)

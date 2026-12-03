# BACnet driver (edge-bacnet)

The BACnet driver reads property values from BACnet/IP devices, such as building management controllers, so you can bring building data into ACS.

| | |
|---|---|
| Type | Edge driver |
| Status | Experimental |
| Language | JavaScript, on [`lib/js-edge-driver`](../lib/js-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-bacnet` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **Bacnet** |

## What the BACnet driver does

Each time the Edge Agent polls, the driver sends one BACnet ReadProperty request per address to the device named on the connection, one request at a time, and passes each answer to the Edge Agent as JSON. The driver is built on the [`node-bacnet`](https://www.npmjs.com/package/node-bacnet) library.

The driver is read-only and never writes to the device.

The driver's status is Experimental because of these gaps:

- The Admin's address hints are wrong for this driver. The address field is labelled **Device ID** and asks for a number such as `1234`, and the path field is labelled **Object ID** and asks for a form such as `analog-value:1`. The driver does not read addresses that way, so follow [Addresses](#addresses) below, not the hints.
- The driver has no automated tests, so the address and payload format below come from the code, not from a test against a device.

## Configuration

The driver reads the standard driver environment variables, which the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE` (see [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication)).

## Interfaces

- BACnet/IP over UDP. The driver listens on UDP port 47808, the BACnet default, on all interfaces of its container.
- Edge Agent driver protocol over the Edge Agent's driver broker: `poll` and `data`. The driver ignores `cmd` and `write`.

## Driver connection and addresses

### Connection

| Field in the Admin | Key | Meaning |
|---|---|---|
| **Hostname/IP** | `host` | The IP address of the BACnet device to read from. Required. |

The driver also reads `port`, `listenInterface`, `broadcastAddress` and `apduTimeout` and passes them to `node-bacnet`, whose defaults are port 47808, all interfaces, `255.255.255.255` and 3000 ms. The Admin form has no fields for them.

Set the connection's **Payload Format** to **JSON**. Reads go one at a time, so on a connection with many addresses set a **Poll Interval (ms)** long enough for every read to finish. If a poll request has not finished after 30 seconds, the driver reports an error and starts the next request. The driver refuses new poll requests while 20 are waiting.

The connection reports `UP` as soon as it has its configuration, because BACnet/IP has no connection to make. A device that does not answer shows as metrics with no values and errors in the driver's log, not as a `CONN` status.

### Addresses

An address names one property of one BACnet object, as numbers separated by commas:

```text
type,instance[,property]
```

| Part | Meaning |
|---|---|
| `type` | The BACnet object type number |
| `instance` | The object instance number |
| `property` | The BACnet property identifier number. It defaults to 85, Present Value. |

The BACnet standard defines the object type numbers. The common ones are:

| Number | Object type |
|---|---|
| 0 | Analog Input |
| 1 | Analog Output |
| 2 | Analog Value |
| 3 | Binary Input |
| 4 | Binary Output |
| 5 | Binary Value |
| 13 | Multi-state Input |
| 14 | Multi-state Output |
| 19 | Multi-state Value |

So `2,1` is the present value of Analog Value 1, and `0,3,85` is the present value of Analog Input 3.

Type these into the field the Admin labels **Device ID**. The device itself is the connection's **Hostname/IP**.

The driver sends the first value of each answer as a JSON object holding the BACnet application tag and the value, such as `{"type": 4, "value": 21.5}`. Set each metric's path, in the field the Admin labels **Object ID**, to `$.value`.

An address whose type or instance is not a number of 0 or more is rejected. One bad address makes the driver reject the connection's whole address list, so the connection reports `ADDR` and none of its metrics gets a value until the address is fixed.

### Edge Scout

The driver cannot scan for addresses. A scan from the **Addresses** panel ends with the answer that the driver does not support scanning.

## Develop

The shared setup is in the [contributor tutorial](../docs/development/README.md). From this directory:

```sh
npm ci --install-links
docker buildx build --build-context lib=../lib -t edge-bacnet:dev --load .
```

## Test

The driver has no automated tests (`npm test` is a placeholder that fails), and no CI workflow runs it. Test changes against a BACnet device or simulator before you open a pull request.

## Troubleshooting

| What you see | What to check |
|---|---|
| Metrics have no values, and the driver logs `Error reading property` | The device's address in **Hostname/IP**, that UDP 47808 reaches it from the edge host, and that the object and property exist on the device. |
| Metrics have no values and the driver logs nothing | The **Payload Format** is **JSON** and each path is `$.value`. |
| The connection reports `ADDR` | One address on the connection is not in the `type,instance[,property]` form. The Admin's placeholder `1234` is one such address. |

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase. The driver id is the connection name when the name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long. Otherwise the driver id is the name in lowercase, with a hyphen for each run of other characters and the first 8 hex digits of the connection's UUID on the end, such as `line-1-plc-1a2b3c4d` for a connection named `Line 1 PLC`. On the edge host, as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver
- [Connect a device](../docs/guides/edge/connect-a-device.md)
- [Edge Agent and drivers](../docs/concepts/edge-agent-and-drivers.md)

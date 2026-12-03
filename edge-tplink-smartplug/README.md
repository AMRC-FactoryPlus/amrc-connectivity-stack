# TP-Link smart plug driver (edge-tplink-smartplug)

The TP-Link smart plug driver reads the relay state and energy meter of TP-Link Kasa smart plugs on the local network. Use the driver to monitor how much power the equipment on a plug uses.

| | |
|---|---|
| Type | Edge driver |
| Status | Beta |
| Language | JavaScript, on [`lib/js-edge-driver`](../lib/js-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-tplink-smartplug` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **TP-Link smart plug** |

## What the smart plug driver does

Each time the Edge Agent polls, the driver asks the plug for each address in turn and passes each answer to the Edge Agent as JSON. The [`tplink-smarthome-api`](https://www.npmjs.com/package/tplink-smarthome-api) library talks to the plug over the plug's local protocol, so the driver needs no cloud account. The driver is read-only and never switches the plug.

The driver's status is Beta because this repository has no automated tests for it. [Known gaps](#known-gaps) lists what does not work yet.

## Configuration

The driver reads the standard driver environment variables `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE`, which the edge-agent chart sets and [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication) describes.

## Interfaces

- The TP-Link Kasa local protocol to the plug.
- Edge Agent driver protocol over the Edge Agent's driver broker: `poll` and `data`. The driver ignores `cmd` and `write`.

## Driver connection and addresses

### Connection

| Field in the Admin | Key | Default | Meaning |
|---|---|---|---|
| **Hostname/IP** | `host` | | The plug's IP address or hostname. Required. |
| **Connection Timeout (ms)** | `timeout` | 5000 | How long to wait for the plug to answer. |

Set the connection's **Payload Format** to **JSON**.

The connection reports `UP` once the plug has answered and `CONN` when it does not.

### Addresses

The address is one of four fixed words, typed into the field the Admin labels **Command**. Every answer is JSON.

| Address | Answer |
|---|---|
| `SysInfo` | The plug's system information, an object. It includes `mac` (the plug's MAC address), `model` (the model number) and `relay_state` (0 off, 1 on), and other fields that depend on the model and firmware. |
| `PowerState` | `true` when the relay is on, `false` when it is off |
| `InUse` | `true` when the plug reports that the device on it is in use |
| `Meter` | The energy meter's current reading, an object. A plug without an energy meter gives no value for it. |

The `Meter` fields depend on the plug's firmware. Older firmware gives values in base units, and newer firmware gives them in thousandths. The `tplink-smarthome-api` library adds whichever form is missing, so both forms usually appear:

| Field | Type | Meaning |
|---|---|---|
| `current`, `current_ma` | Float, integer | The current, in amperes and in milliamperes |
| `voltage`, `voltage_mv` | Float, integer | The voltage, in volts and in millivolts |
| `power`, `power_mw` | Float, integer | The power, in watts and in milliwatts |
| `total`, `total_wh` | Float, integer | The energy used, in kilowatt-hours and in watt-hours |

The driver rejects any other address. One bad address makes the driver reject the connection's whole address list. The connection then reports `ADDR`, and none of its metrics gets a value until the address is fixed.

### Edge Scout

The driver cannot scan for addresses. A scan from the **Addresses** panel ends with the answer that the driver does not support scanning.

## Known gaps

- The Admin hides the path field for this driver, so a metric's path is empty. With payload format JSON and an empty path, the Edge Agent takes a value only from an object with a top-level `value` key, and none of this driver's answers has one. A metric set up in the Admin form therefore gets no value. The gap has not been checked against a plug. The fix needs a change to the driver, or to the driver definition to show the path so a metric can use a JSONPath such as `$.power` or `$`.
- The driver reconnects every 5 seconds. The driver's connect method does not return a status that the driver library accepts, so the library logs `Handler.connect returned invalid value`. The library then calls the connect method again 5 seconds later, and each call looks the plug up again.
- Some log lines bypass `VERBOSE`. The driver writes its connect messages and each `SysInfo` and `Meter` reading with `console.log`, so those lines appear whatever `VERBOSE` is set to.

## Develop

The shared setup is in the [contributor tutorial](../docs/development/README.md). From this directory:

```sh
npm ci --install-links
docker buildx build --build-context lib=../lib -t edge-tplink-smartplug:dev --load .
```

## Test

The driver has no automated tests (`npm test` is a placeholder that fails), and no CI workflow runs it. Test changes against a plug before you open a pull request.

## Troubleshooting

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase. The driver id is the connection name when the name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long. Otherwise the driver id is the name in lowercase, with a hyphen for each run of other characters and the first 8 hex digits of the connection's UUID on the end, such as `line-1-plc-1a2b3c4d` for a connection named `Line 1 PLC`. On the edge host, as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

A plug that is not reachable from the edge host leaves the connection at `CONN`. The plug and the edge host must be on networks that can reach each other.

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver
- [Connect a device](../docs/guides/edge/connect-a-device.md)
- [Edge Agent and drivers](../docs/concepts/edge-agent-and-drivers.md)

# TP-Link smart plug driver (edge-tplink-smartplug)

The TP-Link smart plug driver reads the relay state and energy meter of TP-Link Kasa smart plugs on the local network, for operators who want to monitor the power use of equipment plugged into one.

| | |
|---|---|
| Type | Edge driver |
| Status | Beta |
| Language | JavaScript, on [`lib/js-edge-driver`](../lib/js-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-tplink-smartplug` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **TP-Link smart plug** |

## What the smart plug driver does

Each time the Edge Agent polls, the driver asks the plug for each address in turn and passes each answer to the Edge Agent as JSON. It talks to the plug with the [`tplink-smarthome-api`](https://www.npmjs.com/package/tplink-smarthome-api) library, over the plug's local protocol, so it needs no cloud account.

The driver is read-only. It never switches the plug.

Its status is Beta because it has no automated tests in this repository. See also [Known gaps](#known-gaps).

## Configuration

The driver reads the standard driver environment variables, which the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE` (see [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication)).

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

The `Meter` fields depend on the plug's firmware. Older firmware gives values in base units and newer firmware gives them in thousandths, and the `tplink-smarthome-api` library adds the other form, so both usually appear:

| Field | Type | Meaning |
|---|---|---|
| `current`, `current_ma` | Float, integer | The current, in amperes and in milliamperes |
| `voltage`, `voltage_mv` | Float, integer | The voltage, in volts and in millivolts |
| `power`, `power_mw` | Float, integer | The power, in watts and in milliwatts |
| `total`, `total_wh` | Float, integer | The energy used, in kilowatt-hours and in watt-hours |

Any other address is rejected. One bad address makes the driver reject the connection's whole address list, so the connection reports `ADDR` and none of its metrics gets a value until the address is fixed.

### Edge Scout

The driver cannot scan for addresses. A scan from the **Addresses** panel ends with the answer that the driver does not support it.

## Known gaps

- **The Admin hides the path field for this driver**, so a metric's path is empty. With payload format JSON and an empty path, the Edge Agent takes a value only from an object with a top-level `value` key, and none of this driver's answers has one. A metric set up in the Admin form therefore gets no value. This has not been checked against a plug, and it needs a change to the driver definition (to show the path, so a metric can use a JSONPath such as `$.power` or `$`) or to the driver.
- **The driver reconnects every 5 seconds.** Its connect method does not return a status the driver library accepts, so the library logs `Handler.connect returned invalid value` and calls it again 5 seconds later, which looks the plug up again each time.
- **Some log lines bypass `VERBOSE`.** The driver writes its connect messages and each `SysInfo` and `Meter` reading with `console.log`, so they appear whatever `VERBOSE` is set to.

## Develop

The shared setup is in the [contributor tutorial](../docs/development/README.md). From this directory:

```sh
npm ci --install-links
docker buildx build --build-context lib=../lib -t edge-tplink-smartplug:dev --load .
```

## Test

The driver has no automated tests (`npm test` is a placeholder that fails), and no CI workflow runs it. Test changes against a plug before you open a pull request.

## Troubleshooting

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase. The driver id is the connection name when the name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long. Otherwise it is the name in lowercase with a hyphen for each run of other characters and the first 8 hex digits of the connection's UUID on the end, such as `line-1-plc-1a2b3c4d` for a connection named `Line 1 PLC`. On the edge host, as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

A plug that is not reachable from the edge host leaves the connection at `CONN`. The plug and the edge host must be on networks that can reach each other.

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver
- [Connect a device](../docs/guides/edge/connect-a-device.md)
- [Edge Agent and drivers](../docs/concepts/edge-agent-and-drivers.md)

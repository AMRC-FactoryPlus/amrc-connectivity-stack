# ADS driver (edge-ads)

The ADS driver reads values from Beckhoff TwinCAT PLCs over ADS (Automation Device Specification), so you can get PLC variables into ACS without changing the PLC program.

| | |
|---|---|
| Type | Edge driver |
| Status | Beta |
| Language | JavaScript, on [`lib/js-edge-driver`](../lib/js-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-ads` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **ADS** |

## What the ADS driver does

The driver connects to the PLC's ADS router and subscribes to each TwinCAT symbol (PLC variable) that a metric names. The PLC checks each symbol at the cycle time given in the address, and sends the driver the symbol's value when the value changes. The driver passes each value to the Edge Agent as JSON.

The driver uses the [`ads-client`](https://www.npmjs.com/package/ads-client) library, which converts ADS data types to JavaScript values. The driver is read-only and never writes to the PLC.

The driver's status is Beta because the driver has no automated tests in this repository.

## Configuration

The driver reads the standard driver environment variables, which the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE` (see [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication)). Everything else comes from the connection form below.

## Interfaces

- ADS over TCP to the router, port 48898 by default.
- Edge Agent driver protocol over the Edge Agent's driver broker. The driver pushes values on `data` as they change, and ignores `poll`, `cmd` and `write`.

## Driver connection and addresses

### Connection

| Field in the Admin | Key | Default | Meaning |
|---|---|---|---|
| **Target AMS NetId** | `targetAmsNetId` | | The AMS NetId of the PLC, for example `192.0.2.10.1.1`. Required. |
| **Router Address** | `routerAddress` | | The IP address of the ADS router, usually the PLC itself. Required. |
| **Target ADS Port** | `targetAdsPort` | 851 | The ADS port of the PLC runtime. The driver definition gives 851 for the TwinCAT runtime. |
| **Router TCP Port** | `routerTcpPort` | 48898 | The TCP port of the ADS router. |
| **Local AMS NetId (Optional)** | `localAmsNetId` | Assigned by the router | The AMS NetId the driver uses. |
| **Local ADS Port (Optional)** | `localAdsPort` | Assigned by the router | The ADS port the driver uses. |
| **Timeout Delay (ms)** | `timeoutDelay` | 5000 | How long to wait for the PLC to answer. |

The driver also reads `hideConsoleWarnings` (default true), which hides the `ads-client` library's console warnings. The Admin form has no field for it.

Set the connection's **Payload Format** to **JSON**.

The PLC must have a route for the driver, or the PLC refuses the connection. Add an entry to the PLC's route table with:

- the driver's AMS NetId (the local AMS NetId, if you set one)
- the IP address the PLC sees the driver connect from
- transport type TCP/IP

The driver runs in the Edge Agent's pod on the edge cluster, so with the usual Kubernetes networking the PLC sees the edge host's address.

### Addresses

An address, typed into the field the Admin labels **Symbol Name**, is a TwinCAT symbol name, with an optional cycle time in milliseconds after a comma:

```text
symbol_name[,cycle_time_ms]
```

The cycle time is how often the PLC checks the symbol for a change. It defaults to 100 ms and must be a whole number of 1 or more.

| Address | Meaning |
|---|---|
| `Global_IO.iAnalogue` | The symbol `Global_IO.iAnalogue`, checked every 100 ms |
| `Global_IO.iAnalogue,500` | The same symbol, checked every 500 ms |
| `MAIN.bStart,1000` | The symbol `MAIN.bStart`, checked every second |

Set each metric's **Path** to `$`, so the metric takes the whole value. The driver sends the value as JSON, so a number arrives as a number and a string as a string.

Give each symbol one address on a connection. The driver subscribes to each symbol once, so when two addresses name the same symbol (with different cycle times, say), only the first address gets values.

The driver rejects an address with an empty symbol name or a bad cycle time. One bad address makes the driver reject the connection's whole address list. The connection then reports `ADDR`, and none of its metrics gets a value until you fix the address.

### Status and reconnection

The connection reports `UP` once the driver is connected to the PLC. The connection reports `CONN` when the driver cannot connect, when the connection drops, or when the PLC refuses a subscription, for example to a symbol the PLC does not have. After a failure the driver tries again every 5 seconds.

### Edge Scout

The driver cannot scan for addresses. A scan from the **Addresses** panel ends with the answer that the driver does not support scanning.

## Develop

The shared setup is in the [contributor tutorial](../docs/development/README.md). From this directory:

```sh
npm ci --install-links
docker buildx build --build-context lib=../lib -t edge-ads:dev --load .
```

The Dockerfile copies the driver library from the `lib` build context, so a plain `docker build` fails. `make build` builds and pushes the image to the registry in your `config.mk`, as the [Makefile reference](../mk/README.md) describes.

## Test

The driver has no automated tests (`npm test` is a placeholder that fails), and no CI workflow runs it. Test changes against a PLC or a TwinCAT runtime before you open a pull request.

## Troubleshooting

| What you see | What to check |
|---|---|
| The connection stays at `CONN` | The router address and port are reachable from the edge host, and the PLC has a route for the driver. Every symbol name is also spelt as in the PLC project, including the program or global variable list name, because a subscription the PLC refuses makes the driver report `CONN` and try again. |
| The connection is `UP` but metrics have no values | The **Payload Format** is **JSON** and each **Path** is `$`. |
| The connection reports `ADDR` | One address on the connection is not in the `symbol_name[,cycle_time_ms]` form. |

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase.

The driver id is the connection name when the name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long. Otherwise the driver id is the name in lowercase with a hyphen for each run of other characters, followed by the first 8 hex digits of the connection's UUID. For example, a connection named `Line 1 PLC` gets a driver id such as `line-1-plc-1a2b3c4d`.

To read the log, run these commands on the edge host, as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver
- [Connect a device](../docs/guides/edge/connect-a-device.md)
- [Edge Agent and drivers](../docs/concepts/edge-agent-and-drivers.md)

# Modbus driver (edge-modbus)

The Modbus driver reads registers, coils and discrete inputs from PLCs, meters and other equipment that speak Modbus TCP.

| | |
|---|---|
| Type | Edge driver |
| Status | Beta |
| Language | JavaScript, on [`lib/js-edge-driver`](../lib/js-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-modbus` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **Modbus** |

## What the Modbus driver does

Each time the Edge Agent polls, the driver reads each address from the device, one read at a time. The driver passes the bytes the device sent to the Edge Agent unchanged, and the Edge Agent reads each metric's value out of those bytes at the offset in the metric's path, as the metric's type. The driver uses the [`modbus-serial`](https://www.npmjs.com/package/modbus-serial) library, over TCP only.

The driver is read-only and never writes to the device. The driver's status is Beta because it has no automated tests in this repository.

## Configuration

The driver reads the standard driver environment variables that the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE`. [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication) in the driver protocol reference describes them.

## Interfaces

- Modbus TCP to the device, port 502 by default.
- Edge Agent driver protocol over the Edge Agent's driver broker: `poll` and `data`. The driver ignores `cmd` and `write`.

## Driver connection and addresses

### Connection

| Field in the Admin | Key | Default | Meaning |
|---|---|---|---|
| **Hostname/IP** | `host` | | The device's IP address or hostname. Required. |
| **Port** | `port` | 502 | The Modbus TCP port. |
| **Protocol** | `protocol` | `tcp` | Must be `tcp`, the only choice. Any other value makes the driver reject the configuration with `CONF`. |

Set the connection's **Payload Format** to **Buffer**.

The driver reads one address at a time, so on a connection with many addresses, set a **Poll Interval (ms)** long enough for every read to finish. A poll request that has not finished after 30 seconds is reported as an error, and the next request starts. While 20 poll requests are waiting, the driver refuses new ones.

The connection reports `UP` once the TCP connection is open, and `CONN` when the driver cannot connect or the device closes the connection. After a failure, the driver tries again every 5 seconds.

### Addresses

An address, typed into the field the Admin labels **Modbus Address**, is four values separated by commas:

```text
unit,type,start,count
```

| Part | Meaning |
|---|---|
| `unit` | The Modbus unit identifier (slave ID), a number of 0 or more. Many devices answer on 1. |
| `type` | `holding` (holding registers, function 3), `input` (input registers, function 4), `coil` (coils, function 1) or `discrete` (discrete inputs, function 2) |
| `start` | The number of the first register or bit to read, counting from 0, as sent on the wire. A device manual that numbers holding registers from 40001 usually means register 0 when it says 40001, so subtract 40001 from the manual's number. |
| `count` | How many registers or bits to read, 1 or more |

### Paths and types

The driver sends the bytes of the device's answer. A register read gives 2 bytes per register, in the order the device sends them, and Modbus defines that order as big-endian. A coil or discrete input read gives the bits packed 8 to a byte, with the first bit in the lowest bit of the first byte.

Each metric's **Path** is the byte offset of its value in those bytes, and its **Type** says how many bytes to read and in what byte order. Use a `BE` type for register values, because Modbus registers are big-endian.

| What to read | Address | Path | Type |
|---|---|---|---|
| One 16-bit holding register, signed | `1,holding,0,1` | `0` | Int16BE |
| One 16-bit input register, unsigned | `1,input,10,1` | `0` | UInt16BE |
| A 32-bit float in two holding registers, high word first | `1,holding,100,2` | `0` | FloatBE |
| The third of five holding registers, read in one request | `1,holding,0,5` | `4` | UInt16BE |
| One coil | `1,coil,0,1` | `0:0` | Boolean |
| The tenth of 16 discrete inputs | `1,discrete,0,16` | `1:1` | Boolean |

For a Boolean, the path is `byte:bit`. The path `1:1` is bit 1 of byte 1, which is input 9 counting from 0. A Boolean path with no bit gives no usable value.

Several metrics can share one address, and the driver then reads the device once per poll for all of them. To read a block of registers in one request, give the metrics the same address and point each metric at its offset.

A single Buffer type cannot swap the two words of a 32-bit value. If a device stores a 32-bit value low word first, read each register as its own UInt16BE metric.

The driver rejects an address that does not have four parts, or that has an unknown type, a negative unit or start, or a count of less than 1. One bad address makes the driver reject the connection's whole address list. The connection then reports `ADDR`, and none of its metrics gets a value until you fix the address.

### Edge Scout

The Modbus driver cannot scan for addresses. A scan from the **Addresses** panel ends with the answer that the driver does not support scanning.

## Develop

Follow the [contributor tutorial](../docs/development/README.md) for the shared setup. Then, from the `edge-modbus` directory, install the dependencies and build the image:

```sh
npm ci --install-links
docker buildx build --build-context lib=../lib -t edge-modbus:dev --load .
```

A plain `docker build` fails, because the Dockerfile copies the driver library from the `lib` build context. `make build` builds the image and pushes it to the registry in your `config.mk`, as the [Makefile reference](../mk/README.md) describes.

## Test

The Modbus driver has no automated tests, and no CI workflow runs the driver. `npm test` is a placeholder that fails. Test changes against a Modbus device or simulator before you open a pull request.

## Troubleshooting

| What you see | What to check |
|---|---|
| The connection stays at `CONN` | The device's address and port are reachable from the edge host. Many devices accept only a few Modbus TCP connections at once. |
| The connection is `UP` but metrics have no values | The **Payload Format** is **Buffer**, each **Path** is a byte offset inside the bytes the address reads, and the unit identifier is the one the device answers on. |
| Values that are far too large, or negative when they should not be | The metric's **Type** is the wrong size or byte order, or signed where it should be unsigned. Use a `BE` type, and check whether the device puts the high word first. |
| The connection reports `ADDR` | One address on the connection is not in the `unit,type,start,count` form. |

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase. If the connection name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long, the driver id is the connection name. Otherwise the driver id is the name in lowercase, with a hyphen for each run of other characters and the first 8 hex digits of the connection's UUID on the end. A connection named `Line 1 PLC`, for example, gets a driver id such as `line-1-plc-1a2b3c4d`.

To read the log, run these commands on the edge host as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver
- [Connect a device](../docs/guides/edge/connect-a-device.md)
- [Edge Agent and drivers](../docs/concepts/edge-agent-and-drivers.md)

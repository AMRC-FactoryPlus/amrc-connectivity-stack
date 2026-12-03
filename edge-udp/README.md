# UDP driver (edge-udp)

The UDP driver listens on a UDP port and passes each datagram a device sends to the Edge Agent.

| | |
|---|---|
| Type | Edge driver |
| Status | Stable |
| Language | Rust, on [`lib/rs-edge-driver`](../lib/rs-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-udp` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **UDP** |

## What the UDP driver does

The driver opens the connection's UDP port and waits for datagrams. Each datagram goes to the Edge Agent unchanged, in the order the host received the datagrams. The Edge Agent picks values out of each datagram with the connection's payload format (Buffer, JSON, Delimited String and others) and each metric's path.

The device decides when data arrives, so the driver ignores polls. Because the driver only receives, it refuses every write.

Upgrading from ACS 6 moves a site's UDP connections to this driver with their details unchanged, as [Upgrade to ACS 7](../docs/guides/operate/upgrade-to-v7.md#what-changes-for-a-udp-connection) describes.

The step-by-step guide, [Connect a UDP device](../docs/guides/edge/connect-udp-devices.md), covers where the device sends its data, what the network must allow, and how to raise the host's receive buffer for a fast device.

## Configuration

The driver reads the standard driver environment variables `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE`, which the edge-agent chart sets and [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication) describes. A `RUST_LOG` setting takes precedence over `VERBOSE`.

| Variable | Default | Meaning |
|---|---|---|
| `UDP_RECV_BUFFER` | 8388608 | The receive buffer to ask the kernel for, in bytes |
| `UDP_QUEUE_BYTES` | 16777216 | The most datagram data that may wait for the Edge Agent before the driver drops new datagrams, in bytes |

The edge-agent chart does not pass these two variables to the driver, so the defaults are what runs on a cluster.

## Interfaces

- UDP on the connection's port, on every IPv4 address of the pod. The edge-agent chart opens the port on the host as a `hostPort` for this container only. A device outside the cluster therefore sends to the host's address, and the driver sees the device's own address as the source.
- Edge Agent driver protocol over the Edge Agent's driver broker: `data` for datagrams, and typed writes on `write`, each answered on `result` with `ERR`. The driver cannot scan for addresses, so a scan from the **Addresses** panel ends with the answer that the driver does not support scanning.

## Driver connection and addresses

### Connection

| Field in the Admin | Key | Meaning |
|---|---|---|
| **Port** | `port` | The UDP port the device sends to. Default 50205. It is opened on the host the Edge Agent runs on, so it must be free there. |

A connection with no port, or a port outside 0 to 65535, gives `CONF`. The Admin's form allows 1 to 65535.

The driver binds the port without `SO_REUSEADDR`. If another socket already holds the port, the connection reports `CONN` and the driver tries again every 5 seconds until the port is free. After a socket error, the driver opens the port again.

Set the connection's **Payload Format** to the format the device sends.

### Addresses

Leave each metric's address empty, in the field the Admin labels **Address (leave empty)**. Every datagram goes to the empty address and only to it, so a metric with anything in its address never gets a value. The driver logs a warning when no metric has the empty address.

Each metric reads its value from the datagram with its path, in the field the Admin labels **Data Selector**:

| Payload format | Path | Example |
|---|---|---|
| JSON | A JSONPath | `$.x` |
| Buffer | A byte offset | `4` |
| Delimited String | A field number | `2` |

### Bursts and dropped datagrams

A datagram can be lost in the kernel or in the driver, and the driver counts both.

- In the kernel, when the socket's receive buffer is full because the driver is behind. The driver asks for an 8 MiB buffer. Linux caps that at the host's `net.core.rmem_max` and doubles it, so on a host with the stock `rmem_max` of 208 KiB the driver gets 416 KiB. [Connect a UDP device](../docs/guides/edge/connect-udp-devices.md#fast-devices-raise-the-hosts-receive-buffer) says how to raise `rmem_max`.
- In the driver, when more than 16 MiB of datagrams is waiting to go to the Edge Agent because the Edge Agent is behind. The driver drops new datagrams instead of queueing without limit, so a slow Edge Agent cannot make the driver run out of memory.

Every 10 seconds in which either count went up, the driver logs a warning with the counts for that period and the totals. The kernel count comes from `/proc/net/udp`. The driver also logs the running totals every 10 seconds at `trace` level, which shows only when you ask for it, for example with `VERBOSE=ALL,edge_udp=trace`.

## Develop

[Writing a Rust driver](../docs/development/rust-drivers.md) covers the build, CI and publishing steps. The UDP driver is laid out like [`edge-test-rs`](../edge-test-rs/README.md). To build the image, from the top of the repository:

```sh
docker buildx build --build-context lib=lib -t edge-udp:dev --load edge-udp
```

`test-hostport/run.sh` checks the host port arrangement without a cluster. The script builds a pod network namespace behind the same DNAT rule that the CNI `portmap` plugin adds for a `hostPort`, runs the driver in it, and sends datagrams from a separate network to the host's address.

## Test

If Cargo is not installed, run the tests in Docker, from the top of the repository:

```sh
docker run --rm -v "$PWD":/w -w /w/edge-udp rust:1.99 cargo test
```

- `src/*.rs` have unit tests for the configuration, sizes, drop report and socket.
- `tests/driver.rs` runs the whole driver over MQTT and a real socket against the fake Edge Agent from the `rs-edge-driver` tests.
- The golden-output harness in `acs-edge/tests/golden` runs the real Edge Agent with this driver on the `udp-*` fixtures and requires the same Sparkplug output as the UDP connection built into Edge Agents before ACS 7, from recorded runs. [The harness README](../acs-edge/tests/golden/README.md) says how to run it with a binary built in Docker.
- `acs-edge/tests/golden/udp-throughput.test.ts` sends datagrams at fixed rates through the driver and reports loss, order, CPU and memory.

CI runs formatting, lint and tests in `.github/workflows/rust.yaml`, and the golden harness in `.github/workflows/split-driver-golden.yaml`.

## Troubleshooting

| What you see | What to check |
|---|---|
| The connection reports `CONF` | The connection has a port. |
| The connection reports `CONN` | Another program on the host already uses the port. |
| No metric gets a value | The device sends to the host's address on the connection's port, the network allows it, and each metric's address is empty. |
| The log warns about dropped datagrams | The device sends faster than the host's receive buffer allows. Raise `net.core.rmem_max` on the host. |

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase. The driver id is the connection name when the name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long. Otherwise the driver id is the name in lowercase, with a hyphen for each run of other characters and the first 8 hex digits of the connection's UUID on the end, such as `line-1-plc-1a2b3c4d` for a connection named `Line 1 PLC`. On the edge host, as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver

# OPC UA driver (edge-opcua)

The OPC UA driver reads values from OPC UA servers, such as PLCs and machine controllers, and writes values back to them. This page is for operators who connect an OPC UA server to ACS and for contributors who work on the driver.

| | |
|---|---|
| Type | Edge driver |
| Status | Stable |
| Language | Rust, on [`lib/rs-edge-driver`](../lib/rs-edge-driver/README.md) and the [async-opcua](https://github.com/freeopcua/async-opcua) client |
| Image | `ghcr.io/amrc-factoryplus/edge-opcua` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **OPC-UA** |

## What the OPC UA driver does

The driver holds one session to the server and subscribes to each metric's node, so the server sends a value each time it changes. It passes each value to the Edge Agent as `{"value": v, "timestamp": ms}`, already decoded, and the Edge Agent publishes it on Sparkplug. Writes to a metric are written to the node.

It also takes part in Edge Scout, so an operator can browse the server's address space and see live values from the **Addresses** panel on the device page in the Admin.

Sites that upgraded from ACS 6 had their OPC UA connections moved to this driver. [Upgrade to ACS 7](../docs/guides/operate/upgrade-to-v7.md#what-changes-for-an-opc-ua-connection) lists what changed for those connections.

## Configuration

The driver reads the standard driver environment variables, which the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE` (see [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication)).

| Variable | Default | Meaning |
|---|---|---|
| `DRIVER_STATE_DIR` | Set by the edge-agent chart | Where the driver keeps its client certificate. The chart sets it to `/var/lib/edge-driver`, an `emptyDir` volume, because the driver definition sets `stateDir`. |
| `OPCUA_PKI_DIR` | Not set | Overrides the certificate directory. Without it or `DRIVER_STATE_DIR` the directory is `$HOME/pki`. |
| `RUST_LOG` | Not set | Overrides `VERBOSE`. See [Logging](#logging). |

## Interfaces

- OPC UA binary (`opc.tcp://`) to the server, with any of the security modes and policies listed below.
- Edge Agent driver protocol over the Edge Agent's driver broker: `data` for values, typed writes on `write` answered on `result`, and `scout` for Edge Scout. The driver ignores `poll`, because the subscriptions already send every change. The value format is the decoded-value format in [Decoded-value drivers](../docs/reference/edge-driver-protocol.md#decoded-value-drivers-opc-ua-and-similar).

## Driver connection and addresses

### Connection

| Field in the Admin | Key | Meaning |
|---|---|---|
| **Endpoint** | `endpoint` | `opc.tcp://host:port`, with an optional path. Required. |
| **Security Mode** | `securityMode` | `None`, `Sign` or `SignAndEncrypt`. Default `None`. |
| **Security Policy** | `securityPolicy` | `None`, `Basic128Rsa15`, `Basic256`, `Basic256Sha256` or `Aes128_Sha256_RsaOaep` (also accepted as `Aes128_Sha256`). Default `None`. |
| **Use credentials** | `useCredentials` | Log in with the username and password. Off means an anonymous login. |
| **Username**, **Password** | `username`, `password` | Shown when **Use credentials** is ticked. |

The **Security Policy** list in the Admin also offers Basic128, Basic192, Basic192Rsa15, Basic256Rsa15, PubSub_Aes128_CTR and PubSub_Aes256_CTR. No OPC UA server offers these for a client connection, so the driver reports `CONF` for them. With security mode `None` the driver does not read the policy at all. With `Sign` or `SignAndEncrypt` the policy must be one of the five in the table, or `Aes256_Sha256_RsaPss`, which the driver accepts but the Admin's list does not offer.

The driver asks the server for its endpoints, takes the one with the chosen mode and policy, and connects to it at the URL in **Endpoint**, not the one the server advertises. That matters for a server behind NAT or a port forward, which often advertises a name the edge cluster cannot reach.

Set the connection's **Payload Format** to **JSON**. Metrics on this driver take no path, so the Admin does not show the path field.

The connection reports `UP` while the session is open. It reports `CONN` while the server cannot be reached or the session is down, so the Edge Agent marks the devices offline and sends a new birth certificate when the session is back. It reports `AUTH` when the server refuses the login or the driver's certificate.

### Addresses

An address is a node id in the standard string form, typed into the field the Admin labels **Node ID**, for example `ns=2;s=Line1/Speed` or `ns=0;i=2258`. An address that is not a node id is logged and gets no data, and the rest of the connection carries on. Two spellings of the same node, such as `i=2258` and `ns=0;i=2258`, count as two addresses.

The driver makes one subscription for each device poll interval, publishing at that interval, and samples each node at it. Each subscribed node keeps a queue of 1,000 values, oldest kept. Every value is passed on whatever its status code, and nothing is passed when the server sends no value. The timestamp is when the driver received the value.

The Edge Agent waits 10 ms after the first value of a notification to gather the rest into one DDATA per device (see [Gathering data](../docs/reference/edge-driver-protocol.md#gathering-data)). Timestamps are not changed by that wait.

`src/value.rs` has the table of how each OPC UA type is sent. In short, a DateTime is sent as milliseconds, which the Edge Agent publishes as the date. NaN is dropped by the Edge Agent, so the metric keeps its last value. Int64 and UInt64 are sent with every digit, and the Edge Agent reads them exactly up to 2^53.

### Array elements

An address can end in an index to read part of an array node. The driver sends the index to the server as the OPC UA index range of the subscription, read or write, so the server sends only that part.

| Address | Reads | Published as |
|---|---|---|
| `ns=2;s=Line1/Temps[3]` | Element 3, counting from 0 | That element, a scalar |
| `ns=2;s=Line1/Temps[2:5]` | Elements 2 to 5, both included | An array |
| `ns=2;s=Line1/Grid[1,2]` | Row 1, column 2 of a 2D array | That element, a scalar |
| `ns=2;i=1001[4]` | Element 4 of a numeric-id node | That element, a scalar |

One element is published as a scalar, not an array of one, so a scalar metric can use it. A slice is published as an array, as a whole array is. A numeric metric on a slice of an Int16 or UInt16 array reads it as 16-bit registers joined in the metric's byte order. For example, a `FloatLE` metric on `ns=1;i=304[209:210]` reads a REAL that a robot controller stores low word first. See [Values held in 16-bit registers](../docs/reference/edge-driver-protocol.md#values-held-in-16-bit-registers).

The index is the last `[...]` in the address and holds only digits, `:` and `,`. An id such as `ns=2;s=Alarm[high]` or `ns=2;s=Line1[2]/Speed` is therefore a plain node id.

**The exact node is tried first.** Many servers, Siemens and Beckhoff PLCs among them, make each array element a node of its own whose id ends in brackets, such as `ns=3;s="DB"."arr"[3]`. So an address that is a node id as written is asked for as that node first. Only if the server answers `BadNodeIdUnknown` is it asked for again, at once, as the node without the index, with the index range. The form that worked is kept until the session reconnects, when it is found again, and writes use the same form. An address that is not a node id as written, such as `ns=2;i=1001[4]`, is only asked for as an element.

A write to an element writes that element only, and the rest of the array is left as it was. Writes to a slice are not supported, because the server refuses them.

An index outside the array gets no data. The driver logs one line naming the address, and the rest of the connection carries on. Some servers, node-opcua among them, accept a subscription to such an element without complaint and never send it a value, so after making its subscriptions the driver reads each element once to find these.

### Writes

Writes come as typed writes. Each Sparkplug type is written as the matching OPC UA type: Int8 as SByte, UInt8 as Byte, String and Text as String, UUID as Guid, and the rest by name. A node that cannot be written is answered `RO`, a value the server will not take (wrong type, out of range) is answered `CMD`, and anything else is answered `ERR`.

### Certificates

For a connection with security mode `Sign` or `SignAndEncrypt`, the driver makes its own self-signed client certificate and keeps it in `$DRIVER_STATE_DIR/pki/own/cert.der`. The directory is an `emptyDir`, so the certificate lasts as long as the pod: a container restart keeps it, and a new pod makes a new one.

A server set up to trust only the clients it is told about refuses each new pod's certificate until someone trusts it on the server. When the driver starts it logs the certificate's file and SHA-1 thumbprint:

```text
OPC UA client certificate /var/lib/edge-driver/pki/own/cert.der, SHA-1 thumbprint 349d76a3...c7b5: the server must trust it for a SignAndEncrypt connection
```

Each time the server refuses the connection, the driver logs that the server may not trust its certificate, with the thumbprint again, and reports `AUTH`. Most servers file a refused certificate under its thumbprint in a "rejected" list, so look for it there and trust it. These lines show at the default log level.

async-opcua also logs the refusal itself as `Received error Good, ... from server`, with a status that differs each time. Ignore that line. Some servers send the refusal inside a secure-channel message that async-opcua reads as a plain error, so it takes the channel id for the status.

The driver trusts any server certificate. A server that comes back with a new certificate (renewed, reinstalled or replaced) is picked up without a restart. See [Reconnects](#reconnects).

### What the server refuses

A subscription or monitored item the server refuses is retried with a back-off from 5 seconds to 5 minutes. The driver logs one line when an address is refused and one when the server starts monitoring it. A PLC whose OPC UA server starts before its program has loaded its nodes answers `BadNodeIdUnknown` for a while, and its addresses start getting data once the nodes are there, without a restart.

Items are asked for in requests no bigger than the server's `MaxMonitoredItemsPerCall`, and never more than 1,000, and a request the server says is too big is split. A refusal for one poll interval, from a server that allows few subscriptions for example, leaves the other intervals working and the connection `UP`.

### Server clocks

A server whose clock is wrong, such as a PLC left on local summer time, still works. The client times its secure channel renewal on its own clock (`ignore_clock_skew`), so the channel is renewed in time however far out the server's clock is. async-opcua then moves every DateTime it decodes onto the client's clock, so the driver adds the offset back to DateTime values, and they reach the Edge Agent as the server sent them.

### Edge Scout: scanning the address space

A scan from the **Addresses** panel walks the server's address space and lists its nodes, so an operator can pick addresses instead of typing them. The driver only scans when the Edge Agent offers scouting (see [Scouting](../docs/reference/edge-driver-protocol.md#scouting)).

A scan uses the driver's own session, because many PLC servers have few session slots. It shares that session with the subscriptions, so data keeps flowing during a scan. It walks breadth first from Objects (`i=85`), or from the node in **Start at**.

| Option in the Admin | Key | Default | What it does |
|---|---|---|---|
| **Start at** | `root` | Objects | The node to browse from, such as `ns=2;s=Line1` |
| **Include the Server object** | `include_server` | Off | List the Server object (`i=2253`) too |
| **Read engineering units** | `units` | Off | Read each variable's EngineeringUnits property into its unit |
| **List array elements** | `expand_arrays` | Off | Give arrays of up to 64 elements an item for each element, addressed `node[i]` or `node[i,j]`. An element whose id is already a node of its own is listed once, as that node |

What a scan lists:

- An Object is a folder and a Variable is a value. Both have the node's canonical id as their id, and a value has it as its address. Namespace 0 is written `i=2258`, never `ns=0;i=2258`. A node outside namespace 0 carries its namespace URI in `detail.namespace_uri`, because the namespace index can change when a server is rebuilt.
- Each node is listed once, under the first parent the walk reaches it from, so loops in the address space end and a node with two parents is not listed twice.
- A variable gets its DataType as a Sparkplug type: Boolean, SByte (Int8), Byte (UInt8), Int16 to UInt64, Float, Double, String, DateTime, Guid (UUID), LocalizedText (String) and enumerations (Int32). A subtype of one of these, such as Duration or a server's own enumeration, gets its supertype's type. Anything else, such as a structure or a ByteString, gets no type and `detail.ua_type`, the DataType's node id. An array gets no type and `detail.dims`, with 0 for a length the server does not give. Access comes from the UserAccessLevel and the description from the Description.
- The Server object is skipped unless **Include the Server object** is ticked, and the scan says so, so the Admin never calls a mapped `CurrentTime` or `ServerStatus` metric missing. A scan that starts inside the Server object lists it.
- A node at the depth cap is only checked for children, and gets `more: true` if it has any. A node the server will not let the driver browse (`BadUserAccessDenied`) gets `more: true` and `detail.denied`, and the scan carries on and ends with the reason `partial_access`.
- A lost session ends the scan with `CONN`, and the driver does not retry it. A start node that is not a node id, does not exist, or is not an Object or a Variable ends it with `OPTIONS`.

How a scan keeps its load on the server down:

- It sends one request at a time, 20 ms apart by default (the `pace_ms` option). A request names at most the server's `MaxNodesPerBrowse` or `MaxNodesPerRead`, and never more than 50 nodes per Browse or 100 attributes per Read. Each variable costs one Browse slot and five attributes, so the server's own limits decide how many requests a scan takes.
- When the server answers `BadTooManyOperations`, which a server does when it enforces limits it does not advertise, the batch halves and the pace doubles, up to 2 seconds.
- When an answer is too big for the message size, the batch halves, then a Browse of one node asks for a quarter as many references each time, down to 10. A node or attribute still too big on its own gets `more: true` or no value, and the scan carries on.
- It reads a variable's value only for a sample, when the scan asks for samples and the variable has a Sparkplug type, and for the length of an array that does not declare it, with **List array elements**. It reads arrays with the index range `0:64` in each dimension, and does not read arrays of more than two dimensions. It asks for cached values, so a gateway server does not read the device for a scan.

### Edge Scout: live values

While an operator has live values turned on, the Edge Agent asks the driver for the current value of up to 40 addresses every few seconds. The driver reads them on its own session, so it opens no session or subscription for them.

- It sends one Read of the `Value` attribute for every address, in batches of the server's `MaxNodesPerRead`, at most 100. It allows a value up to 1 second old, so a server may answer from its cache.
- An address that ends in an array index is read as the node it names first, as the subscriptions do. When the server says that node does not exist, a second Read asks for the node without the index, with the index range.
- A bad status shows as the entry's error, by name, such as `BadNodeIdUnknown`, with no value. An uncertain status keeps the value and names the status. An address that is not a node id shows `Not an OPC UA node id`.
- The value is shown as text: numbers, booleans and strings as they are, NaN as `NaN`, and arrays and other values as JSON.

## Develop

[Writing a Rust driver](../docs/development/rust-drivers.md) covers the build, CI and publishing steps. To build the image, from the top of the repository:

```sh
docker buildx build --build-context lib=lib -t edge-opcua:dev --load edge-opcua
```

### Logging

`VERBOSE` works as it does for every Rust driver (see [`lib/rs-edge-driver`](../lib/rs-edge-driver/README.md)). `VERBOSE=ALL` turns on `debug` for this driver and the library but not for async-opcua, which at `debug` logs two or three lines for every Publish and one for every monitored item. `VERBOSE=ALL,opcua=debug` turns async-opcua's on too, and `RUST_LOG` overrides both.

### Reconnects

When the connection drops, the driver reports `CONN`, and async-opcua reconnects with a back-off of 1 to 20 seconds and moves or remakes the subscriptions on the new session. The server then sends every item's current value at once. If that happens before the driver library has waited out its reconnect delay and reported `UP` again, the library drops those values. So after every reconnect the driver deletes and makes its subscriptions again once it is `UP`, and the server sends the current values again. The same happens if the session holds fewer monitored items than the driver made, which async-opcua's move can leave without saying.

async-opcua reconnects with the endpoint the driver asked the server for when it started, which holds the server's certificate as it was then, so a server that comes back with a new certificate refuses every attempt. Once three attempts in a row have failed, the driver asks the server for its endpoints again, at most once every 30 seconds. If the server answers with a different certificate, the driver ends the session, starts a new one with the new endpoint, and makes its subscriptions again. A short network drop is over before three attempts fail, and a server that cannot be reached or answers with the same certificate leaves the session as it is.

### When the Edge Agent falls behind

The driver hands values to the Edge Agent without waiting, because the server keeps sending whatever the driver does. While more than 16 MiB waits to go to the Edge Agent, new values are dropped, counted and logged every 10 seconds, so the driver's memory stays bounded. A dropped value is lost, and the metric keeps its last value until the node next changes. All the values of one notification are handed over back to back, so they reach the Edge Agent inside its 10 ms gathering wait and go out in one DDATA.

### Message sizes

The client accepts messages of up to 2 MiB (32 chunks of 64 KiB), and any array or string that fits in one. async-opcua's defaults are smaller (5 chunks, 1,000 array elements and 64 KiB strings), and it closes the connection when it cannot decode a message, so one long array in a value or a scan's answer would put every device on the connection offline.

### The async-opcua version

`Cargo.toml` pins async-opcua to commit `cabe0c61` on its master branch. The last release, 0.19.0, never sends another Publish after the server restarts, so data stops for good (upstream issue #270, fixed on master). Move to the next release once there is one, and run this driver's integration tests against it.

Known upstream issues still open on that commit:

- **#297.** After a dropped connection, a secured session (Sign or SignAndEncrypt) cannot be reactivated, so the client opens a new session and moves the subscriptions to it. No data is lost, but the old session stays on the server until it times out. The driver asks for a 60 second session timeout, so old sessions do not build up.
- **#289.** By default the client times its secure channel renewal against the server's clock, so a server clock out by more than a quarter of the token lifetime makes the channel expire. The driver turns on `ignore_clock_skew`, which avoids it (see [Server clocks](#server-clocks)).

### Layout

```text
src/main.rs        logging and Driver::run, nothing else
src/lib.rs         the crate root, so the tests can reach the parts
src/config.rs      the connection details, with unit tests
src/addr.rs        node id addresses and array indexes, with unit tests
src/value.rs       OPC UA values to data packets and typed writes to
                   OPC UA values, with unit tests
src/subs.rs        the subscriptions: make them, retry what the
                   server refused, count what the session holds
src/handler.rs     the rs-edge-driver Handler: session, reconnects
                   and writes
src/scout.rs       scanning the address space, with unit tests
                   against a fake server in src/scout/tests.rs
src/read.rs        live values, with unit tests against the same
                   fake server
tests/opcua.rs     the driver end to end against a node-opcua server
tests/scout.rs     scans and live values against the node-opcua
                   server's SCOUT mode
tests/clock.rs     a server whose clock is an hour fast
tests/refused.rs   a server that refuses the driver's certificate
tests/support/     that server, a TCP proxy and the fake Edge Agent
tests/server/      the node-opcua server, and scout.cjs, its address
                   space for scans
```

## Test

`cargo test` runs the unit tests. The integration tests need Node.js and the `node_modules` of `acs-edge`, for the node-opcua server, and run when `EDGE_OPCUA_SERVER_TESTS` is set:

```sh
(cd ../acs-edge && npm install --save=false --install-links)
EDGE_OPCUA_SERVER_TESTS=1 cargo test --test opcua --test clock --test refused --test scout
```

They cover every security mode and policy with and without credentials, a wrong password, the value of every OPC UA type, a typed write of every Sparkplug type, refused writes, bad addresses, array elements and slices, reconnecting after the server restarts, a server that comes back with a new certificate, a value that changes during a short connection drop, a node that appears after the server starts, low server limits, a stalled Edge Agent, several devices on one connection, and a server clock an hour fast. `tests/refused.rs` checks what the driver logs when the server refuses its certificate. `tests/scout.rs` checks scans against the server's `SCOUT` address space, including caps, cancelling, a denied branch, `BadTooManyOperations`, a lost server and the size of a 20,000-variable scan, which it prints.

The golden-output harness in `acs-edge/tests/golden` runs the real Edge Agent with this driver and requires the same Sparkplug output as the OPC UA connection built into Edge Agents before ACS 7, from recorded runs:

```sh
cargo build --release
cd ../acs-edge
GOLDEN_DRIVER=../edge-opcua/target/release/driver GOLDEN_PROTOCOL="OPC UA" \
    npx jest tests/golden -t "split driver"
```

`.github/workflows/edge-opcua.yaml` runs both on pull requests that touch the driver, the driver library or the Edge Agent.

## Troubleshooting

| What you see | What to check |
|---|---|
| The connection reports `CONF` | The security policy is one the driver supports, and is not `None` when the mode is `Sign` or `SignAndEncrypt`. |
| The connection reports `AUTH` with a secured mode | The server trusts the driver's certificate. Find its thumbprint in the driver's log and trust it on the server. A new pod has a new certificate. |
| The connection reports `CONN` | The edge host can reach the endpoint's host and port. |
| One metric gets no value | The log for a line naming its address. The node id is right, and an array index is inside the array. |

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase. The driver id is the connection name when the name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long. Otherwise it is the name in lowercase with a hyphen for each run of other characters and the first 8 hex digits of the connection's UUID on the end, such as `line-1-plc-1a2b3c4d` for a connection named `Line 1 PLC`. On the edge host, as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver
- [Edge Agent and drivers](../docs/concepts/edge-agent-and-drivers.md), how drivers fit into an Edge Agent
- [Scan device addresses](../docs/guides/edge/scan-device-addresses.md) and the [Edge Scout driver notes](../docs/guides/edge/scan-device-addresses-driver-notes.md#edge-opcua)
- [Upgrade to ACS 7](../docs/guides/operate/upgrade-to-v7.md), for sites that ran the OPC UA connection built into older Edge Agents

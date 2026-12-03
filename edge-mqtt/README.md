# MQTT driver (edge-mqtt)

The MQTT driver collects data from equipment and gateways that publish over MQTT. The driver subscribes to topics on the device's own MQTT broker and passes each message to the Edge Agent.

| | |
|---|---|
| Type | Edge driver |
| Status | Stable |
| Language | Rust, on [`lib/rs-edge-driver`](../lib/rs-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-mqtt` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **MQTT** |

## What the MQTT driver does

The driver connects to the broker named on the connection and subscribes to each metric's address as a topic. The driver passes every message's payload to the Edge Agent unchanged, and the Edge Agent decodes the payload with the connection's payload format and each metric's path. Because the driver never reads a payload itself, its cost per message does not grow with the number of metrics on a topic.

A write to a metric publishes the value to the metric's topic. The driver also takes part in Edge Scout, so an operator can scan the broker for topics and see live values in the Admin.

Sites that upgraded from ACS 6 had their MQTT connections moved to this driver, with their connection details unchanged. [Upgrade to ACS 7](../docs/guides/operate/upgrade-to-v7.md) covers the move.

## Configuration

The driver reads the standard driver environment variables that the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE`. [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication) in the driver protocol reference describes them. If `RUST_LOG` is set, `RUST_LOG` takes precedence over `VERBOSE`.

| Variable | Default | Meaning |
|---|---|---|
| `SSL_CERT_FILE` | The system's CA certificates | A file of CA certificates to check the broker's TLS certificate against, for example one mounted from a secret. The edge-agent chart does not set it. |

## Interfaces

- MQTT 3.1.1 to the device's broker, over TCP, TLS, WebSocket or secure WebSocket.
- Edge Agent driver protocol over the Edge Agent's driver broker: `data` for messages, typed writes on `write` answered on `result`, and `scout` for Edge Scout. The driver ignores `poll`, because messages arrive when the device publishes them.

## Driver connection and addresses

### Connection

| Field in the Admin | Key | Meaning |
|---|---|---|
| **Hostname/IP**, **Port** | `host`, `port` | The broker. The port defaults to 1883. |
| **Protocol** | `protocol` | `mqtt` or `tcp` for plain TCP, `mqtts` or `tls` for TLS, `ws` or `wss` for a WebSocket on the path `/`. Default `mqtt`. |
| **Client ID** | `clientId` | The MQTT client ID. Left blank, the driver makes one up, `NO-ID-<uuid>`, when it starts, and keeps it across reconnects. |
| **Username**, **Password** | `username`, `password` | Sent only when the username is set. |
| **Clean Session** | `cleanSession` | Default true. |
| **Keep Alive Interval (sec)** | `keepAlive` | Default 60, 0 for none. |
| **Use SSL?** | `useSSL` | Ignored. **Protocol** decides whether TLS is used. |

Over TLS, the driver checks the broker's certificate against the system's CA certificates. A broker with a self-signed certificate is refused unless `SSL_CERT_FILE` names a CA file that signs the broker's certificate.

Set the connection's **Payload Format** to the format the device publishes in: JSON, XML, Delimited String or Buffer. Set each metric's path, in the field the Admin labels **JSON Path**, to the place of the value in the message. For JSON, the path is a JSONPath such as `$.data.temperature`.

The connection reports `UP` once connected, `AUTH` if the broker refuses the username or password, and `CONN` if the broker cannot be reached or the connection drops. The driver tries again every 10 seconds and subscribes again when it reconnects. The Edge Agent marks the connection's devices offline while the status is not `UP`.

### Addresses

An address is an MQTT topic filter, wildcards included, typed into the field the Admin labels **Topic**. The driver subscribes to each address once, at QoS 0, and logs and leaves out an empty address or one that is not a valid filter.

Each message goes to the Edge Agent under its own topic and reaches the metrics whose address is exactly that topic. A metric with a wildcard address, such as `device/+/data`, subscribes the driver to all matching topics. The wildcard metric never gets a value itself, because the Edge Agent looks each message up by its topic. Give each metric the exact topic it reads.

Messages reach the Edge Agent in the order the broker sent them. The driver's link to the Edge Agent carries at most 16 MiB less 64 KiB, and the driver drops a larger message with a warning. If the Edge Agent falls behind, the driver holds at most 16 MiB of messages for the Edge Agent. Past that limit, the driver stops reading from the broker until the Edge Agent catches up, and the broker holds or drops messages as it would for any slow client.

### Writes

The driver takes typed writes. A write publishes the value as text, such as `21.5`, `true` or `on`, to the address's topic at QoS 0, not retained. The driver reports the write as written once the MQTT client has taken the message.

The payload is the value alone, whatever the connection's payload format and the metric's path, so this driver cannot write to a device that expects a JSON object.

### Edge Scout: scanning a broker

From the **Addresses** panel on the device page, an operator can ask the driver to list the topics a broker carries, so the operator can pick addresses instead of typing them. The driver scans only when the Edge Agent offers [scouting](../docs/reference/edge-driver-protocol.md#scouting).

A scan opens a second connection to the broker, with the same host, TLS and credentials as the driver's own. The scan's connection has its own client ID, a clean session and no will. During the scan, the driver's own session carries on passing data to the Edge Agent, unless the broker sets the client ID from the login, as [Brokers that set the client ID from the login](#brokers-that-set-the-client-id-from-the-login) describes.

The scan's client ID is the driver's client ID followed by `-scout-` and 6 random hex digits. If that ID would be longer than 23 characters, the scan uses `fpscout-` and 12 random hex digits instead. The scan subscribes at QoS 0, listens for its window, lists what it heard and disconnects.

| Option | Meaning |
|---|---|
| `filters` | The topic filters to listen on, default `["#"]`, at most 32 |
| `seconds` | How long to listen, default 10, at most 120 |
| `inspect_bytes` | Payloads up to this size are inspected, default 65536, at most 1 MiB, 0 for none |
| `json_leaves` | List the leaves of JSON payloads, default true |
| `client_id` | The scan's own client ID, for a broker that only accepts known IDs. It cannot be the driver's own |

A scan leaves out topics that start with `$`, such as `$SYS/...`, unless a filter starts with `$`. A bad option ends the scan with `OPTIONS`.

What a scan lists:

- A folder for each topic level, with the id `a/b/`. Scanning a folder on its own listens on `a/b/#` and lists only what is under the folder.
- A value for each topic, with the id and address `a/b` and no path. `detail` has `count` (messages heard), `rate_hz` (live messages a second), `retained` and `format` (`json`, `text`, `xml`, `binary`, `empty` or `mixed`). A topic that also has child topics is both a value `a/b` and a folder `a/b/`. A topic whose name ends in `/` is the folder of the level before it, so the scan lists that topic as one item, a value with children.
- A value for each leaf of a JSON payload, as a child of its topic, with the topic as its address and the JSONPath as its path, such as `$.speed` or `$.data[0].value`. The id is the topic, a NUL character, then the path. At most 200 leaves per topic and 8 levels of nesting are listed. A key with a quote, bracket or other character the Edge Agent's JSONPath could misread is left out.
- A type for each value: `Int64` when every sample was a whole number, `Double` when every sample was a number, else `Boolean` or `String`, and none when the samples were mixed, objects or binary.

How a scan keeps its load down:

- Each topic's first 16 messages are inspected, and later ones only counted. A scan inspects at most 32 MiB of payload in all.
- Retained messages, which arrive in a burst after the subscription, are inspected in full within those limits. Above 5,000 live messages a second, the scan stops inspecting payloads for the rest of its window and only records topics.
- The scan stops listening at the item cap and ends truncated with the reason `items`. A topic deeper than the depth cap gives its deepest listed folder `more: true`, and the scan ends truncated with the reason `depth`.
- The scan keeps up to 5 seconds of the Edge Agent's time limit to send what it found, so the listening window may be shorter than asked.

An MQTT scan is never complete, because a topic that was quiet during the window is missing from the scan but not gone from the broker. The Admin never calls a topic missing because a scan did not hear the topic.

#### Brokers that restrict what the driver may read

Brokers differ in how they answer a subscription the client may not make. These results come from mosquitto 2.0.21 and 2.1.4:

- With an `acl_file`, mosquitto grants every subscription, even to `#` or to a filter a `topic deny` line covers, and then leaves out the messages the client may not read. A scan under a narrow ACL therefore finds fewer topics and cannot tell that it did.
- With the dynamic security plugin, mosquitto checks the filter itself and answers the SUBACK with a failure for a filter the client may not subscribe to.

If the broker refuses some filters, the scan carries on with the rest and ends truncated with the reason `partial_access`. If the broker refuses every filter, the scan ends with `AUTH` and the message "The broker refused every filter. Give narrower filters." In that case, give filters the driver's user may read, such as `plant/#` in place of `#`. A broker that refuses the scan's connection gives `AUTH`, and a broker that cannot be reached gives `CONN`.

#### Brokers that set the client ID from the login

Do not scan a broker that replaces the client ID with the user name. mosquitto does so with `use_username_as_clientid true`, and for certificate logins with `use_identity_as_username` as well. The scan logs in as the driver does, so the broker gives the scan the driver's client ID and drops the driver's connection. The `client_id` option cannot help, because the broker ignores it.

To catch this case, the scan watches the driver's own connection. If the driver's connection drops during a scan, the scan stops at once and ends with `CONN` and a message that names the setting. The driver then reconnects once and carries on collecting data.

On such a broker, turn the setting off for the driver's user or do not scan. A broker with a limit on connections per user may also refuse the scan's connection, and the scan then ends with `CONN` or `AUTH`.

### Edge Scout: live values

Because MQTT has no way to read a topic's current value, the driver subscribes to the topics on screen in the Edge Scout panel, on its own connection, the one it collects data with. The driver answers each read with the last message it holds for each topic: the payload as text, cut at 1024 characters, with `ts` set to when the message arrived.

A topic not heard from yet answers `No message yet`, and a payload that is not UTF-8 answers `Binary payload of N bytes`. A read waits up to a second for the first message on a topic it has only now subscribed to, so a retained message answers the first read.

The driver keeps live values out of the way of the data:

- The driver never subscribes again to a topic the address map already has, so the broker does not send that topic's retained message to the Edge Agent a second time. Such a topic answers `No message yet` until its next message arrives.
- Messages on a topic that only a read wants are kept for the read and never passed to the Edge Agent.
- The driver unsubscribes from a read's topic 60 seconds after the last read that asked for the topic, and never unsubscribes from a topic the address map has. A new address map that drops a topic a read still wants leaves the topic subscribed until then. The driver sends subscriptions from the address map and from reads in one order, under one lock, so they cannot overtake each other.
- The driver refuses a read of a filter with `+` or `#`, because such a read could subscribe the data connection to the whole broker.
- With **Clean Session** off, the broker keeps subscriptions across connections, so the driver unsubscribes from read-only topics when it closes the connection, or straight after it reconnects when the connection was lost.

## Develop

[Writing a Rust driver](../docs/development/rust-drivers.md) covers the build, CI and publishing steps. The MQTT driver is laid out like [`edge-test-rs`](../edge-test-rs/README.md):

```text
src/main.rs        logging and Driver::run, nothing else
src/lib.rs         the crate root, so the tests can reach the parts
src/config.rs      the connection details, with unit tests
src/topics.rs      which filters to subscribe to, with unit tests
src/write.rs       the payload for a write, with unit tests
src/survey.rs      what a scan heard, turned into scout items, with unit tests
src/scout.rs       a scan's own connection to the broker
src/live.rs        live values on the driver's own connection, with unit tests
src/handler.rs     the rs-edge-driver Handler: the broker connection
tests/driver.rs    the driver between a fake Edge Agent and a fake broker
tests/scout.rs     scans between a fake Edge Agent and a fake broker
tests/live.rs      live values between a fake Edge Agent and a fake broker
tests/mosquitto.rs the driver against a real mosquitto, with passwords
tests/scout_mosquitto.rs  scans against a real mosquitto, with and without ACLs
tests/live_mosquitto.rs   live values against a real mosquitto
tests/tls.rs       the driver against mosquitto over TLS
```

To build the image, from the top of the repository:

```sh
docker buildx build --build-context lib=lib -t edge-mqtt:dev --load edge-mqtt
```

## Test

```sh
cargo test
```

The mosquitto tests need `mosquitto`, `mosquitto_passwd` and `openssl` on the `PATH`. The scan tests also need mosquitto's dynamic security plugin, which the Debian and Ubuntu packages include. Without them, the tests are skipped with a note, unless `EDGE_MQTT_MOSQUITTO=1` is set, as it is in CI. The scan tests check every message against the schemas in `lib/edge-scout-schemas`.

In CI, `.github/workflows/rust.yaml` runs formatting, lint and tests. `.github/workflows/split-driver-golden.yaml` runs the tests with mosquitto, then runs the golden-output harness in `acs-edge/tests/golden`. The harness runs the real Edge Agent with this driver, and requires the same Sparkplug output as the MQTT connection built into Edge Agents before ACS 7, from recorded runs.

To run the harness yourself on Linux, first run `npm install --save=false --install-links` in `acs-edge` and `npm ci` in `lib/js-edge-driver`. Then, from `acs-edge`:

```sh
cargo build --release --manifest-path ../edge-mqtt/Cargo.toml
GOLDEN_DRIVER=../edge-mqtt/target/release/driver GOLDEN_PROTOCOL=MQTT npx jest tests/golden -t "split driver"
```

## Troubleshooting

| What you see | What to check |
|---|---|
| The connection reports `AUTH` | The username and password, and that the broker allows the client ID. |
| The connection reports `CONN` over TLS | The broker's certificate is signed by a CA the driver trusts. A self-signed certificate needs `SSL_CERT_FILE`. |
| A metric never gets a value | The metric's address is the exact topic, with no `+` or `#`, and its path matches the payload format. |
| The driver's connection drops whenever someone scans | The broker sets the client ID from the login, which [Brokers that set the client ID from the login](#brokers-that-set-the-client-id-from-the-login) covers. |

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase. If the connection name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long, the driver id is the connection name. Otherwise the driver id is the name in lowercase, with a hyphen for each run of other characters and the first 8 hex digits of the connection's UUID on the end. A connection named `Line 1 PLC`, for example, gets a driver id such as `line-1-plc-1a2b3c4d`.

To read the log, run these commands on the edge host as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver
- [Scan device addresses](../docs/guides/edge/scan-device-addresses.md) and the [Edge Scout driver notes](../docs/guides/edge/scan-device-addresses-driver-notes.md#edge-mqtt)

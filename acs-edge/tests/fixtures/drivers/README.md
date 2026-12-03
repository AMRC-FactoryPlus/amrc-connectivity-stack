# Driver fixtures

A driver fixture is a saved Edge Agent connection plus the input its device sends over time, in a form a test can replay. The [golden-output harness](../../golden/README.md) feeds a fixture through a split driver and compares the Sparkplug output with a recording of the built-in connection the driver replaced. The mocks of the [split-driver cluster rig](../../rig/README.md) replay fixtures as fake devices.

The `tests/fixtures/drivers` directory holds the fixture format, a generator that builds fixtures from a real connection config, and a few small anonymised samples that CI checks. Fixtures built from real configs hold real hostnames, topics and device names, so they are kept outside this repository and must never be committed here.

## Layout

One directory per fixture:

```text
<fixture>/
  fixture.json      what the fixture is and what it exercises
  connection.json   the Edge Agent connection config
  events.jsonl      the device input, one event per line, in time order
```

`read_fixture()` and `write_fixture()` in `fixture.ts` read and write a fixture directory.

### fixture.json

| Field | Meaning |
|---|---|
| `format`, `version` | Always `"acs-driver-fixture"` and `1`. |
| `name`, `agent` | The connection name and the Edge Agent it came from. |
| `protocol` | The connection type: `"OPC UA"`, `"MQTT"`, `"REST"` or `"UDP"`. |
| `payloadFormat`, `delimiter` | How the Edge Agent parses each payload, as the agent resolves them (`delimiter` is `""` when the config has none). |
| `source` | `"synthetic"` (made by the generator) or `"recorded"` (real responses). |
| `seed` | The generator seed. The same config and seed give the same fixture. |
| `duration_ms` | How much time the events cover. |
| `interval_ms` | The MQTT publish interval per topic, or the REST or OPC UA poll interval. |
| `features` | Tags for what the fixture exercises, such as `jsonpath:filter`, `xpath:contains`, `delimited:whole-payload`, `opcua:security:SignAndEncrypt/Basic256Sha256` and `type:Double`. |
| `counts` | Devices, all metrics, read metrics, addresses, events and payload bytes. |
| `findings` | Metrics the fixture cannot drive, and why, as [Findings](#findings) describes. |

### connection.json

`connection.json` holds one `deviceConnections[]` entry from the Edge Agent config (`App.EdgeAgentConfig`), with `devices[].tags[]` as the config holds them. Passwords are `REDACTED`. To load the entry the way the agent does, wrap it as `{deviceConnections: [connection]}` and pass it to `reHashConf()`.

### events.jsonl

Each line of `events.jsonl` is one event, and `t` is the event's time in milliseconds from the start of the fixture. Replay can scale time to run faster or slower.

An MQTT event is a message the broker delivers at `t`.

```json
{"t": 10, "type": "mqtt", "topic": "sample/topic_03", "payload": "{\"set\":{\"datapoints\":[...]}}"}
```

`payload` is UTF-8 text unless `"encoding": "base64"` is set. The built-in connection handed the agent `{[topic]: Buffer}`.

A REST event is the response that a `GET` of `path` returns from `t` until the next event for the same path.

```json
{"t": 0, "type": "http", "path": "/resource_01", "status": 200, "content_type": "application/xml", "body": "<?xml ...>"}
```

`path` is the metric address exactly as configured, so the request URL is `baseURL + path`. A stub server answers each request with the latest event for that path at or before the current fixture time. The built-in connection handed the agent the body as axios gives it: a parsed object for a JSON content type and a string otherwise. `event_payload()` does the same.

A UDP event is a datagram sent to the connection's port at `t`.

```json
{"t": 49, "type": "udp", "payload": "AAAC/xiAUUND...", "encoding": "base64"}
```

`payload` is UTF-8 text unless `"encoding": "base64"` is set, as for MQTT. A datagram has no address of its own. The built-in connection handed the agent every datagram as `{"": Buffer}`, so only metrics whose address is the empty string read a datagram.

An OPC UA event lists the node values that change at `t`.

```json
{"t": 0, "type": "opcua", "values": {"ns=2;s=Sample/Node_01": {"dataType": "Double", "value": 131.15}}}
```

The first event lists every node, so the first event also gives the node set and data types a test server needs. Later events list only nodes whose value changed, as a subscription reports them. `dataType` is the OPC UA type the Edge Agent maps the metric's Sparkplug type to (`OPCUADataType` in `typeHandler.ts`). A `DateTime` value is an ISO 8601 string. The built-in connection handed the agent `{[nodeId.toString()]: value}` without parsing.

## The generator

The generator reads a connection config and writes a fixture. For every metric the agent reads (an address and a `GET` method), the generator builds payloads in which the metric's path points at a value of the metric's type:

- JSON: `$`, `.key`, `['key']`, `[n]` and `[?(@.field == 'value')]` are turned back into the objects and arrays they select. A metric with no path gets `{"value": ...}`, which is what the agent reads in that case.
- XML: absolute and `//` steps, `*`, `[@attr='v']`, `[Name='v']`, `[Name[contains(text(),'v')]]` and a final `text()`, `node()` or `@attr` are turned back into elements. An element only selected by `*` is named after its id attribute (`componentId` gives `<Component>`).
- Delimited string: the payload is the value itself, or the fields joined by the delimiter when paths are field indexes.
- Buffer: each path is a byte offset and the value is written there with the metric's endianness (`FloatBE`, `Int16LE`). A Boolean is `offset:bit`. A String runs from its offset to the end, so the String must come last. 64-bit integers are not synthesised, because the agent reads them as BigInt.
- UDP: one datagram per `--mqtt-interval`, built for the metrics with the empty address. A metric with any other address is a finding, because the built-in connection never gave it a value.
- OPC UA: one node per node id, with the data type the agent maps the metric's type to.

Values change over time:

- Analogue values follow a sine wave with noise, inside the metric's engineering range if it has one.
- Counts step up and down.
- Booleans and strings change now and then.

`Float` values are exact 32-bit floats so they survive Sparkplug encoding. MQTT topics publish every second by default, and REST and OPC UA values change at the connection's poll interval.

The generator then reads each payload back with the Edge Agent's own code. `reHashConf()` and the `Metrics` index build the metrics, and `parseValueFromPayload()` reads each value, as `Device._handleData()` does. A metric only counts as covered if the parser returns the value the payload was built to hold.

### Run the generator

The generator imports the agent's TypeScript, so compile the generator first. From `acs-edge`:

```sh
npx tsc -p tests/fixtures/drivers
node --no-warnings --es-module-specifier-resolution=node \
    build/driver-fixtures/tests/fixtures/drivers/generate.js \
    synth <config.json> <out-dir> [options]
```

`<config.json>` is `{"agent": ..., "connection": <deviceConnections entry>}`, or a bare connection.

| Command | Does |
|---|---|
| `synth` | Synthesise a fixture for a real config. |
| `sample` | Pick up to `--max-metrics` metrics that resolve, covering each kind of path and type, rename every host, device, topic, node id and metric, and synthesise a fixture for that. Needs `--kind`. The samples here were made with `sample`, apart from the UDP ones described below. |
| `record` | Poll each address of a REST connection `--polls` times at its poll interval and save the real responses. `record` refuses connections that need credentials, so only use it on public APIs. |

| Option | Default | |
|---|---|---|
| `--duration <ms>` | 600000 | Time the events cover. |
| `--mqtt-interval <ms>` | 1000 | MQTT publish interval per topic. |
| `--seed <n>` | 1 | Changes every value. |
| `--verify-events <n>` | 50 | Events per address read back for `synth`. `sample` reads back every event. |
| `--max-metrics <n>` | 12 | Size of a sample. |
| `--kind <name>` | | Sample name: `opcua` and `mqtt-*` pick the address style. |
| `--polls <n>` | 3 | Polls for `record`. |

No UDP connection was configured anywhere to sample from, so the three `udp-*` samples were made with `synth` from made-up configs. Each made-up config is the sample's `connection.json`. To make the UDP samples again:

```sh
node --no-warnings --es-module-specifier-resolution=node \
    build/driver-fixtures/tests/fixtures/drivers/generate.js \
    synth tests/fixtures/drivers/samples/udp-json/connection.json <out-dir> \
    --duration 5000 --mqtt-interval 100
```

### Findings

A **finding** is a metric the fixture cannot drive. Each finding names the device, metric, address, path and problem. Most findings are problems with the real config, which no device input can fix:

- A path the parser cannot satisfy, for example a delimited-string path on a connection with no delimiter. With no delimiter, the agent uses the path to index into the payload text.
- A value read back wrong, for example from an XPath ending in `/@attr`, which makes the agent publish the attribute's markup (` attr="value"`) instead of its value.
- An OPC UA node id that does not round-trip. The agent keys values by `nodeId.toString()`, so a node id written differently in the config is never matched.

The other findings are limits of the generator, such as a JSONPath wildcard or an XPath function it cannot invert, or a type it does not synthesise. The generator prints every finding and saves the findings in `fixture.json`.

## Samples

`samples/` holds one small fixture of each kind, cut down from real connections with every host, device, topic, node id and metric renamed. Paths and types are kept. `samples.test.ts` checks that every metric in each sample resolves with the agent's parser.

| Sample | Exercises |
|---|---|
| `opcua` | OPC UA, `SignAndEncrypt` with credentials, several types and byte orders |
| `opcua-types` | OPC UA with no security, 14 metrics across nine Sparkplug types, payload format "Defined by Protocol" |
| `mqtt-json` | MQTT JSON, `$.value` and `[?(@.name=='...')]` filters, many metrics per topic |
| `mqtt-delimited` | MQTT delimited string with no delimiter (the whole payload is the value), two devices reading one topic |
| `mqtt-xml` | MQTT XML, `//*[@attr='v']` steps (made with `synth` from a made-up config) |
| `mqtt-buffer` | MQTT Buffer, both byte orders, bits and a trailing string (made with `synth` from a made-up config) |
| `rest-json` | REST JSON, array indexes and filters |
| `rest-xml` | REST XML in MTConnect style, `//*[@attr='v']` steps |
| `rest-xml-contains` | REST XML with `[Name[contains(text(),'...')]]` predicates |
| `udp-buffer` | UDP Buffer, both byte orders, bits and a string, two devices on one datagram (made with `synth`) |
| `udp-delimited` | UDP delimited string with a comma delimiter, two devices on one datagram (made with `synth`) |
| `udp-json` | UDP JSON with array indexes, two devices on one datagram (made with `synth`) |

## What synthetic input cannot prove

A synthetic fixture shows that a driver turns the same input into the same Sparkplug output as the built-in connection did. Synthetic input cannot show:

- Real device timing: bursts, slow or late responses, message order across topics, real MQTT rates and how often OPC UA values change. The intervals here are defaults.
- Real payloads: fields the config doesn't read, real sizes, number formatting, odd characters, and endpoints that leave fields out, such as a public API that returns a forecast and no actual value for some of its endpoints. Only a fixture made with `record` from the real endpoint shows these.
- Server quirks: what an OPC UA server really reports for a node's data type, status codes, browse names, session limits, reconnects, HTTP errors and redirects, and broker behaviour such as retained messages.
- Security: OPC UA certificates and policies (`SignAndEncrypt`, Basic256Sha256, Aes128_Sha256), user credentials, MQTT over TLS and HTTP Basic auth. The fixtures record which of these a connection uses, so a driver test knows to cover it, but nothing here runs a handshake.

Before you rely on a driver on site, check each of these against a live device or server.

# Simulator driver (edge-sim)

The Simulator driver replays **cassettes**, JSON recordings of a device's behaviour, into ACS as if the device were really running. It is for demonstrations and testing: the rest of ACS cannot tell a cassette from a real machine, so Sparkplug, the historian, datasets and i3X all behave as they do with live data.

| | |
|---|---|
| Type | Edge driver |
| Status | Stable |
| Language | JavaScript, on [`lib/js-edge-driver`](../lib/js-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-sim` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **Simulator** |

## What the simulator driver does

Each device on a Simulator connection has a cassette player. The player loads a cassette from ConfigDB, then plays its samples to the Edge Agent, each stamped with the time it would have happened. The full format and transport reference is [Cassette format](docs/cassette-format.md). In short:

- A cassette stores channels (tag paths) and sparse samples as `[offset_ms, channel, value]`, with offsets from the start of the recording and never absolute times.
- Playback is described by a start time and a rate, both parameters of the Play command. The start time defaults to now, and every sample is stamped with the start time plus its offset. The rate (up to 100x) sets how fast samples are sent and never changes their stamps, so data played fast looks the same as a real-time run. At rates above 1x the stamps run ahead of the wall clock.
- The player is controlled by writes to `player:*` addresses, which reach the driver as authorised Factory+ commands through Command Escalation and the Edge Agent. Service-setup registers the **Control simulator player** permission and its command definition, and an administrator grants it to principals per deployment.
- Cassettes are ConfigDB entries, loaded by UUID with `player:load`. The driver holds no credentials. It asks the Edge Agent for a cassette over the driver protocol (`req/cassette` and `rsp/cassette`), and the agent fetches it from ConfigDB.

In the Admin, **Edge > Cassettes** shows a deck for each device on a connection that uses the Simulator driver, with controls to load, play, pause, stop, seek and change the rate, and a library of stored cassettes with an **Upload cassette** dialog. No cassette ships with ACS.

## Configuration

The driver has no settings on the connection form. It reads the standard driver environment variables, which the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE` (see [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication)).

| Variable | Default | Meaning |
|---|---|---|
| `CASSETTE_DIR` | Not set | For development only. A directory of `<uuid>.json` cassette files that the driver reads before it asks the Edge Agent, so it can run without a cluster. The chart does not set it. |

Cassettes are large for ConfigDB entries, and ConfigDB's request body limit is `configdb.bodyLimit` in the ACS chart, `100kb` by default. An installation that stores cassettes must raise it (for example to `2mb`), or storing a cassette fails with HTTP 413.

## Interfaces

- No southbound connection. The connection status goes `UP` as soon as the driver has its configuration.
- Edge Agent driver protocol over the Edge Agent's driver broker: `data` for samples and player state, `cmd` for player controls, `req/cassette` and `rsp/cassette` to fetch a cassette, and `scout` for Edge Scout.
- Service-setup loads `acs-service-setup/dumps/edge-sim.yaml`, which registers the driver definition, the **Cassette** class, the **Cassette recording** application that holds each cassette, and the **Control simulator player** permission with its command definition (metrics `Player_Controls/Load`, `Eject`, `Play`, `Pause`, `Stop`, `Seek` and `Rate`).

## Driver connection and addresses

Set the connection's **Payload Format** to **JSON**.

An address is either a cassette channel path, such as `Axes/X/Base_Axis/Load`, or a `player:` address. The driver sends each channel sample as `{"value": ..., "timestamp": ...}`, so each metric's path, in the field the Admin labels **JSON Path**, is normally `$.value`.

The `player:` addresses are listed in [Cassette format](docs/cassette-format.md#transport-control). The controls (`player:load`, `player:play` and the others) are writable, and the state addresses (`player:status`, `player:position` and the others) are read-only.

### Edge Scout

A scan, from the **Addresses** panel on the device page, lists:

- every channel of the loaded cassette, with its path as both the id and the address, `$.value` as the path, and the channel's `type` (without its byte order) and `engUnit`. Each `/` in a path makes a folder, whose id is the path up to and including that `/`, such as `Axes/X/`.
- the player's addresses, in a folder `player:`. The controls are writable and the state addresses are read-only.

With no cassette loaded the scan finds nothing, and it is complete, so the Admin asks the operator to load a cassette first. With samples turned on, each channel's sample is its value at the player's position. The scan takes no options.

The driver also answers live value reads. A channel reads the value the cassette is playing for it at the player's position, stamped as the player stamps that sample, and a readable `player:` address reads the player's state. A channel with nothing played yet reads null.

## Develop

The shared setup is in the [contributor tutorial](../docs/development/README.md). From this directory:

```sh
npm ci --install-links
npm test
docker buildx build --build-context lib=../lib -t edge-sim:dev --load .
```

`lib/scout.js` is the reference Edge Scout implementation for JavaScript drivers.

`tools/generate-cnc-cassette.js` builds a repeatable five-minute, 1 Hz CNC machining cycle cassette from a CNC origin map CSV:

```sh
node tools/generate-cnc-cassette.js path/to/origin-map.csv > cassettes/cnc-op10.json
```

Generated cassettes are not kept in Git. Upload them in the Admin, under **Edge > Cassettes**, or serve them with `CASSETTE_DIR`.

## Test

`npm test` runs `node --test test/*.js`. The scouting tests check every message against the schemas in `lib/edge-scout-schemas`, which they read by relative path, so run them from a full checkout. CI runs the tests in `.github/workflows/edge-js-drivers.yaml`.

## Related

- [Cassette format](docs/cassette-format.md), the file format and the player's addresses
- [Drivers](../docs/reference/drivers.md), the list of every driver
- [Edge Scout driver notes](../docs/guides/edge/scan-device-addresses-driver-notes.md#edge-sim)
- [Edge Scout for drivers](../docs/development/edge-scout-for-drivers.md), for driver authors

# Cassette format (v1)

A cassette is a recording of a device's behaviour that the [Simulator driver](../README.md) (`edge-sim`) replays into ACS as if the device were really running. Writes to the driver's `player:` addresses control playback.

A cassette is a single JSON document. ConfigDB normally stores the cassette under the **Cassette recording** application (`844c9d80-97ab-4ffc-918c-f4e529411108`), and the `player:load` command loads the cassette into the driver by UUID.

## Design rules

- A cassette stores each sample's offset in milliseconds from the start of the recording, and never stores wall-clock timestamps. Offsets make playback repeatable: the same cassette can be played today, tomorrow, or on a timeline in the future, and always produces the same shape of data.
- The stamps come from the Play command. At playback, every sample is stamped `start_time + offset`, where `start_time` is an optional parameter of Play that defaults to the moment Play is received. The playback rate (up to 100x) changes how quickly samples are sent, never how they are stamped, so data played at speed looks the same as a real-time run.
- Samples are sparse. A sample only appears when a value changes (or when the recording wants to state the value again). Channels that never change can be recorded once at offset 0. Sparse samples follow the same report-by-exception behaviour as Sparkplug itself.

## Document structure

```json
{
  "cassette": {
    "name": "cnc-op10-rough-mill",
    "version": 1,
    "description": "Five-minute roughing cycle on a 3-axis CNC mill",
    "deviceSchema": "CNC",
    "duration_ms": 300000,
    "source": "generated"
  },
  "channels": [
    { "id": 0, "path": "Axes/X/Base_Axis/Position/Actual",
      "type": "DoubleLE", "engUnit": "mm" },
    { "id": 1, "path": "Spindles/S1/Act_Speed",
      "type": "DoubleLE", "engUnit": "rpm" },
    { "id": 2, "path": "Channels/C1/Act_Program_Status",
      "type": "String" }
  ],
  "samples": [
    [0, 2, "Idle"],
    [1000, 0, 12.001],
    [1000, 1, 3000.2]
  ]
}
```

### `cassette` (metadata)

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | A name for people to read. |
| `version` | yes | Format version. Always `1`. |
| `description` | no | Free text. |
| `deviceSchema` | no | The Factory+ schema the channel paths follow. For information only, because the device's origin map sets the real types. |
| `duration_ms` | no | Total length. Defaults to the last sample's offset. Playback ends when the position reaches it. |
| `source` | no | Where the recording came from (`generated`, `recorded` and so on). |
| `uuid` | no | Filled in from the ConfigDB object UUID when the cassette is loaded. |

### `channels`

Each channel maps a small integer `id` (used in `samples` to keep the file compact) to a `path`. The path is the driver address that the Edge Agent subscribes to for the matching metric, and by convention the path is the metric's tag path from the device's schema, such as `Axes/X/Base_Axis/Load`. `type` and `engUnit` are for information, and Edge Scout shows them when it lists the channels.

### `samples`

`samples` is an array of `[offset_ms, channel_id, value]` triples, which must be sorted by offset, smallest first, because the driver refuses to load a cassette whose samples are out of order. Values are plain JSON values (number, string or boolean). Several channels may share an offset. The driver sends each sample to the Edge Agent as a JSON payload:

```json
{ "value": 12.001, "timestamp": 1755518400000, "simulated": true, "run_id": "…" }
```

`timestamp` is the stamp `start_time + offset_ms`. `simulated` marks every payload from this driver. `run_id` is a UUID made at each Play, so the data from one run can be found and removed. The Edge Agent reads the timestamp from the payload, so the stamped data flows through Sparkplug, the historian and datasets as live data would.

## Transport control

Writable metrics on the device drive the player, so every transport action is an authorised Factory+ command. The command travels as an NCMD to the Command Escalation service, which sends a DCMD to the Edge Agent. The Edge Agent passes the command to the driver. The Admin's **Edge > Cassettes** page sends these commands for you.

The command definition that service-setup registers for the **Control simulator player** permission names the metrics `Player_Controls/Load`, `Player_Controls/Eject`, `Player_Controls/Play`, `Player_Controls/Pause`, `Player_Controls/Stop`, `Player_Controls/Seek` and `Player_Controls/Rate`. Give the device's schema a `Player_Controls` folder with those metrics, and map each metric to one of the driver addresses below. The control addresses all start with `player:`, so they never clash with a channel path.

| Address | Write payload | Action |
|---|---|---|
| `player:load` | cassette UUID (string) | Fetch and load the cassette. |
| `player:eject` | anything | Unload. |
| `player:play` | empty, or `{"start_time": <ISO-8601 or ms>, "rate": <0-100>, "loop": true}` | Start or resume. `start_time` defaults to now. `rate` keeps its current value (initially 1). With `loop`, the cassette replays end to end and the stamp start moves on by the duration each pass, so stamps always increase. |
| `player:pause` | anything | Stop sending, and keep the position. |
| `player:stop` | anything | Stop sending, and rewind to 0. |
| `player:seek` | position in ms, or `{"position_ms": n}` | Jump to the position. Stamps stay `start_time + offset`, so seeking backwards sends earlier stamps again (the historian overwrites a point with the same series and timestamp). |
| `player:rate` | number 0 to 100 | Change the pace during play. 0 pauses. |

The driver reads a write's payload as JSON if it parses, or as a plain string if not. A command that fails is reported on `player:error`.

The driver publishes these read-only state addresses when they change:

| Address | Value |
|---|---|
| `player:status` | `EMPTY`, `LOADED`, `PLAYING`, `PAUSED` or `ENDED` |
| `player:cassette` | The loaded cassette's UUID, or empty |
| `player:position` | The position in ms, refreshed every second while playing |
| `player:rate_actual` | The rate, or 0 when not playing |
| `player:error` | The last command error |

## Storage and loading

Cassettes live in ConfigDB as entries of the **Cassette recording** application against objects of the **Cassette** class (`64139528-3dbf-4b34-afb5-3a71fc1c4f3b`), both registered by service-setup. The **Upload cassette** dialog under **Edge > Cassettes** in the Admin creates both from a `.json` file. `player:load` is the only way a cassette reaches the player. Switching cassettes is therefore always a command, and the connection's configuration has no place for a cassette.

The driver itself holds no credentials, so the driver asks the Edge Agent to fetch a cassette over the driver protocol. The driver publishes the UUID on `req/cassette`. The agent, which has the pod's Factory+ identity, reads the entry from ConfigDB and replies on `rsp/cassette` with either `{ uuid, cassette }` or `{ uuid, error }`.

Drivers get no general ConfigDB access from this exchange, because:

- The agent only fetches from the Cassette recording application.
- Service-setup grants the agent's role read on that application alone.
- The driver broker only lets a driver use the `req` and `rsp` topics for this exchange.

Nothing needs to be set up per deployment.

Cassettes are large for ConfigDB entries, and ConfigDB's request body limit, `configdb.bodyLimit` in the ACS chart, is `100kb` by default. An installation that stores cassettes needs the limit raised (for example to `2mb`) in its install values, or the upload fails with HTTP 413.

For development only, the `CASSETTE_DIR` environment variable names a local directory of `<uuid>.json` files, so the driver can run without a cluster or an Edge Agent. When `CASSETTE_DIR` is set, the driver looks there before it asks the agent.

## Timelines across several cassettes

A cassette knows nothing about other cassettes. To play coordinated timelines (machine 2 starts after machine 1 finishes, at any playback rate), the tool that plans the run works out each playback's `start_time` so that the stamps line up, and stamps its own records with the same times. The stamps agree because one planner sets them all. The players share no clock. At rates above 1x the stamps run ahead of the wall clock, so dashboards that show such a run must allow for data stamped in the future.

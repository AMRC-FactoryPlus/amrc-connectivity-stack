# Edge Scout design

> [!NOTE]
> **Status: built.** Address scanning shipped in ACS 7.6.0 (pull request #968), and live values in the same release (#970). This record explains the design and the reasons for it. For how to use the feature, and for the exact formats, use the pages below, which win where this record and they differ.

This design record is for contributors who work on Edge Scout in the Edge Agent, the driver libraries, the drivers, service-setup, the Files service or the Admin. Other pages cover the same feature for other readers:

- [Scan a device for addresses](../guides/edge/scan-device-addresses.md), the operator guide, with every panel state and message
- [Edge Scout driver notes](../guides/edge/scan-device-addresses-driver-notes.md), what each driver finds
- [Edge Scout for driver authors](../development/edge-scout-for-drivers.md), for driver authors in JS, Python and Rust
- [Edge Scout reference](../reference/edge-scout.md), the formats, codes, UUIDs, grants, settings and the Files `DELETE` route
- [Scouting](../reference/edge-driver-protocol.md#scouting) in the Edge Agent driver protocol, the normative protocol between the Edge Agent and a driver
- [Driver-supplied configuration UIs](../development/driver-custom-ui.md#contract-version-2-edge-scout), contract version 2

## Summary

Typing device addresses by hand is slow and error-prone, because each driver has its own address syntax and an operator has to find each address in the device's own tools first. Edge Scout asks a running driver to list the addresses its device offers, so an operator can pick addresses in the origin map editor instead of typing them. Every driver takes part through its driver library. A driver either implements scouting or answers that it cannot, and the Edge Agent can tell a driver built on an old library apart from both, so the Admin can always say why a scan is not available.

- **Trigger.** The Admin sends the node command `Node Control/Scout` through the Command Escalation service, the same route the Admin's Rebirth button uses.
- **Negotiation.** The Edge Agent adds a `features` key to the `addr` packet, and a driver subscribes to the `scout` topic only after it sees that key on the current MQTT session, so a new driver never touches a topic an old agent would refuse.
- **Protocol.** Requests go on `fpEdge1/<Conn>/scout` and the driver streams answers on `fpEdge1/<Conn>/found/<id>`.
- **Storage.** The agent writes each scan as a gzipped NDJSON snapshot to the Files service, in a File object it creates, and keeps a small per-connection status entry in ConfigDB that the Admin watches.
- **Editor.** A side panel shows the discovered tree beside the schema tree. The operator applies, drags or bulk-maps addresses onto metrics, and a re-scan shows what is new, changed, or missing from mapped metrics. Drivers with a custom UI pick addresses through version 2 of the driver custom UI contract.
- **Release.** The agent, the driver libraries, the drivers, service-setup, Files and the Admin ship together in one release, so there is no feature flag and scanning is on wherever that release runs. An agent and a driver from different releases still work together, as "Compatibility" describes.

## Decisions

1. **Where snapshots live.** In the Files service, which has a `DELETE` route for this. ConfigDB alone would cap a scan at a few hundred plain items under its 100kb body limit (`configdb.bodyLimit` in `deploy/values.yaml`), and Files without a delete route would leak every snapshot.
2. **Name.** The feature is "Edge Scout", and the verb in the Admin is "Scan". The Gateway Depot scout (`acs-gateway-depot/lib/depot.js`) is unrelated and keeps its name.
3. **Cross-agent writes.** ConfigDB checks `WriteConfig` against the app, not the object, so any Edge Agent can overwrite any connection's status entry. The design accepts that, and the Admin ignores an entry whose `node` is not the node that hosts the connection.
4. **Who may scan.** Administrators only, through `ACS.PermGroup.CmdEsc`. A narrower grant for edge engineers can be added later.
5. **One release.** The panel, pick, drag, diff, the panel states, bulk mapping and version 2 of the driver custom UI contract all shipped together. Version 2 lets a driver's own HTML UI, which runs in a sandboxed iframe in the metric pane, ask the Admin to open its address picker (`pick-address`), read discovered items (`scout-query`) and hear when a scan changes (`scout-changed`).
6. **Connections with no devices.** A scan needs at least one device on the connection. The Admin leaves a connection with no devices out of the agent config, so the agent never starts its driver and has nothing to ask. The Addresses panel lives in a device's origin map editor, so there is always a device by the time an operator can press Scan, and the "Not deployed" state covers a device that has not been saved and deployed yet.
7. **OPC UA Server object.** OPC UA scans skip the Server object (`i=2253`) by default and report namespace 0 as not checked, so mapped `CurrentTime` and `ServerStatus` metrics are never flagged as missing. The option `include_server` lists it.

## Goals and non-goals

Goals:

- One generic exchange for every driver, with a library default that answers "unsupported".
- Scans never stop data collection. Depth, item, time and size caps, pacing and cancellation are enforced in the library and again in the agent, and the agent's CPU and memory use during a scan is tested against the edge-agent chart's limits.
- Results of tens of thousands of items, kept after the scan, with re-scan of the whole connection or one branch.
- Selection inside the origin map editor and inside drivers with a custom HTML UI.
- Compatibility with old agents, old drivers, and drivers outside this repository, in both directions, including an agent rollback.

Non-goals:

- Changing the origin map without the operator, who still presses Save.
- Creating metrics the device schema does not define. "Turning addresses into metrics" means filling in schema metrics, or making `patternProperties` instances, which bulk mapping does through the CSV import path.
- Network discovery of devices, and scheduled or continuous scanning.

## Concepts and terms

- **Scan.** One run of scouting on one connection. Its id is a UUID, which is also the UUID of its snapshot File object. On the driver topics the id is that UUID without dashes, so it matches `\w+`.
- **Item.** One discovered entry, of kind `folder` (structure only) or `value` (can be bound to a metric). A value may also have children, as an MQTT topic has JSON leaves. An item's identity for binding is the pair (address, path), which maps exactly to a metric's `Address` and `Path`.
- **Item id.** A string the driver derives from the device alone, never from the scan's root, so the same node gets the same id in a full scan and in any branch scan. Each driver defines its id scheme.
- **Root.** Where a scan starts. Null means the device's natural top. A branch scan sets it, together with the `folder_id` of the folder it re-scans.
- **Exhaustive.** Whether the driver's discovery is complete by nature. An OPC UA browse is exhaustive within its caps. An MQTT listen never is, because a quiet topic is missing but not gone.
- **Excluded scope.** A part of the device the scan deliberately did not visit, such as the OPC UA Server object. The driver reports each one in its `end` message, so the Admin never calls an address under it missing.

A scan belongs to a **connection**, not a device, because the driver discovers on its southbound side. Every device on a connection, such as several devices on one MQTT broker, sees the same results.

## End-to-end flow

### First scan

1. The agent's `addr` packet carries `"features": {"scout": 1}` on every `READY`. A library that sees it subscribes to `fpEdge1/<Conn>/scout` for the current MQTT session.
2. The agent's broker sees the subscription, and the agent sends a hello on `scout`. The library answers on `found/hello` with `supported` true or false, and `reads` true or false. The agent keeps the answer in memory and writes it to the status entry only when it differs from what the entry holds, so a fleet restart writes nothing. If the driver has been `UP` for 10 s without subscribing, the agent records `"library"` in the same way. A request in the first 10 s, before the driver has subscribed, is refused with `NODRIVER`, because the driver may still subscribe.
3. The operator opens the Addresses panel in the origin map editor. The panel reads the status entry, whether the connection is in the agent's saved config, the node's online state (from the Directory until a birth or death arrives) and its NBIRTH, and sets options from the DriverDef `scout.options` schema, after which the operator presses **Scan**. The panel never asks the agent for a rebirth, because a rebirth republishes every device and opening a page must not cost that.
4. The Admin calls `CmdEsc.request_cmd` with the node address, name `Node Control/Scout`, type `String`, and `{"version":1,"op":"start","request":"<uuid>","connection":"<conn uuid>","root":null,"folder_id":null,"options":{...},"limits":{"samples":true}}`. The agent's defaults apply to the other limits. cmdesc checks the CmdDef permission and publishes the NCMD. cmdesc answers 200 once the NCMD is published, whether or not the node is up, so the Admin never treats that answer as acceptance.
5. The agent's NCMD handler hands the request to the `ScoutManager` (`acs-edge/lib/scout.ts`), which checks the request shape, checks the connection is deployed to this agent, clamps limits and checks concurrency. It then writes the scan fields with state `queued`, or writes only `last_request` with a refusal code and leaves the scan fields alone.
6. When a slot is free, the agent creates the snapshot File object, publishes `start` on `scout`, and writes state `running`. The scan UUID is in the status entry, as `scan` with state `queued`, before the object exists, so the service-setup sweep never deletes an object in flight.
7. The driver streams `found/<id>` messages: `accept`, `items` batches, `progress` at least every 5 s, and one `end`. The agent acknowledges each `items` message once it has handled it (see "Flow control"), validates each item, writes it as one NDJSON line into a gzip stream, and rewrites progress at most every 2 s, so the panel shows "Found 3,420 addresses, 41 s" and Stop.
8. On `end`, the agent uploads the gzip buffer to the Files service, writes state `done` with the new `current` and the old one as `previous`, and deletes the snapshot that dropped out.
9. The panel downloads the gzipped snapshot with its own authenticated client and hands the bytes to a Web Worker, which decompresses, parses, validates and indexes it, and the tree renders. The operator binds items to metrics, and nothing is written until Save.

### Re-scan, branch scan and cancel

- **Re-scan** runs the same steps with a new scan id. The panel keeps showing the current snapshot under a banner until the new one is ready, then shows the change bar.
- **Branch scan** sends `root` set to a folder's `root` and `folder_id` set to the folder's `id`. The agent streams the current snapshot, drops that folder and everything under it, adds the new items, and writes the result as a new snapshot. "Re-scan and diff semantics" has the exact rules.
- **Stop** sends `{"version":1,"op":"cancel","request":...,"connection":...}`. The agent publishes `{"op":"cancel","id":...}`, the library stops within 5 s and ends with `CANCELLED`, and the previous snapshot stays current. A scan still queued is ended by the agent itself, as `cancelled` with `CANCELLED`.
- **Two operators.** A second browser attaches to the running scan through the status entry. A second Scan press is refused with `BUSY` in `last_request`, which leaves the running scan's fields untouched, so both browsers keep the live scan.

## Protocol design

The normative text is the [Scouting](../reference/edge-driver-protocol.md#scouting) section of the driver protocol, and `lib/edge-scout-schemas` holds a JSON Schema for every message. This section explains the choices behind them.

### Advertising the feature

The `addr` packet has one extra key, and `version` stays 1:

```json
{"version": 1, "addrs": {}, "groups": {}, "features": {"scout": 1}}
```

This is safe on every agent and driver version, because the protocol requires drivers to accept and ignore unknown keys, all three libraries do, and the agent sends `addr` after `conf` on every `READY`, so the driver learns the feature before any scan can arrive.

Libraries read `features` first in their addr handling, before the handler check, the version check and address parsing. Otherwise a driver with a bad config or a bad address map would return early, never subscribe, and look like an old library.

The feature is remembered per MQTT session. A library clears its "feature seen" flag whenever it connects to the broker, and subscribes to `scout` from addr handling only, never from its connect handler. After an agent rollback, the driver reconnects, the older agent's `addr` has no `features` key, and the driver never asks for a topic the older ACL refuses.

A hello sent by the driver on `req/scout` was rejected, because the broker closes a driver's connection when it publishes or subscribes outside its ACL, and `req/\w+` and `rsp/\w+` only arrived in v6.8.0. An unconditional hello would put a new driver into a reconnect loop on every older agent.

`DriverBroker` takes an optional `acl` function in its options, used only by tests, so the end-to-end tests can run an older agent's ACL without a second copy of the broker.

### Messages and limits

The agent sends `hello`, `start`, `ack`, `cancel` and `read` on `scout`, and the driver answers with `hello`, `accept`, `items`, `progress`, `end` and `values` on `found/<id>`. Every driver message carries a `seq` that starts at 0 and goes up by 1 for each message of an id, so a gap, which QoS 0 can cause on a broken connection, ends the scan with `LOST`.

Items carry the address in the driver's canonical form, the form the driver's own printer produces from its parsed address, so the Admin can compare it with a metric's address. An item's `type` is a Sparkplug B type name without byte order (`Int16`, not `Int16BE`), because decoded-value drivers send JSON and byte order does not apply to them. When the Admin fills a metric's `Sparkplug_Type`, it uses the name itself if the metric schema's enum has it, and otherwise the `BE` and then the `LE` form.

A truncated scan is not an error. It ends with `truncated: true` and a reason (`items`, `depth`, `seconds`, `size` or `partial_access`), while cancellation is the error `CANCELLED`. An `end` carries either the result keys or an `error`, never both.

Defaults and ceilings are shared by the libraries and the agent:

| Limit | Default | Ceiling |
|---|---|---|
| items | 20,000 | 50,000 |
| depth | 8 | 32 |
| seconds | 120 | 600 |
| pace_ms | 20 | (minimum 0) |
| samples | false | |

### Flow control

The agent sends `window` 4 in every `start`. A driver that keeps to it repeats the window in its `accept` and then sends no `items` message while 4 of its `items` messages are unacknowledged, and the agent sends an `ack` after it has written each `items` message into the snapshot. Separately, the agent handles scan messages only while the whole process uses less than `SCOUT_CPU_SHARE` (default 60%) of its cgroup CPU limit. "Load on the Edge Agent" gives the reason for both.

### Compatibility

| Agent | Driver library | Result |
|---|---|---|
| Before 7.6.0 | Before 7.6.0 | Unchanged |
| Before 7.6.0 | 7.6.0 or later | No `features` key, so the library never subscribes. Nothing changes, including after a rollback from a newer agent |
| 7.6.0 or later | Before 7.6.0 | The driver never subscribes. Once it has been `UP` for 10 s, scans answer `LIBRARY` |
| 7.6.0 or later | 7.6.0 or later, driver not `UP` | Scans answer `NODRIVER` with the status |
| 7.6.0 or later | 7.6.0 or later, handler without scouting | Hello says `supported: false`. Scans answer `UNSUPPORTED` |
| 7.6.0 or later | 7.6.0 or later, scouting handler | Full exchange |

A breaking change later raises `features.scout` to 2. Libraries scout only when they recognise the value.

edge-opcua and edge-mqtt first shipped with ACS 7.0.0 and subscribe to `write/#` at connect, which agents before 7.0.0 refuse, so they never run on those agents whatever the scouting state.

## Driver library design

All three libraries handle the subscription gate, the hello, batching, `seq`, the window, the limits, pacing, a driver-side watchdog that ends the scan at `limits.seconds` even if the handler hangs, one scan at a time, cancel, cancel on a new `conf`, and turning a throw or panic into an `end` with `ERR`. A handler only produces items. The hello answer comes from the handler class, not a live handler, so a driver whose `conf` failed still answers correctly. A library that receives a second `start` while one is running answers it with `ERR`, which only a faulty agent can cause, because the agent allows one scan per connection and a new `conf` cancels a running scan.

- **JavaScript (`lib/js-edge-driver`).** A handler class sets `static scouts = true` and implements `async scout(req, out)`, following the opt-in pattern of `static typedWrites`. `out.add` resolves when the batch is queued, for back-pressure, and rejects with `ScoutStopped` once the scan has stopped, including at the item cap. The library drops items deeper than `limits.depth`, working depth out from each item's parent. A handler that has not returned 2 s after the scan stopped is left behind. `scout` is not put in `messageHandlers`, because the library subscribes to every key there on connect, before any addr arrives.
- **Python (`lib/py-edge-driver`).** A handler sets `scouts: ClassVar[bool] = True` and implements `async def scout(self, request, out)`. `ScoutSink` has `add`, `progress`, `pace`, `limits` and a `cancelled` `asyncio.Event`. A handler still running 2 s after a stop is cancelled. No Python driver lives in this repository.
- **Rust (`lib/rs-edge-driver`).** A handler sets `const SCOUTS: bool = true` and returns a `Scouter` from `scouter()`, which the library asks for after each successful connect, as it does for `poller()`. The scan runs on its own task without the handler's lock, so polls and writes carry on. `scouter()` returning `None` means the handler is not connected, so the library ends the scan with `CONN`. `add` waits while the publish queue is over half full, so scan output gives way to data. The library cannot see the device's structure, so a Rust scouter applies `limits.depth` itself. A scouter that has not stopped 3 s after a cancel or the time cap is aborted.

Every library has a test that sees the feature, then reconnects to a broker with an older agent's ACL that sends `addr` without `features`, and asserts that the driver is never disconnected.

## Driver implementations

### edge-opcua

The scouter shares the handler's OPC UA session and opens no second session, because many PLC servers have few session slots.

- **Root.** Defaults to Objects (`i=85`), which is browsed but not listed, so its children have `parent` null. When `root` is set, the root node is sent as the first item with `parent` null. A root that is not a NodeId, does not exist, or is not an Object or a Variable ends the scan with `OPTIONS`. The Server object (`i=2253`) is skipped unless the root is inside it or the option `include_server` is true. When it is skipped, the `end` message reports it in `excluded` with `prefixes: ["i="]`, because almost every namespace 0 node under Objects sits inside the Server object.
- **Options.** `include_server`, `expand_arrays` and `units`, all booleans. Unknown keys are logged and ignored.
- **Ids.** An item's `id` is its canonical NodeId string. Element items from `expand_arrays` use `<nodeid>[i]`.
- **Walk.** Breadth-first Browse over `HierarchicalReferences` (`i=33`), subtypes included, forward only, for Objects and Variables, with `requestedMaxReferencesPerNode` 1000. Variables are browsed as well as Objects, because their `HasProperty` and `HasComponent` children (EURange, EngineeringUnits) are hierarchical. BrowseNext follows every continuation point, and all outstanding points are released on cancel, timeout, cap or error. A BrowseNext that fails for a node gives that item `more: true` and makes the end `exhaustive: false`.
- **Visited set.** Keyed by the canonical NodeId string. A node reached by a second path is listed once, under the first parent, which also ends `Organizes` cycles. A branch scan can therefore list a node already listed elsewhere, and the agent's merge rule removes that duplicate.
- **Batching and pacing.** Nodes per Browse are min(`MaxNodesPerBrowse`, 50) and per Read min(`MaxNodesPerRead`, 100), read once from the server's OperationLimits. One request is in flight at a time, with `pace_ms` between requests. On `BadTooManyOperations` the batch halves and the pace doubles, from at least 20 ms up to 2 s, and never comes back down within a scan.
- **Attributes.** For each Variable: DataType, ValueRank, ArrayDimensions, UserAccessLevel and Description. Value only with `samples`, and EngineeringUnits only with the option `units`, which needs the variable's own browse, so a variable at the depth cap gets no unit.
- **Types.** Boolean, SByte to Int8, Byte to UInt8, Int16 to UInt64, Float, Double, String, DateTime and Guid to UUID. Enumerations map to Int32 and LocalizedText to String. A subtype of one of these gets its supertype's type, found by walking `HasSubtype` with a cache. Structures, ByteString and the rest get `type: null` with `detail.ua_type`. Arrays get `type: null`, `detail.dims` and `detail.ua_type`. With `expand_arrays`, arrays of up to 64 elements also get element items addressed `node[i]` or `node[i,j]`.
- **Address.** The canonical form the driver prints, so namespace 0 is written `i=2258`, never `ns=0;i=2258`. The Admin's `opcua` normaliser turns a metric's address into the same form before it compares. `detail.namespace_uri` records the namespace URI, because an `ns=` index can change when a server is rebuilt.
- **Caps.** Each request has the driver's 10 s request timeout. A node at the depth cap gets a small peek Browse and `more: true` if it has children. `BadUserAccessDenied` on a branch gives a folder with `detail.denied`, `more: true` and reason `partial_access`.
- **Failures.** Not connected or session lost gives `CONN`, with no automatic retry. A bad root or a bad option type gives `OPTIONS`.

### edge-mqtt

The scouter opens a second, short-lived client with the same host, TLS and credentials as the driver, a clean session, no will and QoS 0, so the driver's own session is never disturbed. Its client id is `<clientId>-scout-<6 hex>`, or `fpscout-<12 hex>` when that would pass 23 characters, unless the option `client_id` sets it.

- **Options.** `filters` (default `["#"]`, at most 32), `seconds` (default 10, 1 to 120), `inspect_bytes` (default 64 KiB, at most 1 MiB), `json_leaves` (default true) and `client_id`, which may not equal the driver's own. A value out of range is refused with `OPTIONS`, not clamped. A `root` replaces `filters`, and a `folder_id` must end in `/`. Topics starting with `$` are skipped unless a filter starting with `$` matches them.
- **Ids.** A folder for topic level `a/b` has id `a/b/`. A topic has id `a/b`. A JSON leaf has id `a/b`, a NUL character, then its JSONPath. A topic that carries messages and also has child topics therefore gets both a folder `a/b/` and a value `a/b`, and its children hang off the folder.
- **Items.** Each topic is a value with `address` set to the topic and `path` null. A folder's `root` is `a/b/#`, so a branch scan listens on that filter. `detail` holds the message count, rate, whether it was retained, and the payload format.
- **JSON.** For payloads up to `inspect_bytes`, each leaf becomes a child of the topic's value item, with the same `address` and a JSONPath `path`. A leaf's type is Int64 when every sample was an integer, else Double, then Boolean and String. Depth 8 and 200 leaves per topic. A key that the agent's JSONPath library could misread gets no leaf. Mixed kinds, objects, arrays, XML and binary get `type: null`, and `access` is always null.
- **Load.** Each topic's first 16 messages are inspected, and later ones only counted. Retained messages arrive in one burst after the SUBACK and are analysed in full, within `inspect_bytes`, the item cap and 32 MiB inspected per scan. Above 5,000 live messages a second the scouter keeps recording topics and stops payload analysis for the rest of the window.
- **Ending.** Listening starts at the SUBACK and lasts `seconds`, less up to 5 s kept back from the agent's time cap for sending. When the broker's SUBACK refuses some filters the scan ends with reason `partial_access`, and when it refuses every filter it ends with `AUTH`. A lost connection or no SUBACK within 10 s gives `CONN`.
- **Broker ACLs.** On mosquitto 2.0.21 and 2.1.4, an `acl_file` grants every SUBSCRIBE and silently filters delivery, so denied topics are absent and `partial_access` never happens. The dynamic security plugin refuses a filter the client may not subscribe to, so there `partial_access` and `AUTH` do happen.
- **Exhaustive** is always false.

### Every other driver

| Driver | Scouting |
|---|---|
| edge-test | A deterministic tree set by options (`size`, `depth`, `fail`, `hang`, `delay_ms`, `duplicates` and `after`). `SCOUT_UNSUPPORTED=1` selects a handler that cannot scan, for testing that answer |
| edge-test-rs | The same option names, but its own tree, `PANIC` as a `fail` value, and no `after`. The two trees differ, so their scans are not interchangeable |
| edge-sim | The loaded cassette's channels, with `/` making folders as for MQTT, and a player folder with the player's 12 addresses. An empty, exhaustive scan with no cassette loaded. No options |
| edge-ads, edge-bacnet, edge-focas, edge-ftp, edge-pathfindr, edge-rtde, edge-tplink-smartplug | `UNSUPPORTED`, from the library's default. Each could list addresses later (ADS symbol upload, BACnet `object-list`, FTP directory listings, Pathfindr's asset API) |
| edge-modbus, edge-rest, edge-udp, edge-openprotocol | `UNSUPPORTED` by design. The protocol has nothing to list |
| Drivers outside this repository | `LIBRARY` until rebuilt on a library from ACS 7.6.0 or later, then whatever they implement |

Every JS driver in the repository depends on `file:../lib/js-edge-driver` and is built with `lib/` as the `lib` build context, as the Rust drivers are with `lib/rs-edge-driver`, so each image carries the library of the same ACS release and no driver in the repository answers `LIBRARY`. Pinning a published npm version instead would need a library release published before each ACS release builds, which the release workflow does not order.

## Edge Agent design

- **`lib/devices/driver.ts`** adds `features: {scout: 1}` to the `addr` packet, keeps `found` messages out of the data-gathering flush so a scan does not split DDATA groups, and routes `found` to the `ScoutManager`. It tracks when the driver went `UP`, and emits a status change before sending a new `conf`, so a running scan's `cancel` reaches the driver first.
- **`lib/driverBroker.ts`** has the ACL entries, a map of the drivers that subscribed to their own `scout` topic, and the test-only `acl` option.
- **`lib/sparkplugNode.ts`** has the NBIRTH metric `Node Control/Scout` (String, `""`) and an NCMD case that parses the JSON and hands it on. Bad JSON, or JSON that is not an object, is logged and ignored.
- **`lib/translator.ts`** constructs the `ScoutManager` once the agent knows its UUID, and registers each driver connection that has a UUID, with a hash of its config as stored, before secrets are filled in. A failure to construct the manager is logged and the devices still run. On a reload, the translator stops the `ScoutManager` first, while the broker can still reach the drivers, so it cancels running scans and finishes their status writes.
- **`lib/scout.ts`, the `ScoutManager`.** It keeps a state machine per connection (idle, queued, running, saving) and:
  - allows `SCOUT_MAX_CONCURRENT` (default 1) scans per agent, one per connection, with a queue of 4
  - runs a 30 s silence timer and a deadline of `seconds` plus 15 s, which both send `cancel` and end the scan with `TIMEOUT`
  - validates every NCMD, message and item against the JSON Schemas in `lib/edge-scout-schemas` with validators compiled once at start-up (`lib/scout-schemas.ts`), detects `seq` gaps, and drops duplicate ids
  - cleans each item on its own: keys the item schema does not name are stripped, long strings are cut, and the item is then validated. An item whose `detail` is over 2 KiB keeps its other fields with `detail` null, so its address survives
  - enforces the item cap and the size caps itself as well as the driver. At a cap it sends `cancel`, and the scan is saved as `done` and truncated whatever end the driver sends after the cancel
  - streams items as NDJSON lines through gzip into an in-memory buffer, up to `SCOUT_MAX_BYTES` (default 32 MiB uncompressed) or `SCOUT_MAX_GZ_BYTES` (default 8 MiB compressed)
  - uploads the finished buffer, never a stream, because the service client retries once on a 401 by sending the request again and a stream would already be used up
  - for a branch scan, streams the current snapshot twice (`lib/scout-snapshot.ts`): once to build the map of ids to parents, then again to copy every line outside the replaced subtree, so it never holds the parsed snapshot
  - writes status entries one at a time in order, only when the entry changed, with progress throttled to one write every 2 s. Each entry is validated against `status.schema.json` and trimmed under 16 KiB. The agent never writes over an entry it could not read
  - on start-up, rewrites its connections' `queued` or `running` entries as `failed` with `INTERRUPTED`, and deletes the in-flight snapshot object. A driver disconnect, a status other than `UP`, or a new hello during a running scan does the same
- **Environment.** `SCOUT_MAX_CONCURRENT`, `SCOUT_MAX_BYTES`, `SCOUT_MAX_GZ_BYTES`, `SCOUT_CPU_SHARE` and `SCOUT_READ_INTERVAL_MS`, and `SCOUT_SCHEMA_DIR` for tests. There is no switch to turn scanning off, because everything ships in one release.
- **Logging.** Every state change and failure goes to stderr at the default level, not only to DEBUG.

## Values

The panel shows each value address's value in two ways.

**Value at scan.** The panel's `start` request sends `"limits": {"samples": true}`, so every scan records each value's `sample` (up to 256 characters) as it was during the scan. The panel shows it in grey, with the scan's time in its tooltip. Drivers that cannot read a value leave `sample` null.

**Live values.** Off each time the panel opens. A **Live values** switch in the panel asks first, then the panel reads the value addresses whose rows are on screen, at most 40, and shows each value with its age. It stops when the switch is turned off, the panel closes, the browser tab is hidden, the page changes or the agent goes offline. The switch is disabled, with the reason in its tooltip, when the node is offline, the operator cannot scan, or the driver's hello says `reads` is false.

The whole exchange is for administrators only, like a scan. Values never go into Sparkplug, so the historians, the UNS and anyone who can read the node's data never see them.

### Leases

Two more ops on `Node Control/Scout`, sent with the same permission as `start`:

```json
{"version":1,"op":"watch","request":"<uuid>","connection":"<conn uuid>","lease":"<uuid>",
 "addresses":["ns=2;s=Line1.Speed", "plant/line1/temp"]}
{"version":1,"op":"unwatch","request":"<uuid>","connection":"<conn uuid>","lease":"<uuid>"}
```

- `watch` creates the lease, or replaces an existing lease's addresses, and sets it to expire 60 s later. The panel sends it when live values turn on, every 20 s while on, and when the rows on screen change. `addresses` holds 1 to 40 unique addresses from items whose `kind` is `value`. A JSON leaf shares its topic's address, so the panel sends the address once.
- `unwatch` ends the lease at once. Ending a lease that does not exist is not an error.
- A connection holds at most 4 leases, and the union of their addresses is capped at 40, filled in the order the leases were made.
- Refusals go in the status entry's `last_request` as for `start`, including `LIMIT` for a fifth lease and `NOREADS` when the driver's hello says `reads` is false. An accepted `watch` writes nothing to the status entry, so renewing every 20 s costs no ConfigDB write.

### Reads

While a connection has a live lease, the agent sends a `read` every `SCOUT_READ_INTERVAL_MS` (default 5000, minimum 2000) on the `scout` topic, never more than one at a time per connection, and the driver answers once on `found/<id>` with a `values` message. Reads run beside a scan, never inside it, and use the connection the handler already has. A read never opens a session, a subscription or a client per request. A handler that has not answered in 4 s is abandoned, and the agent records `TIMEOUT` against every address for that round. Reads count against the scan CPU budget, so data still comes first.

The values go into a ConfigDB app of their own, `Edge.App.ScoutValues`, keyed by the connection UUID and written only by the agent. The agent writes the entry after a read only when a value, type, timestamp or error changed, and at least every 30 s while a lease is live, so the panel can tell the reads are still going. It stays under 64 KiB. When the last lease ends or expires, the agent writes the entry once with `leases` 0 and no values. The panel watches the entry through ConfigDB notify, as it watches the status entry.

Each library has an opt-in read beside `scout`, which the hello's `reads` reports: `static reads = true` and `read_values(addresses, signal)` in JavaScript, `reads = True` and `read_values(addresses)` in Python, and `const READS: bool = true` with a `Reader` from `reader()` in Rust. The library writes each value as text, so a NaN or infinite float shows as `NaN`, `Infinity` or `-Infinity`.

In the drivers, edge-opcua reads the `Value` attribute of all the addresses in one Read on its existing session. edge-mqtt subscribes to the requested topics on its own data client while a lease is live, answers each read with the last payload it holds for each topic, and unsubscribes from a topic 60 s after the last read that asked for it, never from a topic a device is mapped to. The panel applies an item's JSONPath to that payload itself. edge-sim answers with the value the cassette is playing, and the two test drivers with a deterministic value per address.

## Result storage, size limits and retention

**Why Files.** ConfigDB caps request bodies at 100kb, which holds a few hundred plain items. Files allows 3gb (`files.bodyLimit` in `deploy/values.yaml`), needs an existing object of class File before upload, and refuses to overwrite, which suits immutable snapshots.

**Status entry.** App `Edge.App.ScoutStatus`, keyed by the connection UUID and written only by the agent. `lib/edge-scout-schemas/schemas/status.schema.json` is its ConfigSchema, and it allows no other keys. It bounds every string and every list, which keeps the worst case at about 50 KB, under ConfigDB's body limit. The scan fields describe the latest accepted scan only. A refusal never touches them and goes in `last_request`, which the Admin matches against its own request UUID. `config_hash` hashes the connection's driver details without secrets, so the Admin can say a snapshot predates a settings change. The [reference](../reference/edge-scout.md#the-status-entry) lists every key.

**Snapshot.** gzip of NDJSON: a header line, one line per item, and an end line. A snapshot merged from a branch scan carries the base snapshot's `root` and `options`. A reader treats a snapshot with no end line, a first line that is not a header, or an item count that does not match as invalid, and `check_snapshot` in `lib/edge-scout-schemas` checks a whole file. During development a 20,445-item OPC UA scan of the test server measured 6.8 MB raw and 208 KB gzipped, because NodeIds repeat in `id`, `parent` and `address`. The test server's names are very regular, so real servers compress less, and the 32 MiB raw and 8 MiB gzipped defaults leave room.

**Retention.** Each connection keeps `current` and `previous`, and only those two count as references. A failed or cancelled scan leaves both alone and deletes its own File object. To delete a snapshot, the agent first calls Files `DELETE /v1/file/:uuid`, which needs the object to exist for its class-based permission check, and then deletes the ConfigDB object. `DELETE` succeeds when there is no content, because the object is created before upload and a failed scan never uploads. Deleting a connection removes its status entry, because ConfigDB deletes an object's configs with it.

A service-setup fixup sweeps orphaned `Edge.Class.ScoutResult` objects on every upgrade, so they go away without a hand-run script. ConfigDB keeps no creation time for an object, so "more than a day old" is worked out from what is recorded. The sweep keeps an object when a status entry names it as `current.file` or `previous.file`, when a status entry names it as `scan` and is `queued` or `running` or was updated less than a day ago, or when its Files upload record is less than a day old. Everything else is swept, Files content first and the ConfigDB object only after a 204. The sweep deletes nothing when it cannot read the status entries. This is safe because the agent writes the scan UUID into the status entry before it creates the object, and the agent treats a 403 or 404 when it deletes a snapshot as already gone, because the sweep may have removed it first.

## Triggering and permissions

The UUIDs are fixed, and the [reference](../reference/edge-scout.md#uuids) lists them. They are defined in `acs-service-setup/lib/uuids.js`, `acs-edge/lib/uuids.ts` and, for `Files.Perm.Delete`, `acs-files/lib/constants.js`.

**Dumps.** `dumps/edge.yaml` creates the apps, the class, the permission, the ConfigSchema for the status app (a copy of `status.schema.json`, kept in step by a service-setup test), the CmdDef and a `scout` key on the DriverDefs for OPC-UA, MQTT, Test and Test (Rust). The Simulator DriverDef in `dumps/edge-sim.yaml` has its own key. A missing `scout` key means "show the panel and trust the hello", which covers the External driver and drivers outside this repository, and `scout: false` hides the panel. Exhaustiveness is reported by each scan and is not part of the DriverDef.

The CmdDef for `Node Control/Scout` sits in `dumps/edge.yaml` beside the permission it is keyed by, because ConfigDB refuses a config on an object that does not exist yet, so the dump that creates the permission must also create the CmdDef. `edge-sim.yaml` and `edge-ftp.yaml` follow the same rule.

**Edge Agent grants.** These live in `dumps/helm.yaml`, because only one dump may grant to a principal:

```yaml
!u ConfigDB.Perm.ReadConfig:  { !u Edge.App.ScoutStatus: false, !u Edge.App.ScoutValues: false }
!u ConfigDB.Perm.WriteConfig: { !u Edge.App.ScoutStatus: false, !u Edge.App.ScoutValues: false }
!u ConfigDB.Perm.CreateSpecificObject: { !u Edge.Class.ScoutResult: false }
!u ConfigDB.Perm.DeleteObject: { !u UUIDs.Special.Mine: true }
!u Files.Perm.Upload:   { !u UUIDs.Special.Mine: true }
!u Files.Perm.Download: { !u UUIDs.Special.Mine: true }
!u Files.Perm.Delete:   { !u UUIDs.Special.Mine: true }
```

The agent picks each snapshot's UUID, so ConfigDB checks `CreateSpecificObject`. ConfigDB makes the agent the owner of the object, and every snapshot grant after that is on `Special.Mine`, so an agent can fill, read and delete only the snapshots it created. Files checks Upload against the file's own UUID with wildcards, so a grant on a class or on `Special.Mine` covers only those files, while a grant on the wildcard target still covers every file.

Administrators already hold `ACS.PermGroup.CmdEsc`, ConfigDB and `Files.Perm.All`, so they can scan and read results with no new grant. The panel checks the Scan device addresses permission from the operator's ACL and disables Scan with the reason.

**Files `DELETE`.** `DELETE /v1/file/:uuid` answers 400 for an invalid UUID before any check, checks `Files.Perm.Delete` against the file UUID with wildcards so class grants apply, removes any stored content, then removes the file's upload record, and answers 204 whether or not content existed. A ConfigDB failure on the record answers 503, and a retry finishes the job. It leaves an upload still in progress alone.

**Fixups** in `acs-service-setup/lib/edge-scout.js` run after the early dumps and before the service dumps load, as the other fixups do. One strips the `scout` key that an older Edge Scout design stored on connections in `Edge.App.AgentConfig`, because the Admin keeps unknown keys when it updates an entry and the dead key would otherwise stay for ever. The other is the snapshot sweep. Nothing in the fixups can stop service-setup. Failures are logged as errors, and on a site without the class or the app they do nothing.

## Admin design

### Layout

The origin map editor has the schema tree sidebar and the metric pane. The **Addresses** panel is a third, right-hand panel, opened from a header button that shows the item count. It is resizable and collapsible, with its width remembered in the browser, and becomes a sheet over the metric pane on narrow screens. The operator reads left to right, from schema to metric to discovered address. The panel is hidden when the DriverDef has `scout: false`.

### Components

Under `acs-admin/src/components/EdgeManager/Devices/OriginMapEditor/Scout/`:

- `ScoutPanel.vue`: the state view and header, with Scan or Re-scan, Stop, and an options form built from `driverDef.scout.options`.
- `ScoutTree.vue`: a virtualised tree with fixed rows. The virtualisation is a small piece of its own arithmetic rather than a new dependency.
- `ScoutChangeBar.vue`: counts and filters for the kinds of change. Gone, not-seen and missing entries are not tree rows, so the bar lists them, and a missing metric can be clicked to select it.
- `ScoutMapDialog.vue`: bulk mapping.
- `ScoutPicker.vue`: the picker a driver custom UI opens with `pick-address`.

Supporting code:

- `acs-admin/src/composables/useScout.js` holds the scan state, start, branch scan, cancel and snapshot loading, over `CmdEsc.request_cmd`, ConfigDB watches for the status entry and the agent's config, the Directory for the first online state, the node's births and deaths, and the operator's ACL. It follows births, the online state and the ACL only while the panel is open, because the Sparkplug watch opens an MQTT connection. It never forces a rebirth.
- `acs-admin/src/lib/scout/` holds pure functions with no Vue or DOM: `model.js` (search, diff, comparability, address normalisers, auto-match, bulk rows and the panel state), `live.js` (live values), `snapshot.js` and `load.js` (decoding a snapshot in a Web Worker run from a blob URL, so no credentials reach the worker), `text.js` (what the panel says in each state), `ensure-metric.js` and `constants.js`.
- `acs-admin/src/lib/driver-ui/host.js` is the Admin's side of the driver custom UI exchange, kept apart from the component so a jsdom test can drive it.

`acs-admin/preview` has a `scout` surface and a `driver-ui` surface for checking the panel and a version 2 driver UI without a cluster.

### States

The panel works out its state from the Edge Agent, the driver and the last scan, in a fixed order where the first match wins. The [operator guide](../guides/edge/scan-device-addresses.md#what-the-panel-can-say) lists every state with its message. Two design points matter here:

- **Agent too old.** Without a forced rebirth, the panel can only tell an old agent from a new one by an NBIRTH seen since the page loaded. An old agent that has not reborn since then shows as Waiting after a Scan.
- **Stale snapshot.** The Admin cannot compute the agent's config hash, so it compares the entry's `config_hash` (the latest scan's) with `current.config_hash`, and the "settings changed" banner shows only when the latest accepted scan ran under different settings from the current snapshot.

### Browsing and binding

- Search covers name, address, path, description and unit. Matches show their ancestor path and a count.
- Every drag has a keyboard equivalent, and Enter uses the item for the selected metric.
- **Pick from scan** sits next to the Address input. Picking or dropping an item fills `Address` and `Path`, `Sparkplug_Type` when unset and allowed, and `Eng_Unit` and `Documentation` only when empty.
- **Editing path.** A drop target may be a schema metric with no origin map entry yet. An `ensure_metric` helper creates the entry with its defaults and stamps `Schema_UUID` and `Instance_UUID` up the chain, keeping existing Instance_UUIDs. Values then go through the same `validate_proposal` and `apply_proposal` functions a driver custom UI uses, in place on the metric's object, because the editor identifies metrics by object identity. Nothing saves on its own.
- **Bulk mapping.** The dialog proposes a metric per item by normalised name (lowercase, letters and digits only), tie-broken by parent name and then type, and two items claiming one metric both become ambiguous. For a `patternProperties` collection it offers to create one object per address. Apply reuses the CSV import path, which already handles bulk creation, dirtiness and re-rendering. Object names never contain `/` or `.`, because the CSV path splits tag paths on `/` and the editor splits model paths on `.`.

Items come from the device, so the Admin treats every string as untrusted text and never renders it as HTML.

### Driver custom UIs: contract version 2

When a DriverDef has a `ui` document, the metric pane shows the driver's own panel in place of the standard fields, so the Pick from scan button is not there. Contract version 2 gives the custom UI its own way to pick, and stays additive. The Addresses panel shows beside a custom UI whatever version it uses, so an operator can always copy an address from it.

The host answers each document in its own contract version, and the shell page stays on envelope version 1. A version 2 document can ask the host to open its picker, query items by address prefix (at most 500 at a time), and hear when a scan changes. Samples are removed from items unless the DriverDef sets `scout.share_samples: true`. The document cannot start a scan, so third-party code in the sandbox never causes load on production equipment. [Driver-supplied configuration UIs](../development/driver-custom-ui.md#contract-version-2-edge-scout) has the messages.

## Re-scan and diff semantics

- **Address normalisers.** Before any comparison, the Admin puts a metric's `Address` into the driver's canonical form with the normaliser named by the DriverDef's `scout.address_form`. `opcua` strips `ns=0;` and reduces a trailing index range such as `node[2:5]` to its base node, unless the snapshot has an item for that exact address. `mqtt` and `exact` compare unchanged. Normalisers are built into the Admin, so no code comes from ConfigDB.
- **Identity** is the address and the path together. Folders without an address match by `id`.
- **New** means in the current snapshot and not the previous. **Changed** means the same identity with a different `type`, `access`, `kind` or array dimensions. A different `name` shows as renamed.
- **Comparable.** Two snapshots are comparable when both are exhaustive, neither is truncated, and their options, `root` and excluded scopes match. **Gone** is shown only between comparable snapshots. Otherwise absent items show as "Not seen this time". MQTT scans are never exhaustive, so they never report Gone.
- **Mapped but missing** lists metrics in this device's origin map whose normalised address and path are absent from the current snapshot, when that snapshot covers the whole device, is exhaustive and is not truncated, and the address is not inside a skipped part of the scan. An address is inside a skipped part when it starts with a prefix of an excluded scope. When the snapshot has an excluded scope without prefixes, or a folder with `more: true` or `detail.denied`, unfound addresses that no prefix places show as "Not seen" instead, because the scan cannot say where they would be.
- **Branch scan merge.** The agent takes the current snapshot and the branch scan's items and:
  1. removes the folder whose `id` is `folder_id`, and every item whose parent chain in the current snapshot reaches it
  2. adds the branch scan's items, giving the first one (id `folder_id`) the parent the folder had
  3. drops any added item whose `id` is still present outside the removed subtree, keeping the outside copy, which removes OPC UA nodes that a second parent lists again
  4. sets the merged `exhaustive` to the AND of both scans, `truncated` to the OR, `reason` to the branch scan's reason when it is truncated and otherwise the base's, `excluded` to the union by `id` with the base's copy kept on a clash, `options_hash` and `root` to the base snapshot's, and appends the branch to `branches`, keeping the last 10

  A full scan is not merged, because its items and flags replace the base. Item order in a merged snapshot is not significant. The fixtures in `lib/edge-scout-schemas/fixtures/merge/` give the base, the scan and the expected result for each case, and every implementation tests against them. The change bar after a branch scan covers only that subtree.
- **Cancelled or failed** scans do not replace `current`.
- **Never automatic.** A scan never edits the origin map.

## Load on the Edge Agent

The edge-agent chart limits the agent to 100m CPU and 200Mi of memory. A scan holds at most the gzip buffer (8 MiB by default) and, during a branch merge, the map of ids to parents.

Measured during development, a 49,950-item edge-test-rs scan on an agent held to those limits, with no flow control, used the whole CPU quota. CFS throttling then stalled the agent's event loop, and the 95th percentile DDATA latency from a driver delivering a value every 50 ms rose from about 20 ms to 772 ms, with a worst case of 2.2 s. Two mechanisms prevent that:

- the driver sends at most `window` items messages ahead of the agent's acks, so a driver slows to the agent's pace and the agent's inbox stays small
- the agent handles scan messages in short slices only while the whole process uses less than `SCOUT_CPU_SHARE` (60%) of its cgroup CPU limit, read from `cpu.max` (or `cpu.cfs_quota_us` under cgroup v1), and handles a slice anyway after 200 ms without room, so a busy agent still finishes

With both, the same scan measured about 21 s, with a 95th percentile DDATA latency of 22 ms, the agent at 0.057 CPU and peak memory at 113 MiB. On an agent already busy with data, scans take longer instead. The end-to-end load test (`acs-edge/tests/scout/e2e.test.ts`) fails when the 95th percentile latency during the scan is more than max(2 x baseline p95, 100 ms) or memory passes 180Mi. The 100 ms floor is there because the baseline on a shared CI runner varies a great deal between runs.

## How it is tested

- **Shared schemas and fixtures.** `lib/edge-scout-schemas` holds the JSON Schemas (draft 2020-12) and shared valid, invalid and merge fixtures. The agent, the libraries, the drivers and the Admin model tests all load the same files, so every implementation agrees. The schemas live under `lib/` because every image is built with `lib` as a build context.
- **Unit tests** in each package cover their part: the agent's manager, merge and broker, each library's gate, caps, watchdog and cancel, each scanning driver's walk, the Admin's states, binding, bulk mapping and contract version 2, service-setup's dumps, grants and sweep, and the Files `DELETE` route.
- **Integration tests** run edge-opcua against a node-opcua test server with a scan mode (`edge-opcua/tests/server/`), and edge-mqtt against mosquitto with an `acl_file` and with the dynamic security plugin.
- **End to end.** `acs-edge/tests/scout/e2e.test.ts` runs the real Edge Agent as its own process with HTTP fakes for Auth, Directory, ConfigDB and Files, real release builds of edge-opcua, edge-mqtt and edge-test-rs, edge-test, and a fake driver on the older protocol. It covers full and branch scans, refusals, interruption by SIGTERM and SIGKILL, the caps, compatibility with an older agent's ACL and a rollback, and the load case. `acs-edge/tests/scout/e2e/README.md` says how to run it, and `scout-e2e.yaml` runs it in CI.

## Risks

1. **Load on production equipment.** A full browse of a busy PLC server, or `#` on a plant broker, is real load. Pacing, back-off, server operation limits and a 10 s default MQTT window keep it down, and only administrators can scan.
2. **MQTT broker behaviour.** Under a mosquitto `acl_file`, the common set-up, denied topics are silently filtered, so a scan under a narrow ACL can look complete when it is not. MQTT scans are never exhaustive, so the Admin never calls anything gone or missing because of it.
3. **MQTT client id and connection limits.** A broker with strict client-id ACLs may refuse the derived scan client id, so the options allow `client_id`. The scan opens a second connection to the broker, which a broker with a per-user connection limit may refuse.
4. **OPC UA namespace indexes** can change after a server rebuild. `detail.namespace_uri` records the URI, and `nsu=` addresses are possible later work.
5. **Mixed releases.** With no feature flag, an agent scans as soon as it runs. If an agent from ACS 7.6.0 or later runs against an older central install, its status and snapshot writes fail, the scan ends with `STORE`, and the agent logs the Files or ConfigDB answer.
6. **Files upload during delete.** A Files upload in progress is not stopped by `DELETE`, so an upload that finishes after a delete leaves content behind. The agent never deletes a snapshot while uploading it.

## Known limitations

These are open in ACS v7.12.0.

- **The OPC-UA "Start at" option does nothing.** The OPC-UA DriverDef lists a `root` option, which the Admin sends inside `options`, but edge-opcua reads the scan root only from the request's `root`. Branch scans work, because they set `root` directly.
- **The "Driver not running" banner repeats itself.** The agent puts a full sentence in `last_request.message`, and the Admin's banner text expects a bare status such as `CONF`, so the banner says that the driver isn't ready twice.
- **OPC UA Guid case.** The driver prints Guid identifiers in lower case, and the `opcua` normaliser does not lower-case a `g=` identifier, so a metric typed with an upper-case Guid never matches a scan.
- **Byte order for edge-test.** edge-test items carry a plain type and the byte order in `detail.byte_order`, which the Admin does not use, so it picks the `BE` form of the type.
- **The two test drivers differ.** edge-test and edge-test-rs share a DriverDef `scout` key but list different trees and accept slightly different options, which the option descriptions do not say.
- **CI coverage.** The `edge-opcua.yaml` workflow does not run the scan integration tests (`tests/scout.rs`), and neither it nor `rust.yaml` runs when only `lib/edge-scout-schemas` changes.
- **Chart settings.** The edge-agent chart does not set any `SCOUT_*` variable, so they can only be changed by editing the Deployment.
- **UUIDs in the service client.** `lib/js-service-client` does not export the Edge Scout UUIDs, so the Admin keeps local copies in `acs-admin/src/lib/scout/constants.js`, and service-setup and the agent call Files `DELETE` without a client helper.

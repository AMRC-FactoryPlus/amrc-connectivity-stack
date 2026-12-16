# Multiple connections per device: software design

> [!NOTE]
> **Status: approved, not built.** The project owner has approved this design. Nothing in it is built yet, and a review by a second engineer is planned before any build starts.

## 1. Purpose

A device in ACS is read through one connection today. A connection is
one driver talking to one piece of equipment, and the Edge Agent config
nests each device under its connection. Some equipment is described by
more than one source. One robot, for example, reports joint positions
from its controller and cell signals from a PLC, and both belong in one
device with one schema.

This design lets one device take its metrics from several connections.
Each metric names the connection it is read through, and the address
fields shown for a metric are those of that connection's driver. It
also changes how a device is set up, because a device no longer has to
be given a connection before it can be mapped.

The design answers six questions:

| Question | Section |
|---|---|
| How the Edge Agent config, ConfigDB and the origin map editor represent a device with several connections | 5, 6, 9 |
| How a metric's address names its connection | 5.2, 6 |
| What the device publishes when one of its connections is down and the others are up | 8 |
| How Edge Scout scans a device that has several connections | 9.4 |
| How existing configurations carry on working with nobody editing them | 10 |
| How it fits with derived metrics, where one rule can take inputs from two connections | 12 |

### 1.1 Scope

In scope:

- A list of connections on each device, and a per-metric connection in
  the origin map.
- A new form of the Edge Agent config in which devices are not nested
  under connections.
- The Edge Agent runtime: one device object fed by several connections,
  for reads, polls, writes, births and deaths.
- The Admin UI: device set-up, the origin map editor, Edge Scout, CSV
  and the functions that write the config.
- An automatic, one-way conversion of every stored Edge Agent config on
  upgrade.
- The other services that read or write the two configs.

Out of scope:

- A device whose connections are on different Edge Agents. A device
  belongs to one node, and so do all of its connections.
- One connection shared by two Edge Agents.
- Changes to the driver protocol. A driver still serves one connection
  and knows nothing about devices.
- Changes to any consumer of Sparkplug or UNS data.

## 2. Current behaviour the design relies on

Every statement here was read in the code at v7.9.0 plus later commits
on the development branch. Nothing was run. File references are
relative to the repository root.

### 2.1 The Edge Agent config

The config is `deviceConnections[].devices[].tags[]`
(`acs-edge/schema/schema.json:65-71`, `:360-363`, `:478-518`). A
connection entry holds `uuid`, `name`, `driverId`, `connType`, the
driver's details, `pollInt`, `payloadFormat` and its `devices`. A
device entry holds `deviceId`, `deviceType`, `templates`, `tags`,
`pubInterval`, `payloadFormat` and `recordToHistorian`
(`acs-admin/src/utils/edgeAgentConfigUpdater.js:81-92`, `:603-613`).
A tag has an address and a path, and no field that names a connection
(`acs-edge/lib/helpers/typeHandler.ts:76-91`).

When the Edge Agent loads the config it copies three connection
settings onto every device under the connection, overwriting anything
on the device entry: the poll interval, the payload format and the
delimiter (`acs-edge/utils/FormatConfig.ts:10-14`).

The schema file is not enforced when the Edge Agent runs
(`acs-edge/lib/translator.ts:674`), and no ConfigDB schema is
registered for the Edge Agent config, Device Information, the
connection configuration or the driver definition, so nothing validates
any of them on write.

### 2.2 The Edge Agent runtime

- A device object is built inside its connection's loop and given that
  one connection (`acs-edge/lib/translator.ts:482-485`,
  `acs-edge/lib/device.ts:200`, `:222-225`). It has one connected flag,
  one poll interval, one payload format and one delimiter
  (`device.ts:204-231`).
- All devices of an Edge Agent are in one map keyed by device id, with
  no check for a repeated id. A second entry with the same id replaces
  the first (`translator.ts:145-147`, `:483`).
- A reading carries no connection. The connection's data event passes
  addresses and payloads to the devices nested under it, and the device
  looks metrics up by address and then path
  (`translator.ts:504-537`, `typeHandler.ts:268-285`). The same address
  string on two connections is the same key.
- Each connection gathers its own batch for 10 ms before it delivers
  it (`acs-edge/lib/devices/driver.ts:83-87`, `:472-501`). One delivery
  gives a device at most one data message.
- A connection is told to read every address of a device
  (`driver.ts:292-303`, `typeHandler.ts:308-310`). Poll timers, groups
  and subscription handles are keyed by device id inside each
  connection object, so two connections do not share them
  (`device.ts:155-168`, `driver.ts:299-303`).
- A write goes to the device's one connection, which fails it if the
  address is not in its own address map. For a driver that does not
  confirm writes, one error fails the whole command
  (`device.ts:693-716`, `driver.ts:175-191`).
- Birth and death follow the connection. When a driver reports `UP`,
  every device nested under the connection publishes DBIRTH. When it
  leaves `UP` for `DOWN`, `CONF`, `CONN`, `AUTH` or `ERR`, every one
  publishes DDEATH (`translator.ts:489-493`, `:544-548`,
  `driver.ts:372-409`). A move from `UP` to `READY` or `ADDR` publishes
  no DDEATH, and the next `UP` then publishes a second DBIRTH.
- Nothing clears a metric's value when a connection drops. The DBIRTH
  after a reconnect carries each metric's last value and its old
  timestamp (`device.ts:752`).
- A DBIRTH metric carries its `address` and `path` as properties and
  nothing that names a connection (`acs-edge/utils/FormatConfig.ts:93-104`).
  The device also publishes `Device Control/Polling Interval` with its
  connection's poll interval (`device.ts:236-237`).
- Report by exception and the publish interval buffer are per device
  (`device.ts:207-209`, `:471-474`, `:675-687`). The Admin UI has no
  field for a device's publish interval, so it is always 0
  (`acs-admin/src/utils/edgeAgentConfigUpdater.js:608`).
- A config reload rebuilds every connection and device in the same
  process, and nothing survives it (`acs-edge/app.ts:32-52`).

### 2.3 Central configuration and the Admin UI

- A device's Device Information entry holds `sparkplugName`, `schema`,
  one `connection` UUID, one `node` UUID and `originMap`
  (`acs-admin/src/components/EdgeManager/Devices/NewDeviceDialog.vue:148-155`).
- A connection's entry holds its driver, its node (`edgeAgent`), the
  driver settings, the poll interval and the payload format
  (`acs-admin/src/components/EdgeManager/Connections/NewConnectionDialog.vue:720-736`).
  A connection belongs to one node and has one driver, and neither can
  be changed after it is created.
- A new device has a name and a placement. Its page does not show the
  origin map editor until it has both a schema and a connection
  (`acs-admin/src/pages/EdgeManager/Devices/Device.vue:65-95`).
- The editor resolves one driver for the whole device. The address and
  path labels, the hidden path field and any custom driver form all
  come from the device's one connection
  (`OriginMapEditor.vue:282-283`, `SparkplugMetric.vue:267-364`).
- Changing a device's connection leaves its origin map as it is, so
  addresses written for one driver are sent to another
  (`ChangeConnectionDialog.vue:113-130`).
- Deleting a connection sets `connection` to null on its devices and
  does not rebuild the Edge Agent config, so the deleted connection and
  its devices stay in the stored config
  (`NewConnectionDialog.vue:779-835`).
- The Admin UI is the only thing that builds an Edge Agent config. It
  does so in the browser, for the device or connection that was just
  saved, and leaves every other device in the stored config as it was
  (`acs-admin/src/utils/edgeAgentConfigUpdater.js:410-658`). It removes
  a device found under any other connection (`:553-563`) and drops a
  connection that has no devices (`:631-636`). A connection with no
  devices therefore has no driver container and cannot be scanned.
- Errors from the build other than a version clash are logged and not
  shown, so a save reports success when the config was not written
  (`edgeAgentConfigUpdater.js:653-657`).
- No test covers the build, the conversion of an origin map to tags, or
  the change of a device's connection.

### 2.4 Edge Scout

A scan is addressed to a connection. The command, the driver exchange,
the stored status, the snapshot and the live values are all keyed by
connection, and a scan item records no device
(`acs-edge/lib/scout.ts:544`, `:600-629`, `:825`). The Edge Agent side
and the storage make no assumption about devices.

Every one-connection assumption is in the Admin UI. The editor opens
one scan, for the device's one connection
(`OriginMapEditor.vue:294-300`). "Use this address", drag and drop and
bulk mapping write an address and a path and no connection
(`acs-admin/src/lib/scout/model.js:482-494`). The "not found in the
scan" warning and the "mapped to" markers test every metric of the
device against that one scan (`model.js:407-440`).

### 2.5 Other readers and writers

- `lib/js-service-client/lib/edge-connection.js` holds the functions
  that the Admin UI and service-setup share, so that both write the
  same config. It sets the connection type, payload formats and driver
  ids, and removes tag paths for a driver that takes none, all at
  `entry.devices[].tags[]`.
- `lib/js-service-client/lib/isa95.js:347-378` finds a device's entry
  in an Edge Agent config by its root `Instance_UUID` tag, across every
  connection, and writes the placement tags into each entry it finds.
  The placement watcher uses it and writes the whole config back
  (`acs-placement-watcher/lib/watcher.js:195-216`).
- service-setup runs on every install and upgrade and has no record of
  what it has already done, so each step decides from the data whether
  there is work (`acs-service-setup/lib/service-setup.js:59-107`).
  Three of its steps read `deviceConnections`: the step that registers
  connections and devices (`manager-devices.js:182`, `:198`, with no
  guard on either loop), the split driver move
  (`split-drivers.js:349-354`, `:556-561`) and the Edge Scout clean-up
  (`edge-scout.js:207-222`).
- The Cluster Manager finds the devices of a node it is deleting by a
  search on `node` and a search on `connection`, both for one scalar
  value (`acs-cluster-manager/lib/node-delete.js:85-90`).
- Data Access, i3X and the briefcase read a device's `originMap`,
  `schema` and `sparkplugName`. None reads `connection`. Each walks the
  objects in an origin map and ignores a key whose value is a string.
- The Edge Agent's account can read its own Edge Agent config and no
  other config (`acs-service-setup/dumps/helm.yaml:263-265`), so
  everything it needs has to be in that config.
- Each connection has its own driver container, named and given its
  password by a key in the node's deployment values
  (`edge-helm-charts/charts/edge-agent/templates/edge-agent.yaml:181-208`).

### 2.6 Versions

Every central service, the Admin UI and service-setup are upgraded
together by one chart. Edge Agents and their drivers take their image
from the edge charts, which the central upgrade publishes and edge
clusters fetch every three minutes. An Edge Agent can still be on the
earlier release after a central upgrade: for the minutes before its
cluster fetches, on a site that has its own commits on the chart branch
and has not merged, on a cluster that cannot fetch, when its deployment
pins an image, or when it was deployed without a deployment entry
(`docs/architecture/edge-management/split-drivers.md:32-35`, `:62-78`,
`:219-230`). The move to split drivers in version 7 is the one earlier
change to a stored config that an older Edge Agent could not run.

### 2.7 Sparkplug and the consumers

Sparkplug 3.0.0 allows this design and does not settle its hardest
question.

- It defines a device as possibly "a set of data points across multiple
  PLCs that make up a logical device" (section 1.4.1).
- An Edge Node must publish DDEATH when it loses its connection with a
  device (`tck-id-operational-behavior-device-ddeath`). The text does
  not say what that means for a device with several sources, and
  section 6.4.26 leaves it to the Edge Node to determine.
- A DBIRTH must list every metric the device will publish, each with
  its current value, or marked null when it has none
  (`tck-id-topics-dbirth-metric-reqs`,
  `tck-id-operational-behavior-data-publish-dbirth-values`).
- Nothing requires or forbids a null metric in DDATA.
- A metric may carry a `Quality` property (good, bad or stale). The
  text gives no rule for when an Edge Node sends it or what a host does
  with it.

What the ACS consumers do today:

- The Directory keeps an online flag per device from births and deaths,
  and lists any instance of the Alert schema in a birth
  (`acs-directory/lib/mqttcli.js:394-413`, `:480-536`).
- The historians and the UNS ingester are not told about a death. They
  skip null values, and they read no quality property
  (`acs-ingest/lib/ingest/sparkplug/edge_node.ex:122-135`,
  `sparkplug_historian.ex:154-157`). They treat the values in a birth
  as data, so a birth writes a point for every metric of the device.
- The UNS ingester does not publish a metric whose path contains
  `Device Control` (`acs-ingest/lib/ingest/uns_ingester.ex:245-252`).
- i3X reads the UNS only, adds to its tree what it sees there, and
  reports every live value as good.

So a consumer learns that a source is unreachable only from a death,
and only the Directory turns a death into state. While a device stays
alive, a consumer sees nothing unless a metric value says so.

## 3. Decisions

Decisions taken by the project owner:

| Question | Decision | Reason |
|---|---|---|
| How a device is set up | A device is created on a node from a schema. It needs no connection to be mapped | The connection is a property of where a value comes from, not of the device |
| How a metric names its source | Each metric can be read through any connection on the device's node, and the address fields are those of that connection's driver | One schema can then be filled from several sources |
| Effort for the common case | A device with one connection must be no slower to set up than today, and several connections must not be hard | Most devices have one connection |
| The Edge Agent config | A new form, in which devices are not nested under connections | The nesting is what limits a device to one connection |
| One connection down, others up | Each connection of a device is required or optional, and optional by default. The device goes offline when a required connection is down, or when all of its connections are down. Otherwise it stays alive | A healthy source keeps publishing, and the person who maps the device can say which sources it cannot do without |
| Moving sites to the new form | One-way conversion. Every stored config is converted automatically on upgrade, and there is one form afterwards | One form to maintain. An Edge Agent that is still on the earlier release after the conversion stops publishing until it is upgraded |
| When the conversion runs | At once, as soon as this release's edge charts are published, with no wait (section 10.2) | A shorter upgrade and one setting fewer. Every device on the site stops until its edge cluster has fetched the new charts and its Edge Agent runs this release. That outage is accepted |
| Generality | The design covers any equipment with several sources | The robot with a controller and a PLC is the demonstration, not the shape |
| Where a device's connections are stored | The first connection stays in `connection`. Further ones go in a list. A metric holds a `Connection` key only when it is not the first (section 5) | An existing device needs no change, and a device with one connection is stored exactly as today |
| Which connections an Edge Agent runs | A connection that at least one device lists, as today (section 6.3) | Adding or removing a driver restarts the Edge Agent's pod, so it should happen when a person adds a connection to a device and at no other time |
| A connection that has not reported since a start or a reload | A third state, "starting", which is neither up nor down. It raises no alert, and it becomes down after 30 seconds with no report. A device does not wait for it unless it is required (sections 8.1 and 8.2) | Without it every reload gives a false alert for each connection that reports a moment after the first |
| Metrics of a connection that is down while the device is alive | Published once as null. When the connection returns the Edge Agent asks the driver to read them once (section 8.3) | It matches a derived metric with an invalid input, and Sparkplug requires a null in a birth for a metric with no current value |
| How the outage is visible | One alert per connection on the device, which is an ordinary Boolean metric (section 8.4) | The Directory already lists alerts, and the historian, the UNS and i3X already carry the metric, so no consumer changes |
| How the config is written | Shared functions that change one device or one connection in the stored config. The whole config is not rebuilt from central data (section 9.5) | The stored config holds values that exist nowhere else, and a fault in one device must not stop a save of another |
| A new Edge Agent that finds a config in the old form | It converts it in memory and runs (section 10.3) | An Edge Agent on this release then still runs on a site where the conversion is held, or where its config could not be converted |
| Saving to an Edge Agent on the earlier release | Refused by the Admin UI, with the reason (section 10.3) | A save would write the new form, which that Edge Agent cannot read |
| Deleting a connection that devices use | Refused, with the list of devices and the number of metrics on each (section 9.6) | Today it leaves devices unmapped and the stored config out of date |
| A driver that leaves `UP` for any other status | Treated as down (section 8.1) | Today a move to `READY` or `ADDR` gives a second birth with no death before it |

## 4. Concepts

**Device.** One Sparkplug device with one schema, on one node.

**Connection.** One driver and its settings, on one node. It has a poll
interval and a payload format, and it has its own driver container.

**A device's connections.** The connections a person has added to the
device. They are all on the device's node. A connection runs on the
Edge Agent while at least one device lists it.

**First connection.** The first one added to a device. It is stored
where a device's one connection is stored today, and a metric that
names no connection uses it. A person never has to know which one it
is. It is how a device with one connection stays the size it is now.

**Source.** Where a metric's value comes from: one of the device's
connections, an address and a path. A static metric and a derived
metric have no source of their own.

**Active connections.** The connections that at least one of the
device's metrics, or one direct read of a rule, is read through. A
connection is active through a metric's source or a rule's direct
read, and through no other use of the connection. The active
connections are the ones that decide whether the device is alive
(section 8). A device with nothing mapped yet has none, and all of its
connections then count, so that a new device with one connection
behaves as it does today.

**Required and optional.** A setting on each of a device's connections,
optional unless set (section 8).

```
  Device  Robot_1  (schema, node)
    |-- connections ......... Controller (first, required), PLC
    |-- metric  Axes/1/Angle/Actual   address ns=2;s=J1
    |-- metric  Axes/2/Angle/Actual   address ns=2;s=J2
    |-- metric  Cell/Door_Closed      address ns=3;s=Door    Connection: PLC
    '-- metric  Serial_Number         static value
```

## 5. Central configuration

### 5.1 Device Information

```json
{
  "sparkplugName": "Robot_1",
  "schema": "<schema UUID>",
  "node": "<node UUID>",
  "connection": "<UUID of the first connection, or null>",
  "connections": ["<UUID of a further connection>"],
  "requiredConnections": ["<connection UUID>"],
  "originMap": { }
}
```

`connection` keeps its name and its meaning for a device with one
connection. An entry written before this change is already valid, so no
Device Information entry is rewritten on upgrade. The Cluster Manager's
search on `connection` still finds a device by its first connection,
and it finds every device by `node` in any case.

`connections` holds the device's further connections and is absent when
there are none. `requiredConnections` is absent when none is required.
Both are lists, so a merge patch replaces each one whole.

### 5.2 The origin map

A read metric gains one optional key:

```json
"Door_Closed": {
  "Sparkplug_Type": "Boolean",
  "Address": "ns=3;s=Door",
  "Connection": "<connection UUID>",
  "Record_To_Historian": true
}
```

`Connection` is the UUID of one of the device's connections. A metric
without it uses the first connection. A key that names the first
connection is allowed and means the same as no key.

The value is a string, so Data Access, i3X and the briefcase ignore it
(section 2.5), and none of them changes.

The origin map is saved as a merge patch, which keeps any key the patch
does not mention. On save the editor compares each metric with what it
loaded and sends an explicit null for every key that has gone,
`Connection` included. This covers a key removed by a CSV import or by
bulk mapping as well as one removed in the form.

### 5.3 Checks

These checks are one function in the shared library (section 9.5), used
by the editor before it saves:

- A read metric (one with an `Address` or a `Path`, and no rule) must
  resolve to one of the device's connections.
- Each of the device's connections must exist and belong to the
  device's node.
- `requiredConnections` may only hold the device's connections.
- A direct read of a rule must resolve in the same way (section 12).

A problem refuses the save of that device and names the metric. It has
no effect on any other device. A device that is already stored with a
problem, such as one whose connection was deleted under the present
behaviour, is not touched until someone saves it, and the Edge Agent
treats each affected metric on its own (section 6.2).

### 5.4 Sizes

Storing the connection on every metric would add about 50 bytes to each
one, in the origin map and again in the Edge Agent config. As designed,
a device with one connection is stored exactly as it is today, and a
device with several pays only for the metrics that are not on the
first.

## 6. The Edge Agent config, version 2

### 6.1 Form

```json
{
  "version": 2,
  "sparkplug": { "asyncPubMode": true },
  "connections": [
    {
      "uuid": "<connection UUID>",
      "name": "Controller",
      "driverId": "controller-1a2b3c4d",
      "connType": "Driver",
      "DriverDetails": { },
      "pollInt": 1000,
      "polled": true,
      "payloadFormat": "JSON"
    }
  ],
  "devices": [
    {
      "deviceId": "Robot_1",
      "deviceType": "<schema name>",
      "templates": [],
      "pubInterval": 0,
      "recordToHistorian": true,
      "connection": "<UUID of the first connection>",
      "connections": ["<UUID of a further connection>"],
      "requiredConnections": ["<connection UUID>"],
      "tags": [
        { "Name": "Axes/1/Angle/Actual", "type": "Double", "method": "GET",
          "address": "ns=2;s=J1", "recordToDB": true },
        { "Name": "Cell/Door_Closed", "type": "Boolean", "method": "GET",
          "address": "ns=3;s=Door", "connection": "<connection UUID>",
          "recordToDB": true }
      ]
    }
  ]
}
```

- `version` is 2. A config with no `version` is in the old form.
- A connection entry is today's entry without `devices`. The poll
  interval, payload format and delimiter stay on the connection.
- `polled` says whether the connection's driver is one the Edge Agent
  polls. It comes from the driver definition. Today an entry is given a
  poll interval whether or not its driver is polled, so the interval
  alone does not say. The rule engine needs to know (section 12). An
  entry without the key is treated as not polled.
- A device entry is today's entry without `payloadFormat`, plus its
  connections. In the old form the Edge Agent overwrites a device's
  payload format with its connection's (section 2.1), so the device's
  own value was never used.
- A tag is today's tag plus an optional `connection`. The tags of a
  device with one connection are identical to today's.
- A device appears once. Its id is unique in the config.
- There is no `deviceConnections` key. An Edge Agent from the earlier
  release guards every use of that key, so given this form it starts
  with no connections and publishes no devices. An Admin UI page that
  was loaded before the upgrade reads that key without a guard when it
  saves, so its save fails before it writes anything. Both statements
  come from reading the earlier code and are tested against the earlier
  release before this one ships (section 13).
- Keys that this design does not name are kept as they are, on the
  config, on a connection and on a device.

### 6.2 What is worked out when the config loads

The Edge Agent works out, for each read metric, its connection, payload
format and delimiter, and for each device its active connections
(section 4). A tag that names a connection the config does not hold
makes that one metric invalid. The metric is published as null, the
reason is logged once, and the rest of the device runs. A direct read
of a rule that names such a connection is an invalid input of that
rule, with the same effect on that rule only.

The loader ignores a key it does not know on a tag, on a connection
entry and on a device entry. A later release can then add keys with no
change of config version, and an Edge Agent on this release is safe
when it meets them. A golden test gives a config that holds such keys
the same births and data as the config without them.

### 6.3 Which connections are in the config

A connection is in the config, and has a driver container, while at
least one device on the node lists it. This is today's rule, and it
keeps the moments at which a driver is added or removed where they are
now: when a person adds a connection to a device, and when the last
device stops using it.

Those moments matter because every driver is a container in the Edge
Agent's one pod, and the pod is replaced when the list of containers
changes
(`edge-helm-charts/charts/edge-agent/templates/edge-agent.yaml:37-59`).
Every device on the node goes offline while the pod restarts, and
anything held in the Edge Agent's memory is lost, including the counts
and windows of derived metrics. A device that gains a second connection
restarts the pod once, when that connection is first used on the node.

A connection that a device lists and no metric uses yet still runs.
That is what lets a person add a connection to a device and scan it
before anything is mapped.

## 7. The Edge Agent runtime

### 7.1 Building connections and devices

The Edge Agent builds every connection first, keyed by UUID, and then
every device. A device is given its connections and no longer belongs
to one of them. The agent-wide map of devices stays keyed by device id,
and a repeated id is refused and logged.

The step that copies connection settings onto devices is removed. Each
read metric holds a reference to its connection, and the device reads
the payload format and delimiter from there when it decodes.

### 7.2 Reads

- The metric index is keyed by connection, then address, then path. The
  same address string on two connections is two entries.
- A device subscribes once on each connection it reads through, with
  only the addresses it reads through that connection, the addresses of
  its rules' direct reads included, and that connection's poll
  interval. Three functions take a device's whole
  address list today (the subscription, the poll and the route
  builder), and each takes the list for one connection instead.
- The poll timer, the group and the subscription handle are already
  held per connection object and keyed by device id (section 2.2), so
  they need no new key. The driver protocol allows a device to have a
  group on more than one driver, since a driver knows nothing of
  devices.
- A connection's data event carries the connection. It goes to the
  devices that own one of its addresses on that connection, and the
  device decodes each payload with that connection's payload format.
- A failed read is logged once per connection, address and message.

Each connection still gathers its own batch. Readings from two
connections reach a device as two deliveries and leave as two data
messages, with their own timestamps. Nothing joins them.

### 7.3 Writes

A command to a device is split by the connection of each metric it
names, and each part goes to its own connection. The result is reported
per connection: for a driver that confirms writes, per metric as today,
and for one that does not, one result for that connection's part. A
write to a metric whose connection is down, or to any metric of a
device that is dead, fails at once with that reason. A write to a
static or derived metric is refused, as today.

The connection of a metric, for a command, is the one its `Connection`
key names, or the first connection, and the target is its `Address`.
Nothing at run time chooses either.

### 7.4 Device control metrics

`Device Control/Polling Interval` publishes the poll interval of the
first connection, so a device with one connection publishes what it
does today.

### 7.5 What a birth says about a metric's source

A read metric on a device with more than one active connection carries
a `connection` property in the birth, holding the connection's UUID,
next to `address` and `path`. A device with one connection publishes
the birth it does today, with no added bytes.

A metric that has never been read is published in a birth as an
explicit null.

### 7.6 A missing secret

Today one secret that has not yet reached the Edge Agent empties its
whole config until the secret arrives (`translator.ts:650-696`). This
design does not change that, and it matters no more than it does now,
because a connection enters the config at the same moment as today
(section 6.3). Limiting a missing secret to its own connection would be
a sound change and is not part of this work.

## 8. Birth, death and a connection that is down

### 8.1 The state of a connection

A connection is in one of three states.

- **Starting.** From the moment the Edge Agent starts or reloads, until
  the driver first reports a status. If 30 seconds pass with no report
  it becomes down. The time is a setting of the Edge Agent. A
  connection that is starting is not up and is not down.
- **Up.** The driver's last status is `UP`.
- **Down.** The driver's last status is anything else.

"Anything else" replaces the two lists of statuses in section 2.2. One
effect on a device with one connection is intended: a driver that moves
from `UP` to `READY` or `ADDR` now gives a DDEATH, where today it gives
none and the next `UP` gives a second DBIRTH.

When the Edge Agent stops or reloads, it stops its devices before it
closes its connections, as it does today. A device that has stopped
publishes its death once and takes no notice of the connections closing
after it.

### 8.2 When a device is alive

A device is alive when both of these hold:

1. Every one of its required connections is up.
2. At least one of its active connections is up.

The same rule applies after a start, after a reload and after an
outage. A connection that is starting is not up, so a device waits for
a required connection that is starting and does not wait for an
optional one.

It publishes DBIRTH when it becomes alive and DDEATH when it stops
being alive. Nothing else gives a birth or a death, apart from a
rebirth request, which a dead device does not answer.

| Device | Event | Result |
|---|---|---|
| One connection | It goes down | DDEATH, as today |
| One connection | It comes back | DBIRTH, as today |
| Two optional connections | One goes down | Stays alive (sections 8.3 and 8.4) |
| Two optional connections | The second goes down too | DDEATH |
| Two optional connections, both down | One comes back | DBIRTH |
| One required, one optional | The optional one goes down | Stays alive |
| One required, one optional | The required one goes down | DDEATH, while the optional one is still up |
| One required, one optional, required down | The required one comes back | DBIRTH |
| Two optional connections, after a start | One reports up, the other has not reported | DBIRTH. The other connection's metrics follow when it reports (section 8.3) |
| One required, one optional, after a start | The optional one reports up, the required one has not reported | No birth until the required one is up |

A device with one connection behaves the same whether that connection
is required or optional.

While a device is dead it publishes nothing. Readings that arrive from
a connection that is still up are stored, so that the next birth
carries current values.

### 8.3 The metrics of a connection that is down

When a connection goes down and the device stays alive, each metric
read through that connection is set to null and published once, in one
data message. The metrics of a connection are those whose source is on
it. A design that gives a metric a second source states which
connection this rule follows for that metric.

When the connection comes back, the Edge Agent sends its driver one
poll for those addresses, using the read it already has for a birth
(`acs-edge/lib/device.ts:627-630`). Each metric is published as its
reading arrives. A driver that does not answer a poll for an address it
subscribes to leaves that metric null until it next reports it, which
for a value that rarely changes can be a long time. Which drivers
answer is checked for each driver during the build (section 14).

A connection that is starting is treated as neither. In a birth, a
metric read through it carries its stored value, or null when it has
none, and no null is published for it while the connection is
starting. When the connection first reports `UP`, the Edge Agent sends
its driver the same one poll as for a connection that comes back. When
it becomes down, by a report or after the 30 seconds, its metrics are
set to null as for any connection that goes down.

At any birth, a metric whose connection is down at that moment is null,
and a metric whose connection is up carries its stored value. This is
what Sparkplug requires of a birth (section 2.7). For a device with one
connection it is today's behaviour, since such a device is only born
while its connection is up.

No rebirth is sent when a connection returns to a device that is
alive. A birth would make the historians write a point for every metric
of the device, including the metrics that never stopped (section 2.7).

No ACS consumer shows a null (section 2.7). A person looking at a
dashboard sees the last value, and section 8.4 is what tells them the
source is down. This is the same position as a null derived metric.

### 8.4 An alert for each connection

A device with more than one active connection publishes one alert for
each of them. The alert is an instance of the Alert schema, built by
the helper the Edge Agent's node birth already uses
(`acs-edge/lib/sparkplugNode.ts:60-76`), with these metrics:

| Metric | Value |
|---|---|
| `Alerts/Connection/<driver id>/Schema_UUID` | The Alert schema |
| `Alerts/Connection/<driver id>/Instance_UUID` | A UUID derived from the device's instance UUID and the connection's UUID |
| `Alerts/Connection/<driver id>/Type` | A new alert type, "Device connection down" |
| `Alerts/Connection/<driver id>/Active` | True while the connection is down, false while it is up or starting |

The driver id is unique on an Edge Agent and holds only characters a
metric name allows. The instance UUID has to include the device,
because the Directory tells alerts apart by that UUID alone
(`acs-directory/lib/queries.js:552-603`) and the helper as it stands
derives it from the node and the name, which would give two devices on
one connection the same alert.

The alert is in every birth of the device, and a change of `Active` is
published in a data message. It reaches consumers with no change to any
of them:

- The Directory lists the alert against the device.
- The historian stores `Active` as a Boolean series, so a dashboard can
  show when a source was down.
- The UNS carries it, because its path is not under `Device Control`,
  and i3X shows it because it adds what it sees on the UNS.

The alert does not record an outage of a required connection, or of a
device's last connection, because the device is dead for as long as it
lasts. The death records that. A device with one connection publishes
no such alert.

### 8.5 Setting required and optional

The device's page lists its connections. Each connection is optional
by default, and its row's menu has "Mark as required" and "Mark as
optional". A required connection carries a "Required" badge. One line
above the list states the rule for the device as a whole: "Device goes
offline when" the required connections are down or every connection is
down, or, while the device is offline, the cause.

## 9. The Admin UI

### 9.1 Setting up a device

1. A person creates a device on a node with a name and a placement, as
   today.
2. They choose a schema. The origin map editor opens as soon as the
   device has a schema. It no longer waits for a connection.
3. They add a connection to the device, from the device page or from
   the metric form. The list offers the connections of the device's
   node, by name and driver, and a "New connection" entry that opens
   the node's connection dialog.
4. They select a metric and choose "Address". The form shows which
   connection the metric reads through, set to the one they last used
   on this device. With one connection there is nothing to choose.
5. For a device with a second source, they add another connection and
   pick it on the metrics that use it. The address and path fields
   change to that connection's driver.

For a device with one connection the steps are the same as today in
number: one choice of connection, made once. The difference is that the
editor is open before that choice and not after it.

Adding a connection to a device writes the Edge Agent config, as
choosing a connection does today. If no other device on the node uses
that connection, its driver starts and the Edge Agent's pod restarts
(section 6.3). The dialog says so before the person confirms.

### 9.2 The metric form

The connection field is part of the metric panel itself and sits above
the address fields. A driver's custom form replaces the address fields
below it, and cannot set the connection.

The address and path labels, the hidden path field and a driver's
custom form are resolved from the metric's connection, not from the
device. A custom form is given the settings of the metric's connection.

Changing a metric's connection clears its address and path after a
confirmation, since they were written for another driver.

A metric is kept in the origin map only when it has an address, a path,
a static value or a rule, as today. A connection on its own does not
keep a metric, and the form holds the choice until an address is
entered.

A metric whose `Connection` names a connection that no longer exists is
shown with that problem, and the person picks another.

### 9.3 The device's connections

The device page replaces its single "Connection" entry with the list of
the device's connections. Each row shows the connection's name and
driver, the number of metrics read through it, its role and, where the
Edge Agent publishes it, whether it is up or down (section 8.4). Its
menu sets the role (section 8.5) and has these actions:

- **Add connection** (section 9.1).
- **Edit connection**, which opens the connection dialog (section 9.6).
- **Show metrics**, which lists the metrics that use the connection.
- **Remove**, for a connection no metric or direct read uses. While
  metrics use it, Remove is disabled and shows how many.

One more action is in the origin map editor, so that it works on the
editor's own copy of the origin map and is saved with it:

- **Move metrics.** Moves every metric and direct read of one
  connection to another. It keeps the addresses and warns that they
  were written for the old driver. On a device with one connection this
  is today's "Change connection", and it is still one action and one
  save.

### 9.4 Edge Scout

A scan stays as it is, addressed to a connection (section 2.4). The
changes are in the panel.

- The addresses panel has a connection chooser that lists the device's
  connections. The scan, its options, its status and its live values
  are those of the chosen connection. With one connection the chooser
  is not shown.
- Whether a connection is deployed is read from the new form's
  `connections` list.
- "Use this address", drag and drop and bulk mapping write the chosen
  connection onto the metric with the address and path.
- The "not found in the scan" warning, the type warning and "mapped but
  missing" test a metric against the scan of its own connection. A
  metric on a connection that has no scan gets no warning.
- "Mapped to" and the "not mapped" filter count the metrics, on any
  device of the node, that read through the connection being shown.
- "Pick from scan" on a metric opens the scan of that metric's
  connection.
- A driver's custom form asks about the scan of the metric's
  connection.

### 9.5 Writing the config

The functions that change a stored Edge Agent config move into the
shared library that the Admin UI and service-setup both use
(`lib/js-service-client`, plain JavaScript). They work on the new form
only, and they change the stored config in place, as the Admin UI does
today:

| Function | What it does |
|---|---|
| `config_form(config)` | 1 or 2 |
| `to_form_2(config)` | The conversion of section 10.1. A config already in form 2 is returned unchanged |
| `connection_entries(config)`, `device_entries(config)`, `device_tags(config, device)` | Read either form. For the service-setup steps of section 10.2 |
| `check_device(device, context, { check_rules })` | The checks of section 5.3. `check_rules` is the rule check from the derived metrics library, passed in by the Admin UI. The shared library does not import it |
| `apply_device(config, device, context)` | Replaces that device's entry with one built from its Device Information and placement. Keeps the keys central data does not hold, such as `pubInterval` and `templates`. Adds the connection entries the device needs |
| `apply_connection(config, connection, context)` | Updates that connection's entry, including `polled` from its driver definition, keeping its `name`, `driverId` and unnamed keys |
| `prune_connections(config, listed)` | Removes the entries of connections no device lists |
| `driver_values(config, context)` | The node's driver containers, from the config's connections |

Changing one device at a time, and not rebuilding the node from central
data, is deliberate. A stored config holds values that exist nowhere
else: a connection's delimiter, its driver id and entry name, a
device's publish interval and templates, the Sparkplug settings, and
whole entries that have no central record. A rebuild would drop them
the first time anyone saved on the node.

On a save the Admin UI does this, in order:

1. Runs `check_device` on what is about to be saved. A problem stops
   here, before anything is written, and is shown against its metric.
2. Writes Device Information.
3. Reads the stored config with its version tag, applies the change,
   and writes it back with the version check, retrying on a clash as
   today.
4. Writes the node's driver values, now also with a version check.

A failure at step 3 or 4 is shown to the person. Today it is logged and
the save reports success.

The present faults of a stored config that keeps a deleted connection,
or a device under a connection it has left, do not need a rebuild to
fix. A device appears once in the new form, and section 9.6 stops a
connection in use from being deleted.

### 9.6 Creating, editing and deleting a connection

Creating a connection writes its entry in ConfigDB and nothing else, as
today. It enters the Edge Agent config when a device lists it.

Deleting a connection that a device lists is refused. The dialog names
the devices and the number of metrics each reads through it, so the
person can move them (section 9.3). A connection that no device lists
is deleted.

### 9.7 CSV

Export gains a `Connection` column holding the connection's name, empty
for the first connection. The address and path columns are headed
`Address` and `Path` for every driver, since one file can now hold
several drivers. Import accepts a driver's own titles as well, so a
file exported before this change still loads.

On import a name is matched against the device's connections. A name
that matches none of them, or more than one, is reported and that row
is not applied. A rule's direct read holds its connection as a UUID
inside the rule text, so a file with such a rule can only be imported
on the node it came from.

### 9.8 Other pages

The node's connections table gains the driver and the number of devices
that list each connection. The node's devices table shows each device's
connections. The simulator's deck page finds a deck by a device's
connections in place of its one connection.

### 9.9 Permissions

No new permission is needed. Adding a connection to a device needs what
changing a device's connection needs today: write access to Device
Information, the Edge Agent config and the node's deployment.

## 10. Upgrade

### 10.1 What is converted

Only stored Edge Agent configs are converted. Device Information,
connection entries and driver definitions are not touched, because a
device's one `connection` is its first connection (section 5.1).

Each `deviceConnections` entry becomes a connection, and each device
nested under it becomes a device whose first connection is that entry.
No tag changes. Unnamed keys are carried over. The step sets `polled`
on each connection from its driver definition, which the Edge Agent's
in-memory conversion cannot do, so until a config is converted its
connections count as not polled. Three cases are handled
by rule:

- A device id found under two entries. The Edge Agent runs the later
  one today, so the later one is kept and the other is reported.
- An entry with no `uuid`, or one whose connection has no entry in
  ConfigDB. The step that registers connections runs first and gives
  every entry both. If one is still missing, that config is left in the
  old form and reported.
- A device entry with its own `payloadFormat`. It is dropped, because
  the Edge Agent never used it (section 6.1).

### 10.2 When it runs

The conversion is a new service-setup step. Like every step it runs on
each upgrade, and a config already in form 2 is left alone.

It runs last, after the step that registers connections and devices and
after the split driver move, in the container that follows the
publishing of this release's edge charts. It converts at once, with no
wait. An Edge Agent on the earlier release cannot read form 2 (section
10.3), so every device on the site stops publishing from the moment
its config is converted until its edge cluster has fetched the new
charts and its Edge Agent runs this release. Edge clusters fetch every
three minutes, so on a site that takes the charts unchanged the outage
is a few minutes for each cluster. The outage is accepted in return
for a shorter upgrade with no timer in it.

Each config is read and written with a version check, so a save made in
the Admin UI during the run is converted as saved. A setting holds the
conversion back for a site whose Edge Agents cannot be upgraded yet,
and a dry-run setting logs what it would do.

What each existing step does with a config in form 2:

| Step | With form 2 |
|---|---|
| Registering connections and devices (`manager-devices.js`) | Skips the registration, since every entry is already registered. Builds driver values from `connections` |
| Split driver move (`split-drivers.js`) | Moves a connection that is still on a built-in driver by changing its entry and removing the path from each tag that reads through it |
| Retired driver check, Edge Scout clean-up | Read `connections` through the accessors |
| Placement (`isa95.js`, the placement watcher) | Finds a device at `devices[]` by its instance UUID tag. A device appears once, so its placement tags are written once |

A site that upgrades from a release before version 7 runs the old-form
steps first and is converted last.

### 10.3 Edge Agents on each release

An Edge Agent on this release reads either form. Given the old form it
converts it in memory by the rules of section 10.1 and runs. The rules
are written twice, once in the shared library and once in the Edge
Agent, because the Edge Agent's tests cannot load the shared library.
Both are tested against the same fixture files.

An Edge Agent on the earlier release cannot read form 2. Given one, it
starts with no connections and publishes no devices, and it raises no
alert. Its node stays online. This lasts until it is upgraded:

- on a site with its own commits on the chart branch, until the site
  merges
- for an Edge Agent whose deployment pins an image, until the pin is
  removed
- for an Edge Agent with no deployment entry, until it is redeployed
- on a cluster that cannot fetch, until it can

Each Edge Agent on this release publishes a node metric
`Config_Format` with the value 2, beside the existing
`Config_Revision`. The Admin UI uses it in two ways:

- A node whose Edge Agent is online without that metric is marked
  "Edge Agent needs upgrading" on the node page and the device pages.
- A save that would write that node's config is refused, with the same
  message. This keeps a person from breaking an Edge Agent that the
  conversion has not reached, on a site where the conversion is held.

A save on a node whose config is still in the old form, to an Edge
Agent that does report the metric, converts that config and then
applies the change.

### 10.4 What the release notes must say

This is a one-way change of a stored config, as the move to split
drivers was, and its notes need the same weight:

1. Before the upgrade: merge the chart branch on a site that has its
   own commits, remove image pins from Edge Agent deployments, and
   close or reload every open Admin UI page afterwards.
2. What happens: the conversion, and an outage of every device until
   its Edge Agent runs this release, which is a few minutes on a site
   that takes the charts unchanged.
3. How to find an Edge Agent that is still on the earlier release: the
   mark on its node page, and a node that is online with no devices.
4. How to hold the conversion, and that editing is refused on nodes
   whose Edge Agents are still on the earlier release.
5. Going back to the earlier release after the conversion is not
   supported, and nothing converts a config back. The configs in the
   earlier form are not lost. The chart takes a `pg_dump` of the
   ConfigDB before every upgrade
   (`deploy/templates/hooks/pre-upgrade-backup.yaml`, on by default,
   the last five kept), and `acs-configdb/docs/backup-restore.md`
   says how to read or restore it. A restore returns the whole
   ConfigDB to its state before the upgrade, so it also undoes every
   other change made since.

## 11. Components and changes

| Component | Change |
|---|---|
| `lib/js-service-client` | The functions of section 9.5. Tag path removal, payload formats and driver ids applied to form 2. Placement functions that find a device at `devices[]` |
| `acs-edge` | Form 2 loading and the in-memory conversion. Connections built before devices. The metric index, subscriptions, data routing and writes by connection. Connection states, the alive rule, nulls and alerts. The `Config_Format` metric. The schema file |
| `acs-admin` | Device set-up without a connection. The device's connections list. The connection field and per-metric driver forms. Edge Scout by connection. CSV. Saves through the shared functions. The connection delete check. The earlier-release mark and refusal |
| `acs-service-setup` | The conversion step with its hold and dry-run settings. The existing steps changed as in section 10.2. The new alert type. Updated fixtures |
| `acs-placement-watcher` | No code change beyond the shared functions. Updated fixtures |
| `acs-cluster-manager` | None. Its searches still hold |
| `edge-helm-charts` | None. One container per connection, as today |
| Drivers and the driver protocol | None, subject to the poll check of section 8.3 |
| `acs-directory`, `acs-ingest`, `acs-i3x`, `acs-data-access`, `acs-monitor`, briefcase | None |
| Documentation | The driver protocol document's statements on groups, births, statuses and payload formats. The Edge Scout documents. The device set-up guide. Release notes |

## 12. Derived metrics

The two designs are built and reviewed together. This section states
how they meet, and the derived metrics design carries the same
statements.

- **A rule belongs to a device.** Its inputs are metrics of the device
  or direct reads. Metrics from two connections are inputs like any
  others, so a rule across two connections is written the same way, and
  the user story for inputs from two connections is met in the first
  release.
- **A direct read names its connection.** The `Connection` key on a
  direct-read input holds the UUID of one of the device's connections,
  with the first connection when absent, exactly as on a metric. A
  direct read counts as a use of its connection (section 4). "Move
  metrics" and the connection delete check both read inside rules.
- **Each input has a source.** The rule engine is told each input's
  connection, whether that connection is polled, and its poll interval.
  It uses them for the next four points.
- **Starting.** While a connection is starting, the inputs read through
  it keep the values carried across the reload. They are not marked
  invalid unless the connection becomes down.
- **A connection that is down, device alive.** The inputs read through
  it are marked invalid with the reason "connection down", and the
  rules that use them give null. A null is published once, for every
  kind of rule, and nothing more is sent for that metric until it has a
  value again. A group is the one exception: it publishes every member
  whenever any member changes, a null member included. When the connection returns the inputs are read once
  (section 8.3).
- **A device that is dead.** The engine is paused. It still takes each
  reading that arrives as the new value of its input, and it runs no
  rule and no timer. A count does not count, and an open window or
  timed state is abandoned. When the device is born the engine resumes,
  recalculates every rule that keeps no history, and gives those
  results for the birth, so that a birth never pairs a new reading with
  an old result. The order at a birth is: connection states are
  applied, the engine resumes, and the birth is published. A null that
  is in the birth is not sent again.
- **"Full set" across connections.** A repeat of an input restarts the
  set for the inputs on the same connection only. On one connection
  this is the rule as that design states it. Across two connections it
  lets a fast input repeat without discarding a slow one.
- **"Stale after".** The one time per rule applies to inputs on polled
  connections. An input that reports only on change is never stale by
  time.
- **A strobe on one connection and its value on another.** "When these
  inputs update" may be combined with a wait, so that the rule runs a
  short time after the strobe and takes the value delivered after it.
- **Which trigger the editor preselects.** Inputs all polled at one
  interval, on one connection or several, get "full set" with a stale
  time of three times that interval. Inputs polled at different
  intervals get a fixed interval equal to the slowest. Anything else
  gets "wait for the rest".
- **A change of source is a change of rule.** The revision that decides
  whether a rule's counts and carried values survive a reload includes
  each input's resolved connection.
- **The config.** A derived tag sits in a device's `tags` in form 2.
  A direct-read input in it carries an optional `Connection`, spelled
  as in the rule, because the keys inside a rule are kept as written.
- **Capability metrics.** Each design adds one node metric of its own:
  `Config_Format` here, and the rule engine's version in that design.
  Neither waits for the other.
- **Timestamps from two clocks.** A result takes the timestamp of its
  newest input. If one connection stamps its own payloads and another
  is stamped on arrival, results take their time from two clocks, and
  can step backwards by the difference between them.
- **Build order.** The rule library and its tests first, since they
  depend on nothing here. Then this design: form 2, the runtime and the
  Admin UI. Then the rule engine in the Edge Agent and the rule forms
  in the editor, on top of form 2. Nothing is then written twice.

## 13. Testing

The Edge Agent's tests cannot load an ES-module library and run under
an old test runner, so they stay in TypeScript and use fixture files
shared with the library's tests.

| Level | What it covers |
|---|---|
| Shared functions | Plain-data tests of each function in section 9.5. A device with one connection, with several, with a metric on a connection it does not list, and with a connection on another node. A device entry's unnamed keys kept by `apply_device` |
| Conversion | Fixture pairs of an old config and its form 2. Unnamed keys, a device under two entries, an entry with no `uuid`, a device with its own payload format. The same pairs are run by the library and by the Edge Agent's in-memory conversion. Converting twice changes nothing |
| Earlier release | An Edge Agent of the earlier release given form 2 starts with no devices. An Admin UI bundle of the earlier release given form 2 fails to save and writes nothing, to the config or to the driver values |
| Edge Agent, routing | One device on two live connections that use the same address string. Each reading reaches only the metric on its own connection, decoded with that connection's payload format |
| Edge Agent, state | Every row of the table in section 8.2, including a start with connections reporting seconds apart and one that never reports. A reload gives one death and one birth per device, with no null burst and no alert. Nulls on a connection going down, the poll on its return, and the alert metrics. A birth while one connection is down |
| Edge Agent, writes | A command that names metrics on two connections, with one connection down, for a driver that confirms writes and one that does not |
| Both designs together | A rule with inputs on two connections through an outage of each, a device death with one connection still delivering, and a reload. The replay format of the derived metrics design gains lines for a connection going down, a connection returning, a pause and a resume |
| Existing golden tests | Must pass with their fixtures converted. A device with one connection must give the same births and data, byte for byte. A config that holds keys the loader does not know must give the same births and data as the config without them (section 6.2) |
| Test helpers | One shared fake broker that holds several listeners, in place of the per-file fakes that hold one |
| Admin UI | Device set-up to first mapped metric, with one connection and with two. The connection field above a driver's custom form. Explicit nulls for removed keys on save. Edge Scout warnings by connection. CSV round trip with a connection column and with an old file. The delete check. The refusal for an earlier-release Edge Agent |
| service-setup | The conversion step with a fake ConfigDB, including the hold and dry-run settings. Each existing step on a form 2 config |
| End to end | Two mock OPC UA servers on a development cluster, as one device. Each connection stopped in turn, with the device checked in the Directory, the historian, the UNS and i3X |
| Upgrade | A site on the earlier release with existing devices is upgraded and nothing is edited. Every device publishes the same birth as before |

The demonstration is one robot as one device, read over OPC UA from
its controller and its PLC at once. It is run on mock servers first,
and on the real cell when its owners agree.

## 14. Limits and open items

Limits that follow from decisions or from current behaviour:

- A device and all of its connections are on one node.
- Readings from two connections are never in one data message and never
  share a timestamp.
- A null on a metric of a connection that is down is not visible in any
  ACS consumer. The alert of section 8.4 is.
- After an outage of an optional connection, a metric whose driver does
  not answer a poll stays null until the driver next reports it.
- The same outage has two outcomes. On a device's only or required
  connection the device dies and its values are held for the next
  birth. On an optional connection its metrics go null.
- The first time a connection is used on a node, and the last time, the
  Edge Agent's pod restarts. Every device on the node goes offline for
  that time, and the counts and windows of derived metrics start again.
- An Edge Agent on the earlier release publishes nothing after the
  conversion until it is upgraded and raises no alert about it.
  Nothing converts a config back. The configs in the earlier form are
  in the ConfigDB backup taken before the upgrade (section 10.4).
- `Device Control/Polling Interval` shows the first connection's
  interval only.
- A connection's poll interval and payload format apply to every metric
  read through it. Two metrics that need different settings on one
  piece of equipment need two connections.
- A device cannot set a publish interval in the Admin UI, so there is
  no way to send the readings of two connections in one message.
- The config is still written from the browser, by whoever saves, and
  nothing validates Device Information or the Edge Agent config in
  ConfigDB. The checks of section 5.3 are the only checks.
- A CSV file with a rule that names a connection can only be imported
  on the node it came from.
- A missing secret still empties the whole Edge Agent's config until it
  arrives.

Open items:

- Whether each driver answers a poll for an address it subscribes to
  (section 8.3) is checked per driver during the build.
- Whether this release is a major version, as the one-way move to split
  drivers was.
- The demonstration on real equipment needs the cell owners' agreement
  and dates.
- A review of this design with a second engineer is planned before any
  build starts.

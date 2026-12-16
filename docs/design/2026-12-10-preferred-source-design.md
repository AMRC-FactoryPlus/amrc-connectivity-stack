# Preferred source for a metric: software design

> [!NOTE]
> **Status: approved, not built.** The project owner has approved this design. Nothing in it is built yet, and a review by a second engineer is planned before any build starts.

## 1. Purpose

Equipment often has two sources for the same real value. One is slow
and always publishes, such as a robot controller that reports a joint
angle ten times a second. The other is fast and publishes only some of
the time, such as a high-speed stream that sends the same angle a
thousand times a second while a capture runs.

Today the fast source needs a device of its own. With the multiple
connections design the fast source can share the device, but it still
needs its own place on the schema, so one real value appears twice and
every consumer has to know which of the two to read.

This design lets a read metric name a second source, called its
preferred source. The Edge Agent reads both sources, and the metric
takes its value from the preferred source whenever that source is
publishing. The schema, the historian, the UNS and i3X see one metric.

The design answers six questions:

| Question | Section |
|---|---|
| How a preferred source is stored, centrally and in the Edge Agent config | 5, 6 |
| How the Edge Agent decides that the preferred source is publishing | 7.1, 7.2 |
| What is published when the preferred source stops, so that the stored series has no gap | 7.3, 7.4 |
| How a consumer can tell which source was in use | 8.2 |
| Where a command to the metric goes | 9 |
| How a preferred source is set up in the Admin UI | 11 |

### 1.1 Scope

In scope:

- Three optional keys on a read metric in the origin map, one optional
  number on a connection and one optional list on a device.
- The same additions to the Edge Agent config, with no new config
  version.
- The Edge Agent runtime: reading a second source for a metric,
  choosing between the two sources, and publishing which is in use.
- One alert per device and preferred connection.
- The Admin UI: the metric form, the connection dialog, the device
  page, Edge Scout and CSV.

Out of scope:

- More than two sources for a metric.
- Any conversion between the two sources. The unit, the scale and the
  type must match at the equipment.
- A command to the preferred source.
- A signal from the equipment that says which source is live. Section
  16 says how one can be added later.
- A limit on the rate at which a metric publishes.

### 1.2 Relation to the other two designs

This is a third design, with its own specification. It is built after
the multiple connections design, because a device has one connection
today and the keys this design adds are additions to the config form
that the multiple connections design introduces. It changes no rule in
that design or in the derived metrics design. A preferred source is
not a rule kind in derived metrics, and it uses no part of the rule
engine.

Section 14 lists five statements in the two earlier designs that let
this design fit later with no conversion.

## 2. Current behaviour the design relies on

Every statement here was read in the code on the development branch.
Nothing was run. File references are relative to the repository root.

### 2.1 The Edge Agent read path

- A connection records when each driver message arrives, per address,
  before anything tests whether the value changed
  (`acs-edge/lib/devices/driver.ts:481`). It gathers a batch for 10 ms
  and then delivers it.
- Report by exception is a strict comparison with the metric's stored
  value, followed by a deadband test
  (`acs-edge/lib/device.ts:473-476`). Nothing publishes a value again
  once it has been published, so a reading that is dropped is not seen
  again until the value changes.
- The payload's own timestamp is parsed only for a value that passed
  that comparison (`device.ts:481-490`). A value with no timestamp in
  the payload is stamped with its arrival time (`device.ts:495`).
- A device with a publish interval buffers its changed metrics and
  publishes them together (`device.ts:678-690`). One data message can
  therefore already hold several samples of one metric, each with its
  own timestamp.
- A config reload rebuilds every connection and device, and nothing
  survives it (section 2.2 of the multiple connections design).

### 2.2 Drivers

- A driver's status does not say that data is arriving. The UDP driver
  is up as soon as its socket is bound and stays up while no datagram
  arrives (`edge-udp/src/handler.rs:68-90`).
- A driver built on the JavaScript driver library rejects its whole
  address map when one address is bad, and then reports `ADDR` in
  place of `UP` (`lib/js-edge-driver/lib/driver.js:187-207`, `:518`).
  One bad address therefore takes the connection down for every device
  on it.
- A driver serves one connection and knows nothing of devices or
  metrics.

### 2.3 Central configuration and the consumers

- i3X treats any key under a metric whose value is an object as a
  child container (`acs-i3x/lib/object-tree.ts:1419-1425`). A key whose
  value is a string or a number leaves the metric a leaf.
- The Sparkplug historian and the UNS ingester take a sample's time
  from the metric, then from the payload, then from the arrival of the
  message (`acs-ingest/lib/ingest/sparkplug_historian.ex:136-142`,
  `uns_ingester.ex:240`). A value that is published late with its own
  timestamp is therefore stored at that timestamp.
- The UNS ingester puts the samples of a metric that one Sparkplug
  message holds more than once into one UNS message, sorted by time,
  with the newest as the value (`uns_ingester.ex:27-31`).
- The Sparkplug historian and the UNS ingester are two separate
  Sparkplug paths (`acs-ingest/lib/ingest.ex:106-149`).
- No consumer stores a property that arrives with a single value. The
  historians and the UNS ingester skip null values and are not told
  about a death (section 2.7 of the multiple connections design).
- InfluxDB keeps one value for a series at one nanosecond. A second
  point at the same time replaces the first.

### 2.4 How other systems choose between two sources

Two established designs solve the same problem. The ROS `twist_mux`
gives each input a priority and a timeout, and uses the input with the
highest priority among those that have delivered within their timeout.
The Input Selector block of Foundation Fieldbus chooses among inputs
and publishes a second output that says which input is selected. Both
judge an input by when its data arrives at the receiver, and both
report the choice beside the value and not inside it. This design
follows both.

## 3. Decisions

Decisions taken by the project owner:

| Question | Decision | Reason |
|---|---|---|
| What kind of feature this is | A feature of a read metric, with its own design. It is not a rule kind in derived metrics | Two sources of one real value are one metric. A derived metric is a different metric that cannot be written and is null when an input has no value |
| Which source wins | The preferred source, whenever it is publishing | Fast sources do not always publish, and when they do they are the better signal |
| What is stored after the preferred source stops | The ordinary readings from the wait, each at its own time. The metric does not hold the last preferred value in the stored series | The historian respects timestamps, so the stored series can have no gap and no held value |
| How a preferred source is added in the Admin UI | The metric form shows the preferred source fields only after "Add preferred source" is pressed | Most metrics have no preferred source |
| Order of work | After the multiple connections design | A device has one connection today |
| Generality | The design covers any equipment with a slow source and a fast source for the same value | The robot with a controller and a stream is the demonstration, not the shape |
| Where a preferred source is stored | On the metric, as three keys whose values are strings (section 5.1) | The mapping cannot fall out of step with the schema, and i3X still sees a leaf |
| The test for "publishing" | Readings that keep arriving within a timeout, measured on the Edge Agent's clock (section 7) | It works for any protocol and needs nothing from the driver or the equipment |
| A connection that a device uses only for preferred sources | It takes no part in the alive rule, raises no connection alert and cannot be marked required (section 8.3) | Adding a stream then never changes when a device goes offline, and an idle stream raises nothing |
| A default for the preferred connection | None. The key must be present (section 5.1) | A missing key that meant "the first connection" would put a stream address on the controller's driver, which can take that connection down (section 2.2) |
| An ordinary value whose time is not later than the last published time | Published with its time moved to one nanosecond after the last published time, by at most 2 seconds (section 7.4) | The value is measured and current. Dropping it can leave the metric wrong until the value next changes (section 2.1) |
| The time on a change of the "in use" metric | True carries the time of the first preferred reading taken. False carries the time of the last preferred reading taken, plus one nanosecond (section 8.2) | The record of captures then lines up with the stored values |
| An alert when the two sources disagree | Included, as an alert only. It never changes the choice of source (section 8.5) | No other check finds a wrong channel, a wrong unit or a stream that repeats its last frame |
| A limit on the published rate | None. A measured run sets the supported rate (section 16) | The same stream costs the same on a device of its own |

Approaches that were considered and not taken:

| Approach | Why it is not taken |
|---|---|
| A set declared on the device, in which every metric switches together | The mapping is stored in a second place, keyed by metric name, and can fall out of step with the schema. One wrong path switches the feature off for every member. It is the heaviest approach to build and to configure |
| Switch only on a signal from the equipment | A stream with no "capture running" signal is the common case, and this approach does not serve it. Such a site would use a slow timeout in both directions and lose the start of every capture |
| Publish both sources and choose centrally | The Sparkplug metric always carries the slow value, so the better signal does not replace it. The historian and the UNS read Sparkplug on two separate paths (section 2.3), and the two paths could choose differently |
| A rule kind in derived metrics | A derived metric is no longer a read metric and cannot be written. Its result is null when any input has no value, which is the opposite of a fallback |

## 4. Concepts

**Ordinary source.** The metric's connection, address and path, as the
multiple connections design defines a source. It is the only place a
command goes.

**Preferred source.** An optional second connection, address and path
for the same real value. It is read and never written.

**Reading.** One good value for one metric from one source, counted
before the change test. An unchanged value is a reading. A null, a
path that matches nothing and a value that does not convert are not
readings.

**Publishing.** A preferred source is publishing for a metric from the
arrival of a reading until the preferred timeout has passed with no
further reading.

**Source in use.** The source a metric takes its values from now. It
is held per metric in memory and is never stored.

**The wait.** The time between the last preferred reading and the
moment the Edge Agent decides that the preferred source has stopped.

**Kept readings.** The ordinary readings that arrived after the newest
preferred reading while the preferred source was in use. They are
published when the wait ends (section 7.3).

**Preferred-only connection.** A connection that a device uses for
preferred sources and for no ordinary source and no direct read.

```
  Device  Robot_1
    |-- connections ......... Controller (first), Stream
    |-- metric  Axes/1/Angle/Actual
    |       ordinary source    Controller   ns=2;s=J1.Angle
    |       preferred source   Stream       $.q[0]
    '-- metric  Serial_Number          static value
```

## 5. Central configuration

Every new value is a string, a number or a list of strings, so i3X,
Data Access and the Admin UI tree still see each metric as a leaf
(section 2.3). Nothing that is stored today is converted.

### 5.1 The origin map

A read metric gains three optional keys:

```json
"Actual": {
  "Sparkplug_Type": "Double",
  "Eng_Unit": "deg",
  "Address": "ns=2;s=J1.Angle",
  "Record_To_Historian": true,
  "Preferred_Connection": "<UUID of the stream connection>",
  "Preferred_Address": "",
  "Preferred_Path": "$.q[0]"
}
```

A metric has a preferred source when it has `Preferred_Address` or
`Preferred_Path`. `Preferred_Connection` has no default and must be
present. The two sources may be on one connection, for example two
topics on one broker, and they must then differ in address or path.

### 5.2 The connection entry

A connection's entry in ConfigDB gains one optional number,
`preferredTimeout`, in milliseconds. It is 1000 when absent and may be
100 to 60000. It applies wherever a metric names the connection as its
preferred source, so every metric that uses a stream shares one
timeout.

### 5.3 Device Information

A device gains one optional top-level list:

```json
"preferredPaused": ["<UUID of the stream connection>"]
```

The device does not use preferred sources on a listed connection. The
mapping stays in the origin map. The list is absent when it is empty,
and a merge patch replaces it whole, as it does `connections`.

### 5.4 Checks

`check_device` gains these checks. Each refuses the save and names the
metric:

- A preferred source needs an ordinary source on the same metric, and
  no rule and no static value.
- `Preferred_Connection` is present and is one of the device's
  connections.
- The two sources differ in connection, address or path.
- `preferredPaused` holds only the device's connections.
- A preferred-only connection is not in `requiredConnections`.
- No metric of the device has a name under `Preferred_Source/`.

`preferredTimeout` is checked when the connection is saved. It must be
a whole number from 100 to 60000.

Four conditions give a warning and do not refuse the save:

- The node's Edge Agent has not published the capability metric of
  section 8.6.
- The preferred timeout is shorter than the poll interval of the
  ordinary connection. The wait can then end before any ordinary
  reading arrives.
- A rule that takes the metric as an input has a `Stale_After` no
  longer than the timeout plus the ordinary poll interval (section
  10).
- The preferred connection has a binary payload format. The bytes are
  then read with the metric's own type and byte order.

### 5.5 Sizes

A preferred source adds approximately 105 bytes plus the address and
the path to a metric, in the origin map and again in the Edge Agent
config. Both stay subject to the 100 kb body limit of ConfigDB.

## 6. The Edge Agent config

The config stays in form 2 of the multiple connections design. A tag
gains `preferredConnection`, `preferredAddress` and `preferredPath`. A
connection entry gains `preferredTimeout`. A device entry gains
`preferredPaused`.

```json
{
  "Name": "Axes/1/Angle/Actual",
  "type": "Double",
  "method": "GET",
  "address": "ns=2;s=J1.Angle",
  "recordToDB": true,
  "preferredConnection": "<UUID of the stream connection>",
  "preferredAddress": "",
  "preferredPath": "$.q[0]"
}
```

`device_tags`, `apply_device` and `apply_connection` in the shared
library, and the Edge Agent's config loader, copy from fixed lists of
keys, so each needs a named change. The editor sends an explicit null
for each of the three metric keys when a preferred source is removed,
and when a metric is given a rule or a static value.

A device with no preferred source has no new key anywhere and takes
the same read path. Its births and data are byte for byte those of the
multiple connections design.

## 7. Choosing the source

### 7.1 Clocks and readings

The arrival time of a reading is the time the Edge Agent already
records when the driver's message reaches it, before the 10 ms
gathering (section 2.1). The timeout uses differences of the monotonic
part of that time, so a step of the wall clock causes no change of
source. A payload timestamp never decides whether a source is
publishing. The driver's status does not decide it either, because a
driver can be up and silent (section 2.2).

An unchanged value counts as a reading, so a stream that sends the
same value again is still publishing.

A reading is in step when its payload timestamp differs from the wall
clock at its arrival by no more than 2000 ms. The limit is a setting
of the Edge Agent. A reading that is stamped on arrival is always in
step. A preferred reading that is out of step is ignored. While the
newest ordinary reading of a metric is out of step, the preferred
source is not used for that metric, and the metric behaves as it does
without this design.

### 7.2 The rule

The rule applies to each metric that has a preferred source.

1. **Start.** Every metric starts on its ordinary source, after a
   start and after a reload. Nothing about the choice is carried
   across a reload.
2. **Take over.** When an in-step preferred reading arrives while the
   preferred connection is up and not paused, the metric changes to
   the preferred source at that reading. There is no wait and no
   count, so the first sample of a capture is used.
3. **Stay.** Each preferred reading restarts the timeout and discards
   the kept readings. An ordinary reading that arrives is decoded and
   kept. It is not published and is not given to the rule engine.
4. **Return after a silence.** While any metric has its preferred
   source in use, a check runs every 50 ms. A metric whose last
   preferred reading arrived more than the preferred timeout ago
   returns to its ordinary source. Before the check acts, it waits one
   turn of the event loop and looks again, so that readings waiting
   behind a stalled event loop are handled first.
5. **Return at once.** A metric returns to its ordinary source at once
   when the preferred connection leaves `UP`.

Metrics that are fed by the same driver messages share one timeout and
one check, so they change source in the same data message in each
direction, with no stored group. A pose is therefore never half from
each source. A metric that the stream stops carrying returns alone.

The timeout is the only damping. The Edge Agent never changes the
timeout. It counts the returns for each device and preferred
connection, and more than 10 in 60 seconds raises the fault of section
8.5.

### 7.3 The return to the ordinary source

When a metric returns to its ordinary source, the Edge Agent publishes
the kept readings. Each goes through the change test in the order it
arrived, and each that passes is published with its own timestamp. All
of them go out in one data message, together with the change of the
"in use" metric (section 8.2). The rule engine receives the same
readings in the same order.

The stored series then follows the preferred source up to its last
reading and the ordinary source from that reading on. The historian
stores no gap and no held value, because it stores each value at the
value's own time (section 2.3).

| Time (ms) | Event | Published |
|---|---|---|
| 1000.0 | First stream reading arrives | The stream value, and "in use" true, both at the stream's time |
| 1000.0 to 3000.0 | Stream readings arrive every 1 ms, controller readings every 100 ms | Each stream value. Each controller reading is kept until the next stream reading discards it |
| 3000.0 | Last stream reading arrives | The stream value |
| 3040, 3140, 3240, 3340, 3440 | Controller readings arrive | Nothing. The five readings are kept |
| 3520 | The check finds 520 ms of silence, with a timeout of 500 ms | One data message: the kept readings that pass the change test, at their own times from 3040 to 3440, and "in use" false at 3000.000000001 |
| 3540 | Controller reading arrives | The controller value, as for any read metric |

A consumer that shows live values sees the last stream value from
3000 until 3520, and then the controller values. Only the stored
record is free of the held value, because the Edge Agent cannot know
that the stream has stopped until the timeout ends.

Three cases differ from the table:

- **No ordinary reading arrived in the wait.** Nothing is published
  for the metric, and the metric keeps its value until the ordinary
  source next reports. For a polled connection that is at most one
  poll interval. Section 16 states the effect for a source that
  reports only on change.
- **The ordinary connection is down and the device is alive.** The
  kept readings are published as above, and the metric is then
  published as null once, as section 8.3 of the multiple connections
  design requires.
- **The device is dead.** Nothing is published, as for any metric of a
  dead device.

The number of kept readings for a metric is bounded by the readings
its ordinary source delivers in one timeout plus 50 ms.

### 7.4 Time order

This rule applies only to a metric that has a preferred source. A
value is never published with a timestamp that is not later than the
last one published for that metric.

- A preferred reading that is not later is skipped. It still counts as
  a reading for the timeout. The time it covers already holds ordinary
  values, so the stored series has no gap. With a stream clock that
  runs behind, this costs the first samples of a capture, for at most
  the difference between the clocks.
- An ordinary reading that is not later is never dropped. It is
  published with a timestamp one nanosecond after the last published
  one. This includes a kept reading and a value stored by the write
  path. With a stream clock that runs ahead, the ordinary values after
  a capture carry compressed timestamps until the Edge Agent's clock
  passes the stream's last timestamp, for at most 2000 ms.

An ordinary reading is never dropped because report by exception sends
a value once (section 2.1). A source that reports only on change would
never send the dropped reading again.

### 7.5 Report by exception and deadband

A metric has one baseline, the last published value. Readings of
either source are tested against it. A change of source never forces a
publish.

### 7.6 Runtime changes

The device subscribes on the preferred connection with its preferred
addresses. The metric index of section 7.2 of the multiple connections
design gets a second entry for the metric under its preferred source,
marked as preferred, so that a reading arrives knowing which source it
is from. Within one delivery a metric's preferred reading is applied
before its ordinary reading, so two sources on one connection never
put values of both in one data message. The driver protocol and every
driver are unchanged.

Each metric with a preferred source holds the source in use, the
arrival time of the last preferred reading, and the kept readings. The
metric store keeps its one value and one timestamp.

The payload timestamp is needed for every preferred reading, where
today it is parsed only for a changed value (section 2.1). It is
parsed once per message, since it is a top-level field shared by every
metric on the address.

A device with no preferred source does no extra work per reading. No
other cost has been measured (section 16).

## 8. Sparkplug

### 8.1 One metric

A metric with a preferred source has one name, one alias, one type and
one unit. A change of source needs no rebirth. In a birth the metric
carries the value of the source in use, and three more properties:
`preferredConnection`, `preferredAddress` and `preferredPath`.

### 8.2 Which source is in use

The device publishes one Boolean metric for each preferred connection
it uses, `Preferred_Source/<driver id>/In_Use`. It is true while any
of the device's metrics takes its value from that connection.

A change goes out in the same data message as the values. True carries
the timestamp of the first preferred reading taken. False carries the
timestamp of the last preferred reading taken, plus one nanosecond.
The series therefore lines up with the values on the values' own
clock, and a query can find the captures.

No stored value says which source produced it, because no consumer
stores a property that arrives with a single value (section 2.3). The
"in use" metric is the only record.

### 8.3 The alive rule

A preferred-only connection is not an active connection. It takes no
part in the alive rule of section 8.2 of the multiple connections
design, gets no connection alert under section 8.4 of that design, and
cannot be marked required.

A device with one ordinary connection therefore lives and dies exactly
as it did before a stream was added. An idle stream raises nothing,
and a capture driver that is not up between captures raises nothing. A
connection that also carries an ordinary source or a direct read is
active through that use.

### 8.4 Nulls

A metric is null only when the source in use, or the source the metric
would return to, cannot supply a value.

| Event | Result for the metric |
|---|---|
| The preferred connection goes down | No null. The metric returns to its ordinary source (section 7.2) |
| The ordinary connection goes down while the ordinary source is in use | The null of section 8.3 of the multiple connections design |
| The ordinary connection goes down while the preferred source is in use | No null while preferred readings arrive. At the return, the kept readings and then one null (section 7.3) |

### 8.5 An alert for each preferred connection

A device publishes one alert for each preferred connection it uses, at
`Alerts/Preferred_Source/<driver id>/`, with a new alert type,
"Preferred source fault". Its instance UUID is derived from the
device's instance UUID, the connection's UUID and the fixed name
`Preferred_Source`, so it can never equal the connection alert of the
multiple connections design.

A String metric, `Preferred_Source/<driver id>/Fault`, gives the
reason:

| Value | Meaning |
|---|---|
| `None` | No fault |
| `Driver` | A preferred-only connection reports `CONF`, `AUTH` or `ADDR` |
| `Clock` | Readings are being ignored as out of step (section 7.1) |
| `Disagreement` | The two sources disagree |
| `Timeout` | More than 10 returns in 60 seconds (section 7.2) |

The disagreement check never changes the choice of source. While the
preferred source is in use, each ordinary reading of a numeric metric
that has `Eng_Low` and `Eng_High` is compared with the smallest and
largest preferred values taken since the ordinary reading before the
previous one, widened by 5 percent of the range. A Boolean agrees when
the stream showed the same state in that time. Five disagreeing
readings in a row set the fault, and five agreeing readings clear it.
The thresholds need a trial on real data before they are fixed.

A stream is idle between captures, so the editor cannot show the two
values side by side when the mapping is made. The check is what
reports a wrong channel, a wrong unit or a stream that repeats its
last frame.

### 8.6 A capability metric

The node birth gains one node metric, `Preferred_Sources`, with the
value 1. The Admin UI reads it to know whether a node's Edge Agent
supports this design.

## 9. Writes

A command to a metric with a preferred source goes to the metric's
ordinary address through its ordinary connection, as section 7.3 of
the multiple connections design routes every command. The write path
reads neither the preferred keys nor the source in use. Nothing
chooses a connection at run time, and adding, removing or pausing a
preferred source cannot move a command. The preferred address is never
a write target.

A write fails at once when the ordinary connection is down or the
device is dead, even while the stream supplies values.

The value that a write stores counts as an ordinary reading. While the
preferred source is in use the value is kept and not published, and it
cannot change the choice of source.

## 10. Derived metrics

A metric with a preferred source stays a read metric. It is not marked
derived, it can be written, and it is an allowed input to a rule.

- The rule engine receives the readings of the source in use, after
  the time order rule and before the change test. At a return it
  receives the kept readings in the order they arrived (section 7.3).
- The source the engine is told is the ordinary source: its
  connection, whether that connection is polled, and its poll
  interval.
- A rule receives no sample of the metric during the wait. A
  `Stale_After` that is no longer than the timeout plus the ordinary
  poll interval can therefore mark the input stale at the end of every
  capture, which is why section 5.4 warns about it.
- A change of source at run time does not change `derivedRev`. Adding
  or changing a preferred source does, because `derivedRev` is
  calculated from the three preferred keys of an input metric as well.

## 11. The Admin UI

- **Metric form.** An "Add preferred source" button sits under the
  address fields of a read metric. It opens one block with a
  connection field and the address and path fields of that
  connection's driver. The block has a "Remove" control. A static
  metric and a derived metric do not have the button.
- **Connection dialog.** "Preferred timeout (ms)", saved only when it
  is not 1000.
- **Device page.** Each connection row counts its uses as an ordinary
  source and as a preferred source separately. A row with preferred
  uses has a "Preferred source" badge, a status that follows `In_Use`
  and `Fault`, and "Pause preferred values" or "Resume preferred
  values" in its menu, which writes `preferredPaused`. A
  preferred-only connection has no "Mark as required".
- **Edge Scout.** "Use this address" on a metric that already has a
  source offers two actions, "Replace address" and "Set as preferred
  source". Bulk mapping offers the same choice. Warnings test each
  source against the scan of its own connection.
- **CSV.** Three more columns. A file without them changes nothing. A
  row with a preferred address and no connection name is reported and
  not applied.
- **Uses of a connection.** A preferred source counts as a use of its
  connection for "Remove", for the delete check and for "Move
  metrics".

## 12. Upgrade

Nothing is converted. `acs-service-setup` adds the alert type. On each
upgrade it also applies `apply_device` again to any device whose
origin map has preferred keys that its stored tags lack, which repairs
a save made from a page that was loaded before the upgrade.

An Edge Agent on the multiple connections release ignores the new keys
and runs every metric on its ordinary source (section 14). A save to
such a node is allowed, with a warning. A return to the earlier
release needs no change to stored config.

## 13. Components and changes

| Component | Change |
|---|---|
| `lib/js-service-client` | The three metric keys, the timeout and the paused list in `device_tags`, `apply_device`, `apply_connection` and `check_device` |
| `acs-edge` | The second index entry and subscription. The rule of section 7, the kept readings and the time order rule. The "in use" metric, the alert and the capability metric. Preferred-only connections in the alive rule |
| `acs-admin` | The metric form, the connection dialog, the device page, Edge Scout and CSV, as in section 11 |
| `acs-service-setup` | The new alert type and the repair step of section 12 |
| Drivers and the driver protocol | None |
| `acs-directory`, `acs-ingest`, `acs-i3x`, `acs-data-access`, `acs-monitor` | None. They carry one metric at a higher rate during a capture |
| Documentation | The device set-up guide, the Edge Scout documents and release notes |

## 14. What this design relies on in the other two designs

This design relies on five statements in the two earlier designs. Each
is one sentence or two in the section named.

| Design and section | Statement | Why this design needs the statement |
|---|---|---|
| Multiple connections, 6.2 | The Edge Agent's form 2 loader ignores a key it does not know on a tag, on a connection entry and on a device entry. A golden test gives a config that holds such keys the same births and data as the config without them | A later release can then add keys with no change of config version, and an Edge Agent on the earlier release is safe when it meets them |
| Multiple connections, 4 | A connection is active through a metric's source or a rule's direct read, and through no other use of the connection | As written, a preferred source is a read through its connection, and adding a stream would change when a device is alive |
| Multiple connections, 8.3 | The metrics of a connection are those whose source is on it. A design that gives a metric a second source states which connection this rule follows for that metric | The rule as written would null a metric that still has a good value from its other source |
| Multiple connections, 7.3 | The connection of a metric, for a command, is the one its `Connection` key names, or the first connection, and the target is its `Address`. Nothing at run time chooses either | This design relies on that reading to keep commands away from the preferred source |
| Derived metrics, 7.1 | The samples of a metric input are the readings that the metric takes as its own value. Where a design lets a read metric take its value from one of two sources, the samples are the readings of the source in use, and the source the engine is told is the metric's `Connection`, `Address` and `Path` | The engine's assumptions about one source then stay true with no new case |

## 15. Testing

| Level | What it covers |
|---|---|
| Shared functions | The checks of section 5.4. The three keys written, changed and removed with explicit nulls by `apply_device`. A device with no preferred source gives the same config as before |
| Edge Agent, the rule | Each step of section 7.2 with a fake clock. A take over at the first reading. A return after the timeout and at once when the connection leaves `UP`. An unchanged value that counts as a reading. A reading that is out of step. Metrics on one message that change source together |
| Edge Agent, the return | The table of section 7.3, with the kept readings published in one data message at their own times. The three cases under the table. A kept reading discarded by a later preferred reading |
| Edge Agent, time order | A stream clock that runs behind and one that runs ahead, each by less than 2000 ms. An ordinary reading that is never dropped |
| Edge Agent, Sparkplug | The "in use" metric and its timestamps. A preferred-only connection that goes down with no death and no connection alert. Each row of the table in section 8.4. Each value of `Fault` |
| Edge Agent, writes | A command while the preferred source is in use reaches the ordinary address. A write with the ordinary connection down fails at once |
| Both designs together | A rule with an input that has a preferred source, through a capture and a return, with the replay format of the derived metrics design |
| Existing golden tests | A device with no preferred source gives the same births and data, byte for byte |
| Earlier release | An Edge Agent of the multiple connections release given the new keys publishes the same births and data as without them |
| Admin UI | The button, the block and "Remove". The two Edge Scout actions. A CSV round trip with the three columns and with an old file. Pausing and resuming |
| End to end | One mock OPC UA server and one mock stream as one device on a development cluster. A capture checked in the historian, the UNS and i3X, with no gap and no held value in the stored series |
| Rate | A run at 1,000 samples a second for each metric through the Edge Agent, the Directory, both historians and i3X (section 16) |

## 16. Limits and open items

Limits that follow from decisions or from current behaviour:

- Silence is the only evidence that a preferred source has stopped. A
  source that reports only on change looks stopped when its value is
  steady, and the metric returns to its ordinary source. A stalled
  stream that repeats its last frame looks live. The disagreement
  check reports the second case and does not change the choice.
- A live view shows the last stream value for the timeout plus up to
  50 ms after a capture. The stored series does not (section 7.3).
- An ordinary source that reports only on change, and that did not
  report during the wait, leaves the metric on the last stream value
  until the source next reports.
- A polled value is stamped when it arrives and not when it was read.
  The first kept reading can therefore describe a moment before the
  last stream sample, and a counting rule can see one false edge at
  the end of a capture.
- A source whose clock differs from the Edge Agent's clock by more
  than 2000 ms cannot be a preferred source.
- No conversion is done between the sources. A stream in another unit,
  scale or binary type than the schema metric cannot be a preferred
  source.
- No stored point records its source. The "in use" metric is per
  device and connection, and Data Access does not serve it because it
  is not in the origin map.
- A capture is not published while the device is dead.
- Any config save reloads the Edge Agent, and every metric starts
  again on its ordinary source. Pausing or resuming preferred values is
  such a save.
- A client that confirms a write by watching for the value sees no
  echo while the preferred source is in use.
- Consumers carry the stream's rate on the schema metric. That means
  two InfluxDB writes per value, a Directory transaction per data
  message, and rules that run at the fast rate.
- A preferred address that a driver rejects takes that driver's whole
  connection to `ADDR` (section 2.2). On a connection that also
  carries ordinary sources this takes those metrics down. A preferred
  address is often mapped while the stream is idle and cannot be
  scanned.
- A metric has at most two sources.

Open items:

- Nothing is measured. The rate test of section 15 is a condition of
  release, and the supported rate is written into the guide from its
  result.
- The design relies on two behaviours of the multiple connections
  build that do not exist yet: the form 2 loader that ignores unknown
  keys, and a Boolean metric outside the schema reaching the UNS and
  i3X. Both need a test in that earlier release.
- Whether an ordinary source that reports only on change should have
  its newest value published at a return when no reading arrived in
  the wait. The value would be current and its time would be moved, as
  in section 7.4.
- A signal from the equipment, such as "capture running", can be added
  later as one more optional key that must also be true. It needs no
  change to anything stored by this design, and it is the only thing
  that would stop a stalled stream from being used.
- A review of this design with a second engineer is planned before any
  build starts.

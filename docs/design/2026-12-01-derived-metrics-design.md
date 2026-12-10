# Derived metrics in the Edge Agent: software design

> [!NOTE]
> **Status: approved, not built.** The project owner has approved this design. Nothing in it is built yet, and a review by a second engineer is planned before any build starts.

## 1. Purpose

Many machines report values that are not usable as they arrive. A robot
reports a joint angle in radians when the schema asks for degrees, a
controller packs eight states into one status word, and a "running"
state only exists as the combination of three separate signals. Today
the only places to fix this are the PLC program, which the equipment
owner often cannot change, and each application that reads the data,
which means the same calculation is written several times and can
disagree.

A derived metric moves that calculation into the Edge Agent. It is a
metric whose value the Edge Agent calculates from one or more values it
already reads, and then publishes as an ordinary Sparkplug metric. A
consumer finds it, stores it and gets access to it exactly as it does a
measured value, and does not need to know it was calculated.

This document describes how derived metrics are configured, how the
Edge Agent calculates them, what is published, and which parts of ACS
change. Section 2 records the current behaviour the design depends on.
Sections 3 to 12 give the design. Sections 13 to 18 cover the changes
per component, testing, the user stories, delivery and the limits.

The design is built together with the multiple connections design
(`2026-12-01-multiple-connections-design.md`, in this directory), which
lets one device take its metrics from several connections. Section 16
states how the two designs meet, and section 17 gives the order of the
build.

### 1.1 Scope

In scope:

- a rule on a metric that calculates its value from one or more inputs
- inputs read through any of the device's connections
- rules that convert one value, combine several values, and keep simple
  state (counts, times and window aggregates)
- a stated rule for when a calculation runs and which timestamp the
  result carries
- a null result when an input is missing, stale or invalid
- editing and checking a rule in the Admin UI

Out of scope:

- calculations across Edge Agents or across devices
- OEE itself, which needs planning data the machine does not hold. The
  Edge Agent supplies the inputs (state, counts and cycle times) and
  OEE is worked out centrally
- arbitrary user code
- any change to the driver protocol, the drivers, the historians, the
  UNS ingester, i3X, Data Access, the Directory, ConfigDB or the Helm
  charts

The design is not specific to one machine. A rule works on the values
of metrics as the Edge Agent publishes them, after the payload format,
path and type have been applied, so it applies to every driver and
every payload format the Edge Agent supports today. Section 12.1 lists
each Edge Agent capability and how the design treats it.

## 2. Current behaviour the design relies on

Every statement in this section was read from the code on the `dev`
branch (v7.9.0 plus 3 commits) and checked a second time by an
independent reader. File references are relative to the repository
root.

The section describes the code before this design and before the
multiple connections design, which is built between the rule library
and the rest of this design (section 17). That design changes how a
device is tied to a connection, the form of the Edge Agent config and
the way the config is written, so sections 2.1 and 2.5 describe what
both designs start from, and their file references are to that code.

### 2.1 The data path

All connections are split drivers. A driver publishes one message per
address to a broker inside the Edge Agent, and the payload is opaque
bytes with no timestamp, quality or sequence number of its own
(`acs-edge/lib/devices/driver.ts:472-482`). The connection gathers the
messages that arrive within 10 ms (an Edge Agent setting, 0 to 100 ms)
into one batch, records the arrival time of each, and hands the batch
to every device that reads one of its addresses (`driver.ts:42-58`,
`484-501`, `acs-edge/lib/translator.ts:504-537`). A second message for
an address already in the batch closes the batch first, so a batch
holds each address at most once.

`Device._handleData` (`acs-edge/lib/device.ts:358-541`) processes a
batch. For each address it decodes the payload once, and for each
metric on that address it reads the value through the metric's path and
type. It then compares the value with the stored one, and only a
different, non-null value is stored and added to the list of changed
metrics. That list is published as one DDATA message, or added to the
device's publish buffer when a publish interval is set.

Polled and pushed data reach `_handleData` in the same form. The Edge
Agent runs a poll timer for every device with a positive poll interval
and sends the driver a `poll` message, and the results come back as
ordinary data messages with no marker for the end of a poll
(`device.ts:163-166`, `driver.ts:137-150`). A polled driver reads its
addresses one after another, so one poll can span several batches, and
a read that fails sends no message at all
(`lib/js-edge-driver/lib/polled.js:68-75`). The device code cannot tell
which kind of driver it has.

### 2.2 What the Edge Agent remembers

Each device holds one store of its metrics with the latest value and
timestamp of each (`acs-edge/lib/helpers/typeHandler.ts:241-330`). The
store is written only when a value changes. A reading equal to the
stored value, a null reading and a failed reading all leave no trace,
so the stored timestamp is the time of the last change and no "last
seen" time exists anywhere (`device.ts:471-500`). The arrival times of
a batch are discarded after the batch is handled.

A metric's timestamp comes from the payload when a JSON payload carries
`timestamp`, `time` or `timestampNs`, and otherwise from the arrival
time of its message (`device.ts:478-499`). A payload timestamp is used
as given and is never compared with the Edge Agent's clock. The OPC UA
driver stamps each value with the time the driver received it, not the
server's source timestamp (`edge-opcua/src/value.rs:146-155`). The
simulator driver stamps each value with its place in the recording, so
at a replay rate other than 1 its timestamps run ahead of or behind the
Edge Agent's clock by design (`edge-sim/lib/player.js:197-211`).

The value held for a metric is the value the payload gave, not a value
of the declared type. A JSON number 1 on a Boolean metric is held as
the number 1, and the Sparkplug encoder converts it to `true` when it
is published (`typeHandler.ts:947-952`).

### 2.3 What can be configured today

| Capability | Exists today | Evidence |
|---|---|---|
| Scale and offset | No | `Eng_Low` and `Eng_High` are copied into the birth as labels and never read (`acs-edge/utils/FormatConfig.ts:98-99`) |
| Unit conversion | No | `Eng_Unit` is a label, chosen from a unit vocabulary in ConfigDB (`FormatConfig.ts:97`, `acs-service-setup/dumps/eng-units.yaml`) |
| Deadband | No | Published as a label. The read path holds only a comment where it was meant to go (`device.ts:469`) |
| A bit from a word | Buffer payloads only, Boolean metrics only, within one byte | `typeHandler.ts:706-712`, `1098-1100` |
| Number to text mapping | No | Not found in `acs-edge/lib` or `acs-edge/utils` |
| A metric with no address | Yes, as a constant | A static metric is published in the birth and never in data (`typeHandler.ts:269-272`, `device.ts:752`) |

The single-input case is therefore new work and not a matter of
documentation.

### 2.4 Nulls and failures

A reading that is null, undefined or not a number is never published
and the metric keeps its last value (`device.ts:471-474`). The one null
a data message carries today is an empty string
(`acs-edge/lib/sparkplugNode.ts:223-230`). The payload builder and the
encoder do carry a null correctly when the value is exactly `null`.

A metric that cannot take the value its payload gives it is skipped,
keeps its last value, and is logged once per metric and reason
(`device.ts:445-460`, `566-576`). An exception while an address is read
skips the rest of that address and is logged once (`device.ts:529-531`,
`554-564`). An exception in one device does not stop the others
(`translator.ts:530-537`). A driver's per-address error message is only
logged (`driver.ts:530-543`).

Three existing behaviours can feed a wrong value into any calculation.
A JSON payload that is invalid or empty, read through a path, gives the
value 0 (`typeHandler.ts:663-664`). The OPC UA driver forwards a value
whatever its OPC UA status (`edge-opcua/src/subs.rs:299-317`). An XML
field that is absent reads as an empty string, which a Boolean metric
takes as false (`typeHandler.ts:696-702`, `970-980`).

### 2.5 Configuration path

A device's origin map is stored in the Device Information application
in ConfigDB. It mirrors the schema tree, and a metric is a leaf object
with a `Sparkplug_Type`. The origin map editor saves the whole map as a
JSON merge patch
(`acs-admin/src/components/EdgeManager/Devices/OriginMapEditor/OriginMapEditor.vue:1552`,
`acs-configdb/lib/model.js:968`). A merge patch replaces a string or a
number whole, merges an object key by key, and removes a key only when
the patch holds an explicit null for it. The editor clears `Address`,
`Path` and `Value` by writing null for that reason.

The Admin UI then builds the Edge Agent config in the browser from the
stored origin map, copying a fixed list of keys per metric, so any
other key is dropped
(`acs-admin/src/utils/edgeAgentConfigUpdater.js:205-223`). The Edge
Agent config is written whole. The Edge Agent turns each tag into a
metric with a second fixed list (`FormatConfig.ts:88-105`).

Nothing validates an origin map or an Edge Agent config as a whole. The
Admin UI's validation is switched off (`OriginMapEditor.vue:1290-1293`),
ConfigDB has no schema for either application, and the Edge Agent's own
check is commented out (`translator.ts:674`). A tag that makes the
config conversion throw puts the whole Edge Agent into a restart loop
with no devices running (`translator.ts:682`, `334-341`,
`acs-edge/app.ts:44-48`). When the write of the Edge Agent config
fails for a reason other than a conflict, the builder logs to the
browser console and the editor still reports success
(`edgeAgentConfigUpdater.js:646-657`).

Every config change restarts the whole Edge Agent inside its process.
The monitor sees a new config revision and sends a reload command, the
Edge Agent stops every device and connection, and it builds everything
again from the new config (`app.ts:36-48`). All in-memory state is
lost. When a new config names a secret that is not mounted yet, the
Edge Agent first starts with no devices and then restarts when the
secret appears (`translator.ts:650-737`).

A device has exactly one connection, in ConfigDB, in the Admin UI and
in the Edge Agent (`device.ts:200`, `edgeAgentConfigUpdater.js:554-562`).

### 2.6 Schemas

A device schema fixes the names of the metrics, their place in the tree
and the Sparkplug types each may use. A few schemas also restrict a
static value, give a default unit or list required metrics, and none of
that is enforced. Address, path, method and deadband are left wholly to
the origin map. No schema says how a value is produced, and many
schemas already hold metrics whose meaning is derived, such as a
program status code, a cycle time and a workpiece count. The origin map
editor only offers the metrics the schema names.

### 2.7 Consumers

| Consumer | Learns the metric set from | Effect of a null | Properties read |
|---|---|---|---|
| Sparkplug historian | the birth | skipped, nothing is written | `engUnit`, `simulated`, `run_id`, the transient flag |
| UNS ingester | the birth | skipped, nothing is published | the same, sent on as user properties |
| UNS historian | each UNS message | never sees one | unit, type, simulated markers |
| i3X | the origin map in ConfigDB, then the UNS | never sees one, keeps the last value with quality good | `Sparkplug_Type`, `Eng_Unit` |
| Data Access | the origin map and InfluxDB | never sees one | `Sparkplug_Type`, `Eng_Unit`, `Documentation`, `Record_To_Historian` |
| Directory | the birth | no change | none |

No consumer validates a device against its schema. A data metric that
is not in the birth is dropped, and a data metric whose type differs
from its birth type is skipped
(`acs-ingest/lib/ingest/sparkplug/edge_node.ex:116-119`,
`acs-ingest/lib/ingest/sparkplug_historian.ex:160-165`). The historians
store the metric timestamp as given, accept values out of time order,
and a second point with the same series and timestamp replaces the
first. The i3X live cache keeps the latest arrival whatever its
timestamp (`acs-i3x/lib/value-cache.ts:671`). The UNS ingester
publishes one MQTT message per metric, so the metrics of one Sparkplug
message reach UNS and i3X readers as separate updates
(`acs-ingest/lib/ingest/uns_ingester.ex:25-31`).

Because every metric is published only when it changes, a stretch with
no points in the historian already means "unchanged". A null that the
historian skips therefore leaves nothing a reader can find. Section 8.3
returns to this.

i3X, and a copy of its logic in the Admin UI, treat any object-valued
key on a metric outside a fixed list as a child node, which turns the
metric from a leaf into a branch (`acs-i3x/lib/object-tree.ts:1327-1332`,
`1419-1425`, `acs-admin/src/lib/datasets/series.js:1111-1124`). Both
skip a key whose value is a string or a number. Data Access stops at
the first object with a `Sparkplug_Type` and does not look inside it
(`acs-data-access/lib/origin-map.js:40-51`).

## 3. Decisions

Decisions taken by the project owner:

| Question | Decision | Reason |
|---|---|---|
| Where a rule is stored and edited | On the metric, in the device's origin map, edited in the origin map editor | The schema does not change, and a rule is set up in the same place as the device's other metrics |
| What a rule can express | A fixed list of rule kinds, one of which is a restricted formula | Forms for the common cases, a formula for the rest, and a bounded cost in every case |
| Whether a derived metric can use another derived metric | No, in the first release | A faulty rule can then only affect its own metric. The format allows this to be relaxed later without a migration |
| Default timestamp | The newest input's timestamp | The Edge Agent only stores when a value last changed, so the oldest input's time would give every result the same old timestamp |
| Memory of counts and windows | Kept across a config reload when the rule did not change. Lost when the pod restarts | Editing another device on the node must not reset a count. No new storage is needed |
| The demonstration | Six joint angles published as one consistent set from one moment | The mechanism (a group, section 7.4) is general |
| Generality | The design must cover everything the Edge Agent supports today | Section 12.1 |
| What a null result means downstream | The Edge Agent publishes a Sparkplug null. Consumers are not changed (option A of section 8.3) | No consumer changes are needed. Historians do not show a gap for a null (section 2.7). A null is on the Sparkplug wire and in the Edge Agent log, and no ACS consumer shows it |
| Report by exception | Applied to rules that follow their inputs. Not applied to results that are facts about a period or an event, which are always published. A null is published once, whatever the kind of rule | A window result equal to the last one is still a new fact (section 8.4). A repeated null says nothing new |
| Triggers for rules with several inputs | Stated by the author. No silent default | The right choice depends on how the source reports (section 7.3) |
| Staleness | One "stale after" time per rule, required for the `All` trigger | A failed read is silence, so without it a rule can wait indefinitely (section 7.3) |
| How a rule is encoded in the origin map | As one JSON string under the key `Derived` | A merge patch replaces a string whole, so a rule is always stored exactly as it was checked. i3X and the Admin UI skip a string key, so neither needs a change (section 5.1) |

Section 2 also settles two questions raised before this design.
Existing configuration cannot scale a value (section 2.3), and a
derived metric needs no schema change where the schema has a slot of
the right type, because a schema names a metric and the origin map says
how its value is produced (sections 2.6 and 4).

## 4. Concepts

A metric in an origin map gets its value in one of three ways:

- **Read.** The metric has an address and usually a path, and it is
  read through one of the device's connections, which is the first
  connection unless the metric names another. This is today's ordinary
  metric.
- **Static.** The metric has a fixed value and no address. This exists
  today.
- **Derived.** The metric has a rule. This is new.

Which of the three a metric is follows from the keys it has. A metric
with `Derived` is derived. Otherwise a metric with `Value` is static.
Otherwise it is read. An address may be the empty string, which is a
real address on a UDP connection, so the presence of the key decides
and not whether it is empty.

The schema decides which metrics a device publishes. The origin map
decides how each value is produced. A derived metric fills a slot the
schema already names, so its name, its place in the tree, its UNS path
and its Sparkplug type follow the same rules as any other metric.

One consequence needs stating. A derived metric must have a type the
schema allows for its slot. The library schema for a CNC channel gives
its program status as an unsigned integer with the codes explained in
its documentation, so a rule can map a vendor's codes onto those codes,
but a text status needs a String slot, which that schema does not have.
Mapping a number to text therefore needs a schema that provides a text
metric, either a local schema or a later library release.

The terms used in the rest of this document:

| Term | Meaning |
|---|---|
| Rule | The definition of how a derived metric's value is calculated |
| Input | A named value a rule uses. An input is another metric of the same device, or a direct read, through one of the device's connections, of an address that is not published |
| First connection | The first connection added to a device. A read metric or a direct read that names no connection uses it (section 4 of the multiple connections design) |
| Source | Where an input's value comes from, which is one of the device's connections, an address and a path. The engine is also told whether that connection is polled and its poll interval |
| Kind | The type of rule, from the fixed list in section 6 |
| Sample | One reading of an input with its timestamp, whether or not the value changed |
| Trigger | The statement of when a rule is calculated |
| Unit | What a trigger applies to. A unit is one rule, or one group |
| Group | A set of derived metrics that share one trigger and are always calculated and published together with one timestamp |

## 5. Configuration

### 5.1 In the origin map

A derived metric is a metric leaf with a `Derived` key. The value of
`Derived` is a string that holds the rule as JSON. The other keys of
the metric keep their meaning.

The rule is a string, and not a nested object, for three reasons that
all come from section 2. The origin map is saved as a merge patch,
which would merge a nested rule key by key and never remove a key, so
a removed input or a removed wait time would stay in ConfigDB and the
stored rule would not be the rule the editor checked. A string is
replaced whole. i3X and the Admin UI's copy of its logic would turn a
metric with an object-valued key into a branch, and both skip a string.
The CSV import already stores an unknown column on the metric as a
string, so a rule passes through a CSV file unchanged.

The editor removes a rule by writing `Derived` as null, the way it
already clears `Address`, `Path` and `Value`. When a metric is given a
rule, the editor writes null for those three keys and for `Connection`,
the key that names a read metric's connection. If a metric still has
`Derived` together with one of the four, `Derived` wins and the others
are ignored when the device's entry in the Edge Agent config is
written. A `Connection` key left on a static or derived metric does not
count as a use of that connection.

The examples below show the rule as an object for reading. In the
origin map it is that object as a JSON string. The metric names in the
examples are illustrative unless a schema is named.

A vendor's status code mapped onto the status codes of the CNC channel
schema (`Act_Program_Status`, an unsigned integer):

```json
{
    "Kind": "Map",
    "Inputs": {
        "code": { "Address": "ns=2;s=Channel1.Status", "Type": "UInt16LE" }
    },
    "Map": [
        { "From": 10, "To": 0 },
        { "From": 20, "To": 1 },
        { "From": 21, "To": 1 },
        { "From": 30, "To": 3 }
    ]
}
```

A state combined from three other metrics of the device:

```json
{
    "Kind": "Formula",
    "Inputs": {
        "power":   { "Metric": "Status/Power_On" },
        "spindle": { "Metric": "Spindles/1/Is_Rotating" },
        "alarm":   { "Metric": "Status/Alarm_Active" }
    },
    "Formula": "power and spindle and not alarm",
    "Trigger": { "On": "Change", "Wait": 20 }
}
```

One of six joint angles of the Robot schema (`Axes/1/Angle/Actual`)
converted from radians and published as part of a consistent set. The
metric's `Eng_Unit` is the unit vocabulary's symbol for a degree:

```json
{
    "Kind": "Scale",
    "Inputs": {
        "x": { "Address": "ns=2;s=R1.J1.Position", "Type": "DoubleLE" }
    },
    "Scale": 57.29577951308232,
    "Group": "Joints",
    "Trigger": { "On": "Change", "Wait": 20 }
}
```

A value taken at the moment a strobe arrives:

```json
{
    "Kind": "Formula",
    "Inputs": {
        "torque": { "Metric": "Tightening/Final_Torque" },
        "done":   { "Metric": "Tightening/Cycle_Complete" }
    },
    "Formula": "torque",
    "Trigger": { "On": "Change", "From": ["done"] }
}
```

A state that combines a metric of the device with a direct read through
another of the device's connections, which the direct read names:

```json
{
    "Kind": "Formula",
    "Inputs": {
        "moving": { "Metric": "Status/Is_Moving" },
        "door":   { "Address": "ns=3;s=Cell.Door_Closed", "Type": "Boolean",
                    "Connection": "<connection UUID>" }
    },
    "Formula": "moving and not door",
    "Trigger": { "On": "Change", "Wait": 20 }
}
```

The keys of a rule:

| Key | Required | Meaning |
|---|---|---|
| `Kind` | yes | One of the kinds in section 6 |
| `Inputs` | yes | A map from input name to input definition (section 5.2). At most 32 |
| kind parameters | per kind | Section 6 |
| `Trigger` | when the unit has more than one input | Section 7.3 |
| `Stale_After` | with the `All` trigger | Milliseconds. Section 8.3 |
| `Group` | no | The name of the group this metric belongs to. Section 7.4 |

A key that the rule's kind does not define is reported as a problem.
The key names follow the origin map's existing style
(`Sparkplug_Type`, `Record_To_Historian`).

### 5.2 Inputs

An input name is a letter followed by letters, digits and underscores,
at most 32 characters, and is not one of the formula language's words
in any letter case (section 6.1).

An input definition takes one of two forms.

| Form | Keys | Meaning |
|---|---|---|
| Metric | `Metric` | Another metric of the same device, by its name in the Edge Agent config, which is its path in the origin map joined with `/`. The metric must be read or static. It must not be derived, and it must not be one of the Edge Agent's own `Device Control` metrics or one of the connection alert metrics (`Alerts/Connection/...`) that the multiple connections design adds, which are not in the origin map |
| Direct read | `Address`, `Path` (optional), `Type`, `Connection` (optional) | A device address read the same way a read metric is. `Connection` is the UUID of one of the device's connections, and without it the direct read uses the device's first connection, exactly as a read metric does. The value is decoded with the payload format and delimiter of that connection. It is used by the rule and is not published |

A direct read exists so that a rule can use a raw value the schema has
no slot for, such as the raw radians behind a degrees metric, without
changing the schema. To publish a raw input as well, map it to a metric
the schema provides and refer to that metric. The schema continues to
decide what a device publishes.

A direct read must resolve to one of the device's connections. A direct
read that names a connection the device does not list, or that names
none on a device with no first connection, is reported as a problem
when the device is saved (section 13.3). A direct read counts as a use
of its connection, so that connection is one of those that decide
whether the device is alive (section 11.1), and it cannot be removed
from the device while a rule reads through it (section 13.3).

`Type` uses the same type names as `Sparkplug_Type`, including byte
order, because it says how the raw value is decoded. The derived
metric's own `Sparkplug_Type` says what is published, and its byte
order suffix has no meaning and is removed by the Edge Agent as it is
for every metric.

Usable input types are Boolean, the integer types, Float, Double,
String, Text, UUID and DateTime (as milliseconds). An input of any
other type is reported as a problem.

A static metric used as an input is a constant. It has its value from
the start, it never causes a calculation, it is never stale, and it
takes no part in the result's timestamp.

### 5.3 In the Edge Agent config

When a device's entry in the Edge Agent config is written, the
`Derived` string is parsed and the rule is put on the tag as an object
under `derived`, with the keys inside it kept as written, so there is
one vocabulary to learn and to audit. The function that writes the
entry is `apply_device` in the shared service client (section 9.5 of
the multiple connections design), and the tag sits in the device's
`tags` in form 2 of the config. A derived tag carries no `address`,
`path`, `value` or `connection`. A direct read that names its
connection keeps the `Connection` key inside `derived.Inputs`.

```json
{ "Name": "Axes/1/Angle/Actual", "type": "DoubleLE", "method": "GET",
  "engUnit": "°", "recordToDB": true,
  "derived": { "Kind": "Scale",
               "Inputs": { "x": { "Address": "ns=2;s=R1.J1.Position", "Type": "DoubleLE" } },
               "Scale": 57.29577951308232, "Group": "Joints",
               "Trigger": { "On": "Change", "Wait": 20 } } }
```

For a driver whose definition says it takes no metric paths, `Path` is
removed from direct-read inputs as `path` already is from tags. In
form 2 the tags of one device can read through several connections, so
`path` is removed tag by tag, and `Path` direct read by direct read,
according to the driver of each one's own connection. That removal
lives in the shared service client
(`lib/js-service-client/lib/edge-connection.js:278-283`), which
`acs-service-setup` also uses when it moves a connection. The multiple
connections design changes the function to work on form 2, and the
part for direct reads is added to it once for both users.

### 5.4 Limits

| Limit | Value |
|---|---|
| Inputs per rule | 32 |
| Derived metrics per device | 500 |
| Formula length | 1,024 characters |
| Formula size | 256 nodes, nesting depth 32 |
| Map entries | 256, each `To` at most 128 characters |
| Input name, group name | 32 and 64 characters |
| `Address` and `Path` of a direct read | 512 characters each |
| `Wait` | 1 to 10,000 ms |
| `Within` | 1 to 60,000 ms |
| `Every` and `Period` | 100 ms or more |
| `Stale_After` | 100 ms or more |
| A rule as stored | 12 kB |

The limits bound the cost of one calculation, how often calculations
run, and the size of the config.

ConfigDB accepts request bodies up to 100 kb by default, and that limit
covers a device's whole origin map and a node's whole Edge Agent
config. A rule is stored in both.

| Rule | Size as a tag |
|---|---|
| `Scale` with one direct read | about 270 bytes, against about 135 for a read tag |
| `Map` with 40 entries | about 1.8 kB |
| `Formula` with 32 direct-read inputs and a full-length formula | about 4.5 kB |
| `Map` with 256 entries | about 10.7 kB |

A direct read that names its connection is about 52 bytes larger, so
the formula with 32 direct-read inputs can reach about 6.2 kB.

Converting every numeric metric of a device to a `Scale` rule roughly
doubles the size of its tags. The editor shows the size of the node's
config against the limit before it saves, and a config write that
fails is shown to the person (section 13.3).

## 6. Rule kinds

| Kind | Inputs | Parameters | Result |
|---|---|---|---|
| `Scale` | 1 number | `Scale` (default 1), `Offset` (default 0), `Round` (default false) | `x * Scale + Offset`, rounded to the nearest whole number when `Round` is true |
| `Bit` | 1 integer | `Bit` (0 to 63), `Count` (1 to 32, default 1) | A Boolean for one bit, or the unsigned value of `Count` bits starting at `Bit` |
| `Map` | 1 integer, Boolean or string | `Map` (a list of `From` and `To` pairs), `Default` (optional), `Bit` and `Count` (optional) | The `To` of the entry whose `From` equals the input. With `Bit`, the bit field is taken from the input first. With no match, `Default`, or null when there is none |
| `Formula` | 1 to 32 | `Formula` | The value of the formula (section 6.1) |
| `Window` | 1, or a formula over several | `Function`, `Period` (ms), `Of` (optional formula) | One result per window (section 6.2) |
| `Count` | 1 Boolean, or a formula | `Of` (optional formula) | The number of times the condition has gone from false to true |
| `Time_Between` | 1 Boolean, or a formula | `Of` (optional formula) | The time in seconds between the last two false-to-true changes |
| `Time_In_State` | 1 Boolean, or a formula | `Of` (optional formula) | The time in seconds the condition stayed true, published when it goes false |

`Scale` and `Bit` are special cases of a formula. They exist as kinds
because each has an obvious form in the editor and an obvious meaning
to an auditor. `Map` is a lookup table, which a formula cannot hold.
Unit conversion is a `Scale` rule. The editor offers presets for common
conversions that fill in the scale and the offset and choose the unit
from the unit vocabulary, and the Edge Agent holds no table of units.

A `Scale` rule with a scale of 1 publishes a value unchanged. The
editor offers this as "publish unchanged as part of a set", which is
how values that need no conversion join a group (section 7.4).

`Map` with `Bit` and `Count` covers a status word that packs several
states, such as "bits 4 to 6 of this word, as one of these names",
in one rule. A `To` value may not be an empty string, because the Edge
Agent publishes an empty string as a null (section 2.4).

`Bit`, and `Map` with `Bit`, work on the whole of a 64-bit integer. A
negative number is read in its two's complement form at the width of
its declared type.

### 6.1 The formula language

A formula is one expression over the rule's input names. It has no
assignment, no loops, no user-defined functions and no access to
anything outside its inputs. It is parsed once when the config loads
into a tree of plain functions. It is never passed to `eval`, to
`Function` or to a `vm` context, and every name is looked up in a
table that has no prototype. The parser is written for this purpose.
Neither the Edge Agent nor the Admin UI has an expression library
today, and the common ones either compile to JavaScript, convert
values implicitly, or bring syntax that would have to be refused.

```
expr    := or
or      := and ( "or" and )*
and     := not ( "and" not )*
not     := "not" not | compare
compare := sum ( ( "==" | "!=" | "<" | "<=" | ">" | ">=" ) sum )?
sum     := term ( ( "+" | "-" ) term )*
term    := unary ( ( "*" | "/" | "%" ) unary )*
unary   := "-" unary | primary
primary := number | string | "true" | "false" | name
         | name "(" expr ( "," expr )* ")" | "(" expr ")"
```

| Token | Form |
|---|---|
| Number | Decimal (`12`, `0.5`, `1e-3`) or hexadecimal (`0x1F`) |
| String | In single or double quotes, with `\\`, `\'` and `\"` as escapes |
| Name | An input name, a constant (`pi`, `e`) or a function |
| Word | `and`, `or`, `not`, `true`, `false`, in any letter case |

The operators `^`, `&`, `|`, `&&`, `||` and `!` are not part of the
language. Each is refused with a message that names the word or
function to use (`pow`, `and`, `or`, `not`, `bit`), so that a formula
never half-works with a meaning its author did not intend.

| Functions | |
|---|---|
| Arithmetic | `abs`, `min`, `max`, `round`, `floor`, `ceil`, `trunc`, `sqrt`, `pow`, `exp`, `ln`, `log10`, `clamp(x, low, high)` |
| Trigonometry | `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2` |
| Bits | `bit(x, n)`, `bits(x, start, count)` |
| Choice | `if(condition, a, b)` |

The rules of evaluation:

- There are three value types: number, Boolean and string. Nothing is
  converted implicitly. Arithmetic needs numbers, logic needs Booleans,
  and a comparison needs two values of the same type. Strings support
  only `==` and `!=`.
- `%` gives a result with the sign of the divisor, so `-190 % 360` is
  170.
- Any step that gives a number that is not finite (a division by zero,
  an overflow, a square root of a negative number) gives null, and a
  null passes through every operator and function to the result. A
  comparison never turns a failed division into true or false.
- `if`, `and` and `or` evaluate only what they need, so
  `if(d == 0, 0, n / d)` guards a division.
- A 64-bit integer input is used as a number in arithmetic when it
  lies within plus or minus 2^53, and is an invalid input to
  arithmetic outside that range. `bit` and `bits` work on the whole
  64-bit value. They give null for a fractional argument.
- A type error that can be seen from the input types is reported when
  the rule is saved and again when the config loads. A type error that
  only appears at run time gives a null result.

### 6.2 Windows and the other stateful kinds

A window is a fixed period that follows the previous one with no
overlap. Windows are aligned to the Unix epoch on the Edge Agent's
clock, so a 10 s window always ends on a multiple of 10 s and windows
on different devices line up. The result is published when the window
ends and carries the end of the window as its timestamp. A sample
belongs to the window in which the Edge Agent received it.

| `Function` | Result |
|---|---|
| `Mean` | The time-weighted mean, where a value holds until the next sample |
| `Min`, `Max` | The lowest and highest value held during the window |
| `Samples` | The number of samples received in the window |
| `Sum` | The sum of the samples received in the window |
| `Rate` | The value at the end minus the value at the start, divided by the period in seconds |
| `Time_True` | The seconds a Boolean was true during the window |
| `Edges` | The number of false-to-true changes in the window |

A value holds between samples because many sources report only on
change, so a steady value would otherwise have no samples in a window.
`Samples` and `Sum` count readings, so they differ between a polled
source, which reports a steady value on every poll, and a source that
reports only changes. The other functions do not. A window result is
null when the input was missing, stale or invalid at any time in the
window, or when the device was dead (section 11.1) or reloaded during
it. An input whose connection is down while the device is alive is
invalid (section 7.1), so a window over it is null in the same way. A
window needs constant memory whatever the data rate.

The three event kinds behave as follows.

| Point | `Count` | `Time_Between` | `Time_In_State` |
|---|---|---|---|
| Value at start | 0, published once the input has its first sample | null until two changes to true have been seen | null until one complete stay has been seen |
| A first sample that is already true | not counted | not a start | not a start, because when the stay began is unknown |
| Input invalid, stale or device dead | null. On recovery the current count is published again, and the first sample after recovery is not counted as a change | the next result needs two new changes | a stay in progress is abandoned |
| Timestamp of a result | the sample that completed the change | the same | the same |

Times are measured between sample timestamps of the same inputs.

The stateful kinds take an optional `Of` formula in place of a single
input. This is how a count or a time is taken of a combined condition
without one derived metric using another. An `Of` formula with more
than one input is evaluated under the rule's own `Trigger`, with the
same meaning it has for a `Formula` rule, so a count of a condition and
a state metric built from the same formula and the same trigger agree.
The editor offers "copy from another metric" to fill an `Of` formula
and its inputs. The copies are not linked, so a later edit to one does
not change the other. Section 18 lists this as a limit.

A cycle-complete bit becomes a part count and a cycle time with two
rules on the same input. The first is a `Count` rule and the second is
a `Time_Between` rule.

Sliding windows are not in this design. They need a buffer of samples
per rule, and no user story requires them.

## 7. When a rule is calculated

### 7.1 Samples

The Edge Agent gives the rule engine every reading of every input, with
its timestamp, before the change check. An unchanged reading is a
sample, because "this input was read again and is the same" is exactly
the fact the Edge Agent discards today and a trigger needs. A value the
write path puts in the metric store is a sample too.

The samples of a metric input are the readings that the metric takes
as its own value. Where a design lets a read metric take its value
from one of two sources, the samples are the readings of the source in
use, and the source the engine is told is the metric's `Connection`,
`Address` and `Path`.

Before a sample reaches the engine, the Edge Agent converts it to the
input's declared type by the rules the Sparkplug encoder applies when
it publishes that metric. A rule therefore sees an input as every
consumer sees it. A JSON number 1 on a Boolean metric is `true` to the
rule, as it is on the wire, and a rule gives the same result whatever
payload format carried its inputs.

A reading that produces no value is not a sample and does not make the
input invalid. This covers a path that matches nothing in a message and
an explicit null. Several metrics often share one topic whose messages
carry different fields, so an absent field must not null every rule
that uses it.

A reading that fails marks the input invalid until its next good
sample. This covers:

- a value that cannot be converted to the declared type
- a number that is not finite, in every form a driver sends one,
  including the text forms
- a metric that cannot take its payload's value (section 2.4)
- an exception while its address is read. The metrics of that address
  that had not yet been read are marked invalid, and those already read
  keep their samples

Two conditions of a connection also make an input invalid. An input
whose connection is down while the device is alive is invalid, with the
reason "connection down", until its first good sample after the
connection returns (section 11.1). An input that names a connection the
Edge Agent config does not hold is invalid for as long as that config
is loaded.

A sample whose timestamp is older than the newest sample already
applied for the same input is ignored, and logged once per input.

### 7.2 Time order within a batch

A `JSON (Batched)` payload gives several timestamped samples of one
metric in one message, and one batch can hold such payloads for several
inputs. The engine therefore applies the samples of a batch in
timestamp order, and in arrival order where timestamps are equal. Six
batched joint arrays in one batch are processed sample by sample in the
order the values were taken, and not one whole array after another.

For every other payload format a batch holds one sample per address, so
the order is the arrival order.

Two limits follow. Samples are ordered within one batch, so batched
arrays for inputs that must be paired have to arrive together, in one
message or within the gather time, unless the unit has a `Wait`
(section 7.3), which collects across batches. Batched rows that carry
no timestamp of their own all take their message's arrival time, so
they cannot be interleaved across inputs.

Inputs read through two connections are never in one batch, because
each connection gathers its own, so pairing their arrays always needs a
`Wait`. Timestamp order across two connections means something only
when both are stamped by one clock (section 7.5).

### 7.3 Triggers

A trigger applies to a unit, which is one rule or one group. Each
input of the unit is "fresh" when it has had a sample since the unit
last ran. A unit with one input runs on every sample of it, or on an
interval. A unit with more than one input must state its trigger,
because the right choice depends on how its sources report and on
which values belong together. The Edge Agent knows whether an input's
connection is polled and at what interval (section 13.2), and it
cannot tell how a pushed source reports or which of its values belong
together.

| Trigger | The unit runs |
|---|---|
| `{ "On": "Change" }` | at the end of each batch that brought a sample for any input. Inside a batch, a second sample for an input that is already fresh runs the unit first, so no sample is skipped |
| `{ "On": "Change", "From": [names] }` | as above, but only samples of the named inputs cause a run. The other inputs are held at their latest value |
| `{ "On": "Change", "Wait": ms }` | once every input is fresh, or when the wait ends, whichever comes first. The samples that arrive in that time are held, then applied in timestamp order |
| `{ "On": "Change", "From": [names], "Wait": ms }` | as the row above, but only a sample of a named input starts the wait |
| `{ "On": "All" }` | when every input is fresh |
| `{ "On": "All", "Within": ms }` | when every input is fresh and the timestamps of the samples used are within `Within` milliseconds of each other |
| `{ "On": "Interval", "Every": ms }` | every `Every` milliseconds on the Edge Agent's clock, aligned to the Unix epoch, using the latest value of every input |

These cover the behaviours the requirement and the statement of work
ask for. "When any input changes" is `Change`. "Only once every input
has updated" is `All`. "Only when the inputs are within a set time of
each other" is `All` with `Within`. "On a fixed interval" is
`Interval`. A rule that depends on the order of arrival, such as "take
the torque at the moment the cycle-complete signal arrives", is
`Change` with `From`, which may be combined with `Wait`.

**Plain `Change`** follows the batch, and a batch is whatever the
connection gathered (section 2.1). Related values that the source
sends as separate messages can land in two batches, and a polled read
of several addresses often does. Plain `Change` then publishes a
result from a half-updated set, followed by the correct one. It is the
right trigger where that does not matter, and the wrong one where a
result must never mix old and new inputs. Inputs read through two
connections always arrive in separate batches, because each connection
gathers and delivers its own, so for such a unit plain `Change`
publishes a half-updated result every time both change together, and
the library warns about it (section 13.1).

**`Change` with `Wait`** is for values that belong together and arrive
as separate messages from a source that reports only on change. An OPC
UA subscription is such a source. A joint that is not moving sends
nothing, so `All` would never see it fresh. With `Wait`, the unit
collects what arrives in a short period and runs once, using the held
value of any input that did not change. On such a source the latest
value of every input is the true state at that moment, because an
input that did not report has not changed.

The wait is measured on the Edge Agent's clock from the arrival of the
first new sample, and the Edge Agent adds its own gather time to it, so
`Wait` is the time allowed between related messages at the source and
does not depend on how an Edge Agent's gather time is set. The unit
does not wait when every input has already arrived. While it waits, a
fast input may deliver several samples. They are all kept, and when
the wait ends the unit runs once for each of them in timestamp order.

**`Change` with `From` and `Wait`** is for a strobe and a value that
reach the Edge Agent separately. Each connection gathers and delivers
on its own, so when the strobe is read through one connection and its
value through another, the order of arrival is not the order at the
source, and `From` alone can take the value from before the strobe.
With a `Wait`, a sample of a named input starts the wait, and the unit
runs once every input is fresh or when the wait ends, so it takes the
value delivered a short time after the strobe.

**`All`** is for sources that report regularly, such as a polled
driver or a device that publishes on a fixed cycle. Because the engine
sees unchanged readings (section 7.1), a polled input is fresh on
every poll even when its value is constant. When an input that is
already fresh reports again before the set is complete, the set starts
again from that sample for the inputs read through the same
connection, and the samples of inputs on other connections are kept.
Without this rule, one missed read would leave every later set made of
two half polls. The restart stops at the connection because inputs on
two connections can report at different rates, and a fast input that
repeats must not discard the sample of a slow one. With every input on
one connection, the whole set starts again.

An input that is invalid or stale counts as fresh, so one dead input
does not hold up an `All` unit, and the rules that use it give null. A
failed read is silence (section 2.1), which is neither invalid nor
fresh, so an `All` unit must have a `Stale_After`. The unit then waits
at most that long for a silent input on a polled connection before it
carries on without it. The library reports an `All` trigger with no
`Stale_After` as a problem. `Stale_After` applies only to inputs on
polled connections (section 8.3), so an `All` unit waits without limit
for an input that reports only on change, and the library warns about
an `All` unit that has one.

With `Within`, a complete set whose timestamps are spread wider than
`Within` is not used. The oldest samples stop counting as fresh and
the unit waits for newer ones. `Within` compares sample timestamps, so
it is only meaningful when the inputs' timestamps come from one clock.

**`Interval`** takes the latest value of every input on a timer. The
moment of calculation is offset by a fixed amount per device of up to
250 ms, so that every device on a node does not publish in the same
millisecond, and the result still carries the exact tick time. A tick
the timer misses is skipped.

The stateful kinds set their own schedule. A `Window` publishes when
its window ends, and `Count`, `Time_Between` and `Time_In_State`
publish when the condition changes. The trigger of a stateful rule
only decides when its `Of` formula is evaluated (section 6.2).

### 7.4 Groups

Derived metrics with the same `Group` name on one device form a group.
A group has one trigger, which applies to the union of its members'
inputs. When the trigger fires, every member is calculated from the
same set of input values, and the results are published in one message
with one timestamp.

The members' inputs may be read through different connections. The
union then spans connections, and what section 7.3 says of a unit with
inputs on two connections applies to the group.

The `Trigger` and `Stale_After` are written on every member, and the
members of a group must agree. The editor writes them from one place.
The Edge Agent checks them when the config loads. The group takes its
settings from its first member in name order. A member that disagrees
gives null and is logged by name, and the other members carry on. A
member whose rule has a problem stays in the set as a null and adds no
inputs to it. One wrong member therefore never takes the others with
it.

Change detection applies to a group as a whole (section 8.4). When any
member's value changes, every member is published, so each result set
is complete at its timestamp. A reader that joins the six joint series
in the historian at one time finds six values, not five and a gap. A
group therefore publishes more data than its members would alone.

Each member is null on its own account. A member whose inputs are
invalid is published as null in every set, and the other members carry
their values. A member with an input on a connection that is down is
therefore null in every set the group publishes for as long as the
connection stays down.

A group may contain the `Scale`, `Bit`, `Map` and `Formula` kinds.

A group is one consistent set in the Sparkplug message and in the
historian, where its members share a timestamp. The UNS ingester
publishes each metric as its own message, so readers of the UNS and of
i3X receive the members as separate updates with equal timestamps
(section 2.7).

### 7.5 Clocks

Two clocks are in play. Sample timestamps say when a value was taken,
and come from the payload or from the arrival of the message. The Edge
Agent's own clock says when something reached the engine.

| Feature | Clock |
|---|---|
| Order of samples within a batch or a wait | Sample timestamps |
| The timestamp of a result | Sample timestamps |
| `Within` | Sample timestamps |
| Times measured by `Time_Between` and `Time_In_State` | Sample timestamps |
| `Wait` | Edge Agent clock |
| `Stale_After` | Edge Agent clock, from the arrival of the last sample |
| `Interval` ticks and their timestamps | Edge Agent clock |
| Window boundaries, membership and timestamps | Edge Agent clock |

For most sources the two agree to within a few milliseconds, because
the timestamp is an arrival time. They differ when a payload carries a
timestamp from another clock. A device whose own clock is wrong, and
the simulator at any replay rate other than 1, are the two cases. For
such a source:

- `Change`, `Change` with `Wait` and `All` work as described, and their
  results carry the source's timestamps, so they line up with the
  inputs.
- `Interval` and `Window` results carry the Edge Agent's time and do
  not line up with inputs stamped by another clock. They are meant for
  live data.
- A rule whose inputs are stamped by different clocks can give several
  results the same timestamp, and `Within` may never be satisfied. The
  engine logs once when a metric's result does not carry a later
  timestamp than its previous result.

A rule with inputs on two connections meets the last case whenever one
connection's payloads carry their own timestamps and the other's are
stamped on arrival. A result takes the timestamp of its newest input
(section 8.1), so the results of such a rule take their time from two
clocks in turn and can step backwards by the difference between them.
The historian stores each result at the time it carries, whatever
order the results were made in.

The engine can only be as precise as the timestamps it is given.
Values that a source took at one instant usually carry timestamps a
few milliseconds apart, and `Wait` and `Within` are set with that in
mind. A driver that forwards the source's own timestamp would tighten
this with no change to the engine.

## 8. What a rule produces

### 8.1 Timestamp

| Result of | Carries |
|---|---|
| A `Change` or `All` run | the newest timestamp among the samples that caused the run |
| An `Interval` run | the tick time |
| A `Window` | the end of the window |
| `Count`, `Time_Between`, `Time_In_State` | the sample that completed the change |
| A null caused by a failed reading | the arrival time of that reading |
| A null caused by staleness | the Edge Agent's clock when it was detected |
| A null caused by a connection going down | the Edge Agent's clock when the connection was seen to be down |

A result never carries the time it happened to be calculated, except
where the table says so. The newest timestamp is used because of
section 2.2. An input that has held one value for an hour carries a
timestamp an hour old, so the oldest input's time would give every
result that same timestamp, and each would overwrite the last one in
the historian. Only the samples that caused the run are considered, so
a held input with a timestamp from another clock cannot set the
result's time.

Results are published with nanosecond timestamps, as every metric is.

### 8.2 Type and unit

The result is checked against the metric's declared Sparkplug type
before it is published.

| Declared type | Accepted result | Otherwise |
|---|---|---|
| Float, Double | a finite number that the type can hold | null |
| Signed and unsigned integers up to 32 bits | a whole number inside the type's range | null |
| 64-bit integers | a whole number within plus or minus 2^53 | null |
| Boolean | a Boolean | null |
| String, Text | a string that is not empty | null |
| DateTime | a whole number of milliseconds | null |
| Any other type | not allowed for a derived metric | the rule is reported as a problem |

A fraction never goes into an integer type silently. The rule's author
rounds it, with the `Round` switch of a `Scale` rule or with `round`,
`floor`, `ceil` or `trunc` in a formula, and otherwise the result is
null and the reason is logged. This is stricter than read metrics are
today, where the encoder cuts a fraction off an integer metric without
a log.

The unit is the metric's `Eng_Unit`, as for any metric. The Edge Agent
cannot check that a formula produces that unit. The editor asks for a
unit on every numeric derived metric and accepts an explicit "no unit".

### 8.3 Null

A rule's result is null when any of its inputs is:

- **missing**, meaning it has had no sample since the device started
  and none was carried over a reload (section 11)
- **invalid**, meaning its last reading failed (section 7.1)
- **stale**, meaning the rule has a `Stale_After`, the input is read
  through a polled connection, and the Edge Agent last received a
  sample for the input longer ago than that

and also when the calculation gives null or the result does not fit
the declared type.

An invalid reading and an input going stale are events for the unit,
like a sample. A `Change` unit runs at once, an `All` unit counts the
input as fresh, and an `Interval` unit gives null at its next tick. A
null is published as a Sparkplug null with the timestamp in section
8.1. Outside a group it is published once, for every kind of rule,
and nothing more is sent for that metric until it has a value again.
This holds for an `Interval` and a `Window` rule as well, so a rule on
a connection that is down for days does not publish a null at every
tick. When the inputs recover, the next result is published even if it
equals the last value published before the null.

A null carried in a birth counts as the published null and is not sent
again. A derived metric with no result yet is an explicit null in the
birth, so a rule whose inputs have not arrived yet does not publish a
second one. A derived metric with an input that is missing, invalid or
stale is null in a birth whatever its trigger, which covers a birth
while one of the device's connections is down. Results the engine
returns between the device becoming alive and its birth go into the
birth and are not also sent as data (section 11.1).

`Stale_After` is measured on the Edge Agent's clock from the arrival
of the last sample. It is optional except with `All`. Many sources
report only on change, and for those a quiet input is a healthy one, so
the one `Stale_After` of a rule applies to its inputs on polled
connections, and an input that reports only on change is never stale
by time. One rule can therefore hold inputs of both kinds. An input
that is invalid because its connection is down is not also timed for
staleness, so the reason given for its null stays "connection down".

**What a consumer sees.** With the consumers unchanged, nothing. The
historians and the UNS ingester skip a null, and because every metric
is published only on change, a period with no points already means
"unchanged". A machine whose state went null for twenty minutes and a
machine whose state did not change store the same points. i3X and the
UNS keep the last value. The null exists in the Sparkplug message, for
anything that reads Sparkplug directly, and in the Edge Agent's log.

The requirement behind this (a missing input must be visible, and not
hidden behind the last value) is therefore met at the Edge Agent and on
the Sparkplug wire, and not yet for a person looking at a dashboard or
an application reading through i3X. The same is true today of every
read metric whose source stops reporting. Three options were considered.

| Option | Effect | Cost |
|---|---|---|
| A. Leave consumers unchanged | A null is on the wire and in the log only | None beyond this design |
| B. Carry a null through the UNS and i3X | The UNS ingester publishes a null value and i3X reports it with bad quality, so an application reading the UNS or i3X sees that the value is not valid. The historians still store nothing | Changes to `acs-ingest` and `acs-i3x`. It applies to every metric that goes null, not only derived ones |
| C. B, and record nulls in the historians | A dashboard can show the null period | As B, and a way to store "no value" in InfluxDB, which holds no nulls, and for Data Access and i3X history to read it |

Option A was chosen on 1 December 2026, with its effect stated as
above, and this document is written for it. The Edge Agent behaves the
same under all three options, because B and C only change consumers, so
either can be added later without a change to this design.

### 8.4 Report by exception

A rule that follows its inputs publishes only when its value changes.
This covers `Scale`, `Bit`, `Map` and `Formula` under a `Change` or
`All` trigger, and `Count`. A change between null and a value is
always published. For a group, the whole set is published when any
member changed and nothing is published when none did.

A result that is a fact about a period or an event is always
published. This covers every `Interval` result, every `Window` result,
and every `Time_Between` and `Time_In_State` result. A window with two
edges that follows a window with two edges is a new fact, and so is a
30 s cycle that follows a 30 s cycle. Dropping them would make a busy
machine look stopped. An author who chooses `Interval` is asking for a
regular series. "Always published" applies to values. A null is
published once whatever the kind of rule (section 8.3).

Deadband is not applied to derived metrics because the Edge Agent
applies it to no metric today (section 2.3).

A device's publish interval, where one is set, buffers derived results
with the others. A device cannot set a publish interval in the Admin
UI, so readings from two connections always arrive as two deliveries
and leave as two data messages, and a result calculated from both
leaves with the delivery that caused the run.

### 8.5 Simulated data

The simulator driver marks its values as simulated, and the Edge Agent
passes that marker on with each published value. A result calculated
from at least one simulated input carries the same marker and the run
identifier of its newest simulated input, so derived values from a
simulation are tagged in the historians exactly as the inputs are.

## 9. Sparkplug representation

A derived metric is in the device birth with its name, type, alias and
properties, like any metric. Its data messages carry the alias, type,
value and timestamp. Nothing about the topic, the payload or the alias
handling changes, so historians, the UNS ingester, i3X and Data Access
need no change to carry a derived metric.

A derived metric's birth carries the usual properties and two more.

| Property | Type | Value |
|---|---|---|
| `derived` | Boolean | `true` |
| `derivedRev` | String | 12 hexadecimal digits that change whenever the rule, its inputs or the connection an input is read through change |

No consumer reads these today, and unknown properties are ignored
(section 2.7). They let anything that reads a birth tell a calculated
value from a measured one and see that a rule changed. `derivedRev` is
the start of a SHA-256 of the rule in a fixed form together with the
resolved connection of each input, computed in the Edge Agent. A
change of source is therefore a change of rule, even when the rule's
text is the same. It is a change marker and has no security purpose. The
full rule stays in ConfigDB, and the Admin UI marks derived metrics in
the origin map tree. Publishing the rule's text and its inputs in the
birth can follow when something reads them.

A direct-read input is not in the birth and is never published.

A command to write to a derived metric is refused and logged once the
metric has been identified by name.

The Edge Agent's node birth gains one node metric, `Derived_Metrics`,
published beside the existing `Config_Revision`. Its value is the
version of the rule engine, which is 1 for this design. The editor
warns when a rule is saved for a node that has not published it
(section 13.4). Each capability has a node metric of its own. The
multiple connections design adds `Config_Format` for the form of the
config, and neither metric waits for the other.

## 10. Failure isolation

A rule cannot stop the Edge Agent, another device or another metric.

- A rule that fails to parse or to validate when the config loads does
  not stop the config from loading. Its metric is in the birth, is
  null, and the reason is logged. This matters because a tag that makes
  the config conversion throw leaves the whole Edge Agent in a restart
  loop today (section 2.5).
- Each calculation runs inside its own error handler. A failure gives a
  null for that metric only.
- Every entry into the engine from a timer runs inside an error
  handler, and so does the engine's call at the end of a batch, so the
  read metrics of that batch are always published. The calls made when
  a connection goes down or returns, and when the device dies or is
  born, run inside one as well, so a failure in the engine cannot stop
  a death, a birth, the nulls of a connection or its alert.
- Publishing a derived result cannot end the process. Results are
  written with whole-number nanosecond timestamps, and the publish
  call's failure is caught. Today a fractional millisecond timestamp
  on a published metric ends the Edge Agent through an unhandled
  rejection (`sparkplugNode.ts:21-24`, `335-337`).
- A formula has no loops and a bounded size, so one calculation has a
  bounded cost. The limits in section 5.4 bound how often calculations
  run. The stateful kinds use constant memory. All the timers of an
  Edge Agent's rules run from one shared timer.
- A rule cannot hold up the publication of read metrics. When a rule
  waits for its trigger, the read metrics of the same batch are
  published at once and the derived results follow in a later message.

"No user code" holds for rules. A direct-read input's `Path` is read
the way a metric's path is today, which for JSON runs a JSONPath
through Node's `vm` module (`typeHandler.ts:381-427`). Anyone who can
edit an origin map can already set a metric's path, so a rule adds no
new access.

### 10.1 Logging and diagnosis

When a derived metric goes null the Edge Agent writes one line to the
console that names the device, the metric, the input and the reason
(missing, stale, invalid with the cause, connection down with the
connection's name, or the calculation error).
The same reason for the same metric is not logged again until the
metric has recovered, so a second outage days later is logged too.
A metric has recovered when it next publishes a value, and that is
logged once in the debug log. A metric that never recovers stays null
and has the one line.

With the Edge Agent's debug log switched on, each calculation writes
its inputs, their timestamps and ages, and the result, so a wrong
number can be traced to what produced it. The lines are in the replay
format of section 14, so a sequence captured from a running Edge Agent
can be run again offline.

## 11. Memory and config reloads

A config reload rebuilds every device (section 2.5). Without care,
every input of every rule would be missing after each reload, and a
rule on a source that reports only changes would stay null until all
of its inputs had changed again. For a rule such as the "running"
example that could be days, and every consumer would show the last
value from before the reload for the whole of that time.

The Edge Agent therefore keeps three things across a reload, in memory
in the Edge Agent process, outside the objects a reload rebuilds:

- the last good sample of each input, with its timestamp and arrival
  time
- the last result of each derived metric, so the first birth after the
  reload carries it and report by exception continues
- the state of the stateful kinds

Each is kept under the device name, the metric name and the rule's
revision (`derivedRev`). When the new device starts, a rule with the
same three values takes its entries back before the device can publish
a birth. A restored input that is older than the rule's `Stale_After`
is stale. Entries nobody claims are dropped after the first start that
loaded a valid config and built its devices, so the start with no
devices that precedes a late secret (section 2.5) does not lose them.

After a start or a reload, each connection is starting until its
driver first reports a status, and it becomes down if 30 seconds pass
with no report (section 8.1 of the multiple connections design). While
a connection is starting, the inputs read through it keep the values
carried across the reload, and they are not marked invalid unless the
connection becomes down. The connections of a device coming up one
after another therefore do not turn the restored values into nulls. A
device does not wait for a starting connection unless that connection
is required, so a birth can be published while a connection is
starting, and it carries the results calculated from the values that
were carried over.

The rule's revision includes the resolved connection of each input
(section 9). A rule whose input now comes from another source
therefore starts again, and the last sample, the last result and the
count of the old source are not carried onto the new one.

| Event | Input values and results | Count, time and window state |
|---|---|---|
| Another device, or another metric, is edited and the Edge Agent reloads | kept | kept |
| This metric's rule or inputs are edited | start again | starts again |
| An input's source changes, because its metric is moved to another connection or a direct read names another | start again | starts again |
| A connection the rule does not use is added to the device or removed from it, and the pod is not replaced | kept | kept |
| The device is renamed | start again | starts again |
| The pod restarts (an upgrade, a node reboot, a crash) | start again | starts again |
| A connection is used on the node for the first time, or for the last time, so the pod is replaced | start again | starts again |

A config reload happens inside the Edge Agent's process, and a change
to the node's set of drivers does not. Every driver is a container in
the Edge Agent's one pod, and the pod is replaced when the list of
containers changes
(`edge-helm-charts/charts/edge-agent/templates/edge-agent.yaml:37-59`).
A connection runs only while a device lists it, so the first use of a
connection on a node, and the last, restarts the pod, and the values,
results, counts and windows of every rule on the node start again.
This follows the decision that counts and windows are lost when the
pod restarts (section 3).

A window that was in progress during a reload gives null for that
window, because samples were missed while the device was stopped. A
count carries on from its value, and any changes that happened during
the reload are not counted.

A count that starts again publishes 0. Consumers should treat a count
as "since the rule last started", as they would any counter that can
reset.

### 11.1 Loss of a connection

Whether a device is alive is decided by section 8.2 of the multiple
connections design. Each of a device's connections is required or
optional. The device is dead when a required connection is down, or
when none of the connections it reads through is up, and otherwise it
is alive. A device with one connection is dead while that connection
is down, as it is today.

**A connection that is down while the device is alive.** The engine is
not paused. The inputs read through that connection are marked invalid
with the reason "connection down", and the rules that use them give
null, published once (section 8.3). When the connection returns, the
Edge Agent sends its driver one poll for the addresses the device
reads through that connection, direct reads included (section 8.3 of
the multiple connections design). Each input is valid again from its
first good sample. A driver that does not answer the poll leaves the
input invalid until the driver next reports it, which for a value that
rarely changes can be a long time.

**A device that is dead.** It publishes nothing, and the engine is
paused. A connection that is still up goes on delivering, and the
paused engine takes each reading as the new value of its input. It
runs no rule and no timer, so no `Interval` or `Window` result is
produced, a `Count` does not count, and a window or a timed stay that
was in progress is abandoned as section 6.2 describes. The time an
input spends without a sample while the engine is paused does not
count towards `Stale_After`, which is measured again from the resume.

When the device is born, the order is fixed. The states of its
connections are applied, so the inputs on a connection that is down
are marked invalid. The engine then resumes. It recalculates every
rule that keeps no history, which means the `Scale`, `Bit`, `Map` and
`Formula` kinds, and returns those results. The birth is then
published with them, so a birth never pairs a new reading with a
result calculated from an old one. The results are not also sent as
data, and a null that is in the birth is not sent again (section 8.3).

One limit follows. The same outage of a source has two outcomes. On a
device's only connection, or on a required one, the device dies, and
its input values and results are held for the next birth. On an
optional connection the device stays alive and the inputs go invalid,
so the rules that use them are null until each input reports again.

## 12. Performance

The engine is built so that a device with no derived metrics pays
nothing, and a device with some pays only for the inputs it uses.

- A device with no rules has no engine object. The read path tests one
  field.
- Each metric index has a flag that says whether it is an input. Only
  those metrics are passed to the engine, and only they have their
  timestamp read on an unchanged value.
- Each input lists the units that use it, so a sample touches only
  those units.
- A formula is compiled once into nested functions.
- Rules that read the same connection, address, path and type share
  one unpublished metric, so a direct read is decoded once however
  many rules use it.

A direct-read input is one more metric on its address, so it costs
what a read metric costs to decode. The benchmark's recorded baseline
puts that at about 6 µs for a message with one JSON value and more per
metric as a message grows. Those figures were recorded before the
current read path and are a guide only. The multiple connections
design changes the metric index and the read path, so the baseline is
recorded again once it is built and before the engine is added.

No measurement of rule cost exists yet, so the figures below are
targets to be measured with the Edge Agent's own benchmark
(`acs-edge/bench`) before the change is merged, and reported whether
or not they are met.

| Case | Target |
|---|---|
| A device with no derived metrics | no change beyond run-to-run variation |
| One sample for one metric input, beyond its decode | less than 1 µs of Edge Agent CPU |
| One `Scale` calculation | less than 2 µs |
| One six-input formula | less than 5 µs |

The highest rates recorded for the Edge Agent are 1,232 messages a
second on MQTT and 10,000 datagrams a second on UDP. No record exists
of a run at 1,000 samples a second per metric on the MQTT or OPC UA
path, so the benchmark gains a case at that rate with a group of six
derived metrics, a case with many devices on one interval, and a case
with one rule whose inputs are on two connections.

A rule delays nothing unless it asks to. `Change` runs in the same
batch as its inputs, so a derived value leaves in the same message as
the values it was calculated from. For inputs on two connections it
leaves in the message of the delivery that caused the run. `Wait`,
`Within` and `Interval` add the delay their author chose. Nothing in
the design requires a result to share a message with its inputs. A
result is published when it is ready, the read metrics of a batch are
never held back for it (section 10), and its timestamp is what ties it
to its inputs (section 8.1).

### 12.1 Coverage of what the Edge Agent supports

| Capability | Treatment |
|---|---|
| Polled and pushed drivers | Covered. One entry point for both (section 2.1). One rule may have inputs of both kinds (section 7.3) |
| JSON, XML, Delimited String and Buffer payloads | Covered. Rules see values after decoding and conversion |
| `JSON (Batched)` payloads | Covered, with the limits in section 7.2 |
| Payload timestamps, nanosecond timestamps, arrival timestamps | Covered (section 7.5) |
| Register arrays, byte order, bit and string slices in a path | Covered. They are part of decoding an input |
| The gather time | Covered. `Wait` adds it automatically |
| A device's publish interval | Covered (section 8.4) |
| Several metrics on one address, several devices on one address | Covered (section 12). The same address string on two connections is two inputs |
| Static metrics | Covered as constant inputs (section 5.2) |
| Writes | A written value is a sample. A write to a derived metric is refused |
| Simulated markers | Covered (section 8.5) |
| The device-level historian switch | Covered. A derived metric follows it like any metric |
| Bytes, DataSet, File and Template values | Excluded as inputs and as results |
| The `Device Control` metrics and the connection alert metrics | Excluded as inputs (section 5.2) |
| Sparkplug templates | Not applicable. The Admin UI never sends any |
| Deadband | Not applied, as for every metric today |
| Inputs from another device | Excluded |
| Inputs read through several connections of the device | Covered (sections 7.3 and 16) |
| Required and optional connections, and a device that is dead while one connection still delivers | Covered (section 11.1) |
| A driver's per-address error message | Not used. No driver sends one for a failed read today |

## 13. Components and changes

| Component | Change |
|---|---|
| `lib/js-derived-metrics` (new) | The rule engine as a library with no dependency on the Edge Agent: parse and validate a rule, validate all the rules of a device together, the formula compiler, the kinds, triggers, groups, state, and a replay function. The clock and the timers are passed in |
| `acs-edge` | Carry `derived` through the config conversion. Register direct-read inputs as unpublished metrics on their own connections. Convert samples to the declared type and pass them to the engine. Tell the engine each input's source. Publish results and nulls. Add the birth properties and the `Derived_Metrics` node metric. Keep values and state across reloads. Pause while the device is dead, and mark inputs invalid while their connection is down. Refuse writes to derived metrics. Catch publish failures |
| `acs-admin` | A third way to fill a metric in the origin map editor, with a form per kind. Check the rule with the library as it is typed, and pass the library's check of all the rules of the device into `check_device` on every save. Mark derived metrics in the tree. Carry `Derived` through CSV export |
| `lib/js-service-client` | `apply_device` parses `Derived` and writes `derived` on the tag. `check_device` runs the rule check it is given and does not import the rule library. Remove `Path` from a direct-read input where the driver of its connection takes no metric paths |
| Documentation | A reference page for rules, an addition to the Edge Agent's configuration notes, and `derived` in `acs-edge/schema/schema.json` |

Nothing changes in the driver protocol, the driver libraries, the
drivers, `acs-ingest`, `acs-i3x`, Data Access, the Directory, ConfigDB
or the Helm charts. The placement watcher and the `acs-service-setup`
migrations copy tags whole and keep keys they do not know, so they
carry `derived` unchanged. The conversion of a stored config to form
2, and the Edge Agent's conversion of an old config in memory, change
no tag (section 10.1 of the multiple connections design), so they
carry it as well.

The Metric schema in the schema library does not describe the `Derived`
key. Schemas are open and no origin map is validated against one, so
nothing breaks, but the key should be added to the Metric schema's
description in a later library release so the two agree.

### 13.1 The library

The same code validates a rule in the Admin UI and calculates it in the
Edge Agent, so the editor cannot accept a rule the Edge Agent rejects.

The library is written in TypeScript. The Edge Agent's tests run under
a test runner that cannot load a plain JavaScript ES module from
another package, and the code base has worked around that twice
(`acs-edge/lib/scout-schemas.ts:16-19`). TypeScript source is compiled
by the Edge Agent's test runner and by the Admin UI's build alike, and
a compiled ES module build serves the Edge Agent image. The first pull
request contains only the empty library and proves all three: the Edge
Agent's tests import it, the Edge Agent image builds with it, and the
Admin UI builds with it. The library is added to the path filters of
both test workflows. It uses nothing specific to Node.

Those three are the only consumers. The shared library in
`lib/js-service-client` is plain JavaScript that every service loads,
and it does not import the rule library. Its `check_device` takes the
rule check as an argument (section 9.5 of the multiple connections
design), and the Admin UI passes `validate_device` in.
`acs-service-setup` passes nothing, because its conversion copies tags
and checks no rules.

All times that cross the library's boundary are nanoseconds as a
`bigint`.

The engine is told the source of each input: its connection, whether
that connection is polled, and its poll interval. It uses them for the
restart of a full set (section 7.3), for `Stale_After` (section 8.3)
and for the reason it logs (section 10.1). The checks are given the
same facts and use them for their warnings. A problem stops a save,
and a warning is shown and does not.

| Function | Use |
|---|---|
| `compile_rule(rule, context)` | Validates one rule and returns either a compiled rule or a list of problems, with a list of warnings in either case. `context` gives the declared type of the metric and of each input, and the source of each input |
| `validate_device(device)` | Validates every rule of a device together. `device` holds the metrics, the rules and the resolved connection of each input. The problems it reports: a metric input that does not exist or is not read or static, a type that does not suit the rule, a direct read that does not resolve to one of the device's connections, group members that disagree, and a limit that is exceeded. Its warnings: plain `Change` over inputs on two connections, `All` over an input that is not on a polled connection, and a `Stale_After` shorter than the slowest poll interval among the inputs |
| `new Engine({ rules, sources, clock, timers, log, on_results })` | The engine for one device. `sources` gives the source of each input. Results from timers are delivered through `on_results` |
| `engine.sample(input, value, timestamp, arrival, flags)` | One sample. While the engine is paused the sample becomes the value of its input and nothing runs |
| `engine.invalid(input, reason, arrival)` | One failed reading, or an input whose connection is down. The Edge Agent calls it for each input on a connection that has gone down and then calls `end_batch` |
| `engine.end_batch()` | Runs the units that are due and returns the results |
| `engine.pause()`, `engine.resume()` | The device dies and is born (section 11.1). `resume` recalculates every rule that keeps no history and returns the results, as `end_batch` does |
| `engine.snapshot()`, `engine.restore(state)` | Values and state across a reload |
| `engine.stop()` | Cancels every timer |
| `replay(rules, events)` | Runs a recorded sequence against a simulated clock and returns every result with its timestamp and, for a null, its reason. The events include a connection going down, a connection returning, a pause and a resume |

### 13.2 The Edge Agent

- `utils/FormatConfig.ts` copies `tag.derived` onto the metric, gives a
  derived metric the value `null`, and adds one unpublished metric per
  distinct connection, address, path and type of a direct read. That
  metric holds a reference to its connection, as every read metric
  does in the multiple connections design, and its addresses are part
  of what the device subscribes to on that connection. Each rule is
  compiled inside its own error handler.
- The source of each input is worked out when the config loads and
  given to the engine. It is the input's connection, whether that
  connection is polled, and its poll interval.
- `Device` builds an engine when any of its metrics has a rule. The
  birth, the name index and command handling use the published metrics
  only. An input is resolved by its tag name from the config when the
  config loads, because the Sparkplug name can differ from it once
  characters are removed at publish.
- `_handleData` converts each reading of an input metric and passes it
  to the engine before the change check, in both the standard and the
  batched branch, and calls `end_batch` before `#bufferOrPublish`. It
  does so once per delivery, and a delivery comes from one connection.
  Results are written to the metric store with a nanosecond timestamp
  and added to the list of changed metrics, so they leave in the same
  DDATA as the inputs that caused them.
- When a connection goes down and the device stays alive, the device
  calls `invalid` for each input read through it, then `end_batch`,
  and publishes the nulls that result. When the connection returns,
  the device's one poll of that connection covers the addresses of its
  direct reads.
- When the device dies it calls `pause`. When it is born it applies
  the states of its connections, calls `resume`, writes the returned
  results to the metric store and then publishes the birth (section
  11.1).
- The read path tells "no value" from "a value that will not convert"
  for input metrics, which it does not need to do today.
- The write path passes each value it stores to the engine.
- Results from timers are published through the same
  `#bufferOrPublish`.
- `Device.stop()` takes the snapshot and stops the engine in the same
  synchronous call. The snapshots are held in a module-level store.
- 64-bit values are passed to the library as `bigint` and results for
  64-bit types are turned back into the form the encoder takes.
- The property objects of derived metrics are their own objects, since
  the shared property objects of read metrics must not be changed.

### 13.3 The Admin UI

The metric panel of the origin map editor offers three ways to fill a
metric: read from an address, a static value, and derived. Static and
derived are the Manager's own concepts, so both sit outside a driver's
custom interface where a driver has one.

The derived form holds the kind, the kind's own fields and the inputs.
For a rule with more than one input it also holds the trigger, shown
with the other fields and described by what the source does:

| Choice in the editor | Trigger |
|---|---|
| When any input updates | `Change` |
| When these inputs update | `Change` with `From` |
| When any input updates, then wait up to N ms for the rest (for sources that only report changes) | `Change` with `Wait` |
| When a full set has arrived (for polled sources) | `All`, with `Stale_After` |
| Every N ms | `Interval` |

"When these inputs update" may be combined with the wait, which gives
`Change` with `From` and `Wait`.

The editor preselects from the sources of the rule's inputs. Each
connection's driver definition already says whether the driver is
polled, and the connection holds its poll interval.

| The rule's inputs | Preselected |
|---|---|
| All polled at one interval, on one connection or several | "When a full set has arrived", with `Stale_After` at three times that interval |
| Polled at different intervals | "Every N ms", with N equal to the slowest of those intervals |
| Anything else | "When any input updates, then wait", at 20 ms |

The group sits with the trigger. `Within` is under "Advanced".

An input is chosen as another metric of the device from the schema
tree, or as a direct read. A direct read has a connection field first
and then the address fields of that connection's driver, as a read
metric has (section 9.2 of the multiple connections design). With one
connection there is nothing to choose.

Problems reported by the library are shown beside the field they
concern, and a rule with problems cannot be saved. A warning is shown
in the same place and does not stop a save. Because an edit elsewhere
in the map can break a rule (an input metric is removed, retyped or
made derived), every save of a device, including a CSV import and a
bulk mapping from a scan, runs `validate_device` through
`check_device` and lists the broken rules by metric path. A problem
refuses the save of that device and has no effect on any other device
of the node. A device that is already stored with a faulty rule does
not stop a save elsewhere, and the Edge Agent isolates the rule to its
own metric (section 10). The editor warns before it removes or retypes
a metric that a rule uses, or moves it to another connection, because
the rule's trigger may no longer suit its sources.

Other changes the editor needs:

- The three places in the schema tree that decide whether a metric is
  populated, and the check that removes a metric with no address, path
  or value, treat a metric with a rule as populated.
- The choice between a driver's custom interface and the standard
  fields takes the derived mode into account, and the driver is that
  of the metric's connection.
- Edge Scout's "use this address", drag and drop and bulk mapping
  write an address and a connection onto a metric. On a derived metric
  they ask before replacing the rule.
- "Move metrics", a connection's "Remove" and the check before a
  connection is deleted read the direct reads inside every `Derived`
  string and count them as metrics are counted (sections 9.3 and 9.6
  of the multiple connections design). "Move metrics" also rewrites
  them. It writes each changed string back whole, and the save then
  runs `validate_device`.
- `apply_device` in the shared library parses `Derived` and copies an
  input's `Address` whenever the key is a string, so the empty address
  of a UDP connection is kept. A config write that fails is shown to
  the person, which the multiple connections design provides for every
  save (its section 9.5).
- The device page marks derived metrics in the tree.
- CSV export gains a `Derived` column. Import already stores an
  unknown column as a string, so the rule returns unchanged and is
  then checked by `validate_device`. A metric's own connection is
  exported by name. A rule's direct read holds its connection as a
  UUID inside the rule text, so a CSV file with such a rule can only
  be imported on the node it came from.

### 13.4 Versions

A device's entry in the Edge Agent config is written by whichever
Admin UI page saved that device last, and Edge Agents are upgraded per
edge cluster, so versions can disagree. Each case fails quietly, and
the design answers each.

| Case | Effect | Answer |
|---|---|---|
| A rule is saved for an Edge Agent that does not support rules | The metric is in the birth and never gets a value | The Edge Agent publishes the `Derived_Metrics` node metric (section 9), and the editor warns when the node has not |
| An Admin UI page loaded before this release saves a device | A page from before form 2 fails to save and writes nothing (section 6.1 of the multiple connections design). A page that writes form 2 and knows nothing of rules writes that device's entry without `derived`, so the device's rules stop running until it is saved again from a current page. The rules of other devices are not touched, and the rule itself is safe in the origin map | Stated in the release notes. The device page shows a rule that is in the origin map and missing from the Edge Agent config |
| The central services are rolled back | Rules stay in the origin map and stop running | Stated in the release notes |

## 14. Testing

| Level | What is tested |
|---|---|
| Library unit tests | The parser and its refusals, each function, null propagation and lazy evaluation, each kind, type checks, each trigger mode, groups, null causes, pause and resume, hand-over. An `All` unit with inputs at two rates on two connections. A unit with a polled input and an input that reports only on change. Samples that arrive while the engine is paused, and the results `resume` returns. All against a simulated clock |
| Replay | A recorded or hand-written sequence is run through `replay`, and the results are compared with an expected list. This is the offline test of timing rules |
| Edge Agent unit tests | `Device` with rules, driven through `_handleData` with controlled time, for each payload format including `JSON (Batched)`, with and without a publish interval, with a UDP-style empty address, and across a reload including the late-secret sequence. A rule with inputs on two connections, driven once per connection. A connection going down, with the derived nulls published once and not repeated. A birth while a connection is down. A reload after an input's metric was moved to another connection |
| Both designs together | The cases listed in section 13 of the multiple connections design: a rule with inputs on two connections through an outage of each, a device death with one connection still delivering, and a reload |
| Existing golden tests | Must pass with their fixtures converted to form 2, as the multiple connections design requires. No golden fixture gains a rule, so an unchanged result shows that devices without rules behave as before |
| Benchmark | The targets in section 12 |
| Admin UI tests | A rule edited twice is stored exactly as the editor holds it. A removed rule is gone from ConfigDB. `validate_device` on save, with a faulty rule on one device and a save of another. "Move metrics" and the delete check on a device with direct reads |
| End to end | A device on the simulator driver (pushed), one on the test driver (polled) and one that reads through both, on a development cluster, checked in the historian and through i3X |

The replay input is one JSON object per line. `t` is the sample's
timestamp and `at` is its arrival time, both in milliseconds, and `at`
defaults to `t`. A line of its own marks the end of a batch.

```json
{ "t": 0,   "at": 3,   "input": "power",   "value": true }
{ "t": 4,   "at": 6,   "input": "spindle", "value": true }
{ "end_batch": true }
{ "at": 900, "invalid": "alarm", "reason": "read failed" }
```

Four more kinds of line mark a connection going down, a connection
returning, a pause and a resume. A connection is named by the label
its inputs were given as their source.

```json
{ "at": 1200, "down": "plc" }
{ "at": 4200, "up": "plc" }
{ "at": 5000, "pause": true }
{ "at": 9000, "resume": true }
```

Named replay cases cover these situations:
a poll that spans several batches, a notification split across two
batches, a joint that does not move, a missed read under `All`, a
source whose clock is seconds from the Edge Agent's, the simulator at
ten times speed, and batched arrays at different sample rates. Further
cases cover two connections: inputs at 100 ms and 5 s under each
trigger, one connection down and back, the device dead while one input
keeps arriving, and a reload after which one connection reports late.

The demonstration has two parts. The first is the six joint angles of
a simulated six-axis robot, converted and published as one set. The
second is a combination, a state calculated from several signals of
the same robot, so that both a transformation and a combination are
shown. The simulator is run at its normal rate. A run against real
equipment happens only after the code is trusted and the equipment's
owners have agreed in writing.

## 15. User stories

| Story | Priority | How it is met | Release |
|---|---|---|---|
| DM-1 Transform one input | Must | `Scale`, `Bit` and `Map` with a direct-read input, set up in the origin map editor with no schema change | First |
| DM-2 Combine inputs | Must | `Formula` | First |
| DM-3 Check before saving | Should | The editor checks the rule as it is typed. A test panel shows the result for typed values, and for values filled from the live device, for the payload formats the panel can decode as the Edge Agent does. Live values for inputs on two connections come from two scans, and Edge Scout shows one connection at a time | First |
| DM-4 Ordinary metrics | Must | A derived metric is in the birth and in data like any metric, with its unit | First |
| DM-5 OEE | Could | Out of scope. A derived metric uses inputs from its own device only. The Edge Agent supplies state, counts and times | none |
| DM-6 Invisible on the wire | Must | Section 9. No consumer changes | First |
| DM-7 Polled and async drivers | Must | One entry point for both, and the author states how the source reports. One rule can have inputs of both kinds, with the rules of section 7.3. Benchmarked | First |
| DM-8 Say when to compute | Must | Triggers and groups, sections 7.3 and 7.4 | First |
| DM-9 Windows and state | Should | `Window`, `Count`, `Time_Between`, `Time_In_State` | First |
| DM-10 A bad rule only affects its own metric | Must | Section 10. No user code, no chaining, and a wrong group member does not affect the others. A problem found on save refuses the save of that device only (section 13.3) | First |
| DM-11 Test offline | Should | `replay` in the library, used by the tests. A command, and capture from the debug log, are included. It is a developer's tool and is not in the Admin UI | First |
| DM-12 See why it's null | Should | Section 10.1 | First |
| DM-13 Inputs from two connections | Could | A rule's inputs are metrics of the device or direct reads, and each may be read through any of the device's connections. Sections 7.3, 11.1 and 16, within the limits in section 18 | First |
| DM-14 Defined timestamps | Must | Section 8.1 | First |
| DM-15 Missing input, null output | Must | Met at the Edge Agent and on the Sparkplug wire. Not visible in any consumer under option A of section 8.3 | First |
| DM-16 Provenance | Should | The rule in ConfigDB, a mark in the Admin UI, and two birth properties. Simulated markers carried through | First |
| DM-17 Declared types and units | Should | Section 8.2 | First |
| DM-18 Keep raw inputs | Could | Map the raw value to a schema metric and use that metric as the input | First |
| DM-19 Rule history | Could | Not met. ConfigDB keeps no history of a config entry. `derivedRev` shows that a rule changed, and nothing records the old rule | none |
| DM-20 Report by exception | Should | Section 8.4, with the stated exception for period and event results | First |
| DM-21 Ready to use as delivered | Must | One metric per value, final type and unit, and groups for consistent sets. Two limits apply. A null is not visible downstream (DM-15), and UNS and i3X readers receive a group's members as separate updates with equal timestamps | First |
| DM-22 Status mapping | Should | `Map`. A text result needs a text metric in the schema (section 4) | First |

The four open questions raised with the user stories are answered as
follows. The work cannot stay inside the Edge Agent, because a rule has
to be written somewhere and the Admin UI writes the Edge Agent config.
Rules are configured by the person who maps the device, in the origin
map editor. A rule can express the kinds of section 6. One derived
metric cannot use another in this release.

The statement of work asks for rules "for arrival order, time windows,
and other computational factors". Arrival order is `Change` with
`From` and the two collecting triggers. Time windows are `Wait`,
`Within` and the `Window` kind.

## 16. Multiple connections per device

The multiple connections design
(`2026-12-01-multiple-connections-design.md`) lets one device take its
metrics from several connections. The two designs are built together.
This section states how they meet, and section 12 of that design
carries the same statements.

- **A rule belongs to a device.** Its inputs are metrics of the device
  or direct reads, and the engine belongs to the device and not to a
  connection. Inputs read through two connections are inputs like any
  others, so such a rule is written the same way and DM-13 is met in
  the first release.
- **A direct read names its connection.** The `Connection` key holds
  the UUID of one of the device's connections, and a direct read
  without it uses the first connection, exactly as a read metric does
  (section 5.2). A direct read counts as a use of its connection, so
  "Move metrics", a connection's "Remove" and the check before a
  connection is deleted all read inside rules (section 13.3).
- **Each input has a source.** The engine is told each input's
  connection, whether that connection is polled, and its poll interval
  (section 13.1). The Edge Agent reads these from the connection's
  entry in form 2, where a `polled` key is set from the driver
  definition.
- **Two deliveries.** Each connection gathers and delivers its own
  batch. A device cannot set a publish interval in the Admin UI, so
  readings from two connections always arrive as two deliveries
  (sections 7.2, 7.3 and 8.4).
- **Starting.** While a connection is starting, the inputs read
  through it keep the values carried across the reload (section 11).
- **A connection that is down while the device is alive.** Its inputs
  are invalid, and the rules that use them publish one null. When it
  returns, its driver is polled once (sections 8.3 and 11.1).
- **A device that is dead.** The engine is paused, still takes each
  reading as the new value of its input, and on the birth recalculates
  every rule that keeps no history (section 11.1).
- **A full set across connections.** A repeat of an input restarts the
  set for the inputs on the same connection only (section 7.3).
- **"Stale after".** The one time per rule applies to inputs on polled
  connections (section 8.3).
- **A strobe on one connection and its value on another.** `Change`
  with `From` may be combined with `Wait` (section 7.3).
- **The trigger the editor preselects.** It follows the sources of the
  inputs (section 13.3).
- **A change of source is a change of rule.** The rule's revision
  includes each input's resolved connection (sections 9 and 11).
- **The config.** A derived tag sits in a device's `tags` in form 2,
  written by the shared functions that change one device at a time
  (section 5.3).
- **Checks on save.** The shared library does not import the rule
  library, and the Admin UI passes the rule check in. A problem
  refuses the save of that device only (sections 13.1 and 13.3).
- **Capability metrics.** Each design adds one node metric of its own,
  `Derived_Metrics` here and `Config_Format` there (section 9).
- **Timestamps from two clocks.** Results can take their time from two
  clocks and step backwards (section 7.5).
- **The pod.** The first use of a connection on a node, and the last,
  replaces the Edge Agent's pod, and counts and windows start again
  (section 11).
- **Build order.** Section 17.

## 17. Delivery

| Release | Content |
|---|---|
| First | The library with all eight rule kinds (`Scale`, `Bit`, `Map`, `Formula`, `Window`, `Count`, `Time_Between` and `Time_In_State`), triggers, groups, nulls, type checks and replay as a test tool. The Edge Agent integration, including values kept across reloads. Inputs read through two connections. The editor forms with checks, the `derived` part of the shared config functions and the tree marks. Benchmarks. The demonstration on simulated data. The test panel, with typed values and with live values. The replay command and capture from the debug log. Picking a direct read from a scan. CSV export of rules |
| Later | Publishing the rule text in the birth. One derived metric using another, if it proves to be needed. Carrying nulls through consumers (options B and C of section 8.3), if it proves to be needed |

There is one release. It holds every rule kind and every tool, and it
covers every story marked Must or Should, within the limits in section
18.

The build starts with the empty library and its build (section 13.1),
and then the rule library and its tests, which depend on nothing in
the multiple connections design. That design is built next: form 2 of
the config, the runtime and the Admin UI. The rule engine in the Edge
Agent, the `derived` part of the shared config functions and the rule
forms in the editor are then built on top of form 2, in that order, so
that nothing is written twice and nothing can write a rule before
everything that reads one is in place. The test panel, the replay
command, the scan picker and CSV export come after the editor.

## 18. Limits and open items

Limits that follow from decisions or from current behaviour:

- A null derived value is not visible in any consumer (section 8.3).
- One derived metric cannot use another. The same formula may be
  written on several metrics, and the copies can drift apart.
- A text result needs a text metric in the schema.
- A group is one set in Sparkplug and in the historian. UNS and i3X
  readers receive its members as separate updates.
- Plain `Change` follows the connection's batches, so it can publish a
  result from a half-updated set. Inputs read through two connections
  are never in one batch.
- A device cannot set a publish interval in the Admin UI, so readings
  from two connections always arrive as two deliveries.
- The one `Stale_After` of a rule applies to inputs on polled
  connections. An input that reports only on change is never stale by
  time, so a source of that kind that stops reporting while its
  connection stays up is not detected.
- A rule whose inputs are stamped by two clocks, which two connections
  can bring about, publishes results that take their time from both
  and can step backwards (section 7.5).
- The same outage of a source has two outcomes. On a device's only or
  required connection the device dies and its values are held for the
  next birth. On an optional connection the inputs go invalid and the
  rules that use them are null (section 11.1).
- When a connection returns to a device that is alive, its driver is
  polled once. A driver that does not answer leaves an input invalid
  until it next reports, which for a value that rarely changes can be
  a long time.
- An invalid or empty JSON payload read through a path gives 0 today,
  an absent XML field reads as empty or false, and the OPC UA driver
  forwards values whatever their status. A rule cannot tell any of
  these from a real value. They should be fixed in the read path and
  the driver as separate changes.
- Data messages from a driver carry no sequence number, and a driver
  under heavy load can drop values without any signal. A count can
  therefore miss changes.
- Most timestamps are receipt times, so "one moment" is precise to a
  few milliseconds. `Interval` and `Window` results do not line up
  with inputs stamped by another clock (section 7.5).
- Batched arrays are paired within a batch or a wait, and batched rows
  without timestamps cannot be paired across inputs.
- Input values, results, counts and windows start again when the pod
  restarts. After a pod restart a rule on a source that reports only
  changes is null until each of its inputs has reported.
- The first time a connection is used on a node, and the last time,
  the Edge Agent's pod is replaced, because every driver is a
  container in that one pod. The counts and windows of every rule on
  the node start again (section 11).
- Deadband is still not applied to any metric.
- Changes to a rule are not recorded anywhere.
- The Edge Agent config is still written from the browser, one device
  at a time, by whichever page saved that device last (section 13.4).
- A CSV file with a rule whose direct read names a connection can only
  be imported on the node it came from, because the rule text holds
  the connection's UUID.
- A rule and its inputs are stored in the origin map and again in the
  node's Edge Agent config, and both count towards ConfigDB's 100 kb
  limit.
- Where a driver replaces the metric form with its own interface, a
  direct-read input's connection and address are set in the standard
  fields.
- A direct read whose address is wrong gives a null at the Edge Agent.
  Edge Scout's "not found in the scan" warning does not cover direct
  reads in the first release.

Open items:

- The conversion each robot joint needs (the unit and any offset per
  joint) has to come from the cell's owners before a demonstration on
  real equipment. The simulated demonstration uses radians to degrees.
- The performance targets in section 12 are unmeasured.
- A review of this design with a second engineer is planned before any
  build starts.

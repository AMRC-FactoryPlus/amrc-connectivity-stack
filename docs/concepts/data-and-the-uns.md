# Data and the UNS

ACS carries device data on two MQTT topic trees, Sparkplug and the Unified Namespace (UNS), and keeps its history in two InfluxDB buckets. Schemas say what a device publishes and ISA-95 placement says where the device is. People and other systems read the data over MQTT, through i3X, as datasets or in Grafana. [How ACS works](how-acs-works.md) follows one value through the system step by step.

## Two topic trees on one broker

Device data crosses the central MQTT broker in two forms.

- **Sparkplug B** is the form Edge Agents publish. Sparkplug is compact and carries a session model, but a consumer needs the device's last birth message to make sense of the data.
- **The Unified Namespace (UNS)** is a readable copy that the UNS ingester (part of `acs-ingest`) publishes from the Sparkplug messages. Each value is a small JSON message on a topic built from the device's place in the plant, so a consumer can subscribe to one area of a site without knowing anything about Sparkplug.

A device always appears on Sparkplug, but it appears on the UNS only once the device has an [ISA-95 placement](#isa-95-placement-says-where-a-device-is).

### Sparkplug B

Sparkplug B is an open specification for industrial data over MQTT, and its topics have this form:

```text
spBv1.0/<group>/<message type>/<node>[/<device>]
```

ACS maps the three address levels onto its own objects:

| Sparkplug level | In ACS | Example |
|---|---|---|
| Group | One edge cluster. The group ID is the `acs.organisation` chart value, a hyphen, and the cluster's name. | `my-org-Cell_01` |
| Node | One Edge Agent (or another Sparkplug node, such as an edge monitor). The node ID is the name of the Edge Agent's deployment. | `agent-01` |
| Device | One device configured on that Edge Agent. The device ID is the device's name in ConfigDB, unchanged, which the Admin limits to letters, numbers, spaces, hyphens, underscores and dots. | `press-01` |

Before a cluster's name goes into the group ID, the Admin removes its punctuation, capitalises each word and turns spaces into underscores, so a cluster named `Cell 01` gets the group `my-org-Cell_01`.

A node announces itself and its metrics with an NBIRTH, and a DBIRTH for each of its devices. A birth lists every metric with its name, type, unit and an alias. After the birth the node sends only changes, in NDATA and DDATA messages that refer to metrics by alias. When the node drops off, the broker publishes its NDEATH. Commands travel the other way as NCMD and DCMD. ACS clients send commands through [Command Escalation](how-acs-works.md#command-escalation-sends-commands), which checks the caller's permission before it publishes them.

ACS follows the Factory+ conventions on top of Sparkplug, and anyone connecting another Sparkplug tool needs to know these:

- Timestamps are in nanoseconds since 1970, not the milliseconds the Sparkplug specification uses, so a Sparkplug tool that expects milliseconds shows dates far in the future.
- Metric names are paths separated by `/` that follow the nesting of the device's schema, for example `Coolant/Temperature`. Metrics under `Node Control/` and `Device Control/` are commands, such as `Device Control/Rebirth`, not data.

The [Factory+ Sparkplug conventions](https://factoryplus.app.amrc.co.uk/docs/data/sparkplug) give the full rules.

### The UNS

The UNS ingester publishes each metric of a placed device on its own topic:

```text
UNS/v1/<enterprise>/<site>/<area>/<work center>/<work unit>/Edge/<device>/<metric name>
```

The ISA-95 levels come from the device's placement and stop at the deepest level the device is placed at, so a device placed at an area has a topic with three levels before `Edge`. The metric name keeps its `/` separators, so one metric name can add several topic levels. For the example device placed at `My Org / Site A / Machining / Cell 1`:

```text
UNS/v1/My Org/Site A/Machining/Cell 1/Edge/press-01/Coolant/Temperature
```

The message is JSON with the newest sample as `value` and `timestamp`. When one Sparkplug message carried several samples of the metric, the older ones go in a `batch` array.

```json
{"timestamp":"2026-12-03T10:15:00.000000000Z","value":21.5}
```

Each message also carries MQTT 5 user properties that tell a consumer what the value is without reading Sparkplug: `InstanceUUID`, `SchemaUUID`, `Transient`, `Unit`, `Type`, `InstanceUUIDPath` and `SchemaUUIDPath`, plus `Simulated` and `RunId` for values from a simulator. The UNS ingester publishes the messages at QoS 0.

The UNS ingester leaves some data out:

- Null values, metrics under `Device Control`, and the `Instance_UUID` and `Schema_UUID` metrics themselves.
- Node births and node data. Only devices go on the UNS.
- DataSets, Templates, property sets and arrays.
- Every metric of a device whose birth has no valid ISA-95 hierarchy, or no top-level `Instance_UUID` or `Schema_UUID`. The UNS ingester logs a warning that says why when it sees such a birth.

To read the UNS from outside the cluster, a client connects to the broker at `mqtt.<baseUrl>` and needs a grant that lets it read the UNS. [Hostnames and ports](../reference/hostnames-and-ports.md) lists the MQTT and MQTT over WebSocket ports. The [Factory+ UNS page](https://factoryplus.app.amrc.co.uk/docs/data/uns) describes the framework's side of the UNS.

## Schemas say what a device publishes

A **schema** is a JSON Schema, identified by a UUID, that says which metrics a kind of device publishes, their types and units, and how sub-objects nest. A device declares the schema it follows with a metric named `Schema_UUID`. Each sub-object that has its own schema carries its own `Schema_UUID` at its path. Beside each `Schema_UUID`, an `Instance_UUID` metric names that particular object, so the object's history can be found even if the device moves to another Sparkplug address. A device's `Device_Information` sub-object holds general information about the device, and its `Device_Information/ISA95_Hierarchy` part holds the device's ISA-95 position.

Other systems use schemas to tell what a value means without being told about each device:

- In the Admin, a device's origin map is built from its schema, and you map each schema metric to a driver address.
- The historians tag every point with the schema and instance UUIDs, and Grafana has dashboards that find data by schema.
- i3X publishes each schema as an i3X object type.

Schemas live in ConfigDB. While `acs.schemas.load` is true, the chart loads a starting library from the `acs-schemas` image on every install and upgrade. The chart uses the image tag set in `acs.schemas.image.tag`, so a new library release reaches an installation only when that tag changes. Library schemas are read-only in the Admin. Editing a library schema makes a local copy with a new UUID, a new name and version 1, which the loader never touches. [Schema Editor](../services/schema-editor.md) explains the editor and the rules it follows.

## ISA-95 placement says where a device is

ISA-95 is the standard plant hierarchy: Enterprise, Site, Area, Work Center and Work Unit. In ACS you build an **ISA-95 vocabulary**, a tree of named nodes such as `My Org`, `Site A` and `Machining`, on the Admin's ISA-95 page. Each device then gets a **placement**: the one vocabulary node it sits at. ConfigDB stores the placement once, and the placement decides:

- whether the device is on the UNS, and its UNS topic
- where i3X and the Admin's Data Explorer show the device
- which grants on ISA-95 nodes cover the device, because a grant on a node covers every device placed at or under it.

The placement reaches the device's birth through its Edge Agent config. The placement watcher (`acs-placement-watcher`) watches placements and the vocabulary, renders each placement into `Device_Information/ISA95_Hierarchy` tags, and writes the tags into the device's entry in its node's Edge Agent config. Renaming or moving a vocabulary node therefore changes the topic of every device under the node, without anyone editing those devices.

The UNS ingester, i3X, the Admin and the placement watcher all apply one rule to decide whether a device is on the UNS. The JavaScript services apply the rule through `lib/js-service-client/lib/isa95.js`, and `acs-ingest` through an Elixir port of the same rule. Under the rule, the device's birth must have a hierarchy object at exactly `Device_Information/ISA95_Hierarchy` with a non-empty Enterprise. Levels are read from the top and stop at the first empty one. A level that contains `/`, `+`, `#` or a NUL character, or that is the word `Edge`, keeps the device off the UNS, because such a level would break the topic. ConfigDB itself refuses a placement whose node is not in exactly one level or whose chain up to its Enterprise is broken.

[ISA-95 placement](../services/isa95-placement.md) is the reference for the placement app, the rendered tags and the placement watcher.

## Two InfluxDB buckets hold the history

`acs-ingest` writes history to the bundled InfluxDB 2, in the organisation `default`, through two historians:

| Bucket | Written by | Holds | Read by |
|---|---|---|---|
| `default` | Sparkplug historian | Every device's Sparkplug data, placed or not | The Grafana dashboards in the Factory+ folder, and the older Sparkplug kinds of dataset |
| `uns` | UNS historian | Every UNS message, so only placed devices | i3X, UNS device datasets and their default datasets |

Both historians write one point per value. The measurement is the last segment of the metric name, a colon and a letter for the type (`i` for signed integers, `u` for unsigned integers, `d` for floats, `b` for booleans and `s` for strings, dates and bytes). A float metric `Coolant/Temperature`, for example, becomes the measurement `Temperature:d` with a single field, `value`. The tags differ between the buckets:

- In `default`, a point is tagged with the Sparkplug `group`, `node` and `device`, the metric's `path` (its name without the last segment) and `unit`, and the schema and instance UUIDs (`topLevelSchema`, `bottomLevelSchema`, `topLevelInstance`, `bottomLevelInstance`, `usesSchemas` and `usesInstances`).
- In `uns`, a point is tagged with the ISA-95 levels (`enterprise`, `site`, `area`, `workCenter` and `workUnit`), a `path` made of the device name and the metric's folders, its `unit`, and the same schema and instance tags. The device's top-level `Instance_UUID` is its ConfigDB UUID, so `topLevelInstance` finds all of a device's points.

Each metric has a **Record** switch in the device's origin map, and each device has an **Allow historian writes** switch. A metric with **Record** off, or any metric of a device with **Allow historian writes** off, is still published live on Sparkplug and on the UNS, but neither historian writes it. The Edge Agent marks such a metric as transient in its birth, and the historians read that flag.

The `uns` bucket holds a device's data only from the time the device first appears on the UNS, so the bucket has no history from before the device was placed. i3X reads its history from the `uns` bucket, so the chart refuses to install with `i3x.enabled` true and `historians.uns.enabled` false.

## Reading the data

ACS gives several ways to read the same data, and they check permissions in different ways.

### Live values

- MQTT, on the Sparkplug or UNS topics, for a client with a grant to read them.
- The Visualiser, at `visualiser.<baseUrl>` and as a page in the Admin, which draws Sparkplug traffic as it crosses the broker.
- i3X, which keeps the last value of every UNS topic and can stream changes to a subscriber.

### i3X

i3X (Industrial Information Interoperability eXchange) is an open REST and Server-Sent Events API specification for browsing industrial objects and reading their live values and history. ACS implements version 1.0 of the specification in `acs-i3x`, served at `i3x.<baseUrl>` under `/v1/`. The i3X service builds its object tree from ConfigDB (devices, their schemas and their ISA-95 placements), takes live values from the UNS and reads history from the `uns` bucket. The service is read-only. A device with no placement is not in the i3X tree.

Reading a device through i3X needs the **Read i3X objects** permission on the device, on a class of devices, or on an ISA-95 node above it. The Admin's Data Explorer is an i3X client, so it shows each person the devices they may read. [i3X](../services/i3x.md) is the service reference.

### Datasets

A **dataset** is a named selection of device history that the Data Access service (`acs-data-access`, at `data-access.<baseUrl>`) can find and download, so people can get data without access to InfluxDB. Dataset definitions live in ConfigDB, and Data Access reads the data from InfluxDB when someone asks for it. A dataset is one of these kinds:

- **UNS device**: all the data of one placed device.
- **UNS device metrics**: chosen metrics of one placed device.
- **Union components**: several datasets together.
- **Session limits**: another dataset cut to a time window.

Data Access makes one **default dataset** of the UNS device kind for every placed device, named after the device. The default dataset is the only whole-device dataset Data Access allows for that device. Anyone with **Build datasets from device** on a device can read and use its default dataset and build new datasets from the device. The composite permission **Device data** grants both Build datasets from device and Read i3X objects. You work with datasets in the Admin's Data Explorer. [Use datasets](../guides/data/use-datasets.md) shows how, and [Data Access](../services/data-access.md) is the API reference.

### Grafana

Grafana at `grafana.<baseUrl>` signs people in through Keycloak. With both historians on, which is the default, the chart adds four InfluxDB data sources, a Flux and an InfluxQL source for each bucket. The chart also adds a folder named **Factory+** with five dashboards: **By Device**, **By Node**, **By Group**, **By Top Level Schema** and **By Bottom Level Schema**. Each dashboard reads the `default` bucket and lists the values of one tag (for example every `device`), then draws a chart for each measurement of the one you choose. Because the dashboards read the `default` bucket, they show devices whether or not the devices are placed.

The data sources read InfluxDB with the InfluxDB admin token, so Grafana does not filter the data a dashboard shows by the viewer's grants in Auth.

### Beyond the central cluster

Two edge charts take UNS data out of ACS. The UNS Bridge copies UNS topics from ACS to another MQTT broker, and the OPC UA server exposes chosen UNS topics as OPC UA tags. [Serve the UNS over OPC UA](../guides/edge/serve-uns-over-opc-ua.md) covers the OPC UA server.

## Next steps

- [Connect a device](../guides/edge/connect-a-device.md) takes you from a schema to live data for a real device.
- [Access control](access-control.md) explains the grants that decide who may read what.
- [The ConfigDB object model](configdb-object-model.md) explains the objects and classes that devices, schemas and placements are stored as.

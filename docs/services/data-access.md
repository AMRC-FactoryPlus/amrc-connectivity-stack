# Data Access

The Data Access service (`acs-data-access`) lets people define, find and download **datasets**, which are named selections of device history, without querying InfluxDB themselves. Data Access has no user interface of its own, and the Admin's **Data > Data Explorer** is its main client. A dataset's definition and metadata live in ConfigDB and its data lives in InfluxDB, so the service holds no permanent state.

Operators configure the service through Helm values, and developers call its [HTTP API](#http-api-v1). To make, share or download a dataset in the Admin, start with [Use datasets](../guides/data/use-datasets.md). Contributors who change the service should also read [the Data Access README](../../acs-data-access/README.md), which covers how the service works inside.

| | |
|---|---|
| Component | `acs-data-access` |
| Image | `ghcr.io/amrc-factoryplus/acs-data-access` |
| Helm values key | `dataAccess` in `deploy/values.yaml`, on by default |
| Address | `https://data-access.<acs.baseUrl>` (HTTP when `acs.secure` is `false`) |
| Factory+ service | `Data Access service`, `06cee697-29d3-4972-9479-bc392e24946e` |
| Reads | InfluxDB buckets `default` (Sparkplug historian) and `uns` (UNS historian) |

## Datasets

A dataset is a ConfigDB object in the `Dataset` class (`c31d3cbd-01cd-4833-8014-c4512aef1e5c`). One config entry decides what data the dataset holds, and that entry is filed under one of six **structural applications**. The application that holds the entry is the dataset's kind. Data Access works out how to read a dataset by finding which of the six has an entry for it.

| Kind (structural app) | UUID | `config` shape | Created today |
|---|---|---|---|
| `UNS device` | `0d4ac57f-76b5-45c9-9c2d-4b0812be08ff` | `{ "source": "<device UUID>" }` | Only as a [default dataset](#default-device-datasets) |
| `UNS device metrics` | `bd9550fb-ef75-4523-81d6-25dd32c22925` | `{ "source": "<device UUID>", "metrics": [{ "instance": "<Instance_UUID>", "metric": "<path>" }, ...] }` | Yes |
| `Union components` | `1c4ca454-de38-44d9-92fb-aa5218bfa257` | `["<dataset UUID>", ...]` | Yes |
| `Session limits` | `8754c000-3778-4ae6-b2b8-bbcd959bb775` | `{ "source": "<dataset UUID>", "from": "<datetime>", "to": "<datetime>" }` | Yes |
| `Sparkplug source` | `f5d550c4-2831-11f1-b0b0-83fda3035799` | `{ "source": "<Sparkplug device or node UUID>" }` | No, read only |
| `Sub-device` | `7f7d40cc-4075-4f06-90cf-aa6261d68f18` | Same as `UNS device metrics` | No, read only |

The two `UNS device` kinds read the `uns` InfluxDB bucket, which the UNS historian writes. i3X reads the same bucket, so these datasets hold the same data i3X serves for the device. `Sparkplug source` and `Sub-device` read the `default` bucket, which the Sparkplug historian writes. Data Access refuses to create datasets of these two kinds (`422 structure_retired`). Existing ones keep working: you can read, download, edit and delete them, and use them in unions and sessions.

### UNS device

A `UNS device` dataset holds all the data of one device in the UNS. The source must be a device (a member of the `Device` class) with an ISA-95 placement, because only a placed device is on the UNS and has data in the `uns` bucket. Data Access finds the device's points by the `topLevelInstance` tag, which holds the device UUID.

The dataset holds nothing from before the device joined the UNS. The UNS historian starts writing a device when the device first appears on the UNS, and Data Access does not fall back to the `default` bucket for earlier time.

Neither historian writes a metric marked transient (a metric with recording switched off). The `uns` bucket can still hold points for such a metric that ACS 7.11.0 and earlier wrote. A download returns everything the bucket holds for the device, so a download can include these points. A download never includes the birth metadata (`Instance_UUID` and `Schema_UUID`) or the `Device Control` metrics, which the UNS historian does not write.

### Default device datasets

Data Access makes one `UNS device` dataset for every device with an ISA-95 placement, called the device's **default dataset**. Data Access makes default datasets when it starts and whenever a device is placed, so a site that upgrades gets them for its existing devices with nothing to run. A site with no `uns` bucket gets none.

A device needs only one whole-device dataset, so the default one is the only one:

- Nobody can make another. `POST v1/structure` for a `UNS device` answers `409 use_default_dataset` with the default dataset's UUID. Older `UNS device` datasets still work and can still be deleted, but cannot be pointed at another device.
- Nobody can change or delete the default dataset. Its structure, name, tags, labels, kind and run details are fixed, and those routes answer `409 default_dataset` whatever the caller holds. Data Access owns the dataset, and makes it again if someone removes it straight from ConfigDB while the device is placed.
- Data Access gives the default dataset the device's name, and renames the dataset when the device is renamed.
- The default dataset's UUID is the UUIDv5 of the device UUID, as a lower-case string, in the namespace `21892bf2-0d9d-4496-a84e-37ff1829b94c`, so a client can work the UUID out without a lookup. `GET v1/metadata/:uuid/contents` goes the other way, from a dataset to its device.
- Access follows the device. `Build datasets from device` on the device gives `Read dataset`, `Include in union` and `Use for session` on its default dataset, and lets the holder read its structure, as [Permissions](#permissions) describes.
- The default dataset outlives the placement. A device that loses its placement keeps its default dataset, because unions and sessions may use it. A device placed again uses the same one.
- The default dataset outlives the device. A deleted device's default dataset stays, so its history can still be read and the unions and sessions that use it keep working. Its metadata then has `"device_deleted": true`, so a client can leave it out of its lists. The flag goes away if the device comes back.

Use the default dataset wherever a device goes into a union or a session, so that people who share a device share one dataset for it.

### UNS device metrics

A `UNS device metrics` dataset holds chosen metrics of one device in the UNS. The source must be a placed device, as for `UNS device`.

Each entry in `metrics` names a metric relative to an object in the device's origin map (its `DeviceInformation` config):

- `instance` is the `Instance_UUID` of the metric's nearest enclosing object, or the device UUID for a metric with none.
- `metric` is the path from that object to the metric, without the InfluxDB type suffix, for example `Position/Actual`. The path can include plain folders that have no `Instance_UUID` of their own.

`GET v1/sparkplug-sources/:uuid/metrics` lists the references a device offers. The list holds only the metrics with `Record_To_Historian` set, because nothing else reaches InfluxDB. A dataset lists 1 to 500 metrics, with no duplicates. Data Access does not check an `{ "instance", "metric" }` entry against the origin map when you create the dataset, so an entry for a metric that is not recorded is accepted and reads nothing.

When you create or update a dataset, an entry may give the full Sparkplug metric name instead, as `{ "path": "Axes/X/Position/Actual" }`. Data Access looks the path up in the device's current origin map and stores the matching `{ "instance", "metric" }` entry in its place. The stored config and `GET v1/structure/:uuid` always use the `instance` form. A path that does not name a recorded metric is refused with `422` and nothing is created. You can mix the two forms in one request.

When Data Access reads the dataset, it looks up each `instance` in the device's current origin map. Because a reference holds an `Instance_UUID`, renaming an object in the origin map does not break the reference. A reference whose instance is no longer in the origin map (most often after the device's schema changed) reads nothing, and never widens the read to the whole device.

In the `uns` bucket the `path` tag starts with the device's Sparkplug device ID, for example `Press_1/Axes/X/Position`. Data Access matches the tag with a regular expression that accepts any first segment followed by the metric's folder (`^[^/]+/Axes/X/Position$`), beside the `topLevelInstance` test that picks the device. Because the expression accepts any first segment, a change of Sparkplug device ID does not lose data. ISA-95 moves do not change `path` at all.

The Admin's Data Explorer does not create or edit `UNS device metrics` datasets, so use the API for them.

### Sparkplug source and Sub-device

`Sparkplug source` and `Sub-device` datasets read the `default` bucket. A `Sparkplug source` holds everything a Sparkplug device or node published, found by its `topLevelInstance` tag. A `Sub-device` holds chosen metrics of one Sparkplug device, with the same config and rules as [`UNS device metrics`](#uns-device-metrics). A `Sub-device` finds each metric by the `path` tag (everything before the last `/` of the full metric name) and the `_measurement`.

### Union components

A `Union components` config is an array of other dataset UUIDs, and the union holds the data of all of them. A component can be any dataset, including another union or a session. An empty array is a valid config, so you can create a dataset (for example for a work order) before it has any members.

### Session limits

A `Session limits` dataset is a time slice of another dataset. `source` can be any dataset, including another session or a union. Both `from` and `to` are required, and a request missing either gets `422`. The session covers `[from, to)`, as [Time windows](#time-windows) describes.

Datetimes must have exactly the form `2025-11-13T09:33:18.000Z`, with millisecond precision and the `Z` suffix. Data Access also refuses dates that do not survive a round trip through `Date.parse` and `toISOString`, such as 30 February.

### Time windows

Every time window in Data Access includes its start and leaves out its end, written `[from, to)`. A reading timestamped exactly at `from` is in the window, and a reading timestamped exactly at `to` is not. The rule applies to `Session limits`, to the `from` and `to` of `POST v1/data/:uuid` and `POST v1/series`, to the `windows` and `pending` ranges in a series answer, and to each series bucket.

Because of the rule, two windows that meet never both hold the same reading, and a run split into back-to-back sessions downloads each reading once. The InfluxDB Flux `range()` function treats `start` and `stop` the same way, and Data Access passes `from` and `to` to it unchanged.

When windows nest, for example a session of a session or a request window over a session, Data Access takes the later of the two starts and the earlier of the two ends.

### Structurally invalid datasets

A dataset is **structurally invalid** when it has no structural config entry, has entries under two or more structural apps, or cannot be resolved (for example a session or union that points at a missing or invalid dataset, or a circular reference). Data Access marks an invalid dataset with the special UUID `696396a0-2831-11f1-9b12-33d63b8c5115` in place of a structural app.

Invalid datasets are left out of `GET v1/metadata` and `GET v1/metadata/:uuid` and cannot be downloaded. They do appear in `GET v1/structure` and `GET v1/structure/:uuid`, so you can find and fix them. `GET v1/structure/:uuid` on an invalid dataset returns the special UUID as `structure` and `null` as `config`.

## Authentication

Every route needs an authenticated caller, and Data Access accepts the same credentials as the other ACS HTTP services:

- Kerberos, as `Negotiate`.
- `Basic` with a Kerberos principal name and password. A name without `@` gets the ACS realm added.
- A bearer token from `POST /token` on the service, which you get by calling `/token` with one of the methods above.
- A Keycloak JWT that carries the `fp_principal_uuid` claim, when `openid.enabled` is `true`.

[Call the ACS APIs](../guides/access/call-the-apis.md) shows how to get each one.

## Permissions

Data Access checks these permissions, defined under `Perm` in `acs-data-access/lib/constants.js`. Any of these permissions may also be granted plural, against a class.

| Permission | UUID | Target | What it allows |
|---|---|---|---|
| `Read dataset` | `ec48462e-37eb-4f56-8efa-83d813e85559` | Dataset | `GET v1/metadata/:uuid`, `GET v1/metadata/:uuid/contents`, `POST v1/data/:uuid` and `POST v1/series` for the dataset |
| `Edit dataset` | `af06b9e5-456a-43e4-b636-5b17de28fc7f` | Dataset | `GET` and `PUT v1/structure/:uuid`, the metadata writes, and a place in the `v1/structure` list |
| `Create dataset` | `2d666b41-7a0d-4845-ad59-3113f25b469a` | A structural app, or `Dataset definition` (`eae2d4ae-164d-4dc6-b646-7e0320057bd9`) as a plural grant for all of them | Creating an empty union. Any other create needs only the source permissions |
| `Delete dataset` | `6f301df8-0ad1-496f-8391-8de92c43ad8e` | Dataset | `GET v1/delete/:uuid` |
| `Build datasets from device` (`UseDevice`) | `788b049c-2831-11f1-99fd-2b0bf86d6f77` | Device, or an ISA-95 node for every device under it | Using the device as the source of a device dataset, reading it through `POST v1/series`, and `GET v1/sparkplug-sources/:uuid/metrics` |
| `Use for session` (`UseForSession`) | `c089b9a9-06cd-4211-94fc-9ad52a759987` | Dataset | Using it as the source of a `Session limits` dataset |
| `Include in union` (`IncludeInUnion`) | `94d51085-af83-4796-8059-fcd578e3f572` | Dataset | Using it as a member of a `Union components` dataset |

`Build datasets from device` is a Data Access permission only and gives no MQTT access. `lib/constants.js` keeps the permission's old name, `UseSparkplug`, as an alias.

### Who holds what by default

Nobody needs a role to make datasets. Data Access lets anyone create a dataset from the sources they hold permission on (`Build datasets from device` on a device, `Include in union` on each member of a union, `Use for session` on a session's source), and records the caller as the new dataset's owner.

`acs-service-setup/dumps/everyone.yaml` grants every principal `Read dataset`, `Include in union`, `Use for session`, `Edit dataset` and `Delete dataset` on `Special.Mine`. `Special.Mine` covers only the datasets that principal owns, so people manage what they made and nothing else. The same file lets everyone read the names the Admin shows (the `Info` and `Registration` apps and the dataset metadata apps). The file also lets everyone write any equipment's `Recording in progress` entry, so any operator at a machine can start and stop its recordings. People reach other people's datasets through a share, which is a `Read dataset` grant (and optionally `Use for session`) on that dataset.

The **Dataset manager** client role (`4ab8468a-166b-4c01-afa6-7bd558db806b`) reads, edits and deletes every dataset, uses any dataset in a union or session, and holds `Build datasets from device` and i3X's `Read i3X objects` on every device. Add a person to the role when they must look after other people's datasets. A dataset owned by Data Access itself, such as one created by an early release of the service that did not record an owner, can be edited or deleted only by a Dataset manager or an administrator.

The **Administrator** group holds `Data Access permission` (`1e3cb5aa-a3f7-4bb6-9ef1-c3bc08427f60`), the parent of all the permissions above, on the wildcard (`acs-service-setup/dumps/admin.yaml`). The Data Access lists honour that wildcard grant.

`acs-service-setup/dumps/data-access.yaml` defines the Dataset manager role and all its grants, and service setup loads the file on every install and upgrade. A dump load replaces every grant of each principal it names, so a grant you add to the role by hand is removed on the next run. Give extra access to the people instead, or to a group of your own.

### Device data and the ISA-95 hierarchy

The **Device data** composite permission (`6abc1879-429d-4c0f-a5e4-00a655a09f26`) holds i3X's `Read i3X objects` and `Build datasets from device`. One grant of `Device data` on a device lets a person browse the device in i3X and build datasets from it, because each service sees its own half. The Admin's **Manage access** dialog gives either half (**Browse in i3X**, **Build datasets from it**) or both as `Device data`.

A grant of `Build datasets from device`, or of `Device data`, on an ISA-95 vocabulary node covers every device placed at or under that node, including devices placed there later, as `Read i3X objects` does in i3X. Data Access reads each device's node from the ISA-95 Placement app and the nodes above it from the ISA-95 Vocabulary app, and follows a device that moves. With one grant on a Site, a person can browse every device in the Site in i3X and build datasets from each of them. Only `Build datasets from device` follows the hierarchy, and a grant of any other Data Access permission on a node does nothing.

On a device's [default dataset](#default-device-datasets), `Build datasets from device` on the device also counts as `Read dataset`, `Include in union` and `Use for session`, and lets the holder read the dataset's structure through `v1/structure`. The grant never counts as `Edit dataset` or `Delete dataset`, and it applies to no other dataset of the device.

### Metadata outside the API

The metadata routes cover a dataset's name, tags, equipment labels, kind and run details. Any other metadata config, and any other class membership (for example adding a dataset to `Published`), is written straight to ConfigDB, so ordinary ConfigDB permissions apply.

## HTTP API (v1)

All routes are under `/v1` on the service address. Request and response bodies are JSON unless a route says otherwise.

| Method and path | What it does |
|---|---|
| [`GET v1/metadata`](#get-v1metadata) | List the datasets you may read |
| [`GET v1/metadata/:uuid`](#get-v1metadatauuid) | Read one dataset's metadata |
| [`GET v1/metadata/:uuid/contents`](#get-v1metadatauuidcontents) | List the devices and metrics a download reads |
| [`PUT` and `PATCH v1/metadata/:uuid/<field>`](#metadata-writes) | Write a dataset's name, tags, labels, kind or run details |
| [`POST v1/data/:uuid`](#post-v1datauuid) | Download a dataset as CSV |
| [`POST v1/series`](#post-v1series) | Bucketed counts, means and last-seen times for charts |
| [`GET v1/coverage/status`](#get-v1coveragestatus) | State of the coverage summary |
| [`GET v1/rollup/status`](#get-v1rollupstatus) | State of the minute rollups |
| [`GET v1/structure`](#get-v1structure) | List the datasets whose structure you may read |
| [`GET v1/structure/:uuid`](#get-v1structureuuid) | Read a dataset's structure |
| [`POST v1/structure`](#post-v1structure) | Create a dataset |
| [`PUT v1/structure/:uuid`](#put-v1structureuuid) | Change a dataset's structure |
| [`GET v1/union-sources`](#get-v1union-sources-and-get-v1session-sources) | List the datasets you may put in a union |
| [`GET v1/session-sources`](#get-v1union-sources-and-get-v1session-sources) | List the datasets you may make a session of |
| [`GET v1/sparkplug-sources/:uuid/metrics`](#get-v1sparkplug-sourcesuuidmetrics) | List the metrics a device dataset can select |
| [`GET v1/delete/:uuid`](#get-v1deleteuuid) | Delete a dataset |

A refusal with a stable `error` code has a JSON body with `error` and `message` fields. Other failures may have a plain-text or JSON body.

### `GET v1/metadata`

Returns a JSON array of the UUIDs of the valid datasets you hold `Read dataset` on. The list includes the default dataset of every device you hold `Build datasets from device` on. The route takes no time filter.

#### `include`: metadata for every dataset in one request

`GET v1/metadata?include=<fields>` returns an object for each dataset in place of its UUID. Each object has `uuid` and the fields you ask for, with the values `GET v1/metadata/:uuid` gives them. A client that needs the names of hundreds of datasets can then ask once.

`include` is a comma-separated list of these fields:

| Field | Meaning |
|---|---|
| `name` | The dataset's name, `"UNKNOWN"` if it has none |
| `from`, `to` | The dataset's time window. Each is left out where the dataset is unbounded |
| `function` | The functional classes the dataset belongs to. The kind the Admin sets (`MES equipment`, `Run`, `MES operation` or `MES product`) is one of these |
| `metadata` | Config entries keyed by application UUID, for every application in `Dataset metadata` |
| `device_deleted` | `true` for the default dataset of a deleted device, left out otherwise |

`parts` is not available here, because finding a dataset's parts costs a ConfigDB watch for each dataset. Only `GET v1/metadata/:uuid` returns `parts`. You may repeat the parameter (`include=name&include=from`). `uuid` is accepted as a field and changes nothing. An empty `include=` returns objects with `uuid` alone. The list holds the same datasets as the plain list, checked the same way.

```http
GET /v1/metadata?include=name,from,to
```

```json
[
  { "uuid": "5eed0000-0000-4000-8000-000000000001", "name": "Press 3" },
  {
    "uuid": "5eed0000-0000-4000-8000-000000000002",
    "name": "Press 3, first shift",
    "from": "2026-01-01T06:00:00.000Z",
    "to": "2026-01-01T14:00:00.000Z"
  }
]
```

A field the service does not know returns `422`:

```json
{
  "error": "invalid_include",
  "message": "Unknown include field colour. The fields are name, from, to, function, metadata, device_deleted.",
  "unknown": ["colour"],
  "fields": ["name", "from", "to", "function", "metadata", "device_deleted"]
}
```

### `GET v1/metadata/:uuid`

Needs `Read dataset` on `:uuid`. Returns `404` if the dataset does not exist or is structurally invalid. On success the route returns:

| Property | Type | Meaning |
|---|---|---|
| `uuid` | UUID | Dataset UUID |
| `name` | string | From the dataset's `General Information` config, `"UNKNOWN"` if absent |
| `from`, `to` | date | The `[from, to)` window from any `Session limits` in the dataset's structure, followed down recursively. Left out where unbounded |
| `function` | array | The functional classes the dataset belongs to |
| `metadata` | object | Config entries keyed by application UUID, for every application in `Dataset metadata` |
| `parts` | array | Direct subclasses of this dataset that are themselves datasets and that you hold `Read dataset` on |
| `device_deleted` | boolean | `true` for the [default dataset](#default-device-datasets) of a deleted device, left out otherwise |

`function` is every class in `Functional dataset group` the dataset is a member of. ConfigDB class membership follows subclasses, so a dataset in a subclass of a functional class (for example `Run`, a subclass of `MES dataset`) is reported as a member of both.

### `GET v1/metadata/:uuid/contents`

Lists the devices and metrics a download of the dataset reads. The route needs only `Read dataset` on `:uuid`, with the same answers as `GET v1/metadata/:uuid` (`403` without it, `404` if the dataset does not exist or is invalid). You need no permission on the devices, because Data Access reads their origin maps with its own rights, as it does for a download.

Data Access resolves the dataset as for `POST v1/data/:uuid`, through unions and sessions down to a list of device sources. On success the route returns:

| Property | Type | Meaning |
|---|---|---|
| `uuid` | UUID | Dataset UUID |
| `from`, `to` | date | As for `GET v1/metadata/:uuid`. Left out where unbounded |
| `devices` | array | One entry per device and store, in the order the dataset first reaches them |

Each device entry has:

| Property | Type | Meaning |
|---|---|---|
| `uuid` | UUID | Device UUID |
| `name` | string or `null` | The device's `General Information` name. The Edge Agent uses it as the Sparkplug device ID, which is what the download's `device` column shows |
| `store` | string | Where a download reads the device: `uns` (the `uns` bucket) for the UNS kinds, `sparkplug` (the `default` bucket) for `Sparkplug source` and `Sub-device` |
| `metrics` | array | The metrics a download reads, in the shape `GET v1/sparkplug-sources/:uuid/metrics` returns |

Each device's `metrics` list follows these rules:

- A whole-device source gives every metric in the device's origin map with `Record_To_Historian` set.
- A metrics source gives only its selected metrics. Like the download, the list leaves out a selected metric whose object is no longer in the origin map.
- A device reached through several sources of one store appears once. The device then has all its metrics if any of those sources is whole-device, and otherwise the union of what they select.
- A device reached through both stores appears once for each, and a download reads it from both.
- A device with no origin map has `"metrics": []`.

The list comes from the origin map, not from the bucket, so a download of a `UNS device` dataset can also return points for [transient metrics](#uns-device) that the list does not show. A metric's `path` is its full Sparkplug metric name. You can send the `path` as a `metrics` selector to `POST v1/data/:uuid` to download only that metric.

```json
{
  "uuid": "66666666-6666-6666-6666-666666666666",
  "devices": [
    {
      "uuid": "55555555-5555-5555-5555-555555555555",
      "name": "Press_1",
      "store": "uns",
      "metrics": [
        {
          "instance": "1e74e2b2-44a3-44ff-8b2c-8c14a5f15c0b",
          "metric": "Current_AC",
          "path": "Characteristics/Current_AC",
          "type": "FloatLE",
          "unit": "A",
          "documentation": "True RMS current"
        }
      ]
    }
  ]
}
```

### Metadata writes

The metadata routes write a dataset's metadata with the service's own rights, after checking that you may edit the dataset. Each route needs `Edit dataset` on `:uuid` and returns `204` on success. A route returns `404` if `:uuid` is not a dataset, and invalid datasets count as datasets here. Every route is refused with `409 default_dataset` for a [default dataset](#default-device-datasets).

| Method and path | Body | Writes |
|---|---|---|
| `PUT v1/metadata/:uuid/name` | `{"name": string}` | `name` in `General Information`, keeping its other fields |
| `PUT v1/metadata/:uuid/tags` | `{"tags": [string]}` | `Dataset tags`. An empty list removes the entry |
| `PUT v1/metadata/:uuid/labels` | `{"labels": {UUID: string}}` | `Equipment device labels`. An empty object removes the entry |
| `PUT v1/metadata/:uuid/kind` | `{"kind": UUID or null}` | Direct membership of one kind class (`MES equipment`, `Run`, `MES operation` or `MES product`). The dataset leaves the others, and `null` leaves them all |
| `PUT v1/metadata/:uuid/run` | object | Replaces `Run metadata` |
| `PATCH v1/metadata/:uuid/run` | JSON merge patch | Merges into `Run metadata`, so two edits to different fields both stick |

A body of the wrong shape returns `422`.

The metadata routes exist because ConfigDB checks a config write against the application, for every object at once. A caller with write access to these apps could change them for any dataset, and through `General Information` could rename any object. The routes keep those writes to datasets the caller may edit.

### `POST v1/data/:uuid`

Needs `Read dataset` on `:uuid`. Data Access resolves the dataset through unions and sessions into a flat list of `{ device, store, from, to }` sources, one per device source, with time bounds narrowed through every enclosing session. Data Access reads each source from its store's bucket with a Flux query filtered on `topLevelInstance == "<device UUID>"` and the time range. The answer streams all the sources back as one CSV file (`text/csv`, named `<dataset UUID>.csv`). A metrics source also filters on its metrics, and Data Access reads a metrics source with more than 100 metrics in several queries.

The columns are, in this order:

| Column | Content |
|---|---|
| `device` | The Sparkplug device ID the point came from |
| `metric` | The metric name, without the InfluxDB `:x` type suffix |
| `timestamp` | ISO 8601 timestamp in UTC |
| `value` | The value exactly as InfluxDB returns it, so 64-bit integers keep every digit |
| `unit` | The engineering unit, if the metric has one |
| `path` | The full Sparkplug metric name, for example `Axes/X/Position/Actual`, or the name alone for a metric at the top level of the device |
| `device_uuid` | The device UUID, which is the device's top-level `Instance_UUID` |
| `instance_uuid` | The `Instance_UUID` of the nearest object around the metric that has one, or the device UUID. The same value as `instance` in `GET v1/metadata/:uuid/contents` |
| `schema_uuid` | The `Schema_UUID` of that object, or the device's schema |
| `type` | The type the historian stored: `double`, `int`, `uint`, `boolean` or `string` |

The columns are the same whichever bucket a row comes from. A row from the `uns` bucket has no `device` tag, so Data Access takes `device` from the first segment of the row's `path` tag and `path` from the rest. With this split, a `UNS device` download and a `Sparkplug source` download of the same device match in `device`, `metric`, `path` and `unit`. Two metrics with the same name in different folders have the same `metric` and different `path` values. New columns are added at the end, so clients that read columns by position keep working.

#### Time window

The body can carry `from` and `to` as ISO 8601 date-times (for example `2026-11-03T09:00:00Z`). `from` and `to` narrow each source's own range and never widen it. The download includes readings at `from` and leaves out readings at `to`. Every source needs a start and an end:

- A dataset bounded by `Session limits` downloads with no window in the body.
- A dataset with no time window of its own, such as a device dataset or a union of them, needs both `from` and `to`, because otherwise the download would read the whole history of every device in it. Without them the answer is `422`.
- A window outside the dataset's own window, or with `from` not before `to`, gets `422`.

#### Metric filter

The body can also hold one of these filters:

- `metrics` (array of strings) exports only the listed metrics. A point is exported if it matches any entry.
  - An entry that contains `/` is a full Sparkplug metric path, for example `Axis/X/Position`. The entry matches points whose `path` tag is `Axis/X` and whose measurement is `Position`, with any type suffix. In the `uns` bucket the `path` tag also starts with the Sparkplug device ID, which Data Access allows for.
  - An entry without `/`, for example `Position`, matches that metric name at any path, including the top level of the device.
  - Names never include the `:x` type suffix. An entry that ends in `:i`, `:u`, `:d`, `:b` or `:s` is refused with `422`.
  - The list must have 1 to 100 entries. Each must be a non-empty string of at most 512 characters, with no control characters and no empty path segment (no leading, trailing or doubled `/`). Duplicates are ignored.
- `measurement` (string, deprecated) exports only the one InfluxDB `_measurement` that equals this value, which must include the type suffix, for example `Position:d`. Use `metrics` instead. An absent, `null` or empty `measurement` is ignored, and any other non-string value gets `422`.

A request with both filters, or a filter that breaks these rules, gets `422` with `{ "error": "<reason>" }`. Data Access escapes every filter value before the value goes into the query.

A dataset that reads the `uns` bucket on a site with no UNS historian gets `503` with `{"error": "uns_unavailable"}`.

### `POST v1/series`

Returns bucketed data for timelines and charts, for a set of devices or one dataset, over a time window. For each bucket the route can return:

- `count`, the number of data points each device wrote.
- `mean` and `n`, the mean and number of points of chosen metrics.
- `last`, the time of each device's newest data point.

A device request reads the bucket its `store` names. A dataset request reads each source from its own store's bucket and merges the results by device: counts add up, means merge weighted by `n`, and `last` is the newer time. Counts at `1h` or coarser read the [coverage summary](#coverage-summary) instead of raw data when the summary is ready.

#### Request

```json
{
  "devices": ["<device UUID>", "<device UUID>"],
  "from": "2026-10-08T00:00:00.000Z",
  "to": "2026-10-09T00:00:00.000Z",
  "every": "15m",
  "count": true,
  "mean": [
    { "device": "<device UUID>", "metric": "Supply/Active_Power_Total" },
    { "device": "<device UUID>", "metric": "Axes/X/Load", "type": "d" }
  ],
  "last": { "lookback": "30d" }
}
```

| Field | Rule |
|---|---|
| `devices` or `dataset` | Give exactly one. `devices` is a list of device UUIDs (the `topLevelInstance` tag). `dataset` is one dataset UUID |
| `store` | The bucket a device request reads: `sparkplug` (the `default` bucket, the default) or `uns`. Only with `devices`, because a dataset's sources say where they are stored. The Admin sends `uns` |
| `from`, `to` | ISO 8601 date-times with `from` before `to`. Required. `to` may be in the future. The window is `[from, to)` |
| `every` | Bucket size: `10s`, `30s`, `1m`, `5m`, `15m`, `30m`, `1h`, `6h`, `1d` or `1w`. Optional |
| `points` | Target number of buckets, 1 to 2000, default 300. Used only without `every`, when the server picks the smallest step that gives at most `points` buckets |
| `count` | `true` to return per-device point counts. Birth metadata (`Schema_UUID` and `Instance_UUID`) does not count |
| `mean` | Metrics to return means for. `metric` is the full Sparkplug metric name. `type` is optional (`d`, `i`, `u`, `b` or `s`). Without `type`, every numeric type of the metric (`d`, `i`, `u`) is read and merged weighted by `n`. Booleans are read only with `type: "b"`, as 0 and 1, so the mean is the share of points that are true. Strings have no mean, and `type: "s"` returns empty `points`. In a device request each `mean` device must also be in `devices` |
| `prior` | `true` to return, for each `mean` metric, its newest raw point before `from`, within 30 days. A chart can then start at its left edge with the value that held there, rather than at the first change inside the window. Strings and booleans need their `type`. Only with `devices` |
| `last` | `true`, or `{"lookback": "<n>m", "<n>h", "<n>d" or "<n>w"}` (default `30d`, at most `90d`), to return each device's newest data time. Birth metadata does not count. In a dataset request only data inside the device's windows counts, and a device whose windows all end before the lookback gets `null` |

Steps up to `6h` align to UTC. `1d` and `1w` buckets start at midnight and on Monday in the site's [calendar time zone](#calendar-time-zone) (`Europe/London` unless the site sets another), so a day is 23 or 25 hours long when the clocks change.

#### Response

```json
{
  "from": "2026-10-08T00:00:00.000Z",
  "to": "2026-10-09T00:00:00.000Z",
  "every": "15m",
  "asOf": "2026-10-08T07:56:10.412Z",
  "source": "raw",
  "devices": {
    "<device UUID>": {
      "windows": [["2026-10-08T00:00:00.000Z", "2026-10-09T00:00:00.000Z"]],
      "count": [[1791417600000, 4537], [1791418500000, 5478]],
      "last": "2026-10-08T07:55:54.302Z"
    }
  },
  "metrics": [
    {
      "device": "<device UUID>",
      "metric": "Supply/Active_Power_Total",
      "type": "d",
      "unit": "kW",
      "points": [[1791417600000, 8.383, 191]]
    }
  ],
  "denied": []
}
```

- Bucket times are epoch milliseconds of the bucket start. A bucket holds the readings from its start up to, but not including, the start of the next.
- Arrays are sparse, so a bucket with no data is absent.
- `points` rows are `[start, mean, n]`, where `n` is the number of raw points in the bucket. A client can fold a live value `v` into the newest bucket with `mean = (mean * n + v) / (n + 1)`.
- `prior` is on each metric only when requested. It is `[time, value]`, the newest raw point before `from`: a number, a string for `type: "s"`, or 0 or 1 for a boolean. It is `null` when the metric has no point in the 30 days before `from`.
- `count` and `last` are present only when requested. `last` is `null` when the device has no data in the lookback.
- `windows` is present only for a dataset request. The list holds the separate `[from, to)` ranges, inside the request window, in which the device belongs to the dataset. Counts and means cover only these ranges.
- For a dataset request, `last` is the newest data inside the device's dataset windows within the lookback. The value is not limited to the request window, so a device still in the dataset reports its newest data even when `to` is in the past.
- `type` is the requested type, or the type of the newest point. `unit` is the `unit` tag of the newest point.
- `asOf` is the server time when the query ran, so a bucket that ends after `asOf` is partial.
- `source` says where the counts came from: `raw`, `coverage` (the coverage summary) or `mixed` (the summary plus raw data for the newest hours and for hours the backfill has not reached). Means and `last` always come from raw data.
- `pending` is present only when part of the window has no counts yet, because the backfill has not reached that part and the part is too long to count from raw data. `pending` lists those ranges as `[from, to)` pairs, so a client can show "still building history" and ask again later.
- `denied` lists requested devices you may not read.

The response has `Cache-Control: private, max-age=300` when `to` is more than two buckets before `asOf` and nothing is pending, and `no-store` otherwise.

#### Series permissions

- A dataset request needs `Read dataset` on the dataset. The grant then covers every device of the dataset, inside the dataset's windows, as for `POST v1/data/:uuid`.
- A device request needs `Build datasets from device` on each device. Root and wildcard grants apply, and the caller may be a Kerberos principal or a JWT caller. A principal the Auth service has no ACL for is denied every device. Devices without the grant are listed in `denied` and left out, and the request fails only when every device is denied.
- `mean` and `last` entries follow the check of their device.
- In a dataset request, a `mean` metric on a device that the dataset reaches through a metrics source must be one of that source's metrics, or the request gets `422`. If the device is in the dataset more than once, the sources that include the metric (whole-device sources include every metric) must cover all the device's windows. Counts and `last` are per device, so for a metrics source they cover the whole device.

#### Limits and errors

| Limit | Value |
|---|---|
| Devices per request, or per dataset | 500 |
| Distinct window sets per dataset request | 100 |
| Queries that read one time window each, per request and per kind (counts, means, last times) | 100 |
| `mean` metrics per request | 50 |
| Buckets per series | 2000 |
| Span for `count` below `1h` | 14 days |
| Span for `count` at `1h` or coarser | 10 years with the coverage summary ready, 14 days without it |
| Span for `mean` | 400 days |
| `last` lookback | 90 days |
| `prior` lookback | 30 days |
| Time for one request, permission checks and waiting included | 120 seconds (`SERIES_TIMEOUT_MS`) |
| Time for one query, from when it starts running | 90 seconds (`SERIES_QUERY_TIMEOUT_MS`) |
| Queries running at once | 4 (`SERIES_CONCURRENCY`) |
| Queries waiting to run, across all requests | 400 (`SERIES_MAX_QUEUE`) |
| Refuse at once a request that could not finish in time | On (`SERIES_REFUSE_EARLY`) |

The chart always sets the `SERIES_*` variables from the Helm values below, so a value you set in your values file survives an upgrade. Do not set the variables with `kubectl set env`, because the next Helm upgrade replaces them.

| Helm value | Variable | Default |
|---|---|---|
| `dataAccess.series.concurrency` | `SERIES_CONCURRENCY` | `4` |
| `dataAccess.series.maxQueue` | `SERIES_MAX_QUEUE` | `400` |
| `dataAccess.series.timeoutMs` | `SERIES_TIMEOUT_MS` | `120000` |
| `dataAccess.series.queryTimeoutMs` | `SERIES_QUERY_TIMEOUT_MS` | `90000` |
| `dataAccess.series.refuseEarly` | `SERIES_REFUSE_EARLY` | `true` |
| `dataAccess.series.shareQueries` | `SERIES_SHARE_QUERIES` | `true` |
| `dataAccess.series.cache` | `SERIES_CACHE` | `true` |
| `dataAccess.series.cacheTtlMs` | `SERIES_CACHE_TTL_MS` | `300000` |
| `dataAccess.series.cacheMaxMb` | `SERIES_CACHE_MAX_MB` | `256` |
| `dataAccess.series.cacheSettleMs` | `SERIES_CACHE_SETTLE_MS` | `600000` |
| `dataAccess.series.chunkCache` | `SERIES_CHUNK_CACHE` | `true` |
| `dataAccess.series.chunkCacheTtlMs` | `SERIES_CHUNK_CACHE_TTL_MS` | `300000` |
| `dataAccess.series.chunkCacheMaxMb` | `SERIES_CHUNK_CACHE_MAX_MB` | `256` |
| `dataAccess.series.workers` | `SERIES_WORKERS` | empty: one per CPU after the first, 1 to 2 |
| `dataAccess.series.workerMinKb` | `SERIES_WORKER_MIN_KB` | `256` |

#### Waiting for a query slot

Queries that find every slot taken wait in a queue, and each caller (the principal a request authenticated as) has its own line in it. The lines are served in turn, one query from each caller with a query waiting, so one person's page of many charts delays another person's single chart by at most one of their queries. A caller's own queries run in the order they came.

Data Access keeps a moving average of how long each kind of query (counts, means, last times, prior values) takes. When a request's query arrives and others are waiting, Data Access estimates when it would start, from the queries ahead of it in turn and those running. If the query would then not finish before the request's 120 seconds run out, the request is answered `503` at once, with a `Retry-After` header of 1 to 30 seconds, instead of waiting to fail with `504`. A request is never refused this way when no query is waiting, or before Data Access has timed any query. Set `dataAccess.series.refuseEarly` to `false` (`SERIES_REFUSE_EARLY`) to turn early refusal off. A query that a request shares with another request (see below) takes no place in the queue and is never refused.

#### Shared answers

When several people load the same chart, Data Access does the work once. Two things are shared:

- Identical InfluxDB queries that run at the same time run once, and every request that asked for one gets its rows. The counts and the means of an answer are also worked out once and shared, so the time Data Access spends turning rows into an answer is shared too. Counts do not depend on which metrics a chart shows, so two charts of the same devices share their counts even when they show different metrics.
- Answers for time ranges that have ended are kept for 5 minutes (`SERIES_CACHE_TTL_MS`), so a request that comes a little later is answered without asking InfluxDB again. A range counts as ended when it ends at least 10 minutes (`SERIES_CACHE_SETTLE_MS`) before the request. An answer that reaches later than that, such as a chart that ends now, is never kept whole (its closed hours are: see [Closed chunks](#closed-chunks)), and neither are counts with `pending` ranges. The cache holds up to 256 MB (`SERIES_CACHE_MAX_MB`) by Data Access's estimate, and the least recently used answers go first.

Each request's permission check runs first, every time, including when the answer then comes from the cache. The shared work is keyed by the exact InfluxDB queries the request makes, and those name every device, metric and time window that the request's own permissions allow. Two requests share work only when their permissions gave them the same queries, so a caller never receives data its own permissions do not cover. When a dataset's definition changes, its kept answers are dropped, and its next request makes new queries.

A request that goes away stops waiting, but a query that other requests still wait for keeps running. InfluxDB stops a query when the last request waiting for it goes away.

Data that arrives late, for example from an edge device that stored data while it was offline, can be missing from a kept answer for up to 5 minutes. Set `dataAccess.series.cache` to `false` (`SERIES_CACHE`) to turn the cache off, or `dataAccess.series.shareQueries` to `false` (`SERIES_SHARE_QUERIES`) to stop sharing queries in flight.

#### Closed chunks

A chart that reaches now, such as the Data tab's live day view, asks for the same history every time it refreshes. Data Access splits the counts and means of such a request at the hour: the hours that ended at least 10 minutes (`SERIES_CACHE_SETTLE_MS`) before the request are closed, and the rest is the open tail. Where a step reads the [minute rollups](#minute-rollups-in-reads), an hour is closed only once the rollups hold all of it. Data Access keeps the answer for each closed hour, so a refresh reads the open tail from InfluxDB and nothing else, and when the next hour closes it reads that hour and the tail. Another window, or another user, whose query covers the same hour reuses it too. The first read of a range is still one read, as before: Data Access splits the answer after it arrives.

Every bucket lies inside one hour, so the joined answer is the same as a single read of the whole range, including each metric's unit, which comes from its newest point. `1d` and `1w` steps follow the [calendar time zone](#calendar-time-zone) and are never split, and steps of `6h` split at 6 hours. Counts that come from the coverage summary are not split either.

The closed hours follow the same rules as [shared answers](#shared-answers): each hour is keyed by the exact InfluxDB query that reads it, built after the request's permission check, so two callers share an hour only when their permissions gave them the same query. When a dataset's definition changes, its kept hours are dropped. Closed hours are kept for 5 minutes (`SERIES_CHUNK_CACHE_TTL_MS`), the same time the rollups take to pick up late data, within up to 256 MB (`SERIES_CHUNK_CACHE_MAX_MB`) by Data Access's estimate, and the least recently used go first. Data that arrives more than 10 minutes late can be missing from a kept hour until it expires. Set `dataAccess.series.chunkCache` to `false` (`SERIES_CHUNK_CACHE`) to read every request whole.

#### Worker threads

Turning InfluxDB's answer into a series answer costs Data Access CPU: about 300 ms for one day of 50 metrics at `1m`, most of it decoding InfluxDB's CSV and shaping the rows. On the main thread that work holds up every other request and notify session, and shaping alone is one block of over 100 ms. Data Access does this work for large answers on a small pool of worker threads instead, so the main thread stays free and a pod with more than one CPU uses more than one. Answers smaller than 256 kB of CSV (`SERIES_WORKER_MIN_KB`) are decoded on the main thread, where they cost less than the trip to a worker. A request that goes away takes its work off the pool: work that has not started is dropped, and a worker in the middle of it is stopped and replaced.

The pool has one worker per CPU after the first, at least 1 and at most 2 (`SERIES_WORKERS`). Set `dataAccess.series.workers` to a number to choose it, or to `0` to do all the work on the main thread. Compression already runs off the main thread, in Node's own thread pool.

#### Minute rollups in reads

Means and counts at `1m` or coarser read whole minutes from the [minute rollups](#minute-rollups) where the rollups hold them, and read the rest from raw data: the part-minutes at the edges of a window, the newest few minutes that the rollups do not hold yet, and any range that the rollup backfill has not reached. The answer is the same as from raw data alone, apart from float rounding in the last digits of a mean, because the rollups keep each raw series' sum and count per minute and never a mean. Steps of `10s` and `30s` always read raw data. The response does not say which parts came from the rollups.

#### Calendar time zone

`1d` and `1w` buckets, the coverage summary's days and the daily repair follow the calendar of one IANA time zone, which the chart sets from `dataAccess.timeZone`:

| Helm value | Variable | Default |
|---|---|---|
| `dataAccess.timeZone` | `CALENDAR_TIME_ZONE` | `Europe/London` |

The zone must always be a whole number of hours from UTC, because the coverage summary keeps UTC hours and adds them up into local days. Data Access refuses to start with a zone it does not know or one such as `Asia/Kolkata` (UTC+05:30). When you change the zone, Data Access rebuilds the coverage summary from today backwards, and until the rebuild reaches them, counts over more than 14 days are read from raw data or listed in `pending`.

InfluxDB works out windows in its storage engine only in UTC, so Data Access reads a `1d` or `1w` step with UTC windows that start at local midnight. A range that crosses a clock change is read in one part for each side of the change, and the parts of a day that the change splits are added together, so the buckets are the same as local calendar days.

Keep `queryTimeoutMs` below `timeoutMs`. The series route has its own query queue, so a long `POST v1/data` download does not delay a series request. A request never fails for having too many windows, because windows that do not fit the per-request query budget are read together in one slower query.

| Status | When |
|---|---|
| `400` | The body is not valid JSON, or not a JSON object |
| `403` | No `Read dataset` on the dataset, or every device denied |
| `404` | The dataset does not exist or is invalid |
| `413` | Too many devices or `mean` metrics, or the body is too large. The body names the limit |
| `422` | Both or neither of `devices` and `dataset`. A bad UUID, date, `every` or `store`. `store` with `dataset`. `from` not before `to`. More than 2000 buckets (the body suggests the smallest valid `every`). A span over its limit, including a long count when the coverage summary of a store the dataset reads is not ready. A `mean` device outside the request or the dataset. A dataset with more than 100 distinct window sets across its stores |
| `503` | InfluxDB or the Auth service is unreachable, or too many queries are waiting (with `Retry-After: 5`), or the queries waiting ahead mean the request could not finish in time (with `Retry-After` of 1 to 30 seconds, see [Waiting for a query slot](#waiting-for-a-query-slot)). A request that reads the `uns` bucket on a site with no UNS historian gets `uns_unavailable` |
| `500` | InfluxDB failed a query part way through, for a reason other than time. The service log has InfluxDB's message |
| `504` | The request or one of its queries took longer than its time limit, or InfluxDB ended a query early because it ran out of time or was cancelled |

A query that does not finish never answers `200`, so a slow chart shows a timeout and not "no data". `400`, `413`, `422` and `uns_unavailable` answers have a JSON body with `error` and `message`.

A request can end early because the client disconnects, a time limit is reached or one query fails. Data Access then closes its open InfluxDB queries and never sends the ones still waiting, so a slow request that a page sends again and again costs InfluxDB at most its time limit each time.

The UNS historian creates the `uns` bucket when it starts, which may be after Data Access. Until the bucket exists, a `uns` query reads as empty and Data Access logs the fact once.

### `GET v1/coverage/status`

Returns the state of the [coverage summary](#coverage-summary). Any authenticated caller may read `enabled`, `ready`, `stale`, `error` and `timeZone`. The other fields describe data across all devices, so the route includes them only for a caller with `Build datasets from device` on every device (a wildcard grant).

The top level describes the summary of the `default` bucket. When the site has a UNS historian, `uns` holds the state of the `uns` bucket's summary in the same shape.

```json
{
  "enabled": true,
  "ready": true,
  "stale": false,
  "error": null,
  "bucket": "acs_coverage",
  "task": {
    "name": "acs-coverage", "id": "<task ID>", "status": "active",
    "last_run": { "status": "success", "scheduledFor": "2026-10-08T09:00:00Z", "finishedAt": "2026-10-08T09:05:01Z" }
  },
  "newestHour": "2026-10-08T08:00:00.000Z",
  "summarisedTo": "2026-10-08T09:00:00.000Z",
  "timeZone": "Europe/London",
  "recountHours": 6,
  "repairDays": 7,
  "backfillEmptyDays": 365,
  "minTime": "2000-01-01T00:00:00.000Z",
  "backfill": {
    "complete": true,
    "backfilledTo": "2023-02-28T00:00:00.000Z",
    "upper": "2026-10-08T23:00:00.000Z",
    "oldestData": "2024-03-01T00:00:00.000Z"
  }
}
```

- `stale` is `true` when the newest summarised hour is more than 3 hours old, and Data Access also logs a warning then.
- `error` is `null`, or a code for the last failure (`provisioning_failed`, `backfill_failed` or `repair_failed`). The Data Access log has the detail.
- `timeZone` is the calendar time zone of the summary's days.
- `backfill.oldestData` is the start of the oldest local day with raw data that the backfill has found so far, or `null` if the backfill has found none.
- `backfill.backfilledTo` is where the summary's coverage ends. The value can be up to about `backfillEmptyDays` below `oldestData`, because the backfill stops only after that many empty days. Reads older than `backfilledTo` never come from the summary.

### `GET v1/structure`

Returns a JSON array of the UUIDs of the datasets whose structure you may read: those you hold `Edit dataset` on, and the [default dataset](#default-device-datasets) of every device you hold `Build datasets from device` on. Unlike `v1/metadata`, the list includes structurally invalid datasets.

### `GET v1/structure/:uuid`

Needs `Edit dataset` on `:uuid`, or `Build datasets from device` on the device when `:uuid` is a default dataset. A caller with only `Read dataset` gets `403`. Returns:

| Property | Type | Meaning |
|---|---|---|
| `structure` | UUID | The structural application UUID, or the invalid-dataset UUID |
| `config` | any | The structural config, `null` when the dataset is invalid |

The body does not hold the dataset UUID.

### `POST v1/structure`

The body is `{ "structure": "<structural app UUID>", "config": <config for that kind> }`. Data Access checks the config's shape for the kind, then checks that you hold the source permission for every source the config names, as listed under [Permissions](#permissions). The source permissions are enough on their own, and you need no other permission to create. Only an empty `Union components` config names no source. Such a config proves nothing, so it needs `Create dataset` on the `structure` app UUID instead. `Create dataset` never stands in for a source permission.

Data Access then checks that a `UNS device` or `UNS device metrics` source is a device with an ISA-95 placement. These checks run after the permission check, so a caller without permission learns nothing about the source. After that, Data Access converts a metrics config's `{ "path" }` entries to `{ "instance", "metric" }`, and a path that does not resolve gets `422`.

On success Data Access creates a `Dataset` object owned by you, writes the config under `structure`, records the subclass links to its sources, and returns the new dataset's UUID as a JSON string.

For example, a `UNS device metrics` dataset named by path:

```json
{
  "structure": "bd9550fb-ef75-4523-81d6-25dd32c22925",
  "config": {
    "source": "<device UUID>",
    "metrics": [
      { "path": "Axes/X/Position/Actual" },
      { "path": "Switch_Closed" }
    ]
  }
}
```

The refusals in the table below have a JSON body with a stable `error` code and a `message`. The service client's `create_dataset` passes the body through as the error's `body`.

| Status | `error` | When |
|---|---|---|
| `422` | `structure_retired` | `structure` is `Sparkplug source` or `Sub-device`. `use` lists the kinds to use instead. Nothing else is checked |
| `422` | `device_required` | The source of a UNS kind is not a device, for example a Sparkplug node. `device` names it |
| `422` | `placement_required` | The device has no ISA-95 placement, so it is not on the UNS. `device` names it |
| `503` | `uns_unavailable` | The site has no UNS historian, so it has no `uns` bucket |
| `409` | `use_default_dataset` | `structure` is `UNS device`. The device already has its default dataset. `dataset` is its UUID and `device` names the device. This comes after every check above, so the caller is known to hold the permissions and the device to be placed |

### `PUT v1/structure/:uuid`

The body has the same shape as for `POST v1/structure`. The path names the dataset, and Data Access ignores any `uuid` in the body. Needs `Edit dataset` on `:uuid`.

- If the dataset is valid, the request's `structure` must match the current one, and a change of kind gets `409`. Data Access removes the old sources' subclass links before it writes the new ones.
- If the dataset is invalid, Data Access deletes every config entry the dataset has under any structural app and writes the new config. Rewriting an invalid dataset makes the dataset anew and counts as a create. Rewriting one as `Sparkplug source` or `Sub-device` therefore gets `422 structure_retired`.

`PUT` checks only the source permissions for the new config, and does not check `Create dataset`. Data Access checks a UNS kind's new source and converts path entries as for `POST` before it removes anything, so a refused update leaves the old config in place. Rewriting a dataset as a `UNS device`, or pointing an existing `UNS device` dataset at another device, gets `409 use_default_dataset`, because that device has its own default dataset. A [default dataset](#default-device-datasets) cannot be edited at all (`409 default_dataset`).

### `GET v1/union-sources` and `GET v1/session-sources`

Each route returns a JSON array of the UUIDs of the valid datasets you may use in a new dataset. `v1/union-sources` lists those you hold `Include in union` on, and `v1/session-sources` those you hold `Use for session` on. Both include the default dataset of every device you hold `Build datasets from device` on. These permissions are separate from `Read dataset`, so a dataset can appear in these lists and not in `v1/metadata`, or the other way round.

### `GET v1/sparkplug-sources/:uuid/metrics`

Needs `Build datasets from device` on the device `:uuid`. Returns the metrics a `UNS device metrics` (or `Sub-device`) dataset can select, read from the device's origin map. Only metrics with `Record_To_Historian` set are listed, and a device with no origin map returns `[]`.

| Property | Meaning |
|---|---|
| `instance` | `Instance_UUID` of the nearest enclosing object (the device UUID if none). Store it as the reference's `instance` |
| `metric` | Path from that object to the metric. Store it as the reference's `metric` |
| `path` | Full Sparkplug metric name. You can send it back as a `{ "path" }` entry instead of `instance` and `metric` |
| `type` | Sparkplug type |
| `unit` | Engineering unit, if any |
| `documentation` | Description, if any |

### `GET v1/delete/:uuid`

Deletes a dataset with a `GET` request, not a `DELETE`. Needs `Delete dataset` on `:uuid`. A [default dataset](#default-device-datasets) cannot be deleted by anyone (`409` with `"error": "default_dataset"`).

Data Access refuses the delete with `409` while any other dataset still points at this one, that is, while a `Union components` list contains the dataset or a `Session limits` config names it as its `source`. A refused delete writes nothing, and the body lists the datasets that point at the dataset:

```json
{
  "error": "dataset_in_use",
  "dataset": "<uuid>",
  "message": "...",
  "referrers": [ { "dataset": "<uuid>", "structure": "<app uuid>" } ]
}
```

Delete from the top of the graph down: remove the union or session first, then its members. The check covers invalid datasets too, because they keep their config entries. When nothing points at the dataset, Data Access removes its subclass links in both directions, deletes the ConfigDB object and returns the dataset UUID as a JSON string.

### Reads after writes

Every route that writes answers only once the service's in-memory index holds what the route wrote, so a read sent straight after a write returns the new value with no need to wait or retry. The wait covers these writes:

| Write | Read that returns the new value |
|---|---|
| `PUT v1/metadata/:uuid/name` | `name` in `GET v1/metadata/:uuid` |
| `PUT v1/metadata/:uuid/tags`, `labels`, `run` and `PATCH v1/metadata/:uuid/run` | `metadata` in `GET v1/metadata/:uuid` |
| `PUT v1/metadata/:uuid/kind` | `function` in `GET v1/metadata/:uuid` |
| `POST v1/structure` | The new dataset in `GET v1/structure/:uuid` and in the lists |
| `PUT v1/structure/:uuid` | The new config in `GET v1/structure/:uuid`, and `from` and `to` in `GET v1/metadata/:uuid` |
| `GET v1/delete/:uuid` | `404` from the single-dataset reads, and the dataset gone from the lists |

The wait changes no status code and no body, and lasts at most 2 seconds (`WRITE_WAIT_MS`, an environment variable the chart does not set). If the write has not shown by then, Data Access logs `A write to ... did not show after 2000 ms` and answers normally, because ConfigDB has accepted the write. A read can then return the old value for a moment.

The wait does not cover these, because they do not come from the index:

- A write made straight to ConfigDB, not through Data Access. A read returns the write once ConfigDB's change notification arrives.
- Permissions. Your right to a new dataset comes from the Auth service in its own time.
- `parts`, which each read asks ConfigDB for.

### Compression, timing and the request log

JSON answers are compressed with gzip or Brotli when the request's `Accept-Encoding` allows it, and the answer then has `Content-Encoding` and `Vary: Accept-Encoding`. Answers under 1 kB and the CSV download of `POST v1/data/:uuid` are sent uncompressed. A one-day, one-minute `POST v1/series` answer for 50 metrics is about 3 MB of JSON and about a third of that compressed. Browsers and most HTTP clients decompress without being asked. Set `dataAccess.compression` to `false` (`HTTP_COMPRESSION`) if a proxy in front of Data Access compresses answers already.

Every `v1` answer has a `Server-Timing` header with times in milliseconds. `total` is the time from the request arriving to the answer starting. A `POST v1/series` answer that ran InfluxDB queries also has `queue`, the longest any of its queries waited for one of the `SERIES_CONCURRENCY` slots, and `influx`, the time at least one of its queries was running. A `POST v1/series` answer also has `shared`, which says how its work came (see [Shared answers](#shared-answers)): `desc=miss` when it ran queries of its own, `desc=joined` with the time it waited when it shared work another request had in flight, or `desc=hit` when the cache answered it. A browser's developer tools show these on the request's Timing tab.

Data Access logs one line per `v1` request on the `request` debug tag, with the method, path, status (or `closed` when the client went away first), time taken, bytes sent and, for a compressed answer, its size before compression. A `POST v1/series` line adds:

| Field | Meaning |
|---|---|
| `source` | Where the counts came from: `raw`, `coverage` or `mixed` |
| `points` | Count buckets and mean points in the answer |
| `raw` | Raw points the answer summarises: the `n` of every mean point, plus the counts when `source` is `raw` |
| `queries` | InfluxDB queries the request ran |
| `rows` | Rows InfluxDB sent back for them |
| `queue` | The longest any query waited for a slot |
| `influx` | The time at least one query was running |
| `shared` | How the answer's work came: `miss` (it ran queries of its own), `joined` (it shared work another request had in flight) or `hit` (the cache answered it) |
| `joined` | For `joined`, the time it waited for the other request's work |
| `chunks` | For a chart that reaches now, the closed hours the [chunk cache](#closed-chunks) held, out of those it read, for example `chunks=25/26` |

For example:

```
request  : POST /v1/series 200 2140ms source=mixed points=82500 raw=8550000 queries=12 rows=176500 queue=310ms influx=1650ms shared=miss bytes=951663 gzip=2986914
```

The caller's principal is logged on a separate line on the `caller` tag, which the chart's default `dataAccess.verbosity` leaves off.

## Notify interface

Data Access serves the [change-notify API](../reference/notify-v2.md) on the WebSocket path `/notify/v2`, so a client can be told when datasets change instead of polling. The notify interface has eight resources:

```text
WATCH  v2/metadata/
WATCH  v2/metadata/:uuid
SEARCH v2/metadata/
WATCH  v2/structure/
WATCH  v2/structure/:uuid
SEARCH v2/structure/
WATCH  v2/union-sources/
WATCH  v2/session-sources/
```

The resource paths start with `v2/`, not `v1/`, so subscribe to `v2/metadata/` and not to the HTTP path. Each resource applies the permission rule of the HTTP route with the same name, including what `Build datasets from device` gives on a default dataset. No notify resource answers `403` or `404` for the resource itself, and some bodies differ from the HTTP answers. A subscription gets `500` and ends if Data Access loses one of the ConfigDB or Auth sources it reads, and the client can subscribe again.

### Lists

| Resource | The datasets it lists |
|---|---|
| `WATCH v2/metadata/` | Valid datasets you may read, as `GET v1/metadata` |
| `WATCH v2/structure/` | Datasets whose structure you may read, invalid ones included, as `GET v1/structure` |
| `WATCH v2/union-sources/` | Valid datasets you hold `Include in union` on, as `GET v1/union-sources` |
| `WATCH v2/session-sources/` | Valid datasets you hold `Use for session` on, as `GET v1/session-sources` |

Each update has status `200` and a JSON array of dataset UUIDs as its body. A list watch sends the whole list when it first answers, and the whole list again each time a dataset joins or leaves the list, never only the difference. The order of the UUIDs is not specified. A principal with no rights gets an empty array.

### Searches

`SEARCH v2/metadata/` has one child for each dataset `WATCH v2/metadata/` lists, and `SEARCH v2/structure/` one for each dataset `WATCH v2/structure/` lists. A child is named by the dataset UUID alone.

A search sends one snapshot that holds every child, and after that only changes, each as one child update:

| Child status | Meaning |
|---|---|
| `201` | The dataset is new to you, because it was made, it became valid (metadata search only), or you were granted it |
| `200` | The body of a dataset you already have changed |
| `404` | The dataset is no longer visible, because it was deleted, it became invalid (metadata search only), or the grant was revoked |

The order of children in a snapshot, and of the updates one change causes for different children, is not specified. A principal with no rights gets a snapshot with no children.

The body of a metadata search child is the metadata body described under [Single datasets](#single-datasets). Because the search answers as soon as Data Access knows the datasets and your ACL, a body sent soon after the service starts can have the name `"UNKNOWN"`, no `function`, no `metadata` and an empty `parts`. A `200` child update follows when Data Access has read the missing part. Data Access reads parts only while a metadata search is open, so the first search after a quiet time can get an empty `parts` in every body and then an update for each dataset that has parts. `parts` is a set, and its order is not specified.

The body of a structure search child is `{structure, config}`. The structure search includes invalid datasets, each as a child with this body:

```json
{ "structure": "696396a0-2831-11f1-9b12-33d63b8c5115", "config": null }
```

A dataset that becomes invalid while the search is open gets a `200` child update with that body, and another `200` update with its real structure when it is valid again.

### Single datasets

`WATCH v2/metadata/:uuid` sends the metadata of one dataset: an object with the keys `uuid`, `name`, `from`, `to`, `function`, `metadata`, `parts` and `device_deleted`, with the meanings `GET v1/metadata/:uuid` gives them. `from`, `to`, `function`, `metadata` and `device_deleted` are left out when they do not apply. The watch differs from the HTTP route in these ways:

- The watch answers at once, and when it cannot give a body it sends status `200` with no body. The empty `200` is the answer for a dataset that does not exist, is invalid or that you may not read, where the HTTP route answers `404` or `403`. A service that has only now started also sends the empty `200` as its first answer.
- The first body can have an empty `parts`, and a dataset that has parts gets a second update with them when ConfigDB has answered.
- The watch sends a new answer each time the body changes. A dataset that is deleted, becomes invalid or is no longer readable gets the `200` with no body again.
- An empty name is sent as an empty string, where the HTTP route gives `"UNKNOWN"`.

`WATCH v2/structure/:uuid` sends `{structure, config}` for a valid dataset whose structure you may read, and again each time the structure changes. Nothing at all is sent for a dataset that does not exist, is invalid or that you may not read. When a dataset the watch has answered for goes away, the watch sends nothing, so the client keeps the last body it was allowed to see. To find invalid datasets, use `WATCH v2/structure/` or the structure search, because this watch never sends the invalid marker. If a default dataset's stored config is changed in ConfigDB to name another device, a principal who had the dataset only through the old device gets no message with the new config on this watch, and the structure search sends a `404` child update for the dataset.

A `:uuid` that is not a UUID makes the service close the WebSocket. A principal that Auth does not know gets the `200` with no body from `WATCH v2/metadata/:uuid` and no answer from the other seven resources.

### `GET v1/rollup/status`

Returns the state of the [minute rollups](#minute-rollups), with the same rules as `GET v1/coverage/status`: any authenticated caller may read `enabled`, `reads`, `ready`, `stale` and `error`, and only a caller with `Build datasets from device` on every device sees the rest. `uns` holds the `uns` bucket's rollups in the same shape. A site with rollups turned off answers `{"enabled": false}`.

```json
{
  "enabled": true,
  "reads": true,
  "ready": true,
  "stale": false,
  "error": null,
  "bucket": "acs_rollup",
  "rawBucket": "default",
  "retentionSeconds": 0,
  "task": {
    "name": "acs-rollup", "id": "<task ID>", "status": "active",
    "last_run": { "status": "success", "scheduledFor": "2026-10-08T09:20:00Z", "finishedAt": "2026-10-08T09:21:02Z" }
  },
  "rolledFrom": "2026-09-30T23:00:00.000Z",
  "rolledTo": "2026-10-08T09:20:00.000Z",
  "recountMinutes": 15,
  "recountHours": 6,
  "repairDays": 7,
  "backfillEmptyDays": 365,
  "minTime": "2000-01-01T00:00:00.000Z",
  "backfill": {
    "complete": false,
    "backfilledTo": "2026-09-30T23:00:00.000Z",
    "upper": "2026-10-08T23:00:00.000Z",
    "oldestData": "2026-09-30T23:00:00.000Z"
  }
}
```

- Reads take whole minutes from the rollups only between `rolledFrom` and `rolledTo`. `rolledFrom` is `null` once the backfill has walked down to `backfillFrom`, and the rollups then cover all older time.
- `ready` is `true` once the backfill has rolled up its first day and `reads` is on.
- `stale` is `true` when `rolledTo` is more than 30 minutes old. Reads still answer correctly then, with more of the range from raw data.
- `error` is `null`, or a code for the last failure (`provisioning_failed`, `backfill_failed`, `repair_failed` or `catch_up_failed`). The Data Access log has the detail.

## Minute rollups

A chart of a day at 1 minute buckets asks InfluxDB to add up every raw point in that day, and for a device that sends data once a second that is 86,400 points per metric. Data Access keeps the minute rollups so that reads add up far fewer points: for each raw series and each minute with data, the number of points and, for numbers and booleans, their sum. A 1 Hz metric then has 60 times fewer points to read, and a 10 Hz metric 600 times fewer. A one-day page of 50 charted metrics that reads about 25 million raw points reads about 0.3 million rollup points. Metrics that send less than once a minute gain nothing.

Each raw bucket has its own rollup bucket: `acs_rollup` for the `default` bucket, kept by the InfluxDB task `acs-rollup`, and, when the site has a UNS historian, `acs_rollup_uns` for the `uns` bucket, kept by `acs-rollup-uns`. A rollup point has the measurement and every tag of its raw series, with the field `count` (points in the minute) and, for numbers and booleans, `sum` (the sum of the values, or the number of true points for a boolean). Strings have a `count` and no `sum`, so counts include them, as raw counts do. Birth metadata is not rolled up. The rollup bucket keeps data as long as its raw bucket, and Data Access changes its retention when the raw bucket's changes.

The rollups need no setup. On every start, Data Access creates the bucket and the task if they are missing, and replaces any edit to the task. It then rolls up the history already in InfluxDB from today backwards, one local day at a time, an hour of raw data per query. Ranges the backfill has not reached are read from raw data, so reads are correct from the first start and get faster as the backfill goes on.

Data Access keeps the rollups current like this:

- The task runs every 5 minutes, a minute after the 5-minute mark, and rolls up the last 15 closed minutes again. The run at the top of each hour (UTC) rolls up the last 6 hours again.
- A daily repair at 04:00 in the calendar time zone rolls up the last 7 full days again. It then looks for late data in older days: it compares the points in the raw bucket with the points the rollups count, hour by hour, and rolls up each hour that has gained some. It checks days up to 30 days old every night, and each older day once every 30 days.
- Every minute, Data Access reads the task's runs and moves the end of what reads take from the rollups up to the newest run that joins on. If the task missed a stretch that its hourly run will not reach, for example while InfluxDB was down, Data Access rolls that stretch up itself.

### When rollups lag

Data that arrives after its minute was rolled up, such as data an edge device stored while it was offline, is missing from reads until its minute is rolled up again:

| The data arrives | It shows in reads |
|---|---|
| Within about 1 minute of its minute ending | At once |
| Up to 15 minutes late | Within 5 minutes |
| Up to 6 hours late | Within an hour |
| Up to 30 days late | After the next daily repair at 04:00 |
| More than 30 days late | Within 30 days, or sooner after a rebuild (`dataAccess.rollups.rebuild`) |

Raw data is never changed, so a download, the coverage summary and steps under a minute show late data as soon as InfluxDB has it. To read raw data for every request, set `dataAccess.rollups.reads` to `false`.

### Pacing

The backfill, the repair and the catch-up of both rollup buckets take turns in one queue. After each query, the queue waits at least as long as the query took (and at least `pauseMs`), so the rollups use at most half of one InfluxDB query slot. On a site with years of 1 Hz or faster data the backfill takes a long time, days or more, and it does recent history first. If a query fails, Data Access tries again after 15 minutes, 30 minutes, 1 hour, 2 hours and 4 hours, then every 6 hours, and keeps its progress between tries.

### Rollup settings

The chart sets these from `dataAccess.rollups`. The defaults need no change on most sites.

| Helm value | Variable | Default | Meaning |
|---|---|---|---|
| `dataAccess.rollups.enabled` | `ROLLUP_ENABLED` | `true` | `false` turns off the bucket and task provisioning, the backfill, the repair and rollup reads |
| `dataAccess.rollups.reads` | `ROLLUP_READS` | `true` | `false` keeps the rollups up to date but reads raw data only |
| `dataAccess.rollups.backfill` | `ROLLUP_BACKFILL` | `true` | `false` skips the backfill |
| `dataAccess.rollups.pauseMs` | `ROLLUP_PAUSE_MS` | `1000` | Least pause after each backfill, repair or catch-up query, in milliseconds |
| `dataAccess.rollups.backfillEmptyDays` | `ROLLUP_BACKFILL_EMPTY_DAYS` | `365` | The backfill stops after this many days in a row with no raw data below the oldest data it has found |
| `dataAccess.rollups.backfillFrom` | `ROLLUP_BACKFILL_FROM` | empty | An ISO date-time the backfill stops at, whatever gaps it meets |
| `dataAccess.rollups.timeoutMs` | `ROLLUP_TIMEOUT_MS` | `600000` | Time allowed for one query (an hour of raw data) |
| `dataAccess.rollups.repairDays` | `ROLLUP_REPAIR_DAYS` | `7` | Full days the daily repair rolls up again. `0` turns off the repair and the search for late data |
| `dataAccess.rollups.recountMinutes` | `ROLLUP_RECOUNT_MINUTES` | `15` | Minutes each task run rolls up again (1 to 120) |
| `dataAccess.rollups.recountHours` | `ROLLUP_RECOUNT_HOURS` | `6` | Hours the run at the top of each hour rolls up again (1 to 48) |
| `dataAccess.rollups.rebuild` | `ROLLUP_REBUILD` | empty | Any new value rolls up history again from today, once per value |

The chart does not set `ROLLUP_BUCKET` (`acs_rollup`), `ROLLUP_TASK` (`acs-rollup`) or `ROLLUP_MIN_TIME` (`2000-01-01T00:00:00Z`), and their defaults need no change.

### Rollups and the coverage summary

The coverage summary still counts raw data. Deriving it from the rollups would save InfluxDB work, but the summary's hourly task would then depend on the rollup task having run first, and the summary's backfill on the rollup backfill, which takes far longer. Sites rely on the summary for counts over long spans, so it stays independent. Counts at `1h` or coarser still come from the coverage summary, and counts at `1m` to `30m` come from the rollups.

## Coverage summary

Timelines show how much data arrived for each device in each hour, day or week. Counting the raw bucket over months is slow, so Data Access keeps a small summary of those counts in its own InfluxDB bucket. `POST v1/series` reads the summary for counts at `1h` or coarser.

Each raw bucket has its own summary, because both buckets key on the device and one summary of both would count each device twice. `acs_coverage`, kept by the InfluxDB task `acs-coverage`, counts the `default` bucket. When the site has a UNS historian, `acs_coverage_uns`, kept by the task `acs-coverage-uns`, counts the `uns` bucket. The two summaries work the same way and share the settings below.

The summary needs no setup. On every start, Data Access creates the bucket and the task if they are missing, using its existing InfluxDB token. Data Access then backfills the history already in InfluxDB one day at a time, from today backwards, so a fresh install and an upgrade both get the summary with no Helm hook. Until the summary is ready, the series route counts raw data, and spans too long for that are listed in `pending`.

Data Access keeps the summary current like this:

- The task runs every hour at 5 minutes past and recounts the last 6 closed hours, which absorbs late data from batching and short store-and-forward.
- A daily repair at 03:00 in the calendar time zone recounts the last 7 full days.
- The backfill stops after 365 days in a row with no data below the oldest data it has found, or at `COVERAGE_BACKFILL_FROM`. Raw data below a longer gap (such as points from a device with a wrong clock) is not summarised until you raise `backfillEmptyDays` or set `backfillFrom`.

If the backfill fails, Data Access logs one line that names the step that failed. Data Access tries again after 15 minutes, 30 minutes, 1 hour, 2 hours and 4 hours, then every 6 hours, and keeps its progress between tries. `GET v1/coverage/status` shows how far the backfill has got. The [Data Access README](../../acs-data-access/README.md#coverage-summary-internals) describes the algorithm.

### Coverage settings

The chart sets the main settings from `dataAccess.coverage`, so a change in your values file survives an upgrade. The defaults need no change on most sites. Do not set these variables with `kubectl set env`, because the next Helm upgrade replaces them.

| Helm value | Variable | Default | Meaning |
|---|---|---|---|
| `dataAccess.coverage.enabled` | `COVERAGE_ENABLED` | `true` | `false` turns off the bucket and task provisioning, the backfill, the repair and coverage reads, so timelines count raw data |
| `dataAccess.coverage.backfill` | `COVERAGE_BACKFILL` | `true` | `false` skips the backfill |
| `dataAccess.coverage.pauseMs` | `COVERAGE_PAUSE_MS` | `1000` | Least pause between backfill or repair days, in milliseconds. The pause is also at least as long as the day took |
| `dataAccess.coverage.backfillEmptyDays` | `COVERAGE_BACKFILL_EMPTY_DAYS` | `365` | The backfill stops after this many days in a row with no raw data below the oldest data it has found |
| `dataAccess.coverage.backfillFrom` | `COVERAGE_BACKFILL_FROM` | empty | An ISO date-time the backfill stops at. When set, the backfill walks down to it whatever gaps it meets |
| `dataAccess.coverage.timeoutMs` | `COVERAGE_TIMEOUT_MS` | `600000` | Time allowed for one backfill or repair query. A day counted hour by hour has three times this in total |
| `dataAccess.coverage.repairDays` | `COVERAGE_REPAIR_DAYS` | `7` | Full days the daily repair recounts. `0` turns the repair off |
| `dataAccess.coverage.rebuild` | `COVERAGE_REBUILD` | empty | Any new value starts the backfill again from today, once per value |

The chart does not set these, and their defaults need no change:

| Variable | Default | Meaning |
|---|---|---|
| `COVERAGE_BUCKET` | `acs_coverage` | The summary bucket. The `uns` summary adds `_uns` |
| `COVERAGE_TASK` | `acs-coverage` | The InfluxDB task name. The `uns` summary adds `-uns` |
| `COVERAGE_RECOUNT_HOURS` | `6` | Closed hours each task run recounts (1 to 48) |
| `COVERAGE_MIN_TIME` | `2000-01-01T00:00:00Z` | Raw points before this are taken to be bad device clocks, and the backfill ignores them |

The chart also sets `INFLUXDB_UNS_BUCKET` to `uns` when `historians.uns.enabled` is `true`. Without the variable, Data Access still starts but keeps no `uns` summary and makes no default datasets. The UNS kinds then answer `503 uns_unavailable`.

For example, to pause the backfill on a busy InfluxDB while keeping the hourly task and coverage reads:

```yaml
dataAccess:
  coverage:
    backfill: false
```

With the backfill off, Data Access does not use the summary until a backfill has written its progress marker, so timelines count raw data and long spans show as `pending`. If a backfill had already started, Data Access uses the summary down to where the backfill got to. The backfill resumes from there when you turn it on again.

### Caveats

- If raw data is deleted from a raw bucket, the summary still counts the deleted data until those hours are recounted (6 hours by the task, 7 days by the repair). To rebuild the summary from scratch, delete the `acs_coverage` bucket (or `acs_coverage_uns`) and restart Data Access, which creates the bucket and backfills again.
- If two Data Access replicas run, both backfill. The writes are idempotent, so the second replica costs only duplicate work. The chart runs one replica.
- InfluxDB keeps task run logs in the `_tasks` bucket for 3 days. Use `GET v1/coverage/status`, the Data Access log or `influx task run list` to see failures.

## Known limitations

- Minute rollups lag late data. Data that arrives more than 15 minutes after its minute is missing from means and counts at `1m` or coarser until the task or the daily repair rolls that minute up again. See [When rollups lag](#when-rollups-lag).
- One time zone for days and weeks. `1d` and `1w` series buckets, the coverage summary's days and the daily repair follow one [calendar time zone](#calendar-time-zone) for the whole site, and it must be a whole number of hours from UTC. The Admin UI reads the zone from `timeZone` in [`GET v1/coverage/status`](#get-v1coveragestatus) for its days, weeks and typed times, and uses the browser's zone when the field is missing.
- Only metric filters on download. A download can be limited to a list of metric paths or names, but not by device, schema or type, and a download cannot be subsampled.
- No history before a device joined the UNS. The UNS kinds read only the `uns` bucket and never fall back to the `default` bucket.
- Metrics sources and schema changes. Changing a device's schema gives its sub-objects new `Instance_UUID`s, so references to the old ones read nothing until the dataset is edited. A `Sub-device` reference is read by the metric's current path, so points recorded before an enclosing object was renamed are not returned.
- Overlapping sources are not merged. A union that reaches the same metric twice, for example through a `Sparkplug source` and a `Sub-device` of one device, or through both stores, returns those rows twice. The Admin warns about overlapping sources when you build such a union.
- Sessions need both ends. A `Session limits` dataset needs both `from` and `to`, so an open-ended session is not possible.
- One read permission. `Read dataset` covers both the metadata and the data of a dataset. No permission lets someone see that a dataset exists without letting them download it.

## Related

- [Briefcase exporter](briefcase.md), which packages published datasets for sharing outside ACS.
- [i3X](i3x.md), which serves the same `uns` data live.

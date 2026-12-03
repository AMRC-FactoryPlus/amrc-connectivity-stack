# i3X

This page describes the i3X service in ACS (`acs-i3x`), for operators who run it and for developers who want to read ACS data with an i3X client. It covers what ACS serves, how to sign in, who sees what, and where ACS differs from the i3X 1.0 specification.

i3X (Industrial Information Interoperability eXchange) is an open REST and Server-Sent Events API, led by CESMII, for browsing industrial objects and reading their current values and history. A client written for i3X works against any server that implements it, so ACS serves i3X to let tools outside Factory+ read its devices without learning Sparkplug, MQTT or the Factory+ service APIs. The specification is published at [github.com/cesmii/i3X](https://github.com/cesmii/i3X), and [www.i3x.dev](https://www.i3x.dev) has an overview and a demo server.

The ACS service implements **i3X 1.0** and is read-only.

| | |
|---|---|
| Component | `acs-i3x` |
| Image | `ghcr.io/amrc-factoryplus/acs-i3x` |
| Helm values key | `i3x` in `deploy/values.yaml`, on by default |
| Address | `https://i3x.<acs.baseUrl>/v1` (HTTP when `acs.secure` is `false`) |
| Factory+ service | `i3X REST API` |
| Needs | The UNS ingester (`unsIngesters.sparkplug.enabled`) and the UNS historian (`historians.uns.enabled`), both on by default |

## Where the data comes from

i3X builds its object tree from ConfigDB. Each device's origin map gives its type (its schema) and its metrics, its ISA-95 placement gives its place in the hierarchy, and its `General Information` gives its name. Current values come from the UNS over MQTT, and from the `uns` InfluxDB bucket for anything i3X has not heard since it started. History comes from the `uns` bucket.

So i3X shows a device only when it is on the UNS, which means the device has an ISA-95 placement with at least an Enterprise level. A device that is only on Sparkplug does not appear. History starts when the device first appeared on the UNS, because older data is only in the Sparkplug historian's bucket, which i3X does not read.

In the object tree:

- The ISA-95 levels (Enterprise, Site, Area, Work Center, Work Unit) are objects that organise the devices under them. They are not compositions, so reading a level's value gives `null` with quality `GoodNoData`.
- A device, and each branch of metrics inside it, is a composition. Its value is in its `components`.
- Each metric is a leaf object whose type follows its Sparkplug type (`metric-number`, `metric-boolean`, `metric-string` or `metric`). A metric with an engineering unit carries the unit string in `metadata.system.Eng_Unit` and, when the [engineering unit vocabulary](engineering-units.md) knows it, the UNECE code in `metadata.engUnit`.
- A device's `elementId` is its ConfigDB UUID. Objects inside it use their `Instance_UUID`.
- The namespace is named after `acs.organisation`, with the URI `https://<acs.baseUrl>/i3x` unless you set `i3x.namespaceUri`.

The Admin's **Data > Explorer** and **Data > Live Activity** pages are i3X clients, and the dataset builder lists devices from i3X.

## Endpoints

ACS serves exactly the endpoints i3X 1.0 defines, all under `/v1`. i3X 1.0 reads objects, types, values, history and relationships in bulk only, so there are no routes for a single object. Any other path under `/v1` answers `404` in the i3X error shape.

| Group | Method and path | What it does |
|---|---|---|
| Server info | `GET /v1/info` | Specification version (`1.0`), server name and version, and capabilities. Needs no sign-in |
| Explore | `GET /v1/namespaces` | The namespaces |
| | `GET /v1/objecttypes` | Every object type (the device schemas, the ISA-95 level type and the metric types) |
| | `POST /v1/objecttypes/query` | Object types by id |
| | `GET /v1/relationshiptypes` | `HasParent`, `HasChildren`, `HasComponent` and `ComponentOf` |
| | `POST /v1/relationshiptypes/query` | Relationship types by id |
| | `GET /v1/objects` | Every object you may see, streamed. Query parameters `typeElementId`, `root` and `includeMetadata` |
| | `POST /v1/objects/list` | Objects by `elementIds` |
| | `POST /v1/objects/related` | The objects related to each of `elementIds`, optionally filtered by `relationshipType` |
| Query | `POST /v1/objects/value` | Current values of `elementIds`, with `maxDepth` for compositions (default 1) |
| | `POST /v1/objects/history` | History of `elementIds` between `startTime` and `endTime` (RFC 3339) |
| Subscribe | `POST /v1/subscriptions` | Create a subscription |
| | `POST /v1/subscriptions/register` | Add objects to a subscription, with an optional `maxDepth` |
| | `POST /v1/subscriptions/unregister` | Remove objects from a subscription |
| | `POST /v1/subscriptions/stream` | Receive changes as Server-Sent Events |
| | `POST /v1/subscriptions/sync` | Collect queued changes by polling |
| | `POST /v1/subscriptions/list` | List subscriptions |
| | `POST /v1/subscriptions/delete` | Delete subscriptions |

`/v1/info` reports `update.current` and `update.history` as `false`, because ACS does not accept writes through i3X. Responses use the i3X envelope (`success`, `result` or `results`, and `responseDetail` for errors), and the service compresses them with gzip when the client asks.

Some behaviour worth knowing:

- **No data is not an error.** An object that exists and has no value answers `/objects/value` with `value: null` and quality `GoodNoData`. Only an id that is not in the tree, or that you may not see, is a `404`.
- **History is for metrics.** History is served only for leaf metrics. A composition has no history of its own, and `maxDepth` does not apply to history.
- **Subscriptions belong to a client.** Every subscription request needs the `clientId` the subscription was created with, as well as the same signed-in principal. A request without `clientId` is a `400`, and one with another `clientId` is a `404`.
- **Stream or sync, not both.** While a stream is open, changes go to the stream and `/subscriptions/sync` answers `409`. With no stream open, changes queue for `sync`, up to 10,000 per subscription, dropping the oldest. The next `sync` reports dropped changes with `206`. A `sync` batch is sent again until the client acknowledges its `sequenceNumber` as `lastSequenceNumber`.
- **Subscriptions are short-lived.** A subscription with no open stream and no call for 5 minutes is deleted. Subscriptions are held in memory, so a restart of the i3X pod drops them all and clients must create them again.
- **Not ready yet.** Until the first sync from ConfigDB finishes after a start, every route except `/v1/info` answers `503`.

## Signing in

Every route except `GET /v1/info` needs a signed-in caller. i3X accepts the same credentials as the other ACS HTTP services:

- Kerberos, as `Negotiate`.
- `Basic` with a Kerberos principal name and password. A name without `@` gets the ACS realm added.
- A bearer token from `POST https://i3x.<acs.baseUrl>/token`, which you get by calling it with one of the methods above.
- A Keycloak JWT that carries the `fp_principal_uuid` claim, when `openid.enabled` is `true`.

[Call the ACS APIs](../guides/access/call-the-apis.md) shows how to get each one. For example, with a Kerberos ticket:

```bash
curl https://i3x.acs.example.com/v1/info

curl --negotiate -u : \
  -X POST \
  -H "Content-Type: application/json" \
  -d '{"elementIds": ["<device UUID>"], "maxDepth": 0}' \
  https://i3x.acs.example.com/v1/objects/value
```

ACS does not issue i3X API keys. Clients use the Factory+ credentials above.

## Who sees what

i3X filters every answer by the `Read i3X objects` permission (`d24495fd-72a3-41cd-8b9f-f4ebabdade44`). You see a device, and every object inside it, when you hold that permission on:

- the device itself
- a class the device belongs to, through a plural grant
- an ISA-95 level the device is placed at or under, which also covers devices placed there later
- the wildcard

You see an ISA-95 level when it is at or under a level you hold the permission on, and you also see the levels on the path down to anything you can see. Everything else is hidden, and every route answers for a hidden object exactly as for one that does not exist, so a `404` on its own or for that item in a bulk call. Object types, relationship types and namespaces are not filtered.

By default only administrators and members of the Dataset manager role can read i3X, so other people see nothing until someone grants them access. The Administrator group holds `i3X permission` (the parent of `Read i3X objects`) on the wildcard, the Dataset manager role holds `Read i3X objects` on every device, and the `admin` principal (`ROOT_PRINCIPAL`) sees everything. To give someone access, use **Manage access** on a device in **Data > Explorer** or on a level in **Configuration > ISA-95**, and tick **Browse in i3X**. Ticking **Build datasets from it** as well gives the **Device data** permission, which also lets them build datasets from those devices (see [Use datasets](../guides/data/use-datasets.md#give-someone-access-to-a-devices-data)).

Subscriptions follow the owner's access as it changes, so a revoked grant stops delivery at once. If the Auth service cannot be reached, i3X answers `503` and never treats that as a grant.

## Differences from i3X 1.0

ACS aims to follow i3X 1.0 exactly. These are the known differences:

- **`maxDepth` 1 on value reads.** In i3X 1.0, `maxDepth` 1 means the element itself only, which for a composition is nothing, because a composition has no value of its own. `POST /v1/objects/value` with `maxDepth` 1, which is also the default, returns a composition's direct leaf metrics in `components` as well. Subscriptions follow the specification: registering a composition with `maxDepth` 1 delivers nothing, 2 adds its direct components, N reaches N-1 levels below it and 0 reaches every level. To read every value under a device, send `maxDepth` 0.
- **Authentication.** ACS uses the Factory+ sign-in methods in [Signing in](#signing-in) and does not issue API keys. The maintainers track this as an open item in `acs-i3x/docs/to-improve.md`.

`acs-i3x/docs/to-improve.md` also lists known limitations that are not departures from the specification, for example that an object type for a ConfigDB class with no schema has the empty schema `{}`.

## Configuration

These are the values under `i3x` that operators usually change. `deploy/values.yaml` has the full list and the comments for each.

| Helm value | Default | Meaning |
|---|---|---|
| `i3x.enabled` | `true` | Run the i3X service and its `i3x.<acs.baseUrl>` route |
| `i3x.namespaceUri` | `https://<acs.baseUrl>/i3x` | The i3X namespace URI |
| `i3x.persistence.enabled` | `true` | Keep i3X's SQLite cache (the object tree and last values) on a PersistentVolumeClaim, so a restart serves the stored tree at once. The Deployment then stops the old pod before it starts the new one. With `false` the cache is on an `emptyDir` and every start syncs from ConfigDB |
| `i3x.persistence.size` | `10Gi` | Size of the claim |
| `i3x.persistence.storageClass` | empty | StorageClass for the claim. Empty uses the cluster default |
| `i3x.maxHeapMB` | `384` | Cap on the JavaScript heap, in MiB. `0` for no cap |
| `i3x.resources` | `{}` | Requests and limits for the container. Empty leaves the pod BestEffort |
| `i3x.verbosity` | `ALL,!query,!acl,!notify-msg` | Debug log tags |
| `i3x.catchUp.marginMs`, `maxGapMs`, `refreshMs` | `60000`, `86400000`, `300000` | How i3X catches up stored values from InfluxDB after a restart or MQTT reconnect, instead of clearing them |
| `i3x.stallTimeout` | `600` | Seconds with no UNS message, once data has flowed, before i3X exits so Kubernetes restarts it. `0` turns the check off |
| `i3x.connectTimeout` | `300` | Seconds without a connected and subscribed MQTT client before i3X exits. `0` turns the check off |

The SQLite cache is a copy of ConfigDB and the UNS, so losing it costs only a full sync on the next start. The comments in `deploy/values.yaml` give the memory and disk sizes measured at large device counts, which help you choose `resources` and `persistence.size`.

A restart caused by `stallTimeout` also drops all subscriptions. On a site with long quiet periods, raise `stallTimeout` or set it to `0`.

## Related

- [Use datasets](../guides/data/use-datasets.md), which reads the same `uns` data as downloadable datasets.
- [Engineering units](engineering-units.md), for `engUnit` in metric metadata.
- [ISA-95 placement](isa95-placement.md), which decides where each device sits in the i3X tree.
- [`acs-i3x/docs/design.md`](../../acs-i3x/docs/design.md), the technical design for contributors.
- [`acs-i3x/docs/to-improve.md`](../../acs-i3x/docs/to-improve.md), the known deviations and limitations.

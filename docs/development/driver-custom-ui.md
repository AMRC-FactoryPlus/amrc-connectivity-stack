# Driver-supplied configuration UIs

A driver can ship its own HTML panel for configuring a metric in the
Admin's origin map editor. The Admin runs the panel in a sandbox and
exchanges messages with it. Custom panels need ACS 6.7.0 or later, and
version 2 of the contract, which works with Edge Scout, needs ACS 7.6.0
or later.

## Why drivers need custom panels

Without a custom panel, every driver gets the same two free-text boxes
for a metric: "Device Address" and "Metric Path". A driver definition's
`presentation` block can change the label, help text, icon and
placeholder around those boxes, but the inputs stay free-text boxes.

As a result, driver authors encode structure into strings. ADS uses
`symbol_name,cycle_time`, RTDE uses `json/jointData`, and the test
driver uses `sin:3000:50:bd`. Each format is a small syntax of its own,
documented in a different README. The operator has to learn the syntax
before they can configure anything. A custom panel lets the driver
author present the input in the shape it really has.

## What a custom UI replaces

A custom UI replaces only the per-metric configuration region: address,
path, Sparkplug type, engineering units and limits, deadband and
historian flag.

Everything else in the origin map editor stays as it is, including the
tag tree, schema selection, static values, and the CSV import and export
path. A custom UI is one form panel, not a replacement editor.

## Shipping one

Add a `ui` key to the driver definition, in the same dump that already
carries the driver's `schema` and `presentation`:

```yaml
!u ACS.Driver.YourDriver:
  image:
    repository: edge-yourdriver
  polled: true
  presentation:
    # Still used when the custom UI is unavailable or declined.
    address: { title: "Address", ... }
  ui:
    version: 1
    document: |
      <!doctype html>
      <html>...</html>
  schema:
    # ...
```

There is no second artefact to distribute, because the panel is one
more key in the driver definition.

A driver in this repository ships its definition in the service-setup
dumps, as `edge-pathfindr` does in `acs-service-setup/dumps/edge.yaml`.
The chart builds the dumps that service-setup loads from its own
templates. The chart has no values key for adding a site's own dumps,
so a driver from outside this repository has to write its definition
into ConfigDB another way.

A driver definition is the `Edge.App.DriverDef` config
(`454e5bec-de4a-11ef-bfea-4bc400f636a5`) on an object of class
`Edge.Class.Driver` (`3874e06c-de4a-11ef-a68c-0f1c2d4d555c`). To write
one with ConfigDB's HTTP API, authenticate as
[Call the APIs](../guides/access/call-the-apis.md) describes, then:

1. Create the object with `POST /v2/object` and a body naming that
   class.
2. `PUT` the definition, as JSON, to
   `/v2/app/454e5bec-de4a-11ef-bfea-4bc400f636a5/object/<driver uuid>`.

### Size budget

The whole driver definition, panel included, must fit inside
ConfigDB's body limit, which is 100kb by default (`configdb.bodyLimit`
in `deploy/values.yaml`). A self-contained plain HTML panel fits, and a
bundled framework does not. A site that needs more room can raise the
limit, but these panels are meant to stay small.

## The sandbox

A driver document is third-party code running in the operator's
browser, so the Admin contains it with an iframe sandbox and with a
Content-Security-Policy of its own.

The iframe carries `sandbox="allow-scripts"` and deliberately not
`allow-same-origin`. The document gets an opaque origin, so it cannot
reach the Admin, the Admin's storage or tokens, or the operator's
session.

The Admin loads the frame from `/driver-ui/host.html` rather than
through `srcdoc`. A srcdoc frame inherits the embedder's policy, so the
whole Admin would have to permit inline script. The host page is served
with its own Content-Security-Policy, set in `acs-admin/.docker/nginx.conf`.
That policy is `default-src 'none'` with inline script and style
allowed, so the document cannot fetch, XHR, open a WebSocket, or load
any subresource.

For a panel author, the sandbox means:

- Your document must be entirely self-contained, with no external
  scripts, stylesheets, fonts or images. Inline everything, or use data:
  URIs.
- You cannot call your own API. A panel describes the shape of a
  protocol, not the contents of a particular deployment. If your UI
  needs a device's serial number or node id, ask the operator for it.

The Admin redacts secrets from the connection config it passes to the
panel. Any property that your connection schema marks `format: password`
arrives as `"__redacted__"`, so do not design a panel that needs a
credential.

## The contract

The panel and the Admin exchange messages with `postMessage`. Each
message carries `fpDriverUi: 1` as a discriminator, so the Admin can
share a window with other postMessage traffic. The exchange runs in this
order:

```text
  shell page loads
      |
      |  { fpDriverUi: 1, type: "host-ready" }          shell -> Admin
      |
      |  { fpDriverUi: 1, type: "document", document }  Admin -> shell
      |  (the shell writes your document and steps aside)
      |
      |  { fpDriverUi: 1, type: "ready" }               panel -> Admin
      |
      |  { fpDriverUi: 1, type: "init",                 Admin -> panel
      |    config, metric, constraints, theme }
      |
      |  { fpDriverUi: 1, type: "propose", values }     panel -> Admin
      |  { fpDriverUi: 1, type: "resize", height }      panel -> Admin
```

Announce `ready` only once your message listener is attached. The
Admin sends `init` in response, so announcing early races your own
listener. If nothing announces within 5 seconds, the Admin gives up and
shows the standard fields.

### `init`

| Field | Meaning |
|---|---|
| `config` | Connection configuration, secrets redacted |
| `metric` | Current values of the metric being edited |
| `constraints.proposable` | Field names you may propose |
| `constraints.allowed_types` | Sparkplug types this metric permits |
| `theme` | Colour, radius and font tokens from the Admin |

Use `metric` to restore your controls when an operator reopens a metric they
configured earlier, and `allowed_types` to pick a type the schema actually
permits rather than assuming one exists.

The Admin passes theme tokens but does not enforce them, and a panel
that ignores them will look out of place in the Admin.

### `propose`

Send the fields you want set. The Admin validates every field against
the allowlist below and the metric schema before anything reaches the
model, so a malformed proposal is reported rather than applied.

| Field | Type |
|---|---|
| `Address`, `Path`, `Eng_Unit`, `Documentation` | string |
| `Eng_Low`, `Eng_High`, `Deadband` | finite number |
| `Sparkplug_Type` | one of `constraints.allowed_types` |
| `Record_To_Historian` | boolean |

`null` clears a field. The Admin silently drops keys outside the
allowlist, so a panel written against a later contract degrades rather
than breaking.

## Contract version 2: Edge Scout

Version 2 lets a panel use [Edge Scout](../guides/edge/scan-device-addresses.md), the
list of addresses a scan found on the device's connection. Because a
panel replaces the standard fields, the operator loses the standard
**Pick from scan** button. Version 2 gives the panel its own way to
pick, and lets the panel read the scan to draw its own list. Everything in
version 1 works the same in version 2.

To use version 2, declare it in the driver definition and send version
2 in your messages:

```yaml
ui:
  version: 2
  document: |
    ...
scout:
  share_samples: false
```

- Every message between the Admin and your document carries
  `fpDriverUi: 2`. The Admin answers each document in the version its
  driver definition declares, so a version 1 document such as
  Pathfindr's keeps getting version 1 messages. The Admin ignores a
  version 1 message that carries a version 2 type.
- The shell stays on version 1. The shell page's own messages,
  `host-ready`, `host-failed` and `document`, always carry
  `fpDriverUi: 1`, and your document never sees them.
- No message starts or stops a scan, so third-party code in the sandbox
  can never put load on production equipment. Only an operator pressing
  Scan in the Addresses panel can start a scan.

The exchange adds these messages:

```text
  { fpDriverUi: 2, type: "init", ..., scout }            Admin -> panel
  { fpDriverUi: 2, type: "scout-changed", scout }        Admin -> panel

  { fpDriverUi: 2, type: "pick-address", filter }        panel -> Admin
  { fpDriverUi: 2, type: "picked", item }                Admin -> panel

  { fpDriverUi: 2, type: "scout-query", prefix, limit }  panel -> Admin
  { fpDriverUi: 2, type: "scout-items", items }          Admin -> panel
```

### `init.scout` and `scout-changed`

A version 2 `init` has one more field, `scout`, a summary of the
connection's scan:

| Field | Meaning |
|---|---|
| `available` | `true` when there is a complete scan to pick from |
| `state` | The latest scan's state: `queued`, `running`, `done`, `failed`, `cancelled`, or null when the connection has never been scanned |
| `finished` | When the current scan finished, as an ISO 8601 string, or null |
| `items` | How many items the current scan has, or 0 |

The Admin sends `scout-changed` with the same `scout` object when a
scan starts, finishes or fails while the panel is open, so the panel
can enable or update a "choose from the scan" control.

### `pick-address`

Send `pick-address` to open the Admin's own address picker over your
panel. The picker shows the scan's tree with a search box. `filter` is
optional:

| Field | Meaning |
|---|---|
| `prefix` | Show only items whose address starts with this, at most 1024 characters |
| `kind` | `value` or `folder`, to show only that kind |

The Admin answers with `picked`. Its `item` is the item the operator
chose, in the [item format](../reference/edge-scout.md#fpedge1-protocol-additions),
or null when the operator closed the picker, the connection has no
scan, or a picker was already open. If a second `pick-address` arrives
while the picker is open, the Admin answers it with `item: null` at
once.

To use the item, send `propose` as usual, for example
`{ Address: item.address, Path: item.path }`. The same allowlist and
checks apply.

### `scout-query`

Send `scout-query` with a `prefix` (a string, possibly empty) and a
`limit` to read items without the picker. The Admin answers with
`scout-items`, holding the items whose `address` starts with `prefix`,
in the order the scan found them. The Admin cuts `limit` to 500 and
treats a missing or bad `limit` as 500. If the connection has no scan,
`items` is empty. The Admin ignores a `scout-query` without a string
`prefix`.

### Samples

An item's `sample` is the device's value at scan time, which may be
sensitive. The Admin removes `sample` from every item it
sends to a panel unless the driver definition sets
`scout.share_samples: true`.

### Item strings are untrusted

Every string in an item comes from the device. Show it with
`textContent`, never `innerHTML`, as the test document does.

### Test document

`acs-admin/test/fixtures/driver-ui/scout-v2.html` is a working version
2 panel. The test panel shows the scan summary, lists two addresses with
`scout-query`, and has a button that opens the picker and proposes the
chosen address. `acs-admin/test/driver-ui-v2-host.test.js` runs it in
the real shell page in jsdom. Copy its shape.

## Falling back

The Admin shows the standard fields whenever:

- the driver definition has no `ui` key
- its `version` is one the Admin does not recognise
- the document fails to load, or never announces itself within 5 seconds
- the operator clicks **Use standard fields**

The **Use standard fields** button matters, because a broken, confusing
or outdated vendor UI must never stand between an operator and a metric
they need to configure. When a custom UI is available but suppressed, a
**Use the driver's interface** control lets the operator go back to the
custom UI.

## Worked example

`edge-pathfindr` ships a custom panel. The source is
`edge-pathfindr/ui/metric-panel.html`, and
`edge-pathfindr/tools/inline-ui.js` inlines it into the dump.
`edge-pathfindr/test/ui-sync.test.js` fails if the source and the dump
drift apart. Copy its shape.

## Next steps

- [Edge Scout for driver authors](edge-scout-for-drivers.md): add scanning to the driver itself, so version 2 panels have something to pick from
- [Writing a driver](writing-a-driver.md): the rest of a driver

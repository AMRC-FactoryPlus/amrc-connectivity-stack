# Edge Scout for driver authors

Make an edge driver list its device's addresses for Edge Scout, and
read their live values, in JavaScript, Python or Rust. From ACS 7.6.0
onwards the driver libraries handle the whole protocol with the Edge
Agent, so a driver only walks its device and hands over what it finds.

[Scan a device for addresses](../guides/edge/scan-device-addresses.md)
shows what operators see, and the
[Edge Scout reference](../reference/edge-scout.md) gives the formats.
The [Scouting](../reference/edge-driver-protocol.md#scouting) section
of the Edge Agent driver protocol is the normative protocol, which you
need only if you write a driver without one of the libraries.

## What the library does and what you do

In all three languages, the library:

- subscribes to `fpEdge1/<Conn>/scout` only after the Edge Agent's
  `addr` packet carries `features.scout`, and forgets `features.scout`
  on every reconnect. A new driver therefore never upsets an older
  Edge Agent.
- answers the Edge Agent's hello from the handler class, so a driver
  whose configuration failed still answers correctly
- numbers the messages, splits items into batches of at most 500 items
  and 256 KiB, sends progress at least every 5 s, and keeps to the
  Edge Agent's flow-control window
- clamps the limits, ends the scan at the item cap and at
  `limits.seconds` even if your code hangs, and stops it on a cancel
  or a new driver configuration
- drops items with no `id`, drops `sample` unless the scan asked for
  samples, and turns an exception or panic into an `ERR` ending
- runs one scan at a time and refuses a second `start` with `ERR`

You do the rest:

1. Mark the handler class as able to scan.
2. Walk the device from `root`, or from its natural top when `root` is
   null, and add an item for each folder and value you find.
3. Keep to `limits.depth`, call `pace()` between requests to the
   device, and stop when the scan is stopped.
4. Return how the scan ended, or throw an error with a code.
5. Add a `scout` key to the driver's definition.

If you leave out step 1, the driver answers every scan with
`UNSUPPORTED`, which the Admin UI shows as
"This driver can't list its addresses."

## The rules for items

The Admin UI compares scans and matches items to metrics by these
rules, so the rules matter more than any code.

- `id` comes from the device alone. Never build an `id` from the scan's
  `root`, a counter or the order of the walk. A node must get the same
  `id` in a full scan and in every branch scan, or a branch scan
  cannot replace the folder it re-scans. A NodeId, a topic or a tag
  name is a good `id`. The `id` must be unique in the scan and at most
  512 characters.
- `address` is canonical. A value's `address` must parse with the
  driver's own address parser and be in the form the driver prints
  from a parsed address. An operator's metric uses that address, so
  the driver must read exactly the value the item describes.
- `path` matches the metric's `Path`. Use `path` for a part of the
  data packet, such as a JSONPath into a payload, and leave it null
  when a metric reads the whole packet. The Admin UI binds the pair
  (address, path) to a metric.
- `kind` is `folder` or `value`. A folder is structure only and
  cannot be bound. A value can be bound, and may also have children.
  If a thing can be both, as an MQTT topic with topics under it can,
  list a value and a separate folder with a different `id`.
- `type` is a plain Sparkplug B name such as `Int16`, `Double` or
  `String`, without `BE` or `LE`, or null when you cannot tell.
- `more: true` on a folder says the folder has children the scan did
  not list, for example at the depth cap. The operator can then scan
  that branch.
- `root` on a folder is the value to send back as `root` to scan that
  folder alone, when that value is not the folder's `id`. The MQTT
  driver uses a `root` for `plant/line1/#`.
- When `folder_id` is set, the scan is a branch scan that re-scans
  that folder. The first item must be the folder itself, with `id`
  equal to `folder_id`, and the Edge Agent fixes up that item's parent.
- `excluded` in the result lists parts of the device the scan skipped
  on purpose, with the address prefixes that fall inside them when you
  can give them. The Admin UI then never calls an address in those
  parts missing. edge-opcua uses `{id: "i=2253", reason: "skipped",
  prefixes: ["i="]}` for the OPC UA Server object.
- `exhaustive` is true when your walk can find everything there is
  within the caps, as an OPC UA browse can, and false when a quiet
  thing can be missed, as with an MQTT listen. Only exhaustive scans
  can say an address is gone.
- Strings come from the device. The Admin UI shows them as text only,
  and the Edge Agent cuts them to length: `name` 256 characters,
  `address`, `path` and `description` 1024, `unit` 64, `sample` 256,
  and `detail` 2 KiB as JSON.

You may end a scan with these codes:

- `OPTIONS`: a bad `root`, `folder_id` or option, with a message that
  says which
- `CONN`: the device cannot be reached
- `AUTH`: the device refused the driver
- `ERR`: anything else

The library sends `UNSUPPORTED` and `CANCELLED` itself.

## JavaScript

`lib/js-edge-driver` exports `ScoutError` and `ScoutStopped`.
[`lib/js-edge-driver/docs/driver.md`](../../lib/js-edge-driver/docs/driver.md)
has the full interface, and
[`edge-sim/lib/scout.js`](../../edge-sim/lib/scout.js) is the
reference scouter.

The examples in all three languages walk an imaginary device whose
client can look up a node (`lookup`) and list a node's children
(`list`). The client is not a real library, so replace it with your
device's own. The walk is breadth first, applies the depth cap and
handles branch scans.

```js
import { ScoutError } from "@amrc-factoryplus/edge-driver";

/* One item for one node of the device. The id and the address both
 * come from the device, and the address is printed in the driver's
 * own canonical form. */
function to_item (node) {
    const item = {
        id:     node.id,
        parent: node.parent_id ?? null,
        name:   node.name,
        kind:   node.is_folder ? "folder" : "value",
    };
    if (!node.is_folder) {
        item.address = node.address;
        item.type = node.type ?? null;          // "Double", "Int16"...
        item.access = node.writable ? "rw" : "r";
        item.description = node.description ?? null;
    }
    return item;
}

export class FooHandler {
    /* Without this every scan ends UNSUPPORTED. */
    static scouts = true;

    /* create, connect, parseAddr, subscribe and close as for any
     * other handler. */

    async scout (req, out) {
        const { root, folder_id, limits } = req;
        if (!this.client?.connected)
            throw new ScoutError("CONN", "The driver is not connected to the device");

        let start = null;
        if (root != null) {
            start = await this.client.lookup(root);
            if (!start?.is_folder)
                throw new ScoutError("OPTIONS", `${root} is not a folder on this device`);
            if (folder_id != null && folder_id != start.id)
                throw new ScoutError("OPTIONS", "folder_id must be the id of the root folder");
            /* A branch scan sends the folder itself first. */
            if (folder_id != null)
                await out.add(to_item(start));
        }

        let truncated = false;
        let visited = 0;
        /* null stands for the device's natural top. */
        let level = [start];
        for (let depth = 1; level.length && !out.signal.aborted; depth++) {
            const next = [];
            for (const folder of level) {
                await out.pace();
                const children = await this.client.list(folder?.id ?? null);
                visited += children.length;

                const items = children.map(child => {
                    const item = to_item(child);
                    if (child.is_folder) {
                        if (depth < limits.depth)
                            next.push(child);
                        else if (child.has_children) {
                            item.more = true;
                            truncated = true;
                        }
                    }
                    if (limits.samples && !child.is_folder)
                        item.sample = String(child.value);
                    return item;
                });
                /* Rejects with ScoutStopped once the scan has stopped.
                 * Let it escape: the library ends the scan correctly. */
                await out.add(items);
                out.progress({ visited, note: folder?.id ?? null });
            }
            level = next;
        }

        return {
            exhaustive: true,
            truncated,
            reason:     truncated ? "depth" : null,
            excluded:   [],
        };
    }
}
```

`out` has:

- `add(items)` takes one item or an array, and resolves once they are
  queued, so the handler slows to the speed of the broker. `add` rejects
  with `ScoutStopped` once the scan has stopped, including at the item
  cap.
- `progress({visited, note})` records how far the scan has got.
- `pace()` resolves after `limits.pace_ms`, or at once when the scan
  stops.
- `signal` is an `AbortSignal` that aborts when the scan stops. Pass it
  to anything that can take one.
- `limits` is the same as `req.limits`.

The library also drops items deeper than `limits.depth`, working out
depth from each item's parent, and then ends the scan truncated with
reason `depth`. Do the depth check yourself anyway, as above, so the
folders at the cap carry `more: true` and the driver walks the device
no further than needed. After the scan stops, `scout` has 2 s to
return before the library ends the scan without it.

## Python

`lib/py-edge-driver` exports `ScoutEnd`, `ScoutError`, `ScoutRequest`,
`ScoutSink` and `ScoutStopped`, and the library README has the details.

```python
from amrc.factoryplus.edge_driver import Handler, ScoutEnd, ScoutError


def to_item(node):
    item = {
        "id": node.id,
        "parent": node.parent_id,
        "name": node.name,
        "kind": "folder" if node.is_folder else "value",
    }
    if not node.is_folder:
        item["address"] = node.address
        item["type"] = node.type
        item["access"] = "rw" if node.writable else "r"
        item["description"] = node.description
    return item


class FooHandler(Handler):
    # Without this every scan ends UNSUPPORTED.
    scouts = True

    # create, connect, parseAddr, subscribe and close as for any other
    # handler.

    async def scout(self, request, out):
        limits = request.limits
        if not self.client.connected:
            raise ScoutError("CONN", "The driver is not connected to the device")

        start = None
        if request.root is not None:
            start = await self.client.lookup(request.root)
            if start is None or not start.is_folder:
                raise ScoutError("OPTIONS", f"{request.root} is not a folder on this device")
            if request.folder_id is not None and request.folder_id != start.id:
                raise ScoutError("OPTIONS", "folder_id must be the id of the root folder")
            # A branch scan sends the folder itself first.
            if request.folder_id is not None:
                await out.add(to_item(start))

        truncated = False
        visited = 0
        level = [start]  # None stands for the device's natural top
        depth = 1
        while level and not out.cancelled.is_set():
            next_level = []
            for folder in level:
                await out.pace()
                children = await self.client.list(folder.id if folder else None)
                visited += len(children)

                items = []
                for child in children:
                    item = to_item(child)
                    if child.is_folder:
                        if depth < limits["depth"]:
                            next_level.append(child)
                        elif child.has_children:
                            item["more"] = True
                            truncated = True
                    if limits["samples"] and not child.is_folder:
                        item["sample"] = str(child.value)
                    items.append(item)

                # Raises ScoutStopped once the scan has stopped. Let it
                # escape: the library ends the scan correctly.
                await out.add(items)
                out.progress(visited=visited, note=folder.id if folder else None)
            level = next_level
            depth += 1

        return ScoutEnd(
            exhaustive=True,
            truncated=truncated,
            reason="depth" if truncated else None,
        )
```

`request` is a `ScoutRequest` with `root`, `folder_id`, `options` and
`limits`. `limits` is a dict with `items`, `depth`, `seconds`,
`pace_ms` and `samples`. `out` is a `ScoutSink`:

- `await out.add(items)` takes one item or a list, waits while batches
  go out, and raises `ScoutStopped` once the scan has stopped.
- `out.progress(visited=..., note=...)` records how far the scan has
  got.
- `await out.pace()` waits `pace_ms`, and wakes early when the scan
  stops.
- `out.cancelled` is an `asyncio.Event` that is set when the scan
  stops.

Return a `ScoutEnd`, a dict with the same keys, or `None`. A handler
that has not returned 2 s after the scan stopped is cancelled.

## Rust

`lib/rs-edge-driver` exports `Scouter`, `ScoutSink`, `ScoutRequest`,
`ScoutEnd`, `ScoutError`, `Item`, `ScoutType`, `Access`, `Progress`,
`Excluded`, `Truncation`, `Stop` and `CancellationToken`. The library
README and rustdoc have the details, and
[`edge-test-rs/src/scout.rs`](../../edge-test-rs/src/scout.rs) is the
smallest real scouter.

A Rust scan runs on its own task, without the handler's lock, so polls
and writes carry on during a scan. The handler hands out a `Scouter`
in the same way as a `Poller`. A `Scouter` is usually a small struct
holding a clone of the device client.

```rust
use std::sync::Arc;

use async_trait::async_trait;
use rs_edge_driver::{
    Access, Handler, Item, Progress, ScoutEnd, ScoutError, ScoutRequest, ScoutSink,
    ScoutType, Scouter, Truncation,
};

use crate::client::{FooClient, Node};

#[async_trait]
impl Handler for FooHandler {
    // Without this every scan ends UNSUPPORTED and scouter() is never
    // called.
    const SCOUTS: bool = true;

    // The library asks for a scouter after each successful connect.
    // None means there is no connection, and a scan ends with CONN.
    fn scouter(&self) -> Option<Arc<dyn Scouter>> {
        let client = self.client.clone()?;
        Some(Arc::new(FooScouter { client }))
    }

    // create, connect, parse_addr, subscribe and close as for any
    // other handler.
}

pub struct FooScouter {
    client: Arc<FooClient>,
}

fn to_item(node: &Node) -> Item {
    let parent = node.parent_id.as_deref();
    if node.is_folder {
        return Item::folder(&node.id, parent, &node.name);
    }
    let access = if node.writable { Access::ReadWrite } else { Access::Read };
    let mut item = Item::value(&node.id, parent, &node.name, &node.address)
        .with_type(ScoutType::Double)
        .with_access(access);
    if let Some(d) = &node.description {
        item = item.with_description(d);
    }
    item
}

#[async_trait]
impl Scouter for FooScouter {
    async fn scout(&self, req: ScoutRequest, sink: ScoutSink) -> Result<ScoutEnd, ScoutError> {
        let limits = sink.limits();

        let start = match &req.root {
            None => None,
            Some(root) => {
                let node = self
                    .client
                    .lookup(root)
                    .await
                    .map_err(|e| ScoutError::conn(e.to_string()))?
                    .filter(|n| n.is_folder)
                    .ok_or_else(|| ScoutError::options(format!("{root} is not a folder")))?;
                if let Some(folder_id) = &req.folder_id {
                    if *folder_id != node.id {
                        return Err(ScoutError::options("folder_id must be the root's id"));
                    }
                    // A branch scan sends the folder itself first.
                    sink.add(vec![to_item(&node)]).await?;
                }
                Some(node)
            }
        };

        let mut truncated = false;
        let mut visited = 0;
        let mut level: Vec<Option<Node>> = vec![start];
        let mut depth = 1;
        while !level.is_empty() {
            let mut next = Vec::new();
            for folder in &level {
                // Returns Stop::Cancelled once the scan is stopped, and
                // ? hands it to the library, which ends the scan.
                sink.pace().await?;
                let id = folder.as_ref().map(|f| f.id.as_str());
                let children = self
                    .client
                    .list(id)
                    .await
                    .map_err(|e| ScoutError::conn(e.to_string()))?;
                visited += children.len() as u64;

                let mut items = Vec::with_capacity(children.len());
                for child in children {
                    let mut item = to_item(&child);
                    if child.is_folder {
                        if depth < limits.depth {
                            next.push(Some(child));
                        } else if child.has_children {
                            item = item.with_more(true);
                            truncated = true;
                        }
                    }
                    items.push(item);
                }
                // At the item cap this returns Stop::Items, and ? ends
                // the scan as truncated.
                sink.add(items).await?;
                let mut p = Progress::new(visited);
                if let Some(id) = id {
                    p = p.with_note(id);
                }
                sink.progress(p);
            }
            level = next;
            depth += 1;
        }

        let end = ScoutEnd::new(true);
        Ok(if truncated { end.truncated(Truncation::Depth) } else { end })
    }
}
```

- `sink.add` and `sink.pace` return `Result<(), Stop>`. Return a `Stop`
  with `?`, and the library ends the scan correctly: truncated at the
  item cap, `CANCELLED` after a cancel.
- `sink.cancelled()` gives a `CancellationToken` to pass to anything
  long-running, such as a `tokio::select!` around a slow request.
- `add` waits while the data waiting to go to the Edge Agent is over
  half the publish queue, so scan output gives way to data.
- The library does not see the device's structure, so a Rust scouter
  must keep to `limits.depth` itself, as above.
- The library ends the scan at `limits.seconds` even if `scout` never
  returns. The library also aborts a scouter that has not stopped 3 s
  after a cancel, and turns a panic into `ERR`.
- `ScoutEnd::exclude(Excluded::new("i=2253", "skipped").with_prefixes(["i="]))`
  reports a part of the device the scan skipped on purpose.

## The driver definition

Add a `scout` key to the driver's `Edge.App.DriverDef` entry, in the
same dump as its `schema` and `presentation`:

```yaml
scout:
  title: "Scan the device's tags"   # tooltip on the Scan button
  address_form: exact               # opcua, mqtt or exact
  options:                          # JSON Schema for the options form
    type: object
    properties:
      include_system:
        title: "Include system tags"
        type: boolean
        default: false
  share_samples: false              # let a custom driver UI see samples
```

- `address_form` names how the Admin UI compares a metric's address
  with a scanned one. Use `exact` unless the driver accepts more than
  one spelling of the same address. If the driver does, ask for a
  normaliser in `acs-admin/src/lib/scout/model.js`, because no code
  comes from the DriverDef.
- The Admin UI builds an options form from `options.properties` and
  sends the values, defaults included, as the request's `options`.
  Read only the options you list, and refuse values you cannot use
  with `OPTIONS`. Do not list an option your driver ignores.
- `scout: false` hides the Addresses panel. A driver with no `scout`
  key gets the panel, and the driver's hello decides what the panel
  shows.

The drivers in this repository carry their driver definitions in the
service-setup dumps (`acs-service-setup/dumps/edge.yaml`). A driver
from outside the repository must put its own definition into ConfigDB,
as
[Driver-supplied configuration UIs](driver-custom-ui.md#shipping-one)
explains.

## Live values

The Addresses panel can show the current value of the addresses on
screen. While an operator has **Live values** turned on, the Edge Agent
sends the driver a read of up to 40 addresses every 5 seconds by
default, and the driver answers once with a value for each.

A driver opts in to reads separately from scanning, and the library
reports the choice as `reads` in its hello. If your driver does not
opt in, the panel's switch stays disabled for the driver.

Read on the connection to the device the handler already has. Never
open a session, a subscription or a client for a read. A read runs
beside a scan. The library abandons a read that has not answered in
4 s, and the Edge Agent then records `TIMEOUT` for every address in
the read. The library writes each value as text, so return the value
in its natural type.

In JavaScript, set `static reads = true` on the handler class and
implement `read_values(addresses, signal)`. Return an array with one
`{address, value, type, ts, error}` object per address:

- `type` is a Sparkplug type name without byte order, or null.
- `ts` is the source timestamp in milliseconds since the epoch, or
  null.
- `error` is null, or a short reason the address could not be read.

`signal` aborts when the library gives up on the read.

```js
export class FooHandler {
    static reads = true;

    async read_values (addresses, signal) {
        return Promise.all(addresses.map(async address => {
            try {
                const v = await this.client.read(address, { signal });
                return { address, value: v.value, type: v.type ?? null,
                    ts: v.timestamp ?? null, error: null };
            }
            catch (e) {
                return { address, value: null, type: null, ts: null,
                    error: e.message };
            }
        }));
    }
}
```

In Python, set `reads = True` on the handler class and implement
`async def read_values(self, addresses)`, returning a list of
`ReadValue` (exported by the library) or dicts with the same keys.

```python
from amrc.factoryplus.edge_driver import Handler, ReadValue, ScoutError


class FooHandler(Handler):
    reads = True

    async def read_values(self, addresses):
        if not self.client.connected:
            raise ScoutError("CONN", "The driver is not connected to the device")
        out = []
        for address in addresses:
            try:
                v = await self.client.read(address)
                out.append(ReadValue(address=address, value=v.value, type=v.type))
            except Exception as e:
                out.append(ReadValue(address=address, error=str(e)))
        return out
```

In Rust, set `const READS: bool = true` and return a `Reader` from
`reader()`. The library asks for a reader after each successful
connect, as it does for `scouter()`. `Reader::read` returns one
`ReadValue` per address, built with `ReadValue::new(address, value)`
or `ReadValue::error(address, reason)` and the `with_type` and
`with_ts` methods.

```rust
use std::sync::Arc;

use async_trait::async_trait;
use rs_edge_driver::{ReadValue, Reader, ScoutType};

use crate::client::FooClient;

// In impl Handler for FooHandler:
//     const READS: bool = true;
//     fn reader(&self) -> Option<Arc<dyn Reader>> {
//         let client = self.client.clone()?;
//         Some(Arc::new(FooReader { client }))
//     }

pub struct FooReader {
    client: Arc<FooClient>,
}

#[async_trait]
impl Reader for FooReader {
    async fn read(&self, addresses: Vec<String>) -> Vec<ReadValue> {
        let mut out = Vec::with_capacity(addresses.len());
        for address in addresses {
            out.push(match self.client.read(&address).await {
                Ok(v) => ReadValue::new(address, v).with_type(ScoutType::Double),
                Err(e) => ReadValue::error(address, e.to_string()),
            });
        }
        out
    }
}
```

In every library a read fails as a whole with one of these codes:

- `UNSUPPORTED` when the handler does not opt in
- `CONN` when the driver is not connected
- `ERR` when the handler throws or panics

In JavaScript and Python, throw `ScoutError` with `CONN` to say the
device cannot be reached.

## Testing

`lib/edge-scout-schemas` has a JSON Schema for every message and item,
and fixtures under `fixtures/valid`, `fixtures/invalid` and
`fixtures/merge`. Check your driver's output against them with a
draft 2020-12 validator, as the drivers in this repository do:

- JavaScript: `ajv/dist/2020.js` with `ajv-formats`, or the
  package's own `load_schemas` and `check_snapshot`
- Python: `jsonschema`'s `Draft202012Validator`
- Rust: `jsonschema` 0.33 as a dev-dependency, without default
  features

Test at least these cases:

- a full scan
- a branch scan whose items and parents equal the full scan's subtree
- the depth cap giving `more: true`
- a bad root giving `OPTIONS`
- a cancel ending within a second or two
- the driver still sending data during a scan

Each library has a fake Edge Agent in its tests that you can copy.

## Without a library

A driver that does not use one of the three libraries must follow the
[Scouting](../reference/edge-driver-protocol.md#scouting) section of
the driver protocol in full. These parts matter most:

- Read `features` first in every `addr` packet, before checking
  `version` or the addresses.
- Subscribe to `scout` only after seeing `features.scout` equal to 1 on
  the current MQTT session, at most once a session, and never on
  connect. An Edge Agent from before ACS 7.6.0 disconnects a driver
  that subscribes to `scout`, so a driver that subscribed
  unconditionally would reconnect forever.
- Answer every `hello` on `found/hello` with `seq` 0, and say in it
  whether the driver scans (`supported`) and reads values (`reads`).
- Number every other message on `found/<id>` from 0 with no gaps, and
  send exactly one `end`.
- Honour the flow-control window. When a `start` carries `window`,
  either repeat it in your `accept` and then never have more than
  `window` `items` messages without an `ack` from the Edge Agent, or
  leave `window` out of your `accept` and get no acks. A driver keeps
  to the window so that it does not overload a small Edge Agent.
- Answer every `read` once on `found/<id>`, with a `values` message or
  an `end` carrying `UNSUPPORTED`, `CONN` or `ERR`, within 4 s. A
  driver whose hello says `reads: false`, or leaves `reads` out, never
  gets a `read`.
- Never hold up `data` messages to send `found` messages.

## Related

- [Writing a driver](writing-a-driver.md) covers the rest of a driver.
- [Rust drivers](rust-drivers.md) walks through a Rust driver end to end.
- [Driver-supplied configuration UIs](driver-custom-ui.md) explains how a driver's own metric panel can pick addresses from a scan.

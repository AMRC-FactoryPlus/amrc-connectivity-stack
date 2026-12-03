# ISA-95 placement

A device's ISA-95 placement is its position in the ISA-95 vocabulary (Enterprise, Site, Area, Work Center, Work Unit), stored once in ConfigDB. The placement decides whether the device is on the UNS and where.

> [!IMPORTANT]
> A device with no placement, or with a placement that cannot be used, is not on the UNS. Such a device does not appear in i3X or in the UNS historian either, although its Sparkplug data still reaches the Sparkplug historian.

## Place devices in the Admin

You build the vocabulary on the **ISA-95** page (**Configuration > ISA-95**), and you place devices from the device pages under **Edge**.

### Place a new device

The new device dialog has a required **ISA-95 Placement** picker. Choose at least an Enterprise. If the vocabulary is empty, the dialog links to the ISA-95 page so you can create an Enterprise first.

The Admin writes the placement before the device information, so the first Edge Agent config already has the hierarchy.

### Change a device's placement

The **ISA-95 Placement** panel shows on every device page, with the device's path or the reason the device is not on the UNS. Choosing a level writes the placement, and **Clear placement** removes the placement.

On the node page, the device table shows each device's placement and has a **UNS** filter. A device that is not on the UNS has a **Not placed** or **Broken placement** badge.

Check: after you place a device, the device's badge on the node page no longer says **Not placed**. Once the device has published, the device appears under its Enterprise in the Admin's Explorer (**Data > Explorer**) for anyone allowed to read it.

### Import placements

On the ISA-95 page, **Import placements** takes a CSV with the columns `device_uuid, Enterprise, Site, Area, Work Center, Work Unit`. A header line is optional, and you can leave out trailing empty levels. Each row must match existing vocabulary nodes and pass the [topic rule](#the-uns-rule).

The dialog shows a preview of the changes and of any errors. Applying the import writes placements only, and fills only devices with no placement unless you tick **Overwrite existing placements**. Running the import again with the same file changes nothing.

### Merge or delete vocabulary nodes

To merge a duplicate node into another node of the same level, select the duplicate on the ISA-95 page and use **Merge into...**. The duplicate's children move to the target, and the duplicate's name and aliases become aliases of the target. Every device placed on the duplicate moves to the target, and then the duplicate is deleted.

You cannot delete a vocabulary node that has children or devices placed on it. First delete or move its children, and move the devices or merge the node into another one.

Renaming or moving a vocabulary node moves every device placed at or under the node, because a placement stores only the node, not the names above it.

## How placement fits together

```text
 Admin / bulk import / service-setup step
                |
                v
 ConfigDB  ISA-95 Placement app      { node: <vocabulary node>, instances?: {...} }
                |
                |  render_isa95()   (lib/js-service-client, shared)
                v
 ConfigDB  Edge Agent config tags    Device_Information/ISA95_Hierarchy/...
   (written by the placement watcher, and by the Admin when it builds a config)
                |
                v
 Edge Agent DBIRTH --> UNS ingester --> UNS/v1/<Enterprise>/.../Edge/<device>/...
                                   \--> UNS historian, i3X
```

i3X reads the placement directly, so it lists the same devices at the same positions as the UNS.

## The placement app

The **ISA-95 Placement** app (`f9345c57-14e3-4027-b76d-2b0b67eb8fed`) holds one config per device.

```json
{
  "node": "<UUID of an ISA-95 vocabulary node>",
  "instances": {
    "Device_Information/ISA95_Hierarchy": "<Instance_UUID>"
  }
}
```

- `node` is the deepest vocabulary node the device sits at, at any level from Enterprise down to Work Unit.
- The levels above the node are not stored, because they come from the vocabulary. A node's parent is the node whose `children` list (in the ISA-95 Vocabulary app) contains it, and a node's name is its Info name.
- `instances` is optional. The field holds Instance_UUIDs to reuse, by object path, so that a device keeps the history keys it already had. The upgrade step fills `instances` in. Without `instances`, the Instance_UUIDs are the v5 UUIDs the Edge Agent would make for the device and path, so they never change.

ConfigDB checks every placement it stores:

- The ConfigSchema checks the shape.
- A special app checks that `node` is a member of exactly one ISA-95 level class. The app also checks that the chain from `node` to its Enterprise is clean, meaning every node on the way has exactly one parent, one level up.

ConfigDB answers `422` to a placement that fails either check.

Any principal can read placements, as for the vocabulary.

## The UNS rule

A device is on the UNS when its birth has a Hierarchy-v1 object (`84ac3397-f3a2-440a-99e5-5bb9f6a75091`) at exactly `Device_Information/ISA95_Hierarchy`, with a non-empty Enterprise. A hierarchy anywhere else in a birth, such as `Device_Information/Base_Device_Information/ISA95_Hierarchy`, does not count.

The levels are read in order: Enterprise, Site, Area, Work Center, Work Unit, where the last two are spelled with spaces. Each value is trimmed, and reading stops at the first empty level. A value that contains `/`, `+`, `#` or NUL, or that is the word `Edge`, cannot go in a topic, so the device is left off the UNS.

The rule lives in `lib/js-service-client/lib/isa95.js`, which i3X, the Admin, service-setup and the placement watcher all use. The UNS ingester in `acs-ingest` is written in Elixir and follows the same rule in `acs-ingest/lib/ingest/sparkplug/hierarchy.ex`.

## Rendering a placement into the Edge Agent config

`render_isa95(placement, vocabulary, device)` turns a placement into these Edge Agent config tags:

- `Device_Information/ISA95_Hierarchy/Schema_UUID` and `Instance_UUID`
- one String tag per level, down to the placed node, not recorded to the historian
- `Device_Information/Schema_UUID` and `Instance_UUID`, added only when the device has no such tags

`merge_isa95_tags` removes every tag whose name contains `ISA95_Hierarchy` (at the root, nested, or set by hand) and adds the rendered tags. Every writer uses `merge_isa95_tags`, so the device always births exactly one hierarchy, from its placement.

A device's entry in an Edge Agent config is found by its `Instance_UUID` tag, whose value is the device UUID. An entry with no `Instance_UUID` tag belongs to a device whose origin map is still empty. The placement watcher skips and logs such an entry until the device has an origin map.

## The placement watcher

`acs-placement-watcher` is a small service that keeps Edge Agent configs in step with placements. The watcher follows the placement app, the vocabulary, the level classes and the vocabulary nodes' names through ConfigDB change notifications. Whenever a device's rendering changes, the watcher patches only that device's hierarchy tags in its node's Edge Agent config.

- When a placement is created or changed, the device gets the new hierarchy.
- When a placement is removed, the watcher removes the device's hierarchy tags.
- When a vocabulary node is renamed or moved, every device placed at or under the node gets the new hierarchy.
- When a placement does not render (for example, its node now has two parents), the watcher logs the failure and leaves the device's tags as they are.

The watcher writes with `If-Match` on the config's ETag and tries again when someone else wrote first. On start, the watcher renders every placement, which repairs anything missed while the watcher was not running. The monitor then sees the new config and tells the Edge Agent to reload it, and the agent sends a new birth for the device.

The watcher's principal, `sv1placementwatcher`, has its own service role and no other rights. The role gives:

- read access to the placement app, the vocabulary, Info, DeviceInformation and Edge Agent configs
- write access to Edge Agent configs
- the right to list the ISA-95 level classes and the vocabulary nodes in each

The chart values are under `placementWatcher`:

| Value | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Run the watcher. Without it, placements reach a device only when someone saves the device in the Admin. Leave it on. |
| `verbosity` | `ALL,!service,!token` | Debug log selection. |
| `debounceMs` | `500` | How long to wait, in milliseconds, for a burst of changes to finish before rendering. |
| `resources` | `{}` | Container resource requests and limits. |

## Placement on upgrade

The upgrade step matters only if you upgrade an install whose devices were created before placements existed. On a new install every device gets its placement from the new device dialog.

The service-setup Job runs a step called `migrate_isa95_placement` on every install and upgrade. The step creates a placement for each member of the Device class that has a DeviceInformation config and no placement:

1. If the origin map has a valid hierarchy at `Device_Information/ISA95_Hierarchy`, the step uses that hierarchy.
2. Otherwise the step searches the whole origin map for any object with the Hierarchy-v1 Schema_UUID and a non-empty Enterprise, for example `Device_Information/Base_Device_Information/ISA95_Hierarchy` or one under a safety sub-object. It prefers the root one, and otherwise takes the last one found. Devices with more than one hierarchy appear in the log.
3. Each name is matched to a vocabulary node level by level, by name or alias, ignoring case and surrounding spaces. A name that does not match becomes a new node under the matched parent, because devices already publish under these names.
4. The hierarchy's Instance_UUID goes into `instances`.
5. A device with no hierarchy anywhere is placed at the Enterprise named by the chart value `acs.organisation`. The step creates that Enterprise if it does not exist.

The step never writes an origin map and never replaces a placement, so running the step again does nothing. If a hierarchy's values cannot go in a topic, the step logs the device and leaves it unplaced for you to place by hand. At the end, the step logs a summary with counts.

Once a device has a placement, ACS ignores every `ISA95_Hierarchy` entry in its origin map, and you can leave those entries in place.

## Related

- [Data and the UNS](../concepts/data-and-the-uns.md), how devices reach the UNS.
- [Connect a device](../guides/edge/connect-a-device.md), where you place a new device.
- [i3X](i3x.md), which lists devices by their placement.
- [Engineering units](engineering-units.md), the service-setup step that runs after this one.

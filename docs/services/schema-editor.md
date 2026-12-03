# Schema editor

The schema editor is the Admin's **Schemas** page (**Configuration > Schemas**), where you write metric schemas without writing YAML or using Git.

A metric schema describes the metrics a kind of device publishes, such as a CNC machine or a power monitor.

## Author a schema

1. In the Admin, open **Configuration > Schemas** and select **New schema**.
2. Use **Add** to add a **Metric**, a **Component** (another schema used inside this one) or a **Group** (a folder of metrics). Select a node in the tree to set its fields, such as its Sparkplug type, unit and documentation.
3. With nothing selected in the tree, the schema panel sets the schema's name and whether it is a [top-level schema](#top-level-schemas).
4. Select **Save** to keep your work as a draft, and **Publish** when the schema is ready. The publish page shows [who the schema reaches](#who-a-schema-reaches) before you confirm.

Check: the schema appears in the list on the Schemas page, and you can choose it when you set up a device's origin map.

To change a library schema, select the schema and choose **Make a local copy**. To change a local schema, select **Edit schema**, then save and publish as above. [The change classifier](#the-change-classifier) decides whether the change updates the schema in place or publishes a new version.

## Where schemas live

The ConfigDB is the source of truth for a deployment's schemas. Every schema is an object in the `Metric schema` class (`83ee28d4-023e-4c2c-ab86-12c24e86372c`) with three config entries:

| Application | Holds |
|---|---|
| `b16e85fb-53c2-49f9-8d83-cdf6763304ba` | the JSON Schema body |
| `32093857-9d29-470e-a897-d2b56d5aa978` | name, version, provenance, lineage |
| `64a8bfa9-7772-45c4-9d1a-9e6290690957` | the display name |

The [`acs-schemas`](https://github.com/AMRC-FactoryPlus/acs-schemas) repository is the Factory+ schema library, a starting set of schemas rather than a place to author your own. The service-setup Job loads the library into the ConfigDB on every install and upgrade, in its `load-schemas` step. The step reads the library from the `acs-schemas` container image named in the Helm value `acs.schemas.image`.

The chart pins that image's tag, so a site gets new library schemas only when it upgrades to a chart release that moves the tag. Set `acs.schemas.load: false` to skip the step.

The Git server can also load schemas from a Git repository whenever a branch moves, through its [`schemas` hook](git-server.md#hooks). The chart does not set up the hook.

Nothing in the editor ever writes to Git.

## Provenance

A schema loader stamps `source` in the metadata entry with where the loader got the schema. On each load, the loader writes again any schema whose stored `source` matches, so the next load would revert an in-place edit of a library schema without warning.

The editor therefore treats the two kinds of schema differently:

* A **library schema** has `source` set by a loader, and the editor never edits it in place. Editing forks the library schema into a local copy under a new UUID. The Admin labels library schemas **AMRC library**, after the library's publisher.
* A **local schema** has `source` set to `acs-admin`, or has no `source`. The editor edits a local schema according to the [change classifier](#the-change-classifier).

A schema with no `source` at all counts as local. No loader claims such a schema, so there is nothing to protect it from.

## Forking

Forking a library schema needs a new name, and the copy starts at version 1 with its own version history.

The new name and history prevent a clash. If a site forked `CNC v1` and called the result `CNC v2`, then on the day the library shipped its own `CNC v2` there would be two different schemas with the same name and version. The `derivedFrom` field records the ancestry that the name no longer carries.

A fork always gets a new UUID, and the new UUID puts a local schema beyond the reach of every schema loader. No loader knows local schemas exist.

## The composer

The editor's composer works in four kinds of node, and never shows the JSON Schema constructs underneath.

| Node | Serialises to |
|---|---|
| Metric | `allOf` of the metric schema and a constraint block |
| Component | `$ref` to another schema |
| Component list | `patternProperties` holding a single `$ref` |
| Group | a nested object with `properties` |

The serialiser owns `Schema_UUID` and `Instance_UUID`, and the editor shows them read-only. The Git loader rejects a schema whose `$id` does not match its `Schema_UUID`, so the serialiser always writes the two together.

Anything the composer does not recognise parses to an **opaque** node. The editor shows an opaque node read-only, and the node round-trips byte for byte. No schema fails to load, and opening a hand-written schema cannot damage it. Use the **Raw JSON** view for anything the composer cannot show.

## Top-level schemas

A schema body may carry a `topLevel` boolean:

```yaml
$id: urn:uuid:4701e66e-0f77-42b0-8ddd-cef60db6ef4a
$schema: https://json-schema.org/draft/2020-12/schema
topLevel: true
title: CNC Machine
```

`true` means a device can be built on this schema directly. `false` means the schema is a part used inside another schema, like an axis or a spindle. The Admin hides a `false` schema when you choose a schema for a device.

The flag lives in the body so that the flag travels with the file in the `acs-schemas` repository and reaches the ConfigDB through the existing loader. `topLevel` is a non-standard keyword, which JSON Schema validators ignore. Nothing in ACS validates schema bodies.

An absent flag is not `false`. The Admin still shows a schema with no flag. The filter is switched off entirely until at least one schema in the deployment carries the flag, so a library that predates the flag behaves exactly as it always did.

Reference counting does not replace the flag. Counting references gets most cases right, but `Robot` is referenced by `Cell` and is still a machine, while `Bean_Hopper` is referenced by nothing and is not.

Changing the flag is an additive change. The flag says nothing about the data a device publishes, so changing the flag cannot invalidate a device already using the schema.

You set the flag in the schema panel, which the detail pane shows when nothing in the tree is selected. A new schema starts marked `true`, because someone who sits down to write a schema is usually describing a machine.

## The change classifier

When you publish a local schema, the editor compares the draft with what is currently published and classifies every difference.

| Change | Class |
|---|---|
| Add a metric, component, component list or group | additive |
| Change documentation, unit, range, historian flag | additive |
| Change the schema's title | additive |
| Change the `topLevel` flag | additive |
| Add an allowed Sparkplug type | additive |
| Drop a `required` entry | additive |
| Remove a node | breaking |
| Rename a node | breaking |
| Remove an allowed Sparkplug type | breaking |
| Point a component at a different schema | breaking |
| Change a component list naming pattern | breaking |
| Add a `required` entry | breaking |
| Change a node from one kind to another | breaking |
| Change a metric outside the fields the editor manages | breaking |
| Change anything inside an opaque node | breaking |
| Reorder nodes | not a change |

Reordering carries no meaning in JSON Schema, so it is treated as presentation.

The classifier does not compare arbitrary JSON Schema. The classifier compares the composer's model. A change that touches an opaque node, or any part of a metric the composer does not manage, counts as breaking without further analysis.

The outcome is not a choice offered to the author:

* If every change is additive, the editor updates the schema in place, and devices are not affected.
* If any change is breaking, the editor publishes a new schema under a new UUID with the version incremented. The previous schema is left exactly as it is, so nothing moves under a running device. The new schema marks the previous one as superseded through the `replaces` field.

## Lineage

The metadata entry has two optional lineage fields:

* `replaces` is the schema that this schema superseded. The field drives the superseded badge in the schema list and the "newer version available" flag on a device.
* `derivedFrom` is the schema that this schema was forked from.

Moving a device from one version to the next is a deliberate origin map edit. The Admin flags that a newer version exists, and does not migrate anything.

## Drafts

An unfinished schema is held in the `Metric schema draft` class (`962cea2c-1b0c-4397-b01b-03d3eb863fc1`), with its working state in the application `874ae1f3-7335-4a39-ad9e-d729b27a935b`.

Drafts are deliberately not members of the `Metric schema` class. The schema store, the origin map editor, `acs-i3x` and the Edge Agent all list schemas by membership of that class, so a half-built schema is invisible to every consumer until it is published.

Publishing a draft creates the real object, writes its three config entries, and deletes the draft.

The editor blocks publishing while the schema references a component that is still a draft. Such a reference would not resolve for any consumer, and the origin map editor's reference resolver has no guard against it.

## Who a schema reaches

Before publishing, the editor reports two separate figures:

* **configured** is the number of devices whose `DeviceInformation` origin map names the schema at any depth, including as a nested component. The figure is complete, because the Admin already holds every device's origin map.
* **publishing now** is the number of devices the Directory has seen publish the schema in their most recent session, from `GET /v1/schema/{uuid}/devices` on the Directory. The figure is a subset, because a configured device that is offline does not appear. If the Directory cannot be reached, the editor shows **Unknown**, not zero.

The editor also reports how many other schemas use the schema as a component, which shows the reach of a widely used schema.

## Permissions

Authoring needs ConfigDB write access to the schema applications and the right to create objects in the schema classes. The `Administrator` group already holds the full ConfigDB permission group, so administrators need no extra grant. ACS has no separate schema author role.

## Related

- [Engineering units](engineering-units.md), the vocabulary behind the editor's unit picker.
- [ConfigDB object model](../concepts/configdb-object-model.md), for classes, objects and applications.

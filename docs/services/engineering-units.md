# Engineering units

This page is for operators and engineers who manage the units their metrics are measured in, and for developers who read units from ACS. It explains the engineering unit vocabulary, how ACS fills it on install and upgrade, how you manage it in the Admin, and how i3X reports units.

A metric's engineering unit is the `Eng_Unit` string in its origin map, such as `kWh` or `°C`. The Edge Agent publishes it as the Sparkplug `engUnit` property. The UNS ingester (part of `acs-ingest`) publishes it as the `Unit` MQTT property, and both historians (also part of `acs-ingest`) tag each series in InfluxDB with it as `unit`.

Different devices often write the same unit in different ways (`kWh`, `kW·h`), and a string on its own does not say which standard unit it means. The **engineering unit vocabulary** in ConfigDB solves this. It says which unit each string means. Each unit is a ConfigDB object with a UNECE Recommendation 20 code, the symbol metrics write it with, and any other ways they write it. Metrics keep their strings, and the vocabulary resolves them.

## How engineering units fit together

```text
 Units page / service-setup upgrade step
                |
                v
 ConfigDB  Engineering unit app     { code: "KWH", symbol: "kWh", aliases: ["kW·h"] }
                |
                |  eng_unit_resolver()   (lib/js-service-client, shared)
                v
 a metric's Eng_Unit "kWh" or "kW·h"  -->  kilowatt hour, KWH
                |
                +--> i3X object metadata: engUnit "KWH"
                +--> Admin: unit picker, Units page counts
```

Nothing about a metric changes on the wire. The vocabulary is read beside it.

## Manage units in the Admin

The **Units** page is under **Configuration > Units** in the Admin. It lists every unit with its symbol, name, code, aliases and how many metrics and devices use it. Select one to edit its symbol, name and aliases, merge it into another unit, or delete it.

- **Add Unit** searches the UNECE table by symbol, name or code. A unit already in the vocabulary cannot be added twice, and a symbol or alias that already means another unit is shown before you save.
- **Merge into...** makes the merged unit's symbol and aliases into aliases of the unit you choose, then deletes it. No metric changes, and i3X reports those metrics with the kept unit's code.
- **Delete Unit** keeps every metric's `Eng_Unit`, but metrics written with the unit get no UNECE code in i3X.

The **Not in the vocabulary** tab lists every string in use that no unit means, with what it is recognised as.

- **Add as alias of ...** when it is a way of writing a unit already there.
- **Add unit ...** when it is a UNECE unit that is not there yet. The unit is written the way the metrics write it.
- **Choose a unit...** when it is not recognised. Pick the unit it means and the string becomes one of its aliases. If the string is wrong, fix the metrics instead.

The unit fields in the origin map editor and the schema editor are pickers over the vocabulary. A metric whose string no unit means keeps it, marked "Not in the vocabulary", until you choose a unit. An origin map CSV import refuses units the vocabulary does not have, apart from strings the device already uses.

Every principal can read the vocabulary, because `acs-service-setup/dumps/everyone.yaml` grants `ReadConfig` on the Engineering unit app to the `Principal` class. Administrators change it, through the ConfigDB permission group they hold on every target (`acs-service-setup/dumps/admin.yaml`). The Units page shows for anyone who can read the Engineering unit and Info apps.

### Fix a metric's unit

Changing a metric's `Eng_Unit` changes the `unit` tag of its series, so InfluxDB starts a new series for it and its history is split in two. Change it only for units that are wrong. For a spelling difference, add the spelling as an alias of the unit instead.

## The vocabulary

Each unit is an object of the **Engineering unit** class (`255cb8bf-23dc-47f1-b8c9-48c2685b2f6e`), named by its Info config. Its config in the **Engineering unit** app (`8cd3bb74-c07f-46ed-8422-3d714c945cce`) looks like this.

```json
{
  "code": "KWH",
  "symbol": "kWh",
  "aliases": ["kW·h"]
}
```

- `code` is the unit's UNECE Recommendation 20 common code. It is the unit's identity. i3X reports it, and the unit's object UUID is a v5 UUID of it (`eng_unit_uuid` in `lib/js-service-client`), so the same unit has the same UUID on every installation.
- `symbol` is how metrics write the unit. The unit picker writes it into new metrics.
- `aliases` are other strings that mean the unit. An existing metric written `kW·h` means kilowatt hour once `kW·h` is an alias of it.

A string means a unit if it is the unit's symbol or one of its aliases, after spaces are trimmed. Case matters, as it does for units, so `mW` is a milliwatt and `MW` a megawatt.

ConfigDB checks every unit it stores.

- The ConfigSchema checks the shape.
- A special app refuses a code that is not in the UNECE table, an object whose UUID is not the one for its code, and a symbol or alias that already means another unit. So a string means at most one unit, and there is at most one unit per code.

## The UNECE table

`lib/js-service-client/lib/unece-units.js` holds the 1,827 UNECE units with the display names OPC UA gives them. It is generated from the OPC Foundation's `UNECE_to_OPCUA.csv` (in `Schema/` of their UA-Nodeset repository on GitHub). To regenerate it, run this in `lib/js-service-client`.

```sh
node tools/gen-unece-units.js UNECE_to_OPCUA.csv
```

It is not exported from the library's index, so browser bundles that do not need it stay small. Import `lib/unece.js` by its path.

`unece_match` in `lib/unece.js` suggests the UNECE unit a string most likely means. It tries common spellings (`%`, `degC`, `kVAR`, `rpm`), then OPC UA display names (`kW·h`), then their ASCII forms (`kWh`, `m3`, `um`). Fourteen display names belong to more than one code in the OPC UA table, and some of those are mistakes in the table (the megavar is shown as `kvar`). For each, the code whose description matches the display name is preferred (`V` is the volt, `VLT`). The upgrade step and the Units page use it to suggest units. Nothing resolves a metric's unit through it.

## Seeding on install and upgrade

The service-setup Job runs a step called "Seeding the engineering unit vocabulary" on every install and upgrade, after the ISA-95 placement step. You do not need to run anything.

1. It collects every `Eng_Unit` in the DeviceInformation origin maps, counted by metric, and every `Eng_Unit` default in the schemas.
2. Each string the vocabulary does not resolve yet, and that `unece_match` recognises, becomes a unit, or an alias of the unit with that code if there is one.
3. A new unit's symbol is the string most used for it on that installation, and the OPC UA display name is an alias. So the unit picker writes new metrics the way existing ones are written, and their series in InfluxDB keep one `unit` tag.
4. If the vocabulary was empty, it also adds a common set of 59 units, written with their OPC UA display names (percent is `%`).

It never changes an origin map or a schema, and a second run does nothing. It logs how many units it created or gave aliases, and every string it did not recognise, with how many metrics use it.

```text
Engineering units: 0 existing, 23 unit strings in use, 60 units created,
0 given aliases, 0 failed, 1 strings not recognised:
"$.transformedReading" (1)
```

## Engineering units in i3X

An i3X object's metadata (`includeMetadata=true`) has these fields for a leaf metric with a unit.

- `engUnit` is the UNECE code of the unit its `Eng_Unit` means, as the i3X specification requires. It is left out when the string means no unit.
- `system.Eng_Unit` is the string as configured, which is also the `unit` tag of its series in InfluxDB.

```json
"metadata": {
  "typeNamespaceUri": "...",
  "sourceTypeId": "metric-number",
  "relationships": { "ComponentOf": "..." },
  "engUnit": "KWH",
  "system": { "Eng_Unit": "kWh" }
}
```

A metric known only from the UNS takes the `Unit` property of its messages. i3X follows the vocabulary as it changes, and a listing with metadata gets a new ETag when it does.

The Admin's Explorer (**Data > Explorer**) shows a metric's unit after its values, in the current value, the tables of child values and subscriptions, and above its history. It shows `system.Eng_Unit`, with the UNECE code in the tooltip.

## Related

- [i3X](i3x.md), the northbound API that reports `engUnit`.
- [Schema editor](schema-editor.md), whose unit fields use the vocabulary.
- [ISA-95 placement](isa95-placement.md), the service-setup step that runs before unit seeding.

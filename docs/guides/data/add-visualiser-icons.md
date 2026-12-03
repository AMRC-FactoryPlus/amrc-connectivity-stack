# Add a visualiser icon for a schema

This guide is for operators who want devices of a particular kind to show a recognisable icon in the visualiser. It shows you how to prepare an SVG icon and store it in the ConfigDB against a metric schema.

The visualiser draws live Sparkplug traffic as a graph. It is the **Visualiser** page in the Admin (**Monitor > Visualiser**, or **Data > Visualiser** after v7.12.0), and it is also served on its own at `https://visualiser.<acs.baseUrl>`. Each node and device in the graph is drawn with the icon for the schema it publishes as its top-level `Schema_UUID`. A schema with no icon is drawn as a plain circle.

Icons are entries in the **Schema icon** ConfigDB application (`65c0ccba-151d-48d3-97b4-d0026a811900`), one entry per schema, keyed by the schema's UUID. The service-setup Job creates this application and ships icons for a few schemas, such as the Service, Monitor, power monitoring and circuit schemas.

## Before you begin

* You need permission to write config entries in the Schema icon application. Administrators have it.
* The schema must already exist in the ConfigDB, as a library schema or one published from the [schema editor](../../services/schema-editor.md).
* You need a vector editor that can save plain SVG, such as [Inkscape](https://inkscape.org), if your icon needs tidying.

## 1. Prepare the SVG

The visualiser draws an icon from a single SVG path, so the SVG file must meet these rules.

* It contains exactly one path.
* The path is filled, not stroked.
* No transform applies to the path. That means no `transform` attribute and no `<g>` element around the path.

Many freely available icons are already in this form. If yours is not, edit it in Inkscape. Combine the shapes into one path and remove any transforms. Removing transforms after you edit a path can mean opening **Edit > XML Editor** and deleting the attributes by hand. Then save it as **Plain SVG**, without compression.

Open the SVG in a text editor. It should look like this, give or take extra attributes on `<svg>` and elements that draw nothing, such as `<defs>`, which do not matter.

```xml
<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">
  <path d="M64 32C28.7 32 0 60.7 0 96v64c0 35.3 28.7 64 64 64H448c35.3 0
      64-28.7 64-64V96c0-35.3-28.7-64-64-64H64zm280 72a24 24 0 1 1 0 48
      24 24 0 1 1 0-48zm48 24a24 24 0 1 1 48 0 24 24 0 1 1 -48 0zM64
      288c-35.3 0-64 28.7-64 64v64c0 35.3 28.7 64 64 64H448c35.3 0
      64-28.7 64-64V352c0-35.3-28.7-64-64-64H64zm280 72a24 24 0 1 1 0 48
      24 24 0 1 1 0-48zm56 24a24 24 0 1 1 48 0 24 24 0 1 1 -48 0z"/>
</svg>
```

**Check:** the file has one `<path>` element, with a `d` attribute, and the `<svg>` element has a `viewBox` attribute.

## 2. Write the config entry

The entry has two parts, both taken from the SVG.

* `bbox` comes from the `viewBox` attribute, whose four numbers are `left`, `top`, `width` and `height` in that order.
* `path` is the value of the path's `d` attribute.

For the SVG above, the entry is this.

```yaml
bbox:
  left: 0
  top: 0
  width: 512
  height: 512
path: >-
  M64 32C28.7 32 0 60.7 0 96v64c0 35.3 28.7 64 64 64H448c35.3 0
  64-28.7 64-64V96c0-35.3-28.7-64-64-64H64zm280 72a24 24 0 1 1 0 48
  24 24 0 1 1 0-48zm48 24a24 24 0 1 1 48 0 24 24 0 1 1 -48 0zM64
  288c-35.3 0-64 28.7-64 64v64c0 35.3 28.7 64 64 64H448c35.3 0
  64-28.7 64-64V352c0-35.3-28.7-64-64-64H64zm280 72a24 24 0 1 1 0 48
  24 24 0 1 1 0-48zm56 24a24 24 0 1 1 48 0 24 24 0 1 1 -48 0z
```

## 3. Find the schema's UUID

In the Admin, open **Data > Schemas** (**Configuration > Schemas** after v7.12.0) and select the schema. The detail panel shows its **Schema UUID**.

## 4. Store the icon in the ConfigDB

1. In the Admin, open **Platform > ConfigDB**. It opens on the list of applications.
2. Open the **Schema icon** application.
3. Select **Create Entry**.
4. On the **Existing Object** tab, select the schema from step 3.
5. Under **Configuration**, turn on **Edit as Yaml** and paste the entry from step 2.
6. Select **Create Entry**.

To change an icon later, open the schema's entry in the Schema icon application, edit it, and select **Save Changes**.

## 5. See the icon

Reload the visualiser page in your browser. The visualiser fetches each schema's icon once per page load, so a page that was already open keeps the old icon until you reload it. If the old icon still shows after a reload, clear the browser's cache.

**Check:** devices that publish the schema are drawn with the new icon.

## Troubleshooting

* **The device is still a plain circle.** Check that the entry is under the UUID of the schema the device publishes as its top-level `Schema_UUID`, not a schema it uses as a component. Also check that the person viewing has permission to read the Schema icon application, because without it the visualiser draws every node as a plain circle.
* **The icon is distorted or in the wrong place.** The SVG still has a transform, or `bbox` does not match the `viewBox`. Go back to [step 1](#1-prepare-the-svg).
* **Part of the icon is missing.** The SVG had more than one path. Combine them into one path and update the entry.

## Related

* [Schema editor](../../services/schema-editor.md), for how schemas are stored.
* [ConfigDB object model](../../concepts/configdb-object-model.md), for applications, objects and config entries.

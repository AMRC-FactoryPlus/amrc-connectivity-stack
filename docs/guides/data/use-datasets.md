# Use datasets

Collect device history into a dataset, then share and download the dataset from the ACS Admin or through the API. The [Data Access reference](../../services/data-access.md) has the full detail of every route and rule.

## What a dataset is

A dataset is a named selection of device history that you can download as one CSV or Parquet file, chart in the Admin or read through the API, without writing InfluxDB queries. A dataset copies no data. Instead the dataset records which devices (or which of their metrics) and which time window you mean. The Data Access service reads the data from InfluxDB each time you ask for it, so a dataset whose time window ends in the future fills in as data arrives.

A dataset can be built from other datasets:

- A **device dataset** holds one device's data in the UNS. ACS makes one for every device that has an ISA-95 placement, called the device's **default dataset**.
- A **union** combines other datasets, for example every device on a machine.
- A **session** is a time window over another dataset, for example one shift on that machine.

The Admin builds unions and sessions for you, so you only choose devices, other datasets and a time window.

Datasets read the `uns` InfluxDB bucket, which the UNS historian writes. A device's data therefore starts when the device was first placed in the ISA-95 hierarchy and appeared on the UNS. A device with no placement cannot go into a new dataset. [ISA-95 placement](../../services/isa95-placement.md) explains how to place a device.

## Before you begin

You need:

- An ACS account you can sign in to the Admin with.
- **Device data** access on the devices you want, or on an ISA-95 level above them, which lets you browse the devices in i3X and build datasets from them. An administrator gives it in [Give someone access to a device's data](#give-someone-access-to-a-devices-data).

Administrators have full access to every dataset already.

## Make a dataset

1. In the Admin, open **Data > Data Explorer**.

   Check: the Data Explorer opens on the **Hierarchy** view, with the **Datasets** and **Timeline** views on the next tabs and **New dataset** beside the tabs. If **Data Explorer** is missing from the menu, you have no dataset or device access yet.

2. Select **New dataset**.

   Check: the builder opens with three numbered sections. If there is no **New dataset** button, you hold no access to build from any device.

3. Under **1. Name it**, type a **Name**. You can also add a **Description**, choose a **Kind** and add **Tags**.

   The kinds help people find datasets later:

   - **Equipment** is a machine or rig, which is a group of devices with no time window.
   - **Run** is one time window on one piece of equipment.
   - **Process** and **Part** group runs.
   - **No kind** is a plain dataset for any purpose.

4. Under **2. What it covers**, select **Add devices**, tick the devices you want and add them. Select **Add datasets** to add existing datasets as well.

   Check: each device or dataset appears in the list as a row. The device list comes from i3X and is laid out by ISA-95 level, so you see the devices you may browse, and ticking a level takes every device under it. If a device reaches the dataset twice (for example on its own and inside an added dataset), the builder warns that the CSV repeats its rows.

5. Under **3. Time window**, choose **No time window** or **Limit to a time window**. For a window, pick **Today**, **Yesterday**, **Last 24 hours** or **Last 7 days**, or set **From** and **To** yourself.

   The builder shows times in UK time (`Europe/London`) and stores them in UTC. A window includes its start and leaves out its end, so two windows that meet never share a reading. A **Run** must have a window.

6. Select **Create dataset**.

   Check: the dataset's page opens on its **Overview** tab, with **Data**, **Use** and **Structure** among the other tabs, and the dataset appears in the Data Explorer's **Datasets** view. If a device has no ISA-95 placement, the builder names it and offers to remove it.

You own every dataset you make, so you can edit, duplicate and delete it from the actions menu on its page. You cannot add a time window to a dataset, or remove one, after you create it, so select **Duplicate** to make a copy with or without a window instead.

## Find datasets

The **Datasets** view lists every dataset you can read in one table. Search by name, tag or equipment, pick a kind from the tabs above the table, or select **Me** to see only the datasets you made. Device datasets are hidden until you turn on **Show device datasets**.

To find every dataset that reads one device, select **Includes device** and choose the device. The list then shows the device's default dataset, any dataset of some of its metrics, and every dataset, equipment, run, process and part that holds one of them. In the **Hierarchy** view, hover over a device and select its **Datasets that include** button to open the list with that device already chosen.

The **Timeline** view draws datasets over time: datasets with no time window at the top, then each piece of equipment with its runs as blocks and its devices underneath. Devices that are in no equipment are not on the timeline, so find them in the **Hierarchy** view.

## Find a device's default dataset

You do not need to make a dataset for a single device. Every device with an ISA-95 placement has a default dataset with the same name as the device, and anyone with **Device data** access to the device can read it and use it in their own datasets.

To open a device's default dataset, hover over the device in the **Hierarchy** view, select its **Datasets that include** button, and select the dataset with the device's name and the **Device** kind. **Build dataset** on the device's page under **Edge** starts a new dataset with that device already added.

Nobody can rename, edit or delete a default dataset, because ACS keeps it in step with its device. A default dataset stays after its device is deleted, so its history can still be read. The **Datasets** view then stops listing the dataset, and the dataset's page says **Device deleted**.

## Look at the data

Open the dataset's **Data** tab. Tick metrics in the list on the left to pin them, and the tab charts each pinned metric on one time axis.

Pinning changes only this view and the pinned download, not the dataset itself.

## Download the data

- **Download**, at the top of the dataset's page, and the download buttons on the **Overview** and **Use** tabs, download every metric in the dataset if the dataset has a time window.
- **Download pinned only**, on the **Data** tab, downloads only the pinned metrics. For a dataset with no time window it downloads the time shown in the view.
- **Download**, on the dataset list, downloads each ticked dataset in turn, one file each.

Each download asks for a format:

- **CSV** opens in Excel and gives each value exactly as InfluxDB stores it.
- **Parquet** is much smaller and keeps each column's type, which suits pandas, Polars, Spark and DuckDB.

A dataset with no time window of its own (a device dataset, or **Equipment**) cannot be downloaded whole, because that would read the device's entire history. Make a dataset with a time window over it, use **Download pinned only**, or give a `from` and `to` in an [API request](#download-through-the-api).

The CSV has one row per reading, with these columns in order: `device`, `metric`, `timestamp` (UTC), `value`, `unit`, `path` (the metric's full name), `device_uuid`, `instance_uuid`, `schema_uuid` and `type`. The [reference](../../services/data-access.md#post-v1datauuid) explains each column.

The Parquet file has the same rows. In place of `value` it has one column for each type of value (`value_double`, `value_int`, `value_uint`, `value_boolean` and `value_string`), and it adds `timestamp_ns`, the exact time in nanoseconds. The [reference](../../services/data-access.md#parquet) lists the columns. To read one in Python:

```python
import pandas as pd

df = pd.read_parquet("<dataset UUID>.parquet")
```

## Share a dataset

Other people cannot see a dataset you made until it is shared with them.

1. Open the dataset and select the **Use** tab.
2. Under **Share**, search for the account by name or username and select it.
3. Tick **Use for sessions** if they should also be able to make time-window datasets from it.
4. Select **Share**.

   Check: the account appears under **Can read this dataset** (and **Can use it for sessions** if you ticked it).

Sharing adds a permission grant in the Auth service, so you need the right to make those grants. By default only administrators have that right. Anyone else sees the list of who the dataset is shared with, but no form.

## Give someone access to a device's data

An administrator gives people access to a device's data so that they can build datasets from the device.

1. Find the device or ISA-95 level in **Data > Data Explorer**, where **Manage access** shows when you hover over its row. **Configuration > ISA-95** has the same control for a level, and the device list of a node under **Edge** has it for a device.
2. Select **Manage access**, then **Give access**.
3. Choose who gets access. Under **Allow**, tick **Browse in i3X** and **Build datasets from it**.
4. Confirm.

   Check: the person or group appears in the access list for that device or level.

Access on an ISA-95 level covers every device placed at or under it, including devices placed there later. Ticking both boxes gives the **Device data** permission. People need that permission to pick devices in the dataset builder, because the device list comes from i3X.

To let someone look after everyone's datasets, add them to the **Dataset manager** role in **Platform > Access Control**. [Manage users and permissions](../access/manage-users-and-permissions.md) covers groups and grants.

## Download through the API

Every dataset can be read through the Data Access API, so scripts and notebooks can fetch the same data. The **Use** tab shows the dataset UUID, the data endpoint for your site and a sample `curl` command.

1. Get credentials the service accepts. The steps here use a Kerberos ticket from `kinit`. [Call the ACS APIs](../access/call-the-apis.md) shows how to set up `kinit` for your realm, and how to use a Keycloak token instead.

   ```bash
   kinit alice@ACS.EXAMPLE.COM
   ```

2. List the datasets you may read, with their names:

   ```bash
   curl --negotiate -u : "https://data-access.acs.example.com/v1/metadata?include=name,from,to"
   ```

   Check: you get a JSON array of objects with `uuid` and `name`.

3. Download one dataset. For a dataset with no time window, send `from` and `to` in the body:

   ```bash
   curl --negotiate -u : \
     -X POST \
     -H "Content-Type: application/json" \
     -d '{"from": "2026-01-01T00:00:00Z", "to": "2026-01-02T00:00:00Z"}' \
     -o dataset.csv \
     "https://data-access.acs.example.com/v1/data/<dataset UUID>"
   ```

   For a dataset with its own window, send `{}` as the body. To fetch only some metrics, add `"metrics": ["Axes/X/Position"]` to the body.

   Check: `dataset.csv` starts with the header row `device,metric,timestamp,value,unit,path,device_uuid,instance_uuid,schema_uuid,type`.

4. To get the same data as Parquet, ask for it in the `Accept` header:

   ```bash
   curl --negotiate -u : \
     -X POST \
     -H "Accept: application/vnd.apache.parquet" \
     -H "Content-Type: application/json" \
     -d '{"from": "2026-01-01T00:00:00Z", "to": "2026-01-02T00:00:00Z"}' \
     -o dataset.parquet \
     "https://data-access.acs.example.com/v1/data/<dataset UUID>"
   ```

   Check: `dataset.parquet` starts with the four bytes `PAR1`, which `head -c 4 dataset.parquet` shows.

A device's default dataset has a UUID that follows from the device's UUID (the UUIDv5 of the device UUID in the namespace `21892bf2-0d9d-4496-a84e-37ff1829b94c`), so a script that knows a device UUID can read its data without a lookup.

## Limits

- A download needs a time window, from the dataset or from the request.
- A request can name at most 100 metrics.
- Charts in the Data Explorer and on dataset pages are limited to 500 devices and 50 metrics a request, and to 14 days of point counts at steps under one hour. The [limits and errors](../../services/data-access.md#limits-and-errors) table has the rest.
- Day and week steps on the timelines start at UK midnight (`Europe/London`) on every site.
- A dataset has no data from before its devices were on the UNS.

## Next steps

- [Data Access reference](../../services/data-access.md), for every route, permission and error.
- [Briefcase exporter](../../services/briefcase.md), to package a dataset for sharing outside ACS.
- [i3X](../../services/i3x.md), to read live values and history of the same devices.

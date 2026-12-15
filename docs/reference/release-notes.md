# Release notes

This page holds the notes for ACS v7.20.0 and earlier releases. From v7.21.0, the notes for each release are on its entry on the [GitHub releases page](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases), and this page is not updated.

ACS releases are listed newest first, with the user-visible changes in each. Before you upgrade, read the notes for every version after the one you run, up to the one you are installing, because some of them ask you to act before or after the upgrade. To upgrade an installation, follow [Upgrade ACS](../guides/operate/upgrade.md).

## Versions on this page

A release that is not in this table has no notes on this page. Every release has an entry on the [GitHub releases page](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases), which summarises it or lists the pull requests it contains.

Some entries for v6.12.0 to v6.18.0 were updated after their release, to use later permission, role and button names and to add later changes to the dataset roles, so one of those entries can describe more than that release contained.

| Version | Released |
|---|---|
| [v7.20.0](#v7200) | 9 December 2026 |
| [v7.19.1](#v7191) | 9 December 2026 |
| [v7.16.0](#v7160) | 8 December 2026 |
| [v7.13.0](#v7130) | 3 December 2026 |
| [v7.12.0](#v7120) | 2 December 2026 |
| [v7.7.0](#v770) | 25 November 2026 |
| [v7.6.0](#v760) | 25 November 2026 |
| [v7.5.0](#v750) | 24 November 2026 |
| [v7.1.0](#v710) | 19 November 2026 |
| [v7.0.2](#v702) | 19 November 2026 |
| [v7.0.0](#v700) | 18 November 2026 |
| [v6.24.2](#v6242) | 16 November 2026 |
| [v6.24.0](#v6240) | 12 November 2026 |
| [v6.22.0](#v6220) | 11 November 2026 |
| [v6.21.0](#v6210) | 11 November 2026 |
| [v6.20.0](#v6200) | 10 November 2026 |
| [v6.19.0](#v6190) | 5 November 2026 |
| [v6.18.1](#v6181) | 4 November 2026 |
| [v6.18.0](#v6180) | 4 November 2026 |
| [v6.17.0](#v6170) | 4 November 2026 |
| [v6.16.0](#v6160) | 3 November 2026 |
| [v6.14.0](#v6140) | 22 October 2026 |
| [v6.13.0](#v6130) | 16 October 2026 |
| [v6.12.0](#v6120) | 8 October 2026 |
| [v6.11.2](#v6112) | 8 October 2026 |
| [v6.11.0](#v6110) | 6 October 2026 |
| [v6.6.0](#v660) | 6 August 2026 |
| [v6.5.0](#v650) | 4 August 2026 |
| [v6.4.0](#v640) | 30 July 2026 |
| [v6.3.0](#v630) | 27 July 2026 |
| [v6.1.4](#v614) | 23 July 2026 |
| [v6.1.3](#v613) | 23 July 2026 |
| [v6.1.2](#v612) | 21 July 2026 |
| [v6.1.1](#v611) | 21 July 2026 |
| [v6.1.0](#v610) | 21 July 2026 |
| [v6.0.0](#v600) | 21 July 2026 |
| [v5.0.0 to v5.1.0](#v5x) | 9 March 2026 to 9 April 2026 |
| [v4.0.0 to v4.5.0](#v4x) | 7 May 2025 to 3 March 2026 |
| [v3.4.0](#v340) | 17 October 2024 |
| [v3.1.0](#v310) | 3 July 2024 |
| [v3.0.0](#v300) | 2 April 2024 |

## v7.20.0

### An upgrade restarts only the services it changes

Since v7.18.0 the MQTT broker, the KDC, acs-ingest, the monitor and the Edge Agents have used content tags, so an upgrade that didn't change them left them running. Every other ACS service still restarted on every upgrade. Those restarts cost more than a few seconds of each service: the Directory, for one, forgets which Sparkplug nodes it has seen, so after each restart it asks every node to rebirth, and nodes resend their full metric lists for about 15 minutes. Now every ACS service image has a content tag, including Auth, ConfigDB, the Directory, Command Escalation, Files, Git, Data Access, i3X, the Admin and Keycloak.

- **If you copy ACS images into your own registry by release tag**, copy the `src-*` tags of every ACS image, or set `acs.contentTags: false`. Before, only some images had them.
- The first upgrade to this release restarts these services once more, as their images move to content tags.
- The Admin now reads the installed release number from a ConfigMap, because its own image can be older than the release. Kubernetes updates the number within a minute or so of an upgrade.
- Service setup still restarts Keycloak on every upgrade.

## v7.19.1

### The MQTT broker stays up on upgrades where Auth lists a principal with no ACL

Since v7.18.0 an upgrade restarts the MQTT broker only when the permissions it gives its clients have changed. Service setup checks this by reading every principal's ACL from Auth. On an install where Auth lists a principal it holds no ACL for, that read failed, so service setup restarted the broker on every upgrade, and every MQTT client lost about a minute of data while they all reconnected. Service setup now counts such a principal as having an empty ACL, because the broker can give it no topics. The first upgrade to this release still restarts the broker once, to store the fingerprint.

## v7.16.0

### The Data Explorer lists datasets again, and finds the datasets of a device

The Data Explorer has three views. **Hierarchy** is unchanged. **Datasets** is a table of every dataset again, with its search box, kind tabs, **Me** filter, **Compare**, **Save as process**, **Save as part** and **Download**. The timeline of equipment and runs moves to a new **Timeline** view.

- **Includes device** on the **Datasets** view lists every dataset that reads a device: its default dataset, datasets of some of its metrics, and every dataset, equipment, run, process and part that holds one of them.
- In the **Hierarchy** view, hovering over a device shows a **Datasets that include** button beside **Manage access**, which opens the **Datasets** view with that device chosen.
- The **Timeline** view no longer lists devices that are in no equipment under an **Other devices** heading. Those devices are in the **Hierarchy** view, under their ISA-95 place. Before, a device that was in some equipment showed only under that equipment, so its ISA-95 place could seem to be missing.
- A dataset of some of a device's metrics now counts that device on the timeline's **Ongoing** band, which said **0 devices** before.

Old `/datasets?view=timeline` links open the **Timeline** view, and `/datasets?view=list` links open the **Datasets** view.

## v7.13.0

### i3X history reads are bounded

An i3X history request no longer makes InfluxDB hold the whole range in memory. Each `POST /v1/objects/history` request returns at most 10,000 values per element, the earliest in its range, in time order across all of a metric's series. A request that a limit cuts short gets HTTP 206 and a `responseDetail` that says how to read the rest. `i3x.history.maxValues` changes the limit, and `i3x.history.maxRangeMs` caps the time range one request reads, which is off by default.

### The Admin menu groups its pages into Data and Configuration

The **Data** group in the Admin menu now holds every page for looking at data: **Data Explorer**, **Visualiser**, **Live Activity** and **Alerts**. A new **Configuration** group holds **Schemas**, **ISA-95** and **Units**. Before, Explorer, Visualiser, Live Activity and Alerts were in a **Monitor** group, and Datasets sat beside Schemas, ISA-95 and Units in the Data group. The regrouping does not change who can open each page, apart from the Data Explorer and Live Activity, which the next two entries cover. A group appears only when you can open a page in it.

### The Explorer and Datasets pages are one Data Explorer

The Admin's **Explorer** and **Datasets** pages are now one page, **Data > Data Explorer**, which anyone who could open either page can open. The page opens on the **Hierarchy** view, which lists the ISA-95 levels, devices, components and metrics as the Explorer did. Beside each row, a timeline shows when data arrived, numeric metrics draw a line, and text metrics draw a coloured band for each value. The **Datasets** view is the timeline of datasets, equipment and devices that the Datasets page opened on, and the dataset pages work as before.

- Select a row's name to open the row in the Data view. Each metric there can be opened large, with its live value and its history, which the Admin reads at full resolution from i3X when the view holds at most 200,000 values.
- Tick a row's checkbox to pin the metrics under it. Pinned metrics chart in full detail and then live from i3X, and **Open in Data view** shows them in a sheet over the tree.
- Drag across the timeline of some rows to make a dataset of their devices over that time.
- Press ⌘K (Ctrl K on Windows and Linux), or select the search box in the top bar, to search the hierarchy from any page.

Old `/explorer` and `/datasets` links open the matching place in the Data Explorer. A device's default dataset opens from the device's name in the **Datasets** view, and **Build dataset** is on the device's page under **Edge**.

Kiosk mode is removed, with its page, the **Kiosk** button on the Datasets page, and the kiosk link and QR code on an equipment dataset's page. The Admin can no longer start a recording on equipment, and an equipment dataset's page lists only past recordings. The **List** view of datasets, the search box above the Datasets timeline and the "No data since" notes on device lanes are also removed.

### Live Activity reads from i3X, as cards or a table

**Live Activity** now reads devices and their values from i3X, so it shows each person only the devices they may read. The page appears for anyone who may read a device in i3X. Before, it showed one tile per Sparkplug topic and needed permission to read the whole Sparkplug namespace. A toggle at the top switches between two views. **Cards** gives each device a card with its status, its rate and a ten-minute sparkline, and **Table** gives each device a row, with a live stream of updates beside the table. i3X holds only devices that have an ISA-95 placement, and only their device data, so node data and BIRTH, DEATH and CMD messages no longer appear on the page.

### Live Activity graphs the message rate, and the Admin has a dark mode

In the **Table** view of **Live Activity**, a **Message rate by site** card above the live stream graphs the updates a minute over the last ten minutes, with one band for each site. Under the graph, a row for each site gives its rate and its share, and selecting a row picks that site as its chip does.

The **Dark mode** button at the foot of the menu rail switches the Admin to dark colours, and the browser remembers the choice. The menu, the header and Live Activity are fully dark, and other pages are only partly dark so far.

The address can set the Admin up for a wall display. `fullscreen=true` and `theme=dark` work on every page. On Live Activity, `view` (`cards` or `table`), `stream` (`shown` or `hidden`), `site` and `flash=off` set the page up, and `controls=hidden` hides the bar of site chips and buttons, for example `#/activity?view=table&controls=hidden&fullscreen=true&theme=dark`.

### InfluxDB refuses a query that would use too much memory

The chart now sets InfluxDB's own query limits in the `influxdb2.env` value, so one heavy query fails with an error instead of running its node out of memory. Each Flux query may use 512 MiB and all Flux queries together 1.5 GiB, with ten Flux queries running at once and up to 100 waiting. An InfluxQL `SELECT`, which Data Access and Grafana use, may read 100 million points.

**Check before the upgrade.** If your values set `influxdb2.env`, copy the new entries from the chart's `values.yaml` into your list, because your list replaces the chart's list instead of adding to it.

### Data Access can return the value before a series window

`POST v1/series` accepts `"prior": true` on a device request. Data Access then also returns, on each metric with a mean, the newest raw point from up to 30 days before `from`, as `prior: [time, value]`, or `null` when there is none. A dataset request with `prior` is refused, because the dataset's windows decide what the request may read. The Admin's charts use `prior` to start each line at the window's left edge. Against an older Data Access, which ignores the field, the lines start at the first point in the window.

### A fresh install no longer fails in service setup

Service setup no longer stops at the step that seeds the engineering unit vocabulary on a new install. Since v7.5.0 the step read the schemas before the Schema application existed, and the service client failed on the missing application. `get_all_configs` in `@amrc-factoryplus/service-client` now returns `undefined` for an application that does not exist, as `list_configs` does.

### The Admin no longer stops on an old sign-in reply

Opening the Admin from an address the browser had saved from an earlier sign-in sometimes stopped on "The sign-in reply did not match this tab's request." until you pressed **Sign in**. The Admin now ignores an old reply once and starts a new sign-in, so you arrive signed in.

### Upgrading: rename `poll_interval` to `poll_int` in Edge Agent values

The edge-agent chart now sets the Edge Agent's `POLL_INT` from the `poll_int` value, which defaults to 10. `POLL_INT` is the number of seconds between the agent's retries while it cannot fetch its identity or configuration. Before, the chart read `poll_interval`, which the chart's own values did not set, so the agent used its built-in default of 30 seconds.

**Check before the upgrade.** If you set `poll_interval` in the values of an Edge Agent, rename it to `poll_int`, because the chart no longer reads `poll_interval`.

### The Let's Encrypt certificate covers User Admin and the MetaDB

With `acs.letsEncrypt.enabled`, the certificate the chart requests now lists `user-admin.<baseUrl>` while `userAdmin.enabled` is on, and `metadb.<baseUrl>` while `metadb.enabled` is on. The certificate no longer lists `data.<baseUrl>`, which no route serves, so that name no longer needs a DNS record. If you added `user-admin.<baseUrl>` to `acs.letsEncrypt.additionalDnsNames`, you can take it out.

Every name on the certificate must pass the HTTP-01 challenge. If you run the MetaDB with Let's Encrypt, check before the upgrade that `metadb.<baseUrl>` has a public DNS record, which a wildcard record covers.

### The ISA-95 page can create the first Enterprise

On a fresh install, the **Enterprise** buttons on the **ISA-95** page now open a name field for the first Enterprise. Before, the buttons did nothing while the hierarchy was empty. The Admin creates a device only under an Enterprise, so a new install could not create devices until someone made an ISA-95 Enterprise object in the ConfigDB by hand.

### New connections start on the JSON payload format

The Admin's new-connection dialog now starts **Payload Format** on **JSON**, which most drivers send. Before, the dialog started on **Defined by Protocol**, which the Edge Agent cannot decode, so a new connection gave no data until someone changed the setting. Drivers that send raw bytes, such as Modbus and Test, still need **Buffer**. An existing connection with no stored format still opens on **Defined by Protocol**, so saving it does not change what it publishes.

### The Admin addresses devices by the ID the Edge Agent publishes

The Edge Agent publishes each device under the device's name, unchanged. The **Sparkplug Device ID** on the device page, the rebirth button in a node's device list, the cassette deck addresses and the device list in the Data Explorer's **Datasets** view now use that name too. Before, they used a copy of the name made when the device was created, title-cased and with spaces changed to underscores. For a device named `press 1` they used `Press_1`, which the Edge Agent never published, so the rebirth button did not reach the device.

### Correct form hints for the BACnet and RTDE drivers

The BACnet connection form now asks for an **Object Address** such as `2,1`, made of the object type, the instance and an optional property that defaults to 85 (Present Value), and a **JSON Path** such as `$.value`. Before, the form asked for a device ID and an object ID such as `analog-value:1`, which the driver does not read.

The RTDE form's port hint now names the primary (30001) and secondary (30002) client interfaces, which the driver reads, and says that 30003 and 30004 do not work. Before, the hint named the wrong interface for each port and recommended 30004, the RTDE port, whose format the driver cannot read.

### Unreleased drivers are tagged Hidden, not Retired

In the connection dialog, a hidden driver that has an image, such as **Test (Rust)**, is now tagged **Hidden**, because it has not been released yet. Hidden built-in drivers, which are retired, are still tagged **Retired**.

### Python drivers reconnect after 5 seconds

A driver built on `lib/py-edge-driver` now waits 5 seconds by default before it reconnects to its device, as the JavaScript and Rust libraries do. Before, the default `reconnect_delay` of 500 went to `asyncio.sleep`, which takes seconds, so the driver waited more than 8 minutes after a device dropped.

### Git pull entries without credentials work

The Git server now treats a pull entry with no `auth` object as a public repository. Before, one such entry stopped automatic pulls for every repository, so every pull entry needed `auth: {}`.

### Requests that hung now get an answer

The Directory's `GET` and `PUT` routes for `/v1/service/<uuid>/advertisment` and `/v1/service/<uuid>/advertisment/<owner>` now answer `403`, and the Git server answers `404` to `GET /v1/status/<uuid>` for a repository it does not know. Before, these requests got no answer until the client timed out.

### Local builds work without setting `base_version`

For contributors: `make` now builds service images on the same base image versions as CI, `v4.1.0` for JavaScript and PostgreSQL services and `v1.0.0` for Elixir services. Before, `base_version` defaulted to the latest ACS tag, which names no base image, so a local build failed unless `config.mk` set `base_version`.

## v7.12.0

### Switching recording off now keeps a metric out of both historians

A metric with **Record** switched off in its device's origin map, and
every metric of a device with **Allow historian writes** switched off, is
no longer written by the UNS historian. Before, only the Sparkplug
historian left these metrics out. The UNS historian wrote them to the
`uns` bucket, which is the bucket i3X and **UNS device** datasets read,
so switching recording off did not stop a metric being stored.

The metric is still published, and its live value is on Sparkplug and
on the UNS as before. Only the history stops.

**Check before the upgrade.** After the upgrade, a metric with
recording off gets no new history in either bucket. If people read the
history of such a metric through i3X today, switch **Record** on for it
before you upgrade. To find these metrics, open a device in the Admin UI and
look for metrics with **Record** off. A metric added to an Edge Agent
configuration by hand, with no `recordToDB` field on its tag, counts as
off.

Nothing is deleted. Points the UNS historian already wrote for these
metrics stay in the `uns` bucket.

## v7.7.0

### Dataset access follows the ISA-95 hierarchy

A **Device data** grant, or a **Build datasets from device** grant, on
an ISA-95 level (an Enterprise, Site, Area, Work Center or Work Unit)
now lets people build datasets from every device placed at or under
that level, including devices placed there later. Before, Data Access
used only grants on the device itself, so a grant on a level gave i3X
access and no datasets. A large site needed one grant per device.
i3X already worked this way, so both halves of **Device data** now
reach the same devices.

The **Manage access** dialog on the ISA-95 page now offers **Build
datasets from it**. On a device, the dialog no longer greys the option
out when a level above the device is chosen.

**Check after the upgrade.** Anyone who already holds **Device data**
on an ISA-95 level gains dataset access to the devices under it. Until
now that grant gave them i3X only. Look at the **Manage access** lists
on the ISA-95 page if that is not what you want.

The v7.6.0 note below says to give **Device data** "from **Manage
access** on the device or ISA-95 page". On v7.6.0 itself only the
device page works for datasets.

## v7.6.0

### Datasets of deleted devices are kept but hidden

Data Access makes a default dataset for every placed device. When the
device is deleted, its default dataset stays, so its history can still
be read. The admin UI no longer lists the dataset anywhere: the dataset
list, search, the timeline and the pickers leave it out. A link to the
dataset still opens it, with a note that its device has been deleted. Data
Access marks these datasets with `device_deleted: true` in its metadata
answers, and `GET v1/metadata?include=device_deleted` asks for it.

### Upgrading: the Dataset maker role is gone

**Dataset maker** used to hold **Build datasets from device** and
**Read i3X objects** on every device. The role could also read every
dataset, including every device's default dataset. Putting someone in the
role gave them every device's data, so a per-device **Device data**
grant limited nothing. Giving someone **Device data** also wasn't
enough on its own: they needed the role as well before they could make
a dataset.

**Device data** on a device is now all anyone needs to make datasets
from it. Data Access lets a person create a dataset when they hold the
permission on everything it reads: **Build datasets from device** on
its devices, **Include in union** on the datasets it combines, and
**Use for session** on a session's source. Every account can read,
use, change and delete the datasets it made, and no others unless they
are shared with it. **Use for sessions** on the Share card is now
enough for the other person to make session datasets, so the card no
longer offers a separate session-making grant. **Manage access** no
longer offers to make someone a Dataset maker.

Service setup deletes the Dataset maker role and its grants. **Dataset
manager** is unchanged and still reaches every device and dataset.

**What you must do.** After the upgrade, a former Dataset maker sees in
the dataset builder only the devices they hold **Device data** on.
Give them **Device data** on each device they need, from **Manage
access** on the device or ISA-95 page, or make them a Dataset manager.
Their own datasets keep working. A dataset they did not create,
including one made before Data Access recorded owners, needs a share.

**Fixed: everyone can read both the ISA-95 vocabulary and engineering
units.** Two service-setup files each granted every account read
access to one vocabulary. Loading either file removed the other's
grant, so after each run only one of the two was readable by people
who are not administrators. All grants to every account now live in
one file.

### The admin UI signs in through Keycloak

When ACS deploys Keycloak (`openid.enabled`, the default), the admin UI
now signs people in on the Keycloak sign-in page instead of its own
username and password form, and never sees or keeps the password.
Closing a tab no longer signs you out: a reload or a new tab returns
from Keycloak without asking again for as long as the Keycloak session
lasts. The Keycloak session lasts 30 minutes idle and 10 hours in all
by default. The sign-in page now has a "Remember me" box that stretches
the session to 7 days idle and 30 days in all. `openid.rememberMe` in `values.yaml` sets
those lengths, or turns the box off. Signing out of the admin UI also
signs you out of Grafana and the visualiser.

Sites with Keycloak turned off keep the admin UI's own form, which
since the previous release keeps its sign-in details only until the
tab closes.

**Upgrading.** Nothing to do. Service setup creates a public Keycloak
client called `admin`. Every service must be able to resolve the
`openid.<acs-base>` host name from inside the cluster, because the
services fetch Keycloak's keys from it. If a service logs "Auth
unavailable: OIDC discovery failed", fix the cluster's DNS for that
name. The services' notify websockets now accept a Keycloak token, so
an older admin UI or client keeps working against new services. The
User Admin service, which creates users from the Access Control page,
accepts Keycloak tokens too, and fetches Keycloak's keys the same way.
Service setup lets each Keycloak client it manages send people back to
any page under its own address after signing out, so the admin UI's
Logout and the visualiser's sign-out return to the page you were on.

The admin UI lives at `admin.<acs-base>`. The bare `<acs-base>` now
redirects there, so there is one address with one sign-in. Before, each address kept its
own sign-in, and signing out on one left the other signed in.

### Upgrades no longer fail when the KDC is restarting

The ConfigDB backup that runs before every upgrade signs in to Kerberos
first. If the KDC was restarting at that moment, the backup gave up at
once, which stopped the whole upgrade with "pre-upgrade hooks failed".
The backup now waits for the KDC, as the services do, and tries up to
three times.

### Devices show online again after the Directory restarts

When the Directory sees data from a device it has no birth for, it
waits a few seconds and then asks the device's edge node to send its
birth again. The Directory used to wait inside the queue it handles
every MQTT message with, one at a time, so on a site with a few hundred
devices a restart of the Directory filled that queue with waits. The
births the nodes sent back sat behind the waits and were never
recorded. The admin UI showed those devices offline until the Directory
caught up, which could take hours or never happen. The wait now runs outside the queue,
and each edge node is asked at most once a minute.

### Scan a device for its addresses (Edge Scout)

The origin map editor has a new **Addresses** panel, and
[Scan a device for addresses](../guides/edge/scan-device-addresses.md)
describes how to use it. Press **Scan**
and the device's driver lists the addresses the device offers, so you
can pick them for metrics instead of typing them, map many at once,
and see what changed on the device since the last scan. OPC UA scans
browse the server's address space, and MQTT scans listen to the broker
for a few seconds and list the topics and JSON fields they hear. Data
collection carries on during a scan, and nothing changes in the origin
map until you press Save.

- **Values.** Every value in the tree shows its reading from the scan,
  in grey. A **Live values** switch reads the values on screen from the
  device every 5 seconds instead, after a warning, and stops on its own
  when the panel closes or the tab is hidden. The values go to a new
  ConfigDB app that only administrators read, never to Sparkplug.
  `SCOUT_READ_INTERVAL_MS` on the Edge Agent sets the rate, which can
  be no faster than once every 2 seconds. OPC UA, MQTT and the simulator read live
  values, and the switch is disabled for other drivers.
- **Who can scan.** Only administrators, through a new "Scan device
  addresses" permission in the command escalation group, which
  administrators already hold. No grant is needed.
- **What scanning needs.** service-setup creates the permission, the Edge
  Agent's grants, a ConfigDB app for each connection's scan status and
  a class for stored scans during the upgrade. The Edge Agent and the
  drivers must be from this release: an older Edge Agent shows "This
  Edge Agent can't scan", and a driver built on an older driver
  library shows "This driver was built before scouting". Drivers from
  this release still work with older Edge Agents, which never offer
  scanning.
- **Which drivers scan.** OPC UA, MQTT and the simulator, plus the two
  test drivers. Every other driver in ACS, which is Modbus, ADS,
  BACnet, FTP, Pathfindr, RTDE, Open Protocol, TP-Link smart plug,
  REST, UDP and FOCAS, says it cannot list its addresses. These drivers
  can say so because the JavaScript drivers are now built on the driver
  library in the same release, as the Rust drivers already were. The
  [Edge Scout driver notes](../guides/edge/scan-device-addresses-driver-notes.md)
  say what each driver's scan lists.
- **Scans are stored in the Files service,** which gains a `DELETE
  /v1/file/:uuid` route and a "Delete" permission. Each connection
  keeps its last two scans, and service-setup removes stored scans
  nothing refers to on each upgrade.
- **Load on the Edge Agent.** Live data comes first. The Edge Agent
  works on a scan only with CPU it can spare, and drivers wait for it
  to catch up, so a scan on a busy Edge Agent takes longer instead of
  delaying data. A 50,000-address scan on an agent held to the chart's
  100m CPU took about 21 seconds and left data latency unchanged.
  Memory stays well inside the limit.
- **Driver custom UIs** can use version 2 of the
  [driver-supplied configuration UI contract](../development/driver-custom-ui.md#contract-version-2-edge-scout)
  to open the address picker.
- **Driver authors** can add scanning to a JS, Python or Rust driver by
  following [Adding scouting to a driver](../development/edge-scout-for-drivers.md).

## v7.5.0

### Upgrading: engineering units come from a vocabulary

Metrics keep their `Eng_Unit` strings. A new vocabulary of
[engineering units](../services/engineering-units.md) in ConfigDB now
says which unit each string means, and i3X reports that unit.

- **service-setup fills the vocabulary during the upgrade.** Every
  `Eng_Unit` in an origin map or a schema default that is a recognised
  way of writing a UNECE unit becomes a unit, written the way your
  metrics write it, with the OPC UA name as an alias (`kWh`, alias
  `kW·h`). An empty vocabulary also gets about 60 common units. Origin
  maps and schemas are not changed. The step logs each string it did
  not recognise, with how many metrics use it.
- **Review the strings that were not recognised.** The Admin UI has
  a new **Units** page. Its **Not in the vocabulary** tab lists them, so
  add each as a unit or an alias, or fix the metrics that use a wrong
  one. Changing a metric's unit starts a new series for it in
  InfluxDB, so add spellings as aliases rather than rewriting them.
- **i3X reports units.** An object's metadata has `engUnit`, the UNECE
  code of the unit, when its `Eng_Unit` means one, and
  `system.Eng_Unit`, the string as configured.
- **The i3X database is rebuilt on first start** after the upgrade,
  because its schema changed, so every metric gets its unit.
- **Units are chosen from the vocabulary.** The unit fields in the
  origin map editor and the schema editor are pickers. A metric whose
  unit is not in the vocabulary keeps it until you choose another. An
  origin map CSV import refuses units the vocabulary does not have,
  apart from ones the device already uses.

## v7.1.0

### Gateway Depot: provision a cell gateway from the Admin UI

A new service, the [Gateway Depot](../services/gateway-depot.md),
turns a blank PC into a cell gateway without anyone typing on the
gateway. Download the depot USB stick from the Gateway Depot page of
the Admin UI, boot the PC from it, and the PC appears on that page.
Approve the PC there, and it installs Ubuntu Server, sets up its network
and firewall, and installs K3s. Onboard the PC from the same page and it
joins Factory+ as an edge cluster. A gateway can also join the cluster
of another gateway, or replace one whose hardware has died.

**Before you upgrade:** the depot is on by default, and it adds a host,
`gateway-depot.<acs.baseUrl>`, which the gateways call. If your DNS has
no wildcard record for the ACS base URL, add a record for that host
before you upgrade, or set `gatewayDepot.enabled` to `false`. With Let's
Encrypt, a host with no DNS record stops the whole certificate from
renewing.

The depot builds its USB stick in the cluster, which adds a 10Gi volume
and a Job that downloads the Ubuntu Server image from
`releases.ubuntu.com`. On a cluster with no internet access, set
`gatewayDepot.stick.ubuntuIsoUrl` to a mirror, or set
`gatewayDepot.stick.enabled` to `false` and build the stick by hand.

People need the new **Provision gateways** permission to use the
depot, and administrators hold it.

### Edge clusters can be bootstrapped without an administrator's password

The cluster manager can now issue a one-time
[enrolment token](../guides/edge/add-an-edge-cluster.md#enrolment-tokens)
for an edge cluster. Run the bootstrap script with `ACS_ENROL_TOKEN` set to the
token and it asks no questions. A token is good for one cluster, expires
after 30 minutes, and can do nothing except create that cluster's two
accounts. The bootstrap script still works as before without a token.

Enrolment tokens add three lines to the KDC's ACL, and the KDC restarts
during the upgrade to load them.

### The edge management images are built for arm64

`acs-krb-keys-operator`, `acs-edge-sync` and `acs-monitor` are now built
for arm64 as well as amd64, so an edge cluster can run on arm64
hardware.

## v7.0.2

### OPC UA metrics can read one element of an array

An OPC UA address can end in an index to read part of an array node,
so a metric no longer has to take the whole array. `ns=2;s=Line1/Temps[3]`
reads element 3 and publishes it as a single value, which a Double or
Int32 metric can use. `[2:5]` reads elements 2 to 5 as an array, and
`[1,2]` reads one element of a two-dimensional array. A write to such
an address writes that element only. Many PLCs already name each array
element as a node of its own, such as `ns=3;s="DB"."arr"[3]`, so the
driver tries the address as that node first, and existing addresses
read what they read before. An index outside the array gets no data
and one line in the driver's log, and the device's other metrics carry
on.

## v7.0.0

### Before you upgrade: version 7 removes the Edge Agent's built-in REST, MQTT, OPC UA and UDP connections

The release with this change is a major release, ACS version 7. Read
this section before upgrading a production installation. The move to
split drivers is one way: there is no setting that moves a connection back, and
going back to version 6 after upgrading is not supported.
Some sites must act straight after the upgrade, or some devices have no
data until they do.

**What changes.** An Edge Agent reads devices either with code built
into the Edge Agent or with a separate small program, a split driver,
that runs in its own container beside it. Version 7 removes the
built-in REST, MQTT, OPC UA and UDP connections. On upgrade, every Edge
Agent connection that used one moves by itself to its split driver,
`edge-rest`, `edge-mqtt`, `edge-opcua` or `edge-udp`. Each connection
keeps its details (TLS, usernames and passwords, MQTT client ids, OPC
UA security settings), devices and addresses. REST, MQTT and UDP
devices publish the same data. OPC UA devices publish the same data
too, with the exceptions under "What a site with OPC UA connections
must know" below. Each Edge Agent with one of these connections
restarts once or twice in the minutes after the upgrade, as the new
containers are added, so those devices have no data for that time. The
Admin offers one driver per protocol for new connections: "REST",
"MQTT", "OPC-UA" and "UDP".

**Before you upgrade.** [Upgrade to ACS 7](../guides/operate/upgrade-to-v7.md#before-you-upgrade)
has these checks with the commands for each, and [Upgrade ACS](../guides/operate/upgrade.md)
has the steps for running any upgrade.

1. **Find out whether your site has its own edge chart changes.**
   Signing in as the ACS admin user when asked, run
   `git ls-remote https://git.<your ACS domain>/git/shared/helm refs/heads/main refs/heads/acs`.
   If both lines show the same commit hash, the upgrade moves your edge
   clusters to the new charts by itself. If they differ, your site has
   committed its own changes to `main`, and your edge clusters keep
   running version 6 after the upgrade until you merge `acs` into
   `main` (keeping your own changes) and push it. Choose one:
   - Merge as soon as the `service-setup` Job has finished. Until you
     do, every moved connection's devices have no data, because the
     version 6 charts can't start their split drivers.
   - Or set `serviceSetup.config.splitDrivers.REST: hold` (and `MQTT`,
     `OPCUA`, `UDP`) for this upgrade. Those connections stay on the
     built-in connections, which your version 6 Edge Agents still run,
     and the `service-setup` log has an `ERROR:` line each run counting
     them. When you merge, your Edge Agents start version 7, which can't
     run them, so straight after merging remove the `hold` settings and
     run the upgrade again: that run moves them. Use `hold`, not
     version 6's `null`: Helm 4.0 drops a null before service-setup sees
     it, and the connections would move.
2. **Check every edge cluster is fetching from the central cluster's git
   server.** One that can't keeps its old software, and its moved
   devices have no data until it can.
3. **Find Edge Agents that pin their own image** (`image.default` or
   `image.edgeAgent` with a `tag` or `registry` in the Edge Agent's
   Deployment). They keep that image and their built-in connections,
   which keep working, but they are not upgraded. You can switch such an
   agent over later, in one step: make any changes you planned for it,
   remove the pin from its Deployment, and run the upgrade again (or
   re-run the `service-setup` Job). That run moves its connections, and
   the agent restarts on this release's image with its sidecars.
4. **Find Edge Agents with no Edge Agent Deployment config.** ACS
   didn't deploy them, so they keep the image they were given, and the
   upgrade leaves their connections on the built-in drivers: on a
   version 6 image those keep working, on a version 7 image they get no
   data. No site should rely on this: check for such agents, and either
   give each a Deployment config or remove it before you upgrade.
   Compare the objects of the ConfigDB's Edge Agent config app
   (`aac6f843-cfee-4683-b121-6943bfdf9173`) with those of its Edge Agent
   Deployment app (`f2b9417a-ef7f-421f-b387-bb8183a48cdb`): an agent in
   the first and not the second with a REST, MQTT, OPC UA or UDP
   connection is one. Give it a Deployment config, and the next upgrade
   moves its connections. The `service-setup` log names each such
   connection in a line starting `ERROR: Connection`.
5. **Find UDP connections that would share a port.** Every built-in UDP
   connection uses port 50205, the only port the version 6 form allowed,
   and in version 7 the port opens on the edge host, which can open it
   once. List the UDP connections in the Admin with their Edge
   Agents. Where two could land on one host (two Edge Agents pinned to
   the same host, or one not pinned to a host in a cluster with several
   hosts), plan a new port for one of them and how to point its device
   at it. The upgrade gives the port to the first, and the other has no
   data until it has another port.
6. **Take a backup of the ConfigDB**, as before any major upgrade.
7. **Check `serviceSetup.config.splitDrivers` in your values.** Unset
   or `true` moves a protocol. `hold` holds it, as in step 1, and is
   only for Edge Agents still on version 6. `false` (version 6's move
   back) is refused with an `ERROR:` line and treated as unset.

**Check the move worked.** The move runs in the `split-drivers`
container of the `service-setup` Job, after `edge-helm-charts` has
published this release's edge charts, so it never moves a connection
before they are published. That container's log holds the move's own
lines and every `service-setup` log line about the move in this
section. Find the line starting `Split drivers:`. That line says how
many connections moved, how many were held back because their Edge
Agent pins its image or has no Deployment, how many moved without their
container because of a UDP port clash, and how many failed. The lines
above it name each connection. Act on every line starting `ERROR:`.

Each Edge Agent pod has a running
`driver-<name>` container for each of these connections, and their
devices are publishing again a few minutes after the upgrade. An Edge
Agent given a connection it can't run logs a line starting
`ERROR: Connection '<name>' was not started` and raises the alert
`Alerts/Connection/<name>` on its Node, and its other connections keep
running.

**If devices have no data after the upgrade**, fix forward:

- A `driver-<name>` container can't pull its image
  (`ImagePullBackOff`): your edge clusters didn't get the new charts.
  Merge `acs` into `main` in `shared/helm` and push it, as in step 1,
  and the data comes back within a few minutes with nothing else to do.
  A `hold` set now doesn't help: it holds connections that haven't
  moved, and moves none back.
- The `service-setup` log says a protocol `is 'hold'` and your Edge Agents
  run version 7: remove the setting and run the upgrade again.
- A UDP connection has no `driver-<name>` container, and the
  `service-setup` log has a line for it starting `ERROR: Connection`
  that names the connection with its port: give it another port in the
  Admin, save it, and point the device at the new port.
- The Edge Agent logs `was not started` for a connection: it is still
  on a built-in driver. Upgrade again so service-setup moves it, or open
  it in the Admin, pick its split driver and save it.

**Rolling back.** Going back to version 6 after upgrading to version 7
is not supported. Fix forward, as above.

**What you may notice afterwards.** A failing REST endpoint is logged
once until it recovers, rather than on every poll. One failing endpoint
no longer takes the other devices on the connection offline: they go
offline only when every endpoint has failed for a whole poll round, and
come back as soon as one answers. A request gives up after 25 seconds,
where the built-in connection waited for ever. Page counters in
addresses (such as `${1:_}`) now work. A write posts the value alone as
JSON, and shows as written only once the device accepts it.

For MQTT, the devices on a connection now go offline while the driver
can't reach its broker, or the broker refuses its username or
password, and come back when it reconnects, where the built-in
connection left them online with their last values. A write to an MQTT
metric publishes the value alone as text (`21.5`, `true`), where the
built-in connection built the message from the device's payload format
and the metric's path. A message larger than about 16 MB is dropped
with a warning. A topic that another device still reads stays
subscribed when a device is removed. Each message now passes through
the Edge Agent pod's internal broker. The Edge Agent uses about the
same CPU as with the built-in connection, and the driver container adds
1 to 3% of a core: see the CPU section of the split drivers page.

**What a site with OPC UA connections must know.** On an OPC UA
connection with more than one device, the built-in connection gave
the values of every device but the last to the last device's metrics,
or dropped them. The split driver gives each device its own values. So
after the upgrade, some OPC UA devices start publishing values they
never published before, and the last device on such a connection stops
publishing values that were never its own. Check the dashboards and
historian queries that read those devices. Other changes you may see:

- A DateTime metric publishes the date. The built-in connection
  published 0.
- The devices go offline while their OPC UA server can't be reached,
  and come back with a new birth certificate. The built-in connection
  left them online with their last values.
- Each moved connection's payload format changes from "Defined by
  Protocol" to JSON, and the path of every metric on it is removed.
  The built-in connection never read these paths, and some hold a
  unit typed into the wrong field. The Admin keeps them in the
  device's origin map, and the form hides the path field for OPC UA.
  Two metrics that read the same node keep getting its value after
  their paths are removed (see the next paragraph).
- A device with no addressed metrics no longer stops the Edge Agent.
  The built-in connection crashed the whole agent on one. The split
  driver births it and carries on.
- A device sends one data message for each batch of values from its
  server, as the built-in connection did, but each value reaches the
  broker about 12 ms later (16 ms at worst in testing), because the
  Edge Agent waits 10 ms to gather the batch. Timestamps don't change.
  `DRIVER_DATA_WAIT_MS` in the Edge Agent's environment sets the wait.
- A write shows as written only once the server accepts it.
- A secured server already accepts a new client certificate from every
  new Edge Agent pod, because the built-in connection made one each
  time. The server accepts the split driver's certificate in the same
  way. For a server that has to be told to trust each client, the
  driver logs its certificate's SHA-1 thumbprint and file when it
  starts. When the server refuses the connection, the driver logs that
  the server may not trust its certificate, and the Edge Agent reports
  the refusal as `AUTH` rather than `CONN`.
- A server that comes back with a new certificate (renewed,
  reinstalled or replaced) is connected to again without restarting
  the Edge Agent, within about a minute of it coming back.

**Metrics that read the same address and path all get its value.** On
any connection, the Edge Agent used to update only the last of several
metrics on one device with the same address and path, so the others
never published a value. Each of them now publishes the value it reads.
Such metrics start publishing after the upgrade, typically duplicates
of another metric under a second name, so a dashboard or historian
query that reads one of them may see data for the first time.

**What a site with a UDP device must know.** A moved UDP connection's
port now opens on the edge host its Edge Agent runs on, so a device on
the plant network can send to that host's address, which it could not
do with the built-in connection. Because the port opens on the host,
the port must be free on the host and allowed through the host's
firewall. The upgrade does
not check that an Edge Agent with a UDP connection is pinned to a host,
so on a cluster with more than one host, pin it with **Move** on the
node's page before you point a device outside the cluster at it.
[Connect a UDP device](../guides/edge/connect-udp-devices.md) gives the
address to send to, the firewall rules and the host's receive buffer.

[Upgrade to ACS 7](../guides/operate/upgrade-to-v7.md) has the full
detail of the move.

### Keycloak starts faster and is no longer restarted during startup

Keycloak used to rebuild itself every time its pod started, which took a
minute or more of CPU before it could answer. On a busy node the
rebuild ran past the liveness probe, so Kubernetes killed Keycloak and
it started again, sometimes more than once. The `acs-keycloak` image
now does that build when the image is made, and the chart starts
Keycloak with `start --optimized`.
The chart also gives Keycloak a startup probe that allows 15 minutes to
start before the liveness probe counts.

Nothing changes for a site using the `acs-keycloak` image. A site that
sets `openid.image` to its own Keycloak image must build it `FROM` the
`acs-keycloak` image, or run `kc.sh build --db=postgres
--health-enabled=true` in its own Dockerfile, or Keycloak will not start.

## v6.24.2

### Dataset downloads give the right instance for every metric

The `instance_uuid` column of a dataset download named the device for
any metric that sits exactly one object inside it, such as
`Circuits/TP_100/Current` where `TP_100` has an `Instance_UUID`. The
column now names that object, as `GET v1/metadata/:uuid/contents`
already did. `schema_uuid` is corrected in the same way. The error affected many
metrics of a download from the UNS bucket, and the metrics of a
top-level folder in a download from the `default` bucket.

The fix is in how Data Access reads the stored data, so downloads of
old data are corrected too. Nothing is rewritten in InfluxDB, and
there is nothing to do when you upgrade. A client that matched rows on
`instance_uuid` and saw no readings for these metrics will now see
them. A client that relied on the device's UUID in that column for
these metrics should use `device_uuid`.

## v6.24.0

### Dataset time windows include the start and exclude the end

The Data Access reference now says that every time window is `[from,
to)`: a reading timestamped exactly at `from` is in the window, and a
reading timestamped exactly at `to` is not. The rule covers session limits,
the `from` and `to` of downloads and series requests, and series
buckets. The reference and the Admin UI's dataset builder used to say
both ends were inclusive, which was wrong. Data Access has always
worked this way, because InfluxDB's `range()` treats its stop time the
same way. Nothing changes for clients. Sessions that meet end to
end never share a reading. The dataset builder's Today and Yesterday
windows now end at the next midnight, where they ended one millisecond
before it, so they cover the whole day and adjacent days meet exactly.

### List every dataset's name in one request

`GET v1/metadata` on Data Access takes a new `include` parameter. With
`include=name,from,to` it returns each dataset the caller may read as
an object holding its UUID, name and time window, where it returned
the UUIDs alone. The fields are `name`, `from`, `to`, `function` and
`metadata`, with the same values as `GET v1/metadata/:uuid`. A client
listing hundreds of datasets by name can now ask once. Before, such a client
sent one request per dataset, and that many requests at once could
fail or slow the service. Without `include` the answer is unchanged. An
unknown field gets a `422` that names it.

## v6.22.0

### Upgrading: i3X implements version 1.0 of the specification

The i3X service now reports `specVersion: "1.0"` and answers in the 1.0
shapes, so i3X Explorer and other 1.0 clients can connect. The earlier
shapes are gone: a client written against the old API needs the
changes below. The Admin UI is updated in the same release.

- **Errors are `responseDetail`, not `error`.** A failed request, and a
  failed item of a bulk response, carries
  `responseDetail: { title, status, detail }` where it carried
  `error: { code, message }`.
- **Relationship types have the specification's names**: `HasParent`,
  `HasChildren`, `HasComponent` and `ComponentOf`, where they were
  `i3x:rel:has-parent` and so on. A level of the ISA-95 hierarchy
  `HasChildren`. A device, and each branch inside it, `HasComponent`,
  so ask for `HasComponent` to list what is under a device.
- **`/objects/related` returns edges.** Each entry is
  `{ sourceRelationship, object }`, where it was the object alone. The
  filter is `relationshipType`, where it was `relationshiptype`.
- **`/subscriptions/sync` returns batches**:
  `[{ sequenceNumber, updates: [...] }]`, where it was a flat list of
  updates that each had a `sequenceNumber`. The changes since the last
  sync become one batch. A batch is sent again on every sync until
  `lastSequenceNumber` acknowledges it.
- **Subscriptions are scoped to their `clientId`.** Every subscription
  request needs the `clientId` the subscription was created with: a
  request with none gets a 400, and one with another `clientId` gets a
  404. The subscription still belongs to the authenticated principal
  as well.
- **An object with no data is not an error.** `/objects/value` answers
  it with `value: null` and `quality: "GoodNoData"`, where it answered
  404 with "No value". A 404 now only means the object does not exist,
  or you may not see it. A composition's own value has quality
  `GoodNoData` too, where it had `Good`.
- **An ISA-95 level has no value.** A level (an Enterprise, a Site, an
  Area and so on) now has `isComposition: false`, and reading its value
  gives `null` with `GoodNoData`, where it gave every metric of every
  device below it. i3X reads through `HasComponent` only, never through
  `HasChildren`. To read the devices under a level, list them with
  `/objects/related` (`relationshipType: "HasChildren"`) and read them
  by their own ids, which can go in one bulk request. A device, and
  each branch inside it, is still a composition.
- **History results are `{ isComposition, values }`**, where they were
  `{ elementId, values }`.
- **A root object has `parentId: null`**, where it had `"/"`.
- **Every object's type is listed.** `/objecttypes` now includes the
  types the service makes up: `isa95-level`, `unknown`, and scalar
  types for leaf metrics (`metric-number`, `metric-boolean`,
  `metric-string`, `metric`). Every leaf metric has one of these as its
  `typeElementId`, from its Sparkplug type, where it had `unknown` or
  the UUID of the Factory+ Metric schema. That schema describes how a
  metric is configured, not its value, and i3X requires a value to
  conform to its type.
- **`includeMetadata` works**, on `GET /objects`, `/objects/list` and
  `/objects/related`. The option adds each object's type namespace and
  the ids it is related to.
- A bulk request with no `elementIds` gets a 400, where it got a 500.
- **`serverVersion` in `/info` is the ACS release**, such as `v6.22.0`,
  where it was always `0.1.0`. The service's `/ping` also reports the
  real revision now, where it reported `dev`: the image build stamped
  the revision into a file the build did not use.

- **The single-object routes are gone.** i3X 1.0 reads in bulk only,
  so the service no longer has `GET /objects/{id}`,
  `GET /objects/{id}/value`, `GET /objects/{id}/history`,
  `GET /objects/{id}/related`, `GET /objecttypes/{id}` or
  `GET /relationshiptypes/{id}`. Send the one id to the bulk form
  (`POST /objects/list`, `/objects/value`, `/objects/history`,
  `/objects/related`, `/objecttypes/query`, `/relationshiptypes/query`)
  and take the first item of `results`. Any other path under `/v1`
  answers 404 in the i3X error shape.

The service rebuilds its database from ConfigDB the first time the new
version starts, because the stored object types change. i3X answers
503 until the rebuild is done, as it does on a first start, and the
rebuild takes seconds on a small installation.

- **Branches that exist only on the UNS come back when their devices
  next publish them.** The rebuild keeps what ConfigDB describes. A
  branch i3X learned from UNS messages alone, such as a device's
  `Device_Information`, is listed again once the device publishes it,
  which devices do when the MQTT broker restarts during the upgrade.

### Services no longer wait for ever on a stalled ConfigDB connection

A service that opened its ConfigDB change feed while the old ConfigDB
pod was shutting down could wait on that connection for ever, because
the shared service client had no timeout on connecting or signing in.
In testing of this release, i3X was left answering 503 after an upgrade until
its pod was restarted. Connecting and signing in now give up after 20
seconds, and the connection is retried as it is after any other
failure. Every JavaScript service built on the shared client gets this.

## v6.21.0

### Upgrading: the historians and the UNS ingester run as acs-ingest

The Sparkplug historian, the UNS ingester and the UNS historian are
now one service, acs-ingest, written in Elixir. acs-ingest runs each
of them as a part of one pod, and its `acs-ingest` Deployment replaces the
`historian-sparkplug`, `uns-ingester-sparkplug` and `historian-uns`
Deployments. Each part still logs in as its own principal, with the
keytab it had before, and has its own MQTT connection. The parts write
the same InfluxDB series and publish the same UNS messages as the
services they replace, apart from the changes below, so history
carries on across the upgrade.

- **The enable flags and the other settings are unchanged.**
  `historians.sparkplug.enabled`, `unsIngesters.sparkplug.enabled` and
  `historians.uns.enabled` turn the parts on and off, and the pod runs
  while any of them is on. `batchSize`, `flushInterval`,
  `stallTimeout` and `connectTimeout` keep their places and defaults.
- **The log level and image are set under `ingest`.** The `logLevel`,
  `image` and `verbosity` settings under `historians.sparkplug`,
  `historians.uns` and `unsIngesters.sparkplug` are no longer read.
  One log level covers all three parts:

  ```yaml
  ingest:
    logLevel: info
  ```
- **If you upgrade with `helm upgrade --reuse-values`, use
  `--reset-then-reuse-values` instead**, as for the ISA-95 placement
  in v6.19.0 below. The old values have no `ingest` section, and the upgrade
  fails. Flux is not affected.
- **Sites that mirror ACS images need the `acs-ingest` image.** The
  `historian-sparkplug`, `uns-ingester-sparkplug` and `historian-uns`
  images are no longer used.
- **The log lines are new.** Searches or alerts that match the JS
  services' messages need updating.
- **An InfluxDB outage no longer restarts the historians or loses
  their data.** Failed writes are kept and retried, up to 100,000
  points for each historian. Beyond that the oldest are dropped, with
  an error in the log. Before, a failed write ended the service and
  lost the points it held. A batch that InfluxDB rejects as bad is
  dropped, with an error in the log.
- **A stall or a lost connection restarts one part, not the pod.**
  When `stallTimeout` or `connectTimeout` fires (see "Historians and
  the UNS ingester restart when they stop receiving data" below), that
  part restarts its MQTT client with fresh Kerberos credentials, and
  the other parts carry on. If two restarts in a row don't help,
  acs-ingest exits, and Kubernetes restarts the pod, with all three
  parts.
- **There is no `k5start` container.** acs-ingest logs in to Kerberos
  itself, and retries until the KDC answers, so the pod has no
  `wait-for-kdc` init container either.
- **Values the JS services wrote wrongly, or crashed on, are now
  written exactly or skipped with a warning.** The warning names the
  device and metric, or the UNS topic. In particular:
  * 64-bit integers are written exactly. The JS rounded them beyond
    2^53, and wrote a negative Int64 as a large unsigned number.
  * A DATA value whose datatype differs from its birth's, such as 1.5
    for an Int32 metric, is skipped. The JS wrote it.
  * An integer out of range for its datatype is skipped.
  * Templates, DataSets and arrays aren't written. The device's birth
    lists them in the log once.
  * The UNS ingester publishes DATA that names its metric instead of
    giving an alias. The JS published nothing for it.
  * The UNS historian writes Bytes and File values as text, where the
    JS wrote `[object Object]`. The historian skips a value of the wrong JSON
    type, a timestamp it can't read or InfluxDB can't store, and a
    message without the user properties it needs. The JS converted
    the value, or crashed.

## v6.20.0

### Upgrading: new datasets read the UNS

New device datasets now read the same data i3X serves. Data Access has
two new dataset structures, **UNS device** (a whole device) and **UNS
device metrics** (chosen metrics of one device). They read the `uns`
InfluxDB bucket, which the UNS historian writes and i3X reads. The
existing kinds, **Sparkplug source** and **Sub-device**, read the
`default` bucket, as before.

- **Existing datasets do not change.** Every dataset you have keeps
  reading the `default` bucket. You can still read, download, edit and
  delete it, and use it in unions and sessions. A union can hold
  datasets of both kinds, and its download holds both.
- **The old kinds can no longer be created.** `POST v1/structure` with
  Sparkplug source or Sub-device answers `422` with
  `{"error": "structure_retired"}` and lists the kinds to use instead.
  So does rewriting an invalid dataset as one of them. The Admin UI's
  dataset builder now makes UNS device datasets. UNS device metrics
  datasets are made through the API for now.
- **A new device dataset needs a placed device.** Its source must be a
  device with an ISA-95 placement, because only a placed device is on
  the UNS. Otherwise Data Access answers `422` with `device_required` or
  `placement_required`. Install the ISA-95 placement release first, so
  every device has a placement.
- **No history from before a device joined the UNS.** The UNS historian
  starts writing a device when it first appears on the UNS. A UNS
  device dataset has no data for earlier windows, and does not fall
  back to the `default` bucket. If you need older data for a device,
  keep its existing Sparkplug source dataset, and put both in a union.
- **A UNS device download can include transient metrics,** which the
  Sparkplug historian drops. The CSV columns are otherwise identical:
  `device`, `metric`, `path` and `unit` match a download of the same
  device from the `default` bucket.
- **Every download, from either bucket, now ends with three UUID
  columns:** `device_uuid`, `instance_uuid` (the object that holds the
  metric, or the device itself for a metric directly on it) and
  `schema_uuid` (that object's schema). A UNS device download has no
  separate `Schema_UUID` and `Instance_UUID` rows, because the UNS does
  not carry them as metrics, so these columns are where to find them.
  The columns are added at the end, so readers that pick columns by
  name keep working.
- **The UNS historian must run for the new kinds.** The chart passes
  the `uns` bucket to Data Access when `historians.uns.enabled` is
  `true`, the default. Without it Data Access still starts, and the new
  kinds answer `503` with `uns_unavailable`.
- **A second coverage summary.** Data Access creates the
  `acs_coverage_uns` bucket and the `acs-coverage-uns` task, and
  backfills them from the `uns` bucket, as it does for `default`. The
  backfill takes InfluxDB time on the first start. `GET /v1/coverage/status`
  reports it under `uns`.
- **"Use Sparkplug data" is now "Build datasets from device".** The
  permission keeps its UUID, and the name changes on the next
  service-setup run. The permission is for Data Access only, and it
  never gave MQTT access.
- **A new "Device data" permission.** This composite holds i3X's
  **Read i3X objects** and **Build datasets from device**, so one grant
  lets a person browse a device in i3X and build datasets from it. The
  access dialog, now opened with **Manage access**, gives and removes
  each half.
- **Dataset makers and managers can read every device in i3X.** The
  dataset builder picks devices, and the Data tab shows live values,
  through i3X. **Dataset maker** and **Dataset manager** now hold **Read
  i3X objects** on every device. Service setup owns these two roles'
  grants and replaces them on every run, so do not add grants to them
  by hand.
- **Per-structure create grants need new grants.** A principal that
  holds **Create dataset** on single structural apps, such as Sparkplug
  source, needs it on UNS device or UNS device metrics to make device
  datasets. A grant on **Dataset definition** covers them all, as the
  two roles hold.
- **New request and response fields.** `POST /v1/series` takes an
  optional `store`, `sparkplug` or `uns`, for a device request. Each
  device in `GET /v1/metadata/:uuid/contents` has a `store`. The
  service client's `create_dataset` passes Data Access's JSON refusal
  through as the error's `body`.

## v6.19.0

### Upgrading: every device has an ISA-95 placement

A device's ISA-95 position is now its **placement**: one node of the
ISA-95 vocabulary, stored in a new ConfigDB app, ISA-95 Placement. The
levels above the node come from the vocabulary. The placement is the
only source of a device's position. The `ISA95_Hierarchy` values in
origin maps are no longer read by anything once the upgrade has run.
[ISA-95 placement](../services/isa95-placement.md) describes how
placements work.

- **service-setup places every device during the upgrade.** For each
  device with no placement, service-setup uses the hierarchy at
  `Device_Information/ISA95_Hierarchy`, or else any hierarchy found
  elsewhere in the origin map (such as the nested
  `Device_Information/Base_Device_Information/ISA95_Hierarchy`).
  service-setup matches the names to the vocabulary by name or alias,
  ignoring case, and creates the nodes that are missing. The migration
  keeps the hierarchy's Instance_UUID, so UNS history keys do not
  change. service-setup never changes an origin map, and never replaces
  a placement.
- **Devices with no hierarchy at all are placed at your organisation's
  Enterprise**, the chart value `acs.organisation`. They join the UNS,
  and i3X, under that Enterprise. Move them in the Admin UI, or with
  a bulk import, if that is not where they belong.
- **If you upgrade with `helm upgrade --reuse-values`, use
  `--reset-then-reuse-values` instead** (Helm 3.14 or later).
  `--reuse-values` replays the values saved with the old release, which
  have no `placementWatcher` section, and the upgrade fails with a nil
  pointer on `.Values.placementWatcher.enabled`.
  `--reset-then-reuse-values` starts from the new chart's defaults and
  applies your old values over them. Tools that pass the full values
  on every upgrade, such as Flux, are not affected.
- **Merge duplicate vocabulary nodes after the upgrade.** The
  migration matches names to the vocabulary. If the vocabulary has two
  nodes for one place (for example "Site1" and "Site 1" under the same
  Enterprise), devices are split between them. **Merge into** on the
  ISA-95 page arrives with this release. **Merge into** moves the merged node's
  children and placements to the node you keep, and keeps the merged
  name as an alias. Children with the same name end up side by side
  under the kept node, so merge those as well.
- **A new service, the placement watcher, runs by default.** The
  watcher renders each placement into its device's Edge Agent config,
  at `Device_Information/ISA95_Hierarchy`, and does so again whenever a
  placement or the vocabulary changes. Renaming a vocabulary node now
  moves every device under it on the UNS. The watcher needs a new
  Kerberos principal, which the chart creates. Turn it off with
  `placementWatcher.enabled: false` only if you will save each device
  in the Admin UI instead.
- **Devices that only had a nested hierarchy drop off the UNS briefly
  after the upgrade, and come back on their own.** The UNS ingester
  now accepts a hierarchy only at `Device_Information/ISA95_Hierarchy`.
  Such a device returns once the watcher has patched its Edge Agent
  config and the Edge Agent has rebirthed it, normally within a minute.
- **A device whose Edge Agent config entry has no `Instance_UUID` tag
  cannot be patched** (its origin map is empty). The watcher logs such
  a device, and the device gets its hierarchy when its origin map is
  saved.
- **A hierarchy that cannot go in a topic is not migrated.** A value
  that contains `/`, `+`, `#` or NUL, or is the word `Edge`, leaves the
  device unplaced. service-setup logs each one, so place them by hand.
- **New devices need a placement.** The new device dialog has a
  required ISA-95 picker. The device page's ISA-95 panel now shows for
  every device and edits the placement. Device tables mark devices
  that are not on the UNS and can filter on them.
- **Import placements in bulk.** The ISA-95 page's **Import from
  Devices** is replaced by **Import placements**, which takes a CSV of
  device UUIDs and level names, shows a preview, and writes placements
  only. The import fills devices with no placement unless you tick
  **Overwrite existing placements**.
- **ConfigDB refuses a placement whose vocabulary chain is broken**: a
  node with two parents, or with no parent one level up. Fix the
  vocabulary first.
- **The i3X database is rebuilt on first start** after the upgrade,
  because its schema changed. i3X now places devices from their
  placement.
- **The Admin UI saves Edge Agent configs with `If-Match`.** If the
  config changed while the UI was building it, the UI builds it again
  from fresh data instead of overwriting the change.

## v6.18.1

### CSV and file downloads from the admin UI work on HTTPS sites

On a site served over HTTPS, a dataset CSV download, or a download from
the Files page, spun forever and saved nothing. The admin UI streams
big downloads to disk with StreamSaver, which loaded a helper page from
GitHub Pages in a hidden frame. The admin UI's Content-Security-Policy
allows frames only from its own origin, so the browser blocked the
helper and the download never started. The admin UI now serves
StreamSaver's helper itself, under `/streamsaver/`, so downloads no
longer depend on GitHub Pages. If the browser still does not take a
download, the admin UI gives up after 30 seconds and says so instead of
spinning.

## v6.18.0

### Read access to a dataset shows its contents

Data Access has a new route, `GET v1/metadata/:uuid/contents`. The
route lists the devices a download of the dataset reads, with each
device's name and its metrics: path, type, unit and description. The
route needs only `Read dataset` on the dataset. Until now a client that could download a
dataset could not see what it contained: the structure needs
`Edit dataset`, and a device's metric list needs `Build datasets from
device` (then called `Use Sparkplug data`) on the device. Such a client had to guess metric names from downloaded
data, and missed metrics that rarely report. Each metric's `path` can
be sent as a `metrics` filter to download only that metric. The
service client has a matching `get_dataset_contents` method.

### Dataset downloads have a metric path column

The CSV from `POST v1/data/:uuid` on Data Access has a new `path`
column at the end: `device,metric,timestamp,value,unit,path`. The
column holds the full Sparkplug metric name, for example `Axes/X/Position/Actual`,
or the name alone for a metric at the top level of the device. Before,
metrics with the same name in different folders could not be told
apart. You can send a `path` value back in the `metrics` filter to
download only that metric. Clients that read the columns by name or by
position keep working.

## v6.17.0

### Upgrading: i3X shows each caller only the devices they may read

Until now any principal that could log in to i3X could read every
object, value and history series in the tree. i3X now checks a new
permission, **Read i3X objects**, for every request. A caller sees a
device, and everything below it, only when they hold the permission:

- on the device
- on a class the device is a member of (a plural grant)
- on an ISA-95 vocabulary node above the device, which covers every
  device under that node
- on every target (the wildcard).

The Administrator group holds **Read i3X objects** on every target,
and the Dataset maker and Dataset manager roles hold it on every
device. **Nobody else
sees any i3X data after the upgrade until you grant it.** Before you
upgrade, list the people and service accounts that use the i3X API,
and grant each of them the devices or ISA-95 nodes they need. The
device page, the node page's device list, the ISA-95 page and the
Explorer in the admin UI each have a **Manage access** button for
granting access. The button opens a dialog that lists who can read the
device or node and why, and gives or removes access.

A grant on an ISA-95 node applies to a device whose hierarchy matches
the vocabulary: level by level, ignoring case, by name or alias. A
device whose hierarchy text does not match is covered only by device
and class grants.

Objects a caller may not read answer `404`, exactly as objects that do
not exist. A subscription stops delivering updates as soon as a grant
is revoked. When i3X cannot reach the Auth service it answers `503`.
Object types, relationship types and namespaces stay visible to every
logged-in caller.

The i3X database schema changes with this release, so the first start
after the upgrade rebuilds the database from ConfigDB, as described
below.

### Upgrading: i3X serves the UNS, and needs the UNS historian

i3X now serves only devices that are published to the UNS, and reads
their history from the UNS historian's bucket (`uns`), not the
Sparkplug bucket. A device is published to the UNS when its
DeviceInformation has an ISA-95 hierarchy with at least an Enterprise,
at `Device_Information/ISA95_Hierarchy`.

- **Devices without an ISA-95 hierarchy disappear from i3X.** They were
  shown under `<organisation>/Unknown`. Give a device a hierarchy in the
  admin UI to bring it back.
- **History starts when a device was first published to the UNS.**
  Points written to the Sparkplug bucket before then are not served.
- **The UNS historian is on by default, and i3X needs it.** The chart
  refuses to install i3X with `historians.uns.enabled: false`. If you
  upgrade with `--reuse-values` from a release where it was off, set
  `historians.uns.enabled: true`, or `i3x.enabled: false`.
- **Metrics that only the UNS names now have history.** i3X creates
  these from UNS messages, and could not read their history or
  InfluxDB value before.
- **The i3X database is rebuilt on first start** after the upgrade,
  because its schema changed.

### i3X no longer serves MCP

The `/mcp` endpoint and its search index are gone, and so is the
`i3x.mcp` chart value. An `i3x.mcp` left in your values file is ignored. Use the
i3X REST API, or a command-line MCP client of your own, instead.
`i3x.maxHeapMB` now always applies.

## v6.16.0

### Basic auth no longer hangs on clusters with the CoreDNS redirect

On a cluster with `coredns.traefikRedirect.enabled`, every HTTP Basic
login to an ACS service hung instead of answering, whether the password
was right or wrong. When a password login gets an error reply from the
KDC, which happens even on the way to success, the Kerberos library
retries it on the realm's master KDC. The services' `krb5.conf` named no
master KDC, so the library looked one up in DNS. The redirect
answered with the ingress, which never replied. The `krb5.conf` now
names each realm's `master_kdc` and turns off `dns_lookup_kdc`. Clusters
without the redirect see no change.

### Dataset downloads need a time window

`POST v1/data/:uuid` on Data Access no longer downloads a dataset with
no time window of its own, such as a machine's device or union dataset.
That request read the device's whole history and could run to gigabytes.
Data Access now returns `422` with a reason. Download a session dataset over the
time you need, or pass `from` and `to` in the request body. Sessions
download as before. The Admin UI's Data tab sends the time range in
view, and the other download buttons show the reason when they are refused.

## v6.14.0

### The visualiser fades quiet devices

Devices on the visualiser now fade when they have not sent a BIRTH or
DATA for a while, so the active ones stand out. A device stays solid
for 2 minutes after its last message, then fades over 10 minutes to
40% opacity, and its line and label fade with it. The device returns
to full opacity as soon as it publishes again. Groups and Nodes stay solid
while any Device under them is publishing.

Edge Agents only publish when a value changes, so a faded device has
been quiet, not necessarily broken. Set the timings in the chart
values, in seconds:

```yaml
visualiser:
  idleFade:
    after: 120
    duration: 600
    # Set opacity to 1 to turn fading off.
    opacity: 0.4
```

## v6.13.0

### i3X subscriptions deliver to a stream or to sync, not both

A subscription used to queue every change, even while a stream was
open. Stream events carry no sequence numbers, so a client that only
streamed could never acknowledge them, and its queue grew without
limit. Subscriptions now follow the i3X spec:

- While a stream is open, changes go to the stream only. Opening a
  stream sends anything queued while no stream was open, then clears
  the queue.
- **`/sync` returns 409 while a stream is open.** Close the stream
  before syncing.
- Each queue holds at most 10,000 updates
  (`I3X_SUBSCRIPTION_QUEUE_MAX`, not set by the chart). When a queue
  is full, the oldest updates are dropped, and the next `/sync` answers
  206 with a `responseDetail` saying how many were lost.
- `lastSequenceNumber: -1` clears the queue. A value that is not a
  non-negative integer clears nothing.
- Opening a second stream on a subscription closes the first, instead
  of failing with a 500.
- A subscription does not expire while its stream is open. Its TTL
  starts when the stream closes.

`/sync` still returns the flat per-update shape, not the batched shape
in the current spec.

### Core services restart when their MQTT client stops trying

ConfigDB, the Directory, Command Escalation, Git and the Monitor had no
check on their MQTT connection. If the MQTT client stopped trying to
reconnect, for example after the broker refused a connection, the
service kept running and answering HTTP requests, but sent and received
nothing over MQTT until someone restarted it.

Each of these services now exits, so Kubernetes restarts it, if its MQTT
client has had no connection to the broker, and has made no attempt to
connect, for `mqttWatchdogTimeout` seconds (default 300). The time
counts from startup, or from the moment the client lost its connection
or last tried to connect.

Unlike `connectTimeout` on the historians, this check does not restart
a client that keeps trying to reconnect, however long the broker is
down. A restart would not bring the broker back, and these services
also serve HTTP: almost every other service needs ConfigDB and the
Directory. Restarting them every five minutes during a broker outage
would take their APIs down too, and Kubernetes' growing restart
back-off could keep them down for minutes after the broker came back.

```yaml
configdb:
  mqttWatchdogTimeout: 300
directory:
  mqttWatchdogTimeout: 300
cmdesc:
  mqttWatchdogTimeout: 300
git:
  mqttWatchdogTimeout: 300
monitor:
  mqttWatchdogTimeout: 300
```

Set a value to `0` to turn the check off for that service. An invalid
value, for example `5m`, stops the service at startup.

The check is part of the service client library, which turns it on for
every MQTT client it creates when given the `mqtt_watchdog_timeout`
option or the `MQTT_WATCHDOG_TIMEOUT` environment variable. The check
is off unless one of these is set, and never runs in a browser.

### Services reconnect after a broker refusal

MQTT.js 5.16, released in September 2026, stops reconnecting for good
once the broker refuses a connection. Earlier releases kept trying.
The broker refuses connections with "Server busy" while it cannot
reach the Auth service, for example while Auth restarts after a node
reboot. Services that tried to connect in that window, such as
ConfigDB, Command Escalation and i3X, kept running and passed their
probes with no MQTT connection until someone restarted them.

Every service that connects through the service client now keeps
reconnecting after a refusal, whichever MQTT.js release it uses.

### Command Escalation answers 503 when a command cannot be sent

Command Escalation answered 200 to a command request even when it had
no MQTT connection. The command waited in memory, and was sent late,
if at all, when the connection came back. During the outage above,
the UNS ingester's rebirth requests all got 200 and none reached a
device, so those devices sent no births and the UNS historian wrote
nothing, with no error in any log.

Command Escalation now answers 503 when it cannot send the command,
and logs why.
Commands are no longer held while disconnected, so a reconnect does
not release a backlog of old commands to devices. The UNS ingester
logs a failed rebirth request and asks again when the device next
publishes.

### Sub-device datasets

Data Access has a fourth dataset structure, **Sub-device**
(`7f7d40cc-4075-4f06-90cf-aa6261d68f18`), which selects chosen metrics
from one Sparkplug device instead of the whole device. From v6.20.0,
new datasets of this kind can no longer be created: use **UNS device
metrics**, which works the same way and reads the UNS (see "Upgrading:
new datasets read the UNS" under v6.20.0). Each metric is
stored against the `Instance_UUID` of its nearest object, so it
survives that object being renamed. A sub-device can be used inside a
union or a session like any other dataset.

- **Create sub-device datasets through the API for now.** `POST /v1/structure`
  accepts a Sub-device config whose metrics are given by their full
  Sparkplug name, for example `{ "path": "Axes/X/Position/Actual" }`.
  `GET /v1/sparkplug-sources/<device>/metrics` lists a device's
  recorded metrics. The service client has
  `DataAccess.get_device_metrics(device)`.
- **The Datasets pages show them but cannot chart or edit them.** A
  sub-device appears in a dataset's structure with its metric count,
  but its metrics are not charted. The CSV download includes them.
- **Who can create sub-device datasets.** The Dataset maker role can. A principal
  given `Create dataset` on each structure separately needs it on the
  new structure too.
- **Data Access reads device information.** Service setup grants Data
  Access read access to `DeviceInformation`, which it uses to find a
  sub-device's metrics.
- **`/v1/series` honours sub-devices.** A dataset request may ask for
  the means of a sub-device's own metrics only, and any other metric gets
  `422`. Counts and last-data times are per device, so for a
  sub-device they cover the whole device.

History recorded before an object was renamed is not returned, and a
change to a device's schema breaks its references until the dataset
is changed.

### A driver for FTP, FTPS and SFTP servers

A new edge driver, **FTP / SFTP** (`edge-ftp`), reads files from a file
server and writes files to it on command. The driver suits robot controllers
and other kit that takes programs over FTP, and folders where another
system drops files. The driver's documentation is in
`edge-ftp/README.md`.

- **Reads.** A metric's address says what to read: `file:<path>`,
  `text:<path>`, `stat:<path>` (whether the file exists, its size and
  time), `list:<dir>`, or `latest:<dir>/<glob>`, the newest matching
  file in a drop folder once it has stopped changing. Set the device's
  payload format to JSON and pick values out with JSONPath. A read is
  limited to 1 MiB.
- **Commands.** Writes to `cmd:write`, `cmd:delete` and `cmd:rename`
  carry JSON and arrive through Command Escalation. A write takes the
  text inline or the UUID of a file in the Files service. `cmd:result`
  reports how the last command went. Two new permissions, *Write files
  over FTP* and *Delete and rename files over FTP*, cover these
  commands. Grant them per device.
- **Server checks.** FTPS and SFTP connections can pin the server's
  SHA-256 fingerprint, and SFTP needs one. When a server is refused,
  the driver's log shows the fingerprint it presented.

What changes on upgrade:

- **Edge Agents can download delivery files.** To write a file from
  the Files service, the Edge Agent fetches it with its own identity.
  The Edge Agent role now has **Download** on members of a new class,
  **Edge delivery file**, and no other files. Make a file a member of
  that class before a write command can deliver it.
- **The agent refuses files over 10 MiB.** Set `driverFileLimit`
  (bytes) in the edge-agent chart values to change the limit. The agent
  holds the file in memory while it sends it, so raise
  `limits.memory` alongside a large increase.
- **Upgrade the Edge Agent with the driver.** An older agent answers
  file requests with `Unknown request: file`, which the driver reports
  on `cmd:result`. Inline writes, reads and the other commands work
  with any agent.

### Upgrading: the coverage backfill no longer reads the whole raw bucket

Before this fix, the coverage backfill in Data Access first looked up
the oldest point in the Sparkplug bucket. That query read every point
of every series over the whole history. On an installation with
several years of history and high series cardinality it ran past its
10-minute timeout. InfluxDB kept running it after Data Access gave up,
with high CPU and memory use, and Data Access started it again every
15 minutes. The backfill never summarised a day.

Now:

- **No whole-history query.** The backfill walks back from today one
  day at a time. Below an empty day it looks for data in the 30 days
  below with one `last()` query that runs inside InfluxDB's storage
  engine. The backfill stops after 365 days in a row with no data below the
  oldest data it has found (`COVERAGE_BACKFILL_EMPTY_DAYS`).
- **Day counts run in the storage engine.** The hourly count in the
  backfill and in the hourly InfluxDB task now runs its window in UTC,
  which lets InfluxDB count in storage instead of streaming every raw
  point to Flux. Hours are the same in UTC and Europe/London, so the
  counts do not change. Data Access updates the task's Flux on start.
- **Timeouts close the connection.** When a backfill or repair query
  runs past `COVERAGE_TIMEOUT_MS`, or Data Access stops, Data Access
  closes the connection, so InfluxDB can cancel the query. A day counted
  hour by hour has three times that limit in total. Waits between days
  end at once when Data Access stops.
- **Failed queries are not taken for empty ones.** An error that
  InfluxDB reports after it has started its response now fails the
  query, instead of reading as a day with no data.
- **Less data back from InfluxDB.** Backfill and repair queries now
  return a count of what they wrote, not every written row.
- **Coverage ends where the backfill stopped.** If the backfill stopped
  after a run of empty days, reads below that point count raw data or
  report `pending`. Before, a finished backfill made all older time
  read as zero from the summary.
- **Backoff.** After a failure the backfill waits 15 minutes, then 30
  minutes, 1, 2 and 4 hours, then 6 hours between tries. Each failure
  is one log line that names the step that failed.
- **Helm values.** `dataAccess.coverage` sets the coverage settings:
  `enabled`, `backfill`, `pauseMs`, `backfillEmptyDays`,
  `backfillFrom`, `timeoutMs`, `repairDays` and `rebuild`. Use these
  instead of `kubectl set env`, which the next upgrade undoes.

What to do on upgrade:

- If you turned the backfill off by hand (`COVERAGE_BACKFILL=false` on
  the Data Access deployment), set `dataAccess.coverage.backfill: false`
  in your values **before** you upgrade. The chart now sets
  `COVERAGE_ENABLED`, `COVERAGE_BACKFILL`, `COVERAGE_PAUSE_MS`,
  `COVERAGE_BACKFILL_EMPTY_DAYS`, `COVERAGE_TIMEOUT_MS` and
  `COVERAGE_REPAIR_DAYS`, and `COVERAGE_BACKFILL_FROM` and
  `COVERAGE_REBUILD` when they are not empty, so the upgrade replaces
  hand-set values of these. Move any of them you set by hand to
  `dataAccess.coverage`. The chart does not manage `COVERAGE_BUCKET`,
  `COVERAGE_TASK`, `COVERAGE_RECOUNT_HOURS` or `COVERAGE_MIN_TIME`.
- Expect the backfill to start, or resume, as soon as Data Access
  starts: one query at a time, each followed by a pause at least as
  long, so it uses at most about half of one InfluxDB query slot until
  it finishes. To defer it, upgrade with `backfill: false` and set it to
  `true` later, or raise `pauseMs` to slow it down.
- The backfill resumes from its marker. A marker written by an earlier
  version counts its run of empty days from where it got to. A
  backfill that never summarised a day starts from today.
- Raw data below a gap of more than 365 days is no longer summarised.
  To include it, raise `dataAccess.coverage.backfillEmptyDays` or set
  `dataAccess.coverage.backfillFrom`.
- `GET /v1/coverage/status` reports `backfill.oldestData` (the oldest
  day with data the backfill has found) instead of
  `backfill.earliestRaw`, and adds `backfillEmptyDays`.

## v6.12.0

### i3X resubscribes to the UNS after a broker restart

After the MQTT broker restarted while i3X kept running, i3X reconnected
but its UNS subscription was not re-established. No UNS message
reached it again. Current values then changed only on the 5-minute
InfluxDB refresh, and i3X subscriptions received no live updates,
until i3X was restarted.

i3X now uses the same fixes as the historians and the UNS ingester:

* i3X subscribes to `UNS/v1/#` itself on every connect and checks the
  broker's answer each time, instead of relying on the MQTT library's
  automatic resubscribe. If the broker refuses the subscription, i3X
  exits, so Kubernetes restarts it.
* Once UNS data has started to flow, i3X exits if no UNS message
  arrives for `stallTimeout` seconds (default 600). Any message under
  `UNS/v1/` counts. A site with no UNS traffic at all does not restart.
* i3X exits if it has not been connected to the broker with a granted
  subscription for `connectTimeout` seconds (default 300), counted
  from startup or from the moment it lost its connection or
  subscription.

```yaml
i3x:
  stallTimeout: 600
  connectTimeout: 300
```

Set a value to `0` to turn that check off. An invalid value, for
example `5m`, stops i3X at startup. A restart drops i3X subscriptions,
and clients must create them again. On a site with long quiet periods
in UNS traffic, raise `stallTimeout` or set it to `0`.

### Data Access grows into Datasets

The Admin UI's Data Access page grows into **Datasets**, at
`/datasets`. Datasets keeps the page's dataset model (devices, unions
and sessions over the Data Access service) and builds on it.
`/data-access` opens Datasets. Datasets adds a timeline of
equipment, devices and runs, a list, a page per dataset with charts,
a builder, one-metric compare across runs, an Add-ons page, and a
full-screen kiosk at `/kiosk/<equipment>` for recording runs from a
tablet next to a machine. A run is a time window over a piece of
equipment, and equipment is a group of devices.

What changes on upgrade:

- **New ConfigDB objects.** Four dataset metadata applications (tags,
  equipment device labels, run metadata, and a recording held on the
  server while it runs), a **Run** functional class, and the
  **Dataset maker** and **Dataset manager** client roles. Service setup
  creates them.
- **Administrators can now see datasets.** The Administrator role gets
  every Data Access permission. Before, the role had none, so an
  administrator saw an empty list.
- **Root and wildcard grants list every dataset.** The dataset lists
  now follow the same rules as single permission checks.
- **Two roles for the Admin UI.** Both hold what the Admin UI needs to
  make datasets and record runs: create datasets, read, include and
  use for a session every dataset, read every device's data (and,
  since the UNS datasets change, browse every device in i3X), and
  start and stop recordings on any equipment. A **Dataset maker** edits and
  deletes only the datasets they created, including their names, tags,
  kinds and run details. A **Dataset manager** edits and deletes every
  dataset, including those created before Data Access recorded owners.
  Add people, and any kiosk tablet account, to one of these roles.
- **Dataset metadata is written through Data Access.** Names, tags,
  equipment labels, kinds and run details go through new
  `v1/metadata/:uuid/<field>` routes, which check `Edit dataset` on
  the dataset. Neither role can write these ConfigDB apps, or rename
  other objects, directly. Kiosk tablets that sign in as different
  accounts can each stop any recording, but if one tablet resumes a
  run and another stops it, the earlier run is not marked void. Its
  owner or a Dataset manager can void it from its page.
- **Data Access creates an InfluxDB bucket and task.** At startup Data
  Access creates the `acs_coverage` bucket and an hourly task,
  `acs-coverage`, that counts points per device per hour. Data Access
  then backfills the whole
  history of the Sparkplug bucket, one day at a time with a pause
  between days, and repairs the last 7 days each night. On a large
  history the backfill takes hours, and `GET /v1/coverage/status` reports
  progress to callers with `Build datasets from device` on every device. Set `COVERAGE_ENABLED=false` on the
  Data Access deployment to turn coverage off. The Data Access service
  reference documents the other settings.
- **New Data Access route `POST /v1/series`.** The route returns, for a set of
  devices or a dataset over a window, the number of points per device
  per interval, the mean and point count per metric per interval, and
  the newest data time per device. The Admin UI uses it for data
  strips, charts and sparklines. Long windows read the coverage
  summary.
- **Dataset edits.** Editing a dataset's definition now checks the new
  definition fully before removing anything (from #806).

## v6.11.2

### Historians and the UNS ingester restart when they stop receiving data

The Sparkplug historian, the UNS historian and the UNS ingester could
keep running, and report healthy, with no working MQTT connection or
subscription. The historians logged `Flushed 0 points` and wrote
nothing until someone restarted them. Each service now exits, so
Kubernetes restarts it, in these cases:

* Data has started to flow, and then no message arrives on its
  subscription for `stallTimeout` seconds (default 600). The Sparkplug
  historian and the UNS ingester count any Sparkplug message,
  including births, deaths and STATE. The UNS historian counts any
  message under `UNS/v1/`.
* The broker refuses its subscription (for example, Not authorized).
  Each service now subscribes itself on every connect and checks the
  broker's answer each time, instead of relying on the MQTT library's
  automatic resubscribe, which does not report a refusal.
* Historians only: a write to InfluxDB fails. A failed write already
  ended the process, as an unhandled error, and the exit is now
  deliberate and logged.
* UNS ingester only: a publish fails because the MQTT client has shut
  down for good. Other publish failures are logged and counted.

The settings are:

```yaml
historians:
  sparkplug:
    stallTimeout: 600
  uns:
    stallTimeout: 600
unsIngesters:
  sparkplug:
    stallTimeout: 600
```

Set a value to `0` to turn the check off for that service.

The check arms on the first message a service receives. A site with
no traffic at all, for example a new install with no edge agents, or a
UNS historian on a site where no device publishes ISA-95 hierarchy
information, does not restart. A gap longer than `stallTimeout`
after data has flowed does cause a restart. On a site with long quiet
periods, raise the value or set it to `0`. If the UNS ingester stops,
the UNS historian also restarts, then waits quietly for the first UNS
message.

The UNS historian also no longer exits on a message that is not valid
JSON. The historian logs the message's topic and skips the message.

### Historians and the UNS ingester restart when they cannot connect

The stall check above arms on the first message, so it does not catch
a service that never receives one: for example, a service whose MQTT
client never connects after startup, or never reconnects after a
broker restart, on a site with no traffic. The Sparkplug historian,
the UNS historian and the UNS ingester now also watch their MQTT
connection, whatever the traffic. Each service exits, so Kubernetes
restarts it, if it has not been connected to the broker with a granted
subscription for `connectTimeout` seconds (default 300). The time
counts from startup, or from the moment the service lost its
connection or subscription. Reconnecting without a granted
subscription does not reset the time.

A service that is connected and subscribed is healthy however quiet
the broker is, so quiet sites do not restart. A broker restart that
completes within the timeout causes no restart. The default of five
minutes allows for the broker and the KDC to restart during an
upgrade.

```yaml
historians:
  sparkplug:
    connectTimeout: 300
  uns:
    connectTimeout: 300
unsIngesters:
  sparkplug:
    connectTimeout: 300
```

Set a value to `0` to turn the check off for that service. An invalid
value, for example `5m`, stops the service at startup.

The services also now recognise a refused subscription with newer
MQTT.js releases, which report the refusal in a different form. Before,
such a refusal was logged as "not confirmed" and the service kept
running.

## v6.11.0

These changes are aimed at installations with tens of thousands of
devices. Most of them are internal, but a few need you to act during
the upgrade, and some change what clients see.

### Upgrading: i3X needs a volume, and answers 503 during its first sync

i3X now keeps its namespace and the last value of each metric in a
SQLite database at `/data/i3x.db`, instead of on the JavaScript heap.
By default the chart puts the database on a new PersistentVolumeClaim,
`i3x-data`, of **10Gi** (ReadWriteOnce):

```yaml
i3x:
  persistence:
    enabled: true
    size: 10Gi
    storageClass: ""
```

An empty `storageClass` uses the cluster's default StorageClass. If
your cluster has no default, set `storageClass`, or the claim is never
bound and the i3X pod stays Pending. At 74,000 devices the database is
about 2 GB, and its write-ahead log can reach about 1.5 GB more during
a burst of new UNS metrics. With `persistence.enabled: false` the
database goes on an `emptyDir`, and every start syncs from scratch.

The first start after the upgrade builds the database from ConfigDB.
So does a start after the volume is lost, or after a change to the
database schema or the i3X namespace.
The pod reports ready at once, because its probes only check that the
port is open, but the API answers **503** until the sync completes. In
testing the sync took **about 6 minutes at 74,000 devices**. Later restarts
serve the stored tree at once and fetch only the configs that changed.
If a few configs keep failing to load, i3X serves the tree without them
after 2 minutes and keeps retrying (the `I3X_READY_GRACE_MS`
environment variable, which the chart does not set).

Upgrade ConfigDB and i3X together. The new i3X follows ConfigDB through
a new ETag search that older ConfigDB versions do not have. Against an
older ConfigDB, i3X retries every 10 seconds and, on an empty database,
never becomes ready. The order matters only if you pin image tags for
the two services separately.

With the volume enabled, the i3X Deployment uses `RollingUpdate` with
`maxSurge: 0` and `maxUnavailable: 1`. Kubernetes stops the old pod
before it creates the new one, so **i3X is briefly unavailable on every
upgrade or restart**.

The release candidates v6.11.0-rc.5 and rc.6 set this Deployment to
`strategy: Recreate`. Under Helm 4, which uses server-side apply, that
upgrade fails with:

```
Deployment.apps "i3x" is invalid: spec.strategy.rollingUpdate: Forbidden: may not be specified when strategy `type` is 'Recreate'
```

If you patched the i3X Deployment to `Recreate` by hand to get past
that error, your next Helm 4 upgrade reports a conflict with the
`kubectl-patch` field manager. Run `helm upgrade` with
`--force-conflicts` once. Later upgrades need no flag. An installation
that was never patched by hand needs nothing.

Kubernetes does not wait for the old pod to finish terminating, so the
old and new pods can have the database open together for a few
seconds. The new pod waits for the old pod's locks when it opens the
database.

### Upgrading: the MQTT broker's heap is capped at 512 MB

The HiveMQ broker ran with no JVM heap limit. The JVM then sizes its
heap from the node's memory (25% by default, so 4 GB on a 16 GB node).
The JVM rarely gives memory back, so the broker kept whatever peak it
had seen. The broker now runs with **`-Xmx512m`**, from a new
`mqtt.javaOpts` value. With this heap the broker ran at about 800 MB
resident under a fleet of about 44,000 Sparkplug devices.

```yaml
mqtt:
  javaOpts: "-Xmx512m"
  resources: {}
```

Set `mqtt.javaOpts: ""` to return to the JVM default. `mqtt.resources`
is new and empty by default. If you set a memory limit, allow about
300 MB above the heap limit for non-heap memory.

### Set memory for ConfigDB and i3X

ConfigDB and i3X set no resources, so they run as BestEffort pods: the
first the kernel kills when a node runs short of memory. The chart now
has `configdb.resources` and `i3x.resources`. Both are empty by
default, which renders the same manifests as before. We recommend you
set them. The examples in `values.yaml` are:

```yaml
configdb:
  resources:
    requests:
      memory: 1Gi
    limits:
      memory: 4Gi
i3x:
  resources:
    requests:
      memory: 512Mi
    limits:
      memory: 1Gi
```

With about 40,000 devices, ConfigDB used about 0.9 GiB at rest and
1.5 GiB while i3X ran its first sync. A 2 GiB limit was too low: its
heap ran out while clients reconnected. i3X used about 370 MiB during
the same sync, with MCP off and the default heap cap. A limit that is
too low turns memory pressure into a restart loop, so size it above the
normal working set.

### The i3X MCP endpoint is off by default

The MCP endpoint (`/mcp`) and the search index behind it cost about
**47 KB of memory per device**, so they are now off by default. While
they are off, `/mcp` answers 404. Set `i3x.mcp.enabled: true` to turn
them back on.

`i3x.maxHeapMB` (default **384**) caps the i3X JavaScript heap with
`--max-old-space-size`. Set it to 0 for no cap. The cap applies only
while MCP is off, because the search index needs several GB at fleet scale.
If you enable MCP, raise the i3X memory limit to several GiB.

### i3X value reads honour maxDepth

`GET /objects/:elementId/value` now takes a `maxDepth` query parameter,
which defaults to 1, as `POST /objects/value` already did. Before, a
composition answered from i3X's cache returned its whole subtree
whatever was asked for, while one read from InfluxDB stopped at
`maxDepth`. Both now return leaves to depth 1 by default. **Clients
that want the whole subtree must send `maxDepth: 0`**.

Both endpoints now refuse a `maxDepth` that is not a non-negative
integer with a 400. When the server sets a depth cap
(`I3X_MAX_DEPTH_CAP`), `maxDepth: 0` is clamped to the cap and answered
with a 206, as a request deeper than the cap already was.

The Explorer in the admin UI shows a composition's current value as a
tree of names, with nested compositions expanded. The Explorer reads 3
levels at once and loads deeper ones when you expand them.

### Other changes to the i3X API

- `GET /objects`, related objects and composition values are streamed
  as they are read, so `GET /objects` has no `Content-Length`. Its weak
  ETag comes from the tree's revision, and a matching `If-None-Match`
  gets a 304.
- A client that reads nothing from a streamed response for 60 seconds
  is disconnected (`I3X_STREAM_IDLE_MS`).
- UNS messages for devices that are not in ConfigDB are ignored.

The chart does not set the environment variables in this list.

### i3X keeps current values across restarts

i3X keeps the values it receives from the UNS in its database. i3X
also keeps values it reads from InfluxDB, but now only for devices that
publish to the UNS: those whose `Device_Information` has an
`ISA95_Hierarchy` with at least an Enterprise. A device without one is read from
InfluxDB every time, as it was on v6.10.x.

After a restart or an MQTT reconnect, i3X catches its stored values up
from InfluxDB instead of reading every value again. i3X waits
`marginMs` after connecting, so the historians can write what was
published immediately before. After that wait, i3X reads the points
written since the values were last current. Reads fall back to InfluxDB
until the catch-up finishes. While connected, i3X also refreshes the
values it keeps from InfluxDB every `refreshMs`.

```yaml
i3x:
  catchUp:
    marginMs: 60000
    maxGapMs: 86400000
    refreshMs: 300000
```

Keep `marginMs` above the historians' `flushInterval`, and keep
`maxGapMs` (at most 30 days) below the InfluxDB bucket's retention.
i3X clears its values and reads them again instead of catching up in
some cases. The main ones are:

- i3X has no record of when the values were last current, which
  happens on **the first start of this version**.
- The gap is longer than `maxGapMs` (24 hours by default).
- The catch-up query still fails after retries at 5, 15 and 45
  seconds.
- More than 1,000,000 stored values changed during the gap.
- The record of when the values were last current is in the future,
  because the clock has gone back.

### ConfigDB delivers class changes up to a second later

During a bulk device import, ConfigDB looked up every watched class's
members again on every object create. On one cluster importing about
16 devices a second the lookups kept PostgreSQL at about 0.9 of a core. Each
class lookup now runs at most once per `configdb.classLookupInterval`,
in ms:

```yaml
configdb:
  classLookupInterval: 1000
```

The first change after a quiet period is delivered at once, and the
last change of a burst is always delivered. A change that follows
another within the interval reaches watchers up to a second later. For
example, a new principal's ACL can take up to a second to appear. If
Keycloak looks the principal up in that second, its Factory+ SPI caches
the empty result for its cache TTL (60 seconds by default).
Set `classLookupInterval: 0` to look up on every change, as before.

### Slow notify clients no longer grow the server's memory

A client that read its notify WebSocket slowly made ConfigDB hold every
update for it in memory. During one bulk import ConfigDB grew from 0.66
GiB to 3.6 GiB this way. Updates now go straight to the socket only
while less than **8 MiB** is waiting to be sent. After that, the server
holds back later updates and keeps only the latest state of each
subscription (and of each child of a search). A slow client can
therefore skip intermediate states, but it always ends with the
server's current state. Every service that serves notify uses this
limit.
Set the limit in bytes with the `NOTIFY_MAX_BUFFER` environment
variable, which the chart does not set.

### The monitor no longer rebirths quiet Nodes

The monitor rebirthed any Node that published nothing for its interval
(3 minutes by default), and repeated that every interval. A Node whose
Devices never change publishes nothing after its births, so it was
rebirthed every few minutes, indefinitely. The monitor now treats a
Node as alive from its NBIRTH until its NDEATH:

- A connected Node that publishes nothing is not rebirthed and not
  marked offline.
- When the monitor starts, or its own MQTT connection comes back, it
  rebirths each Node it has not seen birth within one interval. If a
  Node does not answer, the monitor rebirths it after about 1, 3, 7 and
  15 intervals, then once every 8 intervals.
- The offline alert still fires after 3 intervals with nothing from the
  Node, counted from the monitor's start, the return of its own MQTT
  connection, or the Node's NDEATH. Any packet from the Node clears the
  alert.
- The monitor no longer detects an Edge Agent that keeps its MQTT
  session open but has hung.

The monitor and the Sparkplug app library (used by the admin UI and
service-client's ConfigDB watcher) now log MQTT errors such as a reset
connection. Before, the monitor could crash when the broker
restarted.

The edge monitor no longer sends an agent a config reload on every
birth when its cached config revision is stale. The edge monitor now
checks the live revision with ConfigDB first.

### The Directory announces only real changes

Every device birth published `Last_Changed` notices for the device and
its address, even when nothing had changed. A rebirth of one node with
about 7,300 devices published about 7,300 of them. The Directory now
publishes these notices for a birth only when the device is new, has
moved, its address has a different device, or it was offline. Deaths
and schema changes are announced as before.

### service-setup no longer loops when a restart is slow

After it runs, service-setup restarts the MQTT broker and Keycloak,
and it used to wait 120 seconds for each rollout. A slower rollout
failed the Job, and each retry restarted both again. On a busy node the
retries restarted the broker every few minutes, disconnecting every
client. service-setup now waits up to 600 seconds. If the rollout has
still not finished by then, service-setup logs the fact and leaves the
rollout to the Deployment controller.

### The UNS value is the newest sample in a batch

When a Sparkplug payload carries several samples of one metric, the
UNS ingester now publishes the newest as the metric's `value` and puts
the older ones in `batch`. Before, `value` was the oldest.

### Other improvements

ConfigDB:

- Notify watchers of the same class share one lookup, and a change
  re-runs only the lookups it can affect (#760, #776).
- A search watched by a client that reloads no longer drives ConfigDB
  to a full core of CPU (#762).
- Class member lookups are faster on large classes (#765, #766).
- A notify CLOSE request goes straight to its subscription, instead of
  past every open subscription (#779).

i3X:

- Bulk current-value reads are batched into a few InfluxDB queries,
  with at most 4 in flight (`I3X_INFLUX_CONCURRENCY`), and no longer
  time out after a restart (#761).
- i3X follows ConfigDB with one class watch and three ETag searches,
  instead of two watches per device and per schema, and fetches only
  the configs whose ETag changed. Those watches cost ConfigDB 0.65 to
  1.2 GB of memory on a large installation (#790).
- With MCP enabled, the search index is rebuilt when it is next used,
  not on every change (#771).
- A composition read whole from InfluxDB is answered from the cache
  next time (#792).

Edge agent:

- A node with many devices no longer crashes with "Maximum call stack
  size exceeded", and a config reload no longer fails with
  `EADDRINUSE` (#763).
- The driver's address map is sent once per event-loop turn, not once
  per device. In a benchmark with 7,302 devices the agent sent about 30
  maps instead of 7,303, and peak memory at start fell from about
  1.7 GiB to about 0.5 GiB (#767).
- Identical metric properties share one object, and a config without
  secrets skips a JSON round trip (#772, #773).
- Devices with no addresses no longer send empty polls to the driver,
  and driver data goes only to the devices that own its addresses (#774,
  #775).

Auth:

- The registration map is updated per change instead of rebuilt. In a
  benchmark with 25,000 registrations, the CPU cost of each update
  fell from about 48 ms to under 1 ms. The change removes the load that made
  Keycloak's calls to Auth time out during bulk imports (#768).
- Entries that come from ownership can appear in a different order in
  an ACL, and so in the Effective permissions tab of the admin UI. The
  set of entries is the same.

## v6.6.0

### Upgrading: expect the Directory to be unavailable for several minutes

This release prunes the Directory's session table, and on an
installation which has been running for a long time there can be
millions of rows to remove. The prune runs as part of the database
migration, in the init container, so the Directory does not start until
it has finished.

On one installation with a 1.8GB session table the prune took **seven
and a half minutes**. Everything which depends on the Directory (the
Configuration Store, the historians, the command escalation service,
the UNS ingester) will fail and restart while it runs, and will back
off before recovering. They come back on their own once the Directory
is up, but the cluster looks unhealthy in the meantime. Recovery is not
instant, because Kubernetes backs off further on each restart.

Plan a maintenance window, and take a backup of the Directory database
first. The migration is a single transaction, so a failure rolls back
cleanly and leaves the database as it was. Once the migration has
succeeded it cannot be undone: the previous Directory will refuse to
start against the migrated database.

Installations which have not been running long have very little to
prune and will migrate in seconds.

### The Directory no longer asks devices to rebirth continuously

The Directory tracks which devices it believes are online so that it
does not ask a healthy device to re-send its birth certificate. That
check never matched, so the Directory concluded it had never seen any
device before and asked every device it heard from to rebirth, roughly
every five minutes, indefinitely.

Every one of those rebirths wrote a row to the session table, which is
the cause of the growth described below. Devices still rebirth normally
when they reconnect or when a consumer genuinely needs a birth
certificate. Only the continuous re-asking has stopped.

### The Directory keeps only recent session history

The Directory recorded a session for every device birth and never
deleted any of them. On a long-running installation this accumulated
millions of rows, along with several times as many schema records. One
installation had a 5.6GB Directory database where every other database
on the same server was around 10MB.

As a result, asking whether a device was online could take over a
minute, which used up every database connection the Directory had.
The visible symptoms were the admin interface hanging at login and
dashboards showing no data, even though data was still being collected
and stored normally throughout.

The Directory now keeps the current session and the one before it, for
each device and for each address, and prunes the rest as devices are
born. Existing installations are cleaned up by the migration described
above. No API exposes session history, and nothing that a dashboard or
an operator can see is different.

Two database indexes have also been restored. They were dropped in ACS
v3 and never replaced, so finding the current session for a device
involved scanning the whole table. That scan was the single largest
cost in every device query.

### InfluxDB requests resources from Kubernetes

InfluxDB was scheduled with no resource reservation, which made it the
first thing the kernel would kill when a node ran short of memory.
Losing InfluxDB took the historians down with it and interrupted data
collection. InfluxDB now requests CPU and memory. No limit is set,
because InfluxDB's memory use depends on how many distinct series a
site collects. Add a limit for your deployment if you want a ceiling.

### The Sparkplug historian no longer exits on data for an unknown device

Receiving data for a device whose birth certificate had not arrived yet
would crash the historian, which stopped collection for every other
device as well. Data for an unknown device could arrive after a
restart, or in the window after the historian asks a device to rebirth
and before it answers. The
metric is now skipped until the birth arrives.

## v6.5.0

### Choosing a schema for a device offers only the ones that fit

Setting a device's schema previously listed every schema in the
deployment, including `Axis`, `Spindle` and `Metric`. Those are parts of
a machine rather than things a machine is, and on a full library they
buried the twenty or so schemas anyone actually picks.

Schemas now declare whether a device can be built on them directly. The
picker shows those by default, with a checkbox to show everything, and
the schema editor has a toggle for the flag on locally authored schemas.

The flag lives in the schema body as `topLevel`, so it travels with the
file in the AMRC schema library. `topLevel` is a non-standard JSON
Schema keyword, which validators ignore. Nothing in ACS validates schema
bodies, so the flag is inert for every other consumer.

A schema that says nothing is still shown, and the filter is switched
off entirely until at least one schema in the deployment carries the
flag. Nothing disappears from anyone's list unless it has been
explicitly marked as a component.

### The AMRC schema library ships marked

The bundled schema library moves to v1.6.0, in which all 139 schemas
carry the flag: 32 are machines and systems a device can be built on,
and the rest are parts used inside them.

The marked library reaches existing installations as well as fresh ones. The loader
replaces a schema body whenever the stored `source` matches its own, so
a `helm upgrade` brings the marked library with it. Locally authored
schemas record a different source and are skipped, so anything you have
written or forked is untouched.

### Upgrading

A plain `helm upgrade`. Sites that pin `acs.schemas.image.tag`
themselves should move it to `v1.6.0` to pick up the marked library.
Until they do, the picker behaves exactly as it did in v6.4.0.

## v6.4.0

### Schemas can be authored in the admin UI

A new **Schemas** section lets someone who knows what a machine measures
build a metric schema for it, without writing YAML or opening a pull
request against the AMRC schema library. Previously the only way to add
a schema was to hand-write it and get it merged upstream, which put
site-specific machine definitions in a shared repository and put days
between describing a machine and reading data off it.

Your deployment's ConfigDB is now the source of truth for its schemas.
The `acs-schemas` library is still loaded on install and upgrade, but it
is a starting point rather than the only source. Nothing in the editor
writes to git.

Library schemas are read-only, because the loader would overwrite any
local change on the next pull. Editing one makes a local copy under a
new name and its own version history, so a later AMRC release cannot
collide with your fork.

### Publishing tells you what a change breaks

When a locally authored schema is published, the editor compares it
against what is already published and classifies every difference.
Adding a metric, or changing documentation, a unit or a range, updates
the schema in place. Removing or renaming a metric, retyping one, or
narrowing its allowed Sparkplug types creates a new version instead and
leaves the old one exactly as it is, so nothing moves underneath a
running device.

Which of the two happens is decided by the comparison, not chosen. The
publish screen states the outcome, lists the changes that produced it,
and shows how many devices are configured to use the schema alongside
how many are publishing it right now. Those two numbers mean different
things and are reported separately. If the Directory cannot be reached
the live figure reads as unknown rather than zero.

A device using a superseded schema shows that a newer version exists.
Moving the device across is still a deliberate origin map edit.

### Choosing a schema for a device

The schema selector on a device is now a searchable list rather than a
dropdown of several hundred names. The list shows whether each schema
is yours or from the library, its version, and how many devices already
use it. The list is also materially faster. Before, it did work
proportional to the square of the number of schemas, which on a full
library blocked the browser for about a second every time it rendered.

### Upgrading

A plain `helm upgrade`. `service-setup` registers the two new ConfigDB
objects the editor needs (a class holding drafts and the application
holding their working state). Until service-setup has run, the schema list works
but creating a schema does not. Existing schemas, devices and origin
maps are untouched, and nothing about how the edge agent consumes
schemas has changed.

## v6.3.0

### Cross-realm Kerberos login

Someone holding an account in a foreign Kerberos realm that this
cluster already trusts can now sign in, without an administrator
creating a Factory+ principal for them by hand. Previously such a
sign-in failed at the identity lookup, before the password was ever checked, and
reported "Invalid username or password" whatever was typed. Cross-realm
trust is an arrangement between KDCs and provisions nothing in
Factory+, so there was no principal to find.

Enter the full principal name, `alice@OTHER.REALM`, rather than a bare
username, because a bare username still means an account in this cluster's own
realm. The password is verified by an AS-REQ against the named realm's
own KDC, the only KDC that can verify it, so this cluster's `krb5.conf`
must list that realm and be able to reach it. On success a principal is
created here with the Kerberos identity attached, and it appears in the
ACL editor like any other. The new principal starts with no permissions.

Trusted realms are opt-in and nothing is trusted by default:

```yaml
openid:
  trustedRealms:
    - realm: OTHER.REALM
```

Principal UUIDs are derived from the principal name (a UUIDv5 in a
fixed namespace) rather than generated at random, so every cluster
trusting a given realm agrees on the same UUID for the same person.
Permissions can then be granted before that person has ever logged in. The `acs-keycloak-spi` README documents how to compute one.

A realm entry may optionally carry an `authUrl` pointing at that
realm's own Factory+ Auth service, in which case this cluster adopts
the UUID the home cluster already holds instead of deriving one.
Adopting the home cluster's UUID requires a principal for this cluster's `sv1openid` to exist on the
home cluster, holding ReadKrb. Note that ReadKrb is a blanket
permission: it confers read and enumeration of that cluster's entire
identity table, and cannot be scoped to individual principals. Pick one
mode and stay with it. Adding an `authUrl` later does not migrate
anyone who has already signed in, so the estate divides according to
when each person first logged in. Converging afterwards means
re-pointing identity records by hand.

### Fully qualified usernames now work

Entering a username with its realm attached, `alice@THIS.REALM`,
failed on every v6 cluster, including for local accounts, and presented
as "Invalid username or password". Keycloak folds usernames to lower
case before the Factory+ user store sees them. Factory+ matches
identity names exactly, so the realm portion never matched what was
stored. The lookup now retries with the realm upper-cased. Bare
usernames were never affected and behave as before.

The part before the @ is still matched as Keycloak supplies it, which
is to say lower-cased, so a Factory+ identity recorded with capitals
there will still not match.

### Login page matches the admin UI

The Keycloak login page was rendering at 87.5% of its intended size,
because the theme set a 14px root font size while every dimension in it
was authored against the browser default of 16px. The login page now
matches the acs-admin login card: same width, padding, control heights, title and
description, and the same input and focus colours. The button shows a
spinner while a login is in flight, which matters more now that a
cross-realm login can involve a round trip to another realm's KDC.

## v6.1.4

### Keycloak upgraded from 26.1 to 26.6

The bundled Keycloak moves to 26.6.3, primarily for its PostgreSQL
JDBC driver (42.7.11). The 42.7.4 driver shipped with Keycloak 26.1
has a bug (pgjdbc #3373) where partial TCP reads corrupt the
GSS-encrypted database stream. The bug crashes Keycloak with "Could not
use AES128 Cipher - Checksum failed" under network conditions that
split GSS tokens across reads. The bug has been seen in production. Its
trigger is environmental (TCP segmentation behaviour), so any site can
hit it.

Keycloak migrates its database schema one-way on first start of the
new version, so downgrading afterwards requires a database restore. The
F+ SPI is rebuilt against 26.6 (no source changes needed). The chart
now uses the KC_BOOTSTRAP_ADMIN environment variables in place of the
KEYCLOAK_ADMIN ones deprecated in Keycloak 26 (only consulted when the
master realm has no admin, so inert on established sites).
Keycloak 26.2-26.6 also tightens some token-endpoint behaviour
(introspection audience checks, userinfo with lightweight tokens).
None of these changes affects the flows ACS provisions, but sites with custom
OIDC clients should skim the upstream migration notes.

## v6.1.3

### ACL editor shows identity-less principals

The admin UI's principal list now includes principals without a
kerberos/sparkplug identity, shown with a "No identity" placeholder.
In particular the F+ principals created for OIDC service accounts
(v6.1.1) can now be granted permissions through the standard editor,
so setting up an unattended visualiser wall no longer requires the
Auth API directly.

## v6.1.2

### service-setup survives duplicate Keycloak protocol mappers

A Keycloak client holding two same-name protocol mappers (possible
when two service-setup jobs race, since Keycloak does not enforce
name uniqueness on create) failed every subsequent client update
with a 500, permanently bricking service-setup. Client updates no
longer echo the mapper list, and duplicate F+ mappers are deleted
automatically on the next run.

## v6.1.1

### Service-account OIDC clients get Factory+ principals

Each `serviceAccountsEnabled` OIDC client now gets an F+ Principal
("Service account: <name>" in the ACL editor), and its
client-credentials tokens carry `fp_principal_uuid`, so unattended
consumers (visualiser walls, scheduled jobs) can be granted F+
permissions like any other principal and can authenticate to the F+
HTTP services and the MQTT broker. Previously such tokens were
rejected by the HTTP services and received an empty MQTT ACL. A fresh
service account holds no grants, so grant its principal the permissions
it needs (e.g. MQTT read for a wall) via the ACL editor.

## v6.1.0

This release moves the visualiser onto the central Keycloak login and
teaches the MQTT broker to accept JWTs. There are no breaking changes, and
upgrading from v6.0.x is a plain `helm upgrade`.

### Visualiser logs in through Keycloak

The visualiser no longer shows its own username/password form on
cluster deployments. Opening it redirects to the Keycloak login page
(sharing the SSO session with Grafana and anything else on the realm)
and returns with a JWT, which is used for the Directory, ConfigDB and
the MQTT websocket connection. Tokens are refreshed automatically
before expiry, so a tab left open stays live. Pressing Escape logs out
through Keycloak's end-session endpoint.

The chart provisions a public `visualiser` OIDC client (PKCE S256)
automatically via service-setup. The old form remains only as a
fallback when `OIDC_DISCOVERY_URL` is not configured (local
development).

### Visualiser kiosk URL login

For unattended displays the visualiser accepts
`?auth_token=<JWT>` in the URL, matching Grafana's `url_login`, and
strips the token from the address bar immediately. No refresh happens
in this mode: mint kiosk tokens from a service-account
(client-credentials) OIDC client with a long `accessTokenLifespan`
(see `serviceSetup.config.openidClients` in values.yaml), the same
pattern used for Grafana kiosk walls.

### The MQTT broker accepts JWTs as passwords

The HiveMQ auth plugin now recognises a Keycloak JWT presented as the
MQTT password (any username, because identity comes from the verified token's
`preferred_username`). Verification uses the realm's JWKS via
`OIDC_DISCOVERY_URL`, mirroring the HTTP services, and the normal MQTT
ACL lookup runs on the token's principal. Kerberos passwords and
GSSAPI are unaffected, because the JWT path only engages when the password is
shaped like a JWT and openid is enabled.

## v6.0.0

Version 6 is a major release that changes the Sparkplug timestamp
format, the way users log in to Grafana, the bundled Grafana version,
and two ConfigDB permissions. None of these are backwards compatible, and
several of the Grafana and Directory changes are one-way. Please read
this whole section before upgrading a production installation.

The v4 and v5 releases have no notes on this page. The changes below
are the changes from v5.1.0.

### Upgrade procedure

Work through the upgrade in this order, using the sections below for
the detail.
[Upgrade ACS](../guides/operate/upgrade.md) has the steps for running any
upgrade, such as passing your values file and waiting for setup to finish.

1. **Before you start**, add DNS records for the three new external
   hosts (`openid`, `i3x`, `data-access`) and make sure your TLS
   certificate covers them. The chart's Let's Encrypt certificate
   includes each of these hosts automatically while its service is
   enabled, so create the DNS records **before** upgrading: a name on
   the certificate that does not resolve fails the HTTP-01 challenge and
   blocks issuance and renewal of the whole certificate. If you disable
   a service, its host is left off the certificate and needs no record.
   The certificate now also covers `files.<baseUrl>` and
   `influxdb.<baseUrl>`, which were served in v5 but missing from the
   certificate. A Let's Encrypt site without DNS records for those two
   must add them before upgrading, for the same reason. A wildcard or
   externally-managed certificate needs nothing.
2. **Snapshot two persistent volumes.** Snapshot the Grafana volume,
   because the dashboard and playlist migrations are one-way and cannot
   be rolled back. Snapshot the shared Postgres volume too, because the
   Directory database migrates to a new schema version on first start of
   a v6 Directory pod. A v5 Directory pod will not start against the
   migrated database, so a rollback without the snapshot leaves both
   Directory pods in CrashLoopBackOff.
   (If you are caught in that state, the minimal repair is
   `update version set version = 12;` in the `directory` database.)
3. **Run `helm upgrade`, then watch the `service-setup` Job.** The Job
   is a plain Kubernetes Job, not a Helm hook, so `helm upgrade` reports
   success before the Job has done any work. The permission grants,
   the Keycloak realm and client provisioning, and the service
   registrations all happen inside it. On a cluster whose Keycloak is
   starting for the first time the Job can take several minutes while it
   waits for Keycloak to become ready. The Job retries until it
   succeeds, so a Job that has not yet completed is not necessarily
   failing. Wait for the Job to complete before relying on the upgrade.
4. **After the Job completes**, confirm the Grafana migrations before
   you rely on the install or upgrade the edge agents. A playlist that
   fails to migrate is recorded as done and never retried. The ones that
   did migrate still render, so looking at the playlist list in the UI
   will not tell you a playlist is missing. Instead check the Grafana
   log for the `Count validation` line on `playlists.playlist.grafana.app`
   and confirm `rejected=0` with `legacy_count` equal to `unified_count`.
   If `rejected` is not zero, restore the Grafana volume snapshot, fix
   the offending playlists, and upgrade again. Then sign in to confirm
   your dashboards are present, and run **Import from Devices** on the
   ISA-95 page if you have existing hierarchy values.
5. **Upgrade the edge agents last**, once the central services are on
   v6 (see the timestamp section).

### Nanosecond timestamps: upgrade central services before edge agents

Sparkplug payload and metric timestamps now hold **nanoseconds** since
the epoch, in the same `uint64` field that previously held milliseconds.
The UNS JSON `timestamp` field is likewise now an ISO-8601 string with
nanosecond precision, for example `2026-05-28T15:46:56.100923659Z`
rather than `2026-05-28T15:46:56.100Z`.

Components from this release read a timestamp below 1e15 as milliseconds
and convert it, so a v6 central service can consume data from a v5 edge
agent. **The reverse is not true.** A v5 historian reading from a v6
edge agent treats the nanosecond value as milliseconds. The number is
far larger than any date the historian can represent, so it becomes an
invalid time and those points are not stored rather than being written
with a wrong timestamp. Either way the data is lost until both ends are
on v6, so upgrade the central services first and the edge agents last.

Edge agents are upgraded by the edge Helm charts, which you control, so
the ordering is yours to enforce: do not roll an edge cluster to v6
until its central services are on v6.

Two further consequences:

- The Sparkplug B specification defines this field as milliseconds. Any
  external, non-ACS consumer that reads ACS Sparkplug payloads directly
  will misinterpret the new values, and any consumer of the UNS topics
  with a strict RFC 3339 parser may reject the extra digits of
  precision.
- Existing InfluxDB data is unaffected and needs no migration. Both
  historians already wrote at nanosecond precision, so stored timestamps
  and measurement names are unchanged.

### Grafana now authenticates through Keycloak

Previously Grafana sat behind a Traefik `basic-auth` middleware and
trusted a proxied header (`auth.proxy`). This release deploys Keycloak
as an OIDC provider and Grafana authenticates against it. The
`grafana.grafana.ini.auth.proxy` values have been removed, and Grafana's
own login form is hidden: users sign in via a "Factory+" SSO button.

Keycloak itself validates credentials against Kerberos, and Kerberos
authentication is otherwise unchanged. Edge agents, the Admin and the
other central services continue to authenticate exactly as they did.

On upgrade you must:

- Create a DNS record for the new `openid.<acs.baseUrl>` host and ensure
  the certificate Grafana's browser is served covers it. The chart's
  Let's Encrypt certificate includes the host automatically while
  `openid` is enabled, so the record must exist before the upgrade (see
  the upgrade procedure). The Keycloak discovery endpoint
  must also resolve and present a valid certificate *from inside the
  cluster*, because the `service-setup` Job calls it there. A split-horizon
  DNS setup that only answers externally will wedge the Job.
- Grant Grafana roles through Factory+ permissions. Roles are no longer
  held in Grafana. The two roles are Factory+ permissions listed under
  `serviceSetup.config.grafanaPermissions` (Grafana Admin and Grafana
  Editor). Grant one to a principal with the Factory+ ACL editor, using
  the wildcard target, and it arrives in the `fp_permissions` claim on
  the principal's next login. Anyone without a grant is a Viewer, and
  revoking a grant demotes the user at their next login. The maximum role
  is Admin, and Grafana's server-admin (GrafanaAdmin) is no longer assigned.
  Members of the **Administrator** group get Grafana Admin automatically
  through the shipped ACLs, so an operator who is already an
  Administrator needs no further action.
- Existing Grafana accounts are reclaimed automatically. Federated logins
  arrive with the Kerberos UPN as the username, which is the same string
  the v5 proxy login used, and Grafana matches the returning user to
  their existing account and keeps their dashboards and role. (This
  relies on `oauth_allow_insecure_email_lookup`, which the chart sets.
  The "insecure" here only means Grafana trusts the email the identity
  provider asserts, and that provider is your own Keycloak backed by
  Kerberos.) The one account that may not reclaim cleanly is the local
  emergency admin: see below.

The Keycloak deployment uses the custom `acs-keycloak` image, which has
the Factory+ storage provider built in. Stock upstream Keycloak will not
work. The Keycloak admin password, the client secrets and the Keycloak
database are all created automatically, so there is no manual realm or
client configuration to do.

Setting `openid.enabled` to `false` will skip Keycloak, but Grafana then
has no interactive login at all. Hiding the login form does not leave a
back door: Grafana does not register the password login client when
`auth.disable_login_form` is set, so the local admin account cannot sign
in interactively or over the API, and there is no query parameter that
re-enables the form. To recover access, put the form back with a values
override and restart the Grafana pod:

```yaml
grafana:
  grafana.ini:
    auth:
      disable_login_form: false
```

On a cluster upgraded from v5, the `grafana-admin-user` Secret from your
v5 installation is kept (it carries `helm.sh/resource-policy: keep`), so
the local admin is still `admin@<REALM>`. On installations first seeded
before the admin password was randomised, that account's password is
Grafana's built-in default `admin`, not the random value a fresh v6
install generates. Treat it as a live credential: it is the account you
would use with the break-glass override above, and its password should
be rotated. Whether signing the admin principal in through SSO adopts
this local account was not verified during the upgrade testing, so do
not rely on SSO to reclaim it. Keep it as a local login reached through
the break-glass override.

### Grafana upgraded from v10 to v12

The bundled Grafana image moves from 10.0.1 to 12.4.5. Grafana 10.x
left support in 2024, so the move catches up two majors of security
fixes. The newer `auth.jwt` support is also what lets machine-to-machine
consumers sign in with tokens (see below).

This release deliberately stops at 12.4.x rather than 13.x. Grafana 13
removed the schema migration that adds the `playlist.created_at` and
`updated_at` columns, which were introduced in 10.2.0, while still
running a playlist migration that requires them. As a result, a
database created by the Grafana 10.0.1 that ACS v5.1.0 shipped cannot
start under Grafana 13 at all. Grafana 12.4.x still ships that
migration, so it adds the columns and completes the playlist migration
itself. A later move to 13 will then be safe.

These upstream Grafana changes matter when you upgrade an existing
installation:

- Your playlists and dashboards are migrated into Grafana's unified
  storage on first boot, and the migration is one-way: once the new
  image has written to the Grafana database you cannot return to the
  previous one. The upgrade procedure has you snapshot the Grafana
  volume first for this reason. Check after upgrading that the playlists you
  expect are all present before you rely on the installation. The
  playlist migration logs a warning and carries on rather than failing
  if it rejects an individual playlist, so a clean run is not enough on
  its own. Confirm that the Grafana log shows a `Count validation` line for
  `playlists.playlist.grafana.app` with `rejected=0` and
  `legacy_count` equal to `unified_count`. A non-zero `rejected` means
  some playlists did not migrate and, because the migration then records
  itself as done, will not be retried. Restore the volume snapshot,
  correct the offending playlists, and upgrade again.
- The chart keeps folders and dashboards on Grafana's legacy storage by
  pinning `autoMigrationThreshold` to 1 for both. Grafana 12 otherwise
  auto-migrates them into unified storage on any installation with fewer
  than ten dashboards, so without the pin a small site would silently
  take that one-way migration while a large one would not. There is no
  action for you here unless you override those values, so do not override them.
- Support for AngularJS plugins has been removed (disabled by default
  in Grafana 11, gone entirely in 12). Grafana's built-in panels are
  unaffected and legacy Graph/Table panels are migrated automatically,
  but any third-party Angular panel or data source plugin will no
  longer render. Audit your dashboards for these before upgrading.
- Links that deep-link a single panel changed format in Grafana 11
  (`?viewPanel=5` became `?viewPanel=panel-5-…`), so bookmarks and
  kiosk URLs pointing at individual panels need re-copying from the new
  UI. Links to whole dashboards, including kiosk-mode links, are
  unchanged.

Also removed upstream, though ACS does not deploy either: the image
renderer plugin and legacy alerting. If you added one of those to your
own installation, migrate off it before upgrading.

### Machine-to-machine OIDC clients

Clients declared under `serviceSetup.config.openidClients` may now set
`serviceAccountsEnabled: true`, which turns on the OAuth
client-credentials grant. An unattended consumer, such as a display
wall or a scheduled job, can then exchange its generated client secret
for a token without a human login. Such a client should normally also set
`standardFlowEnabled: false`, as it has no browser session to redirect.
Keycloak only supports service accounts on confidential clients, so the
flag is ignored on a client marked `publicClient`.

A client may also set `accessTokenLifespan` (in seconds) to override the
realm's access-token lifespan, which defaults to 300 seconds, for that
one client. The override matters for an unattended display: a wall that signs a
Grafana panel in with a token (Grafana's `auth.jwt` `url_login`) holds
no session and re-presents the same token on every request, so it stops
working the moment the token expires and drops to a login screen. Give
such a client a long-lived token (for example `2592000` for thirty days)
and let the consumer refresh it before expiry. A kiosk needs both
`serviceAccountsEnabled` and `accessTokenLifespan`, because the service account
alone still expires at the realm default. Leaving `accessTokenLifespan`
unset keeps the realm lifespan, so nothing changes for clients where a
human signs in.

If such a client reaches Keycloak's JWKS endpoint over plain HTTP,
which happens with Grafana's `auth.jwt` on a cluster deployed with
`acs.secure: false`, Grafana will not fetch the signing keys over HTTP
and exits at startup with `jwt_set_url must have https scheme`. Running
Grafana in development mode (`GF_DEFAULT_APP_MODE: development`) lifts that
restriction. A production deployment serves HTTPS and needs neither the
override nor that concern.

These settings are off unless asked for, and existing clients are
unaffected.

### Two new services are exposed by default

`i3x` and `data-access` are both enabled by default, and each publishes
an external host: `i3x.<acs.baseUrl>` and `data-access.<acs.baseUrl>`.
Add DNS records and ensure your TLS certificate covers them, or set
`i3x.enabled` or `dataAccess.enabled` to `false`. The chart's Let's
Encrypt certificate includes each host automatically while its service
is enabled, which is why the DNS records must exist before you upgrade.
A disabled service's host is left off the certificate. These services
use only cluster-internal URLs at runtime, so a missing DNS record or
an uncovered host does not stop them running. The missing record or
uncovered host does stop the Admin's Explorer page and the
browser-facing API from reaching them.

### i3X authenticates every request but does not authorize per object

i3X is enabled by default and serves the entire Unified Namespace, live
values and history, over `i3x.<acs.baseUrl>`. i3X authenticates every
request (a call with no valid Factory+ credential is refused, apart
from the public `/v1/info` endpoint), but it performs no per-object
authorization. Any principal that can obtain a Factory+ token can read
the whole namespace through i3X, and that includes every edge agent
service account whose keytab sits on a shop-floor device. That
audience is wider than in v5, where the same data was gated per principal
by the MQTT and InfluxDB ACLs. The same authentication-only gate covers
the `/mcp` endpoint, which exposes the namespace to an MCP client.

If that exposure is not acceptable for your site, set `i3x.enabled` to
`false`. Doing so also withdraws i3X's advertisement from the Directory,
which leaves the Explorer page and the live values in the Admin's
Monitor view without a data source, since both read from i3X.

i3X does not hard-depend on Keycloak. With `openid` disabled it still
accepts Kerberos and the other Factory+ credential types and
stops accepting OIDC bearer tokens, so disabling `openid` degrades i3X
rather than breaking it.

### ConfigDB permission changes

Adding a subclass relationship now requires the `WriteSuperclasses`
permission on the target class, where previously `ReadSubclasses` was
enough. The accounts shipped with ACS are updated automatically, but
**any local principal that creates subclasses must be granted the new
permission**, otherwise those writes will start returning 403.

The Files service now also requires `ReadMembers` on the file class,
without which file operations fail with permission errors.

Both grants are applied by the service-setup Job, which runs
automatically as part of `helm upgrade`.

### ConfigDB version 1 dumps are no longer accepted

Support for the version 1 dump format has been removed. Any dumps you
maintain outside this repository must be converted to version 2.

### Service registration has moved into the Helm chart

Service URLs used to be registered from a fixed dump baked into the
service-setup image. The chart now generates them and gates each on
the service's `enabled` flag, so only the services you actually deploy
are advertised in the Directory. No change to your values file is
needed, and no stale registrations need clearing out. The Directory
database picks up a new schema version automatically on startup, which
makes the `device` column of a service advertisement optional.

### The ISA-95 hierarchy is now a controlled vocabulary

The five ISA-95 levels (Enterprise, Site, Area, Work Centre, Work Unit)
are no longer free-text fields on a device. They are selected from a
vocabulary of ConfigDB objects, which prevents the inconsistent spelling
of site and area names that free text allowed.

The vocabulary is managed from the new **ISA-95** page in the Admin,
where hierarchy nodes can be created, renamed, given alternative names
(aliases) and pruned. A node cannot be deleted while it still has
children, so a hierarchy is dismantled from the bottom up rather than
leaving orphaned nodes behind.

Nothing seeds the vocabulary automatically: the bundled dump creates
only the five level classes and the vocabulary application. Until nodes
exist, the hierarchy dropdowns on a device are empty and the hierarchy
cannot be set.

**If you are upgrading an installation that already has hierarchy values
typed against its devices,** use "Import from Devices" on the ISA-95
page rather than retyping them. The import reads the values already
saved on every device, shows you what it proposes to create, and builds the
vocabulary to match. Names that differ only in case or spelling from an
existing node are attached to that node as aliases, so a device keeps
resolving against the vocabulary without being edited. Devices are never
modified by the import. Values that sit below a missing level (an Area
on a device with no Site, say) cannot be placed in the tree, so they are
reported and left alone.

The import is deliberately a manual action rather than something that
runs on upgrade. Nodes are derived from device values, which the import
does not rewrite, so a migration that ran automatically would recreate
any node you had pruned every time the chart was upgraded. Run it when
you choose to, prune what you do not want, and the result stays as you
left it. You can run the import again at any time to pick up devices
added later.

CSV import ignores the ISA-95 columns for the same reason the metric
tree hides them. They are still present in an exported CSV, but editing
them and re-importing will not change the hierarchy. Use the ISA-95
Hierarchy panel on the device, or the ISA-95 page, instead.

### MetaDB is present but disabled

This release includes the first parts of the MetaDB, an RDF-backed
reimplementation of the ConfigDB. The MetaDB ships disabled and its
integration is not yet complete, so it should not be enabled on a production
installation. Turning on `metadb.asConfigDB` repoints the Directory's
ConfigDB advertisement at the MetaDB and requires `configdb.enabled` to
be `false`. There is no migration of existing ConfigDB content into it.

## v5.x

Releases v5.0.0 to v5.1.0 have no notes on this page. Their notes are on GitHub. The [v5.0.0 release](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v5.0.0) has the upgrade notes for the move to version 5, which include manual steps for edge clusters. The later v5 releases list the pull requests each one contains: [v5.1.0](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v5.1.0), [v5.0.4](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v5.0.4), [v5.0.3](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v5.0.3), [v5.0.2](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v5.0.2), [v5.0.1](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v5.0.1).

## v4.x

Releases v4.0.0 to v4.5.0 have no notes on this page. Their notes are on GitHub. The [v4.0.0 release](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.0.0) describes the move to version 4, which replaced the Manager with the ACS Admin. The later v4 releases list the pull requests each one contains: [v4.5.0](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.5.0), [v4.4.0](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.4.0), [v4.3.3](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.3.3), [v4.3.2](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.3.2), [v4.3.1](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.3.1), [v4.3.0](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.3.0), [v4.2.5](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.2.5), [v4.2.4](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.2.4), [v4.2.3](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.2.3), [v4.2.2](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.2.2), [v4.2.1](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.2.1), [v4.2.0](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.2.0), [v4.1.1](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.1.1), [v4.1.0](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.1.0), [v4.0.2](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.0.2), [v4.0.1](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v4.0.1).

## v3.4.0

### Unified Namespace and historian
This release of ACS enables a true Unified Namespace (UNS). The UNS is a
single point of truth for all data collected by ACS in human-readable
format. The UNS is "fed" by ingesters, which take channels of data (in
this case, Sparkplug), and publish the human-readable content to
`UNS/v1`. In the future additional ingesters may be added to ACS.

In addition to the Sparkplug ingester, this release features a UNS 
historian, which persists the UNS data to the same InfluxDB 
database used by the legacy Sparkplug historian. **By default, the 
UNS historian is disabled** in an effort to minimise the impact of
this change on existing installations. To enable the UNS historian,
set the `historians.uns.enabled` chart value to `true`. If you want
to persist only UNS data (and not legacy Sparkplug data), set
`historians.sparkplug.enabled` to `false`.

## v3.1.0

### Administration interface
A new administration interface has been added to ACS, which will slowly
become the single-point-of-contact for all administrators and managers
of ACS installations. Currently this interface only exposes the new
alerts system, but will be expanded in future releases. The interface
can be accessed from the base URL of your ACS installation.

### Global admin account changes

The 'Global Administrator Account' user account is now created with a
UUID specific to this installation of ACS. Once this has been done the
old account object (`d53f476a-29dd-4d79-b614-5b7fe9bc8acf`) can be
deleted.

The password for this account has moved from the `krb5-passwords` K8s
Secret into a dedicated Secret for this purpose, `admin-password`. The
Secret contains a single key `password` holding the account password.

Note that this account bypasses all ACLs and should not be used for
normal operation.

### Removed client roles

Previously ACS deployed a Client Role called 'Global Debugger'
(`4473fe9c-05b0-42cc-ad8c-8e05f6d0ca86`). The role was a Group of
permissions within the Auth service which was granted in the
`permission` slot of access control entries, and it was only useful if
granted with a wildcard `target`.

'Global Debugger' has been replaced by a Group of users called 'MQTT global
debuggers' (`f76f8445-ce78-41c5-90ec-5964fb0cd431`). Accounts and groups
which should have global MQTT access should be added to this group, and the
group should not appear in any additional access control entries.

Accounts created by the ACS installation will have been updated to be
members of the Group, but ACLs referencing the Client Role and the Role
itself will not have been removed. Any local accounts using the Role
should be updated to be members of the Group instead, and then any
access control entries referencing the Role (and the role itself)
should be removed.

### TLS certificate namespace
IngressRoutes are now namespaced to the namespace of the chart release.
Previously they were namespaced to the `default` namespace. If you
provide your own wildcard TLS certificate, move it from the `default`
namespace to the namespace of the ACS release, otherwise Traefik will
serve the default certificate instead.

## v3.0.0

v3.0.0 is a major release, with fundamental changes to the architecture.
The [v3.0.0 release on GitHub](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/tag/v3.0.0)
summarises what it added, which is mainly the components that manage
edge clusters.

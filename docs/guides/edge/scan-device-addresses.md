# Scan a device for addresses

Edge Scout lists the addresses a device offers, such as the nodes of an
OPC UA server or the topics on an MQTT broker, so you can pick them in
the Admin's origin map editor instead of typing them. You can also map
many addresses at once and see what changed on the device since the
last scan. Edge Scout needs ACS 7.6.0 or later.

[Edge Scout driver notes](scan-device-addresses-driver-notes.md) say
what each driver finds, with its options and its limits. The
[Edge Scout reference](../../reference/edge-scout.md) describes the
formats behind the feature: the status entry, snapshots, codes,
permissions and settings.

A scan only reads from the device. It never changes the device, and it
never changes the origin map by itself. Nothing you pick is stored until you press **Save** in
the origin map editor, as for any other edit. Data collection carries
on while a scan runs.

## Before you start

You need all of these:

- Administrator rights. Scanning needs the "Scan device addresses"
  permission, which by default only administrators hold. Other users
  can still open a scan someone else ran, if they can read it.
- A saved and deployed device. A scan belongs to a connection, and the
  Addresses panel is in a device's origin map editor. The connection
  needs at least one device that lists it, saved and deployed to its
  Edge Agent. A device lists a connection as soon as you add the
  connection to it, before any metric reads through it.
  Without one, the connection's driver never starts, because the Admin
  UI leaves a connection with no devices out of the Edge Agent's
  configuration.
- An Edge Agent and a driver from ACS 7.6.0 or later. An older Edge
  Agent cannot scan, and a driver built on an older driver library
  answers that it was built before scouting.
- A driver that can scan. OPC UA, MQTT, the simulator and the two test
  drivers can scan. Every other driver in ACS cannot: Modbus, ADS,
  BACnet, FTP, Pathfindr, RTDE, Open Protocol, TP-Link smart plug,
  REST, UDP and FOCAS. For those drivers the panel says the driver
  can't list its addresses.
  [The driver table](scan-device-addresses-driver-notes.md#which-drivers-can-scan)
  lists which drivers can scan.

## Run a scan

1. Open the device in the Admin UI and open its origin map editor.
2. Press **Addresses** in the editor's header. The number on the button
   is how many addresses the last scan found.
3. Before the first scan, the panel says "Not scanned yet" and explains
   what a scan does, with a **Scan** button under the text. If the
   driver has scan options, the button beside Scan shows them. After
   the first scan the options are under **Options**.
   [The driver notes](scan-device-addresses-driver-notes.md) give each
   driver's options, and the defaults suit most devices.
4. Press **Scan**. The button's tooltip says what the driver does, such
   as "Scan the server's address space".

On a device with more than one connection that can scan, a list at the
top of the panel chooses which connection's scan the panel shows. While
the panel is shut it follows the connection of the selected metric.
Using an address, dragging it onto a metric and mapping many at once
put the metric on the connection shown. The warnings that a metric's
address is missing or has another type test each metric against the
scan of its own connection, and "Mapped to" and the **Not mapped**
filter count the metrics, on every device of the node, that read
through the connection shown.

The Addresses panel opens on the right, beside the schema tree and the
metric pane. Until you close the panel, it takes the place of the
device's details sidebar (name, UUID, schema, connection and ISA-95).
On a narrow screen the panel opens over the metric pane. On a wide
screen you can drag its left edge to resize it, and the browser
remembers the width. When the metric pane gets narrow, the buttons in
its header show only their icons, and hovering over one shows its name.

To read a deep tree, press the pop-out button beside the panel's close
button. The panel opens in a large view over the page, with the same
search, filters and open folders, and the name column widens to show
long names in full. You can't drag an address onto the schema tree from
the large view, so select the metric first and use **Use** or Enter.
Press the pop-out button again, or Escape, to put the panel back at the
side.

While the scan runs, the panel shows how many addresses it has found
and for how long it has been running, such as "Found 3,420 addresses,
41 s", with a **Stop** button. If an earlier scan exists, the panel
keeps showing it under "Showing the scan of 24 Nov 10:42 until this one
finishes."

When the scan finishes, the panel shows the addresses as a tree. The
panel's header says how many there are and when they were scanned, such
as "9,812 addresses, scanned 24 Nov 10:42".

Every scan uses the Edge Agent's default limits: at most 20,000
addresses, 8 levels deep and 120 seconds, with a 20 ms pause between
requests to the device. If a limit stops a scan early, the panel says
which limit, and you can scan one branch at a time to see the rest.

Only one scan runs on a connection at a time. An Edge Agent also runs
one scan at a time across all its connections, unless you raise its
`SCOUT_MAX_CONCURRENT`
[setting](../../reference/edge-scout.md#edge-agent-settings).
A second operator who opens the panel during a scan sees the same scan
running, with its **Stop** button in place of Scan. If two people press
Scan at the same moment, the second is told a scan is already running
and can choose **Follow the running scan**.

## Find an address

The tree shows each address's name, its address, its type, whether it
can be read or written (`r`, `w` or `rw`), its value, and which metric
already uses it. The "mapped to" chip covers every device on the same
connection, because they share one scan. Under each folder, folders
come first and then addresses, each sorted by name, so a folder keeps
its place after you scan one branch again.

- Search with the box above the tree. The search matches any part of a
  name, address, path, description, unit or id, ignoring case, so part
  of a serial number inside a topic such as
  `site/sensor-0a1b2c3d4e5f/online` finds the topic. Each
  word you type must match, and separators such as `-`, `/` and `:` are
  optional. The tree shows each match with the folders above it and a
  count of matches. A folder that matches stays in the tree even with
  the value filters on, so you can open it.
- Filter with the buttons under the search box: **Values only**,
  **Not mapped** (not used by any device on this connection),
  **New since last scan**, **Writable**, and **Any type**, which opens
  a list of the types in the scan.
- Use the keyboard. The arrow keys move up and down, and Home and
  End jump to the first and last row. Right and Left open and close a
  folder, Space ticks a row for bulk mapping, and Enter uses the
  address for the selected metric.

Every name and description in the tree comes from the device, so the
panel shows them as plain text.

## See values

The value column helps you check that an address is the one you want
before you use it.

Each scan records the **value at scan** of every address, which is the
value the driver read during the scan. The tree shows each value at
scan in grey, and you can hold the pointer over one to see when the
scan ran. The column is empty for an address the driver could not read, and for
drivers that do not read values during a scan.

Turn on **Live values** above the tree to see the values as they are
now. The panel asks first, because the Edge Agent then reads the
addresses on screen from the device every 5 seconds. Those reads add a
small load to the device and the Edge Agent. Press **Turn on** to go
ahead. While live values are on:

- The rows on screen show the value the Edge Agent last read, in normal
  colour, in place of the grey value at scan. Hold the pointer over a
  value to see how long ago it was read.
- A warning sign in place of a value means the read failed. The sign's
  tooltip gives the reason the device or driver gave, such as
  `BadNodeIdUnknown` or "No message yet" for an MQTT topic that has not
  published since the read started.
- Scroll, open folders or search to read other addresses. The panel
  asks for the new rows about a second after they stop moving.
- The Edge Agent reads at most 40 addresses on a connection at once,
  shared between everyone with live values on for that connection. When
  the Edge Agent leaves some out, the line beside the switch says how
  many.
- For an MQTT JSON field, the Edge Agent reads the whole message on the
  topic and the panel picks the field out of it, so every field of a
  topic counts as one address.

Live values are off each time you open the panel. They stop when you
turn the switch off, close the panel, leave the page, switch to another
browser tab, or the Edge Agent goes offline. Turn them on again when
you need them.

The switch is greyed out, with the reason in its tooltip, when the Edge
Agent is offline, when you don't have the Scan device addresses
permission, or when the driver can't read values. The drivers that
scan also read values, as
[the driver table](scan-device-addresses-driver-notes.md#which-drivers-can-scan)
shows. An Edge Agent or driver from before ACS 7.6.0 can't read values.

If the Edge Agent refuses, the panel turns live values off and says
why:

Code|What the panel says|What to do
---|---|---
`NOREADS`|"Live values stopped because this driver can't read values."|Use the value at scan instead
`LIMIT`|"Live values stopped because four other panels already have live values on for this connection, which is the most the Edge Agent allows. Try again when one of them turns live values off."|Wait, or ask the others to turn theirs off

Other codes say "Live values stopped." followed by the text from the
[codes table](#codes).

Live values go only to the panel. They never go into Sparkplug, so the
historians, the UNS and anyone who reads the device's data never see
them.

## Use an address for a metric

To fill in a metric from the scan, use one of these:

- Select the metric in the schema tree, then select the address in the
  Addresses panel and press **Use** or Enter.
- In the metric pane, press **Pick from scan** next to the Address
  field. The panel shows "Choose the address for <metric>", and the
  next value you click is used. Press **Cancel** to stop picking. The
  button shows only when the connection has a scan.
- Drag a row from the Addresses panel onto any metric in the schema
  tree. The metric does not have to be selected, and it does not need
  an origin map entry yet. The editor creates the entry for you, with
  the same defaults it gives a metric you select.

Each of these fills in the metric's:

- **Address and Path**, always.
- **Sparkplug type**, only when it is not set yet and the metric's
  schema allows the scanned type. The scan gives a type without byte
  order, such as `Int16`. The editor uses that name if the schema
  allows it, and otherwise `Int16BE`, then `Int16LE`.
- **Engineering unit**, only when the metric has none and the unit is
  in the [engineering units vocabulary](../../services/engineering-units.md).
- **Documentation**, only when it is empty, from the address's
  description.

Folders cannot be used for a metric, because they have no address.

If the metric already reads an address, the editor asks what to do
with the new one. **Replace address** puts it in place of the old one
as above. **Set as preferred source** keeps the old address and makes
the new one the metric's
[preferred source](../../reference/preferred-sources.md), on the
connection the scan is of. Only the preferred connection, address and
path change.

When you select a metric that has an address, the panel opens the tree
to that address and highlights it. If the last complete scan did not
find the address, the metric pane says "Not found in the scan of
24 Nov 10:42." If the scan found the address with a different type, the
metric pane says "The scan found this address as Int32, but the
metric's type is Double."

Press **Save** when you are done. Until then nothing is stored.

## Map many addresses at once

1. Tick the addresses you want in the tree, with the boxes or Space.
2. Press **Map selected (n)**.
3. Choose how to map them:
   - **Map onto metrics** proposes a metric for each address by name.
     Names are compared in lower case with only their letters and
     digits, so `Motor_Speed` matches `motorSpeed`. When several
     metrics fit, the one whose parent matches the address's folder
     wins, then the one whose type matches. The Match column says
     **Matched**, **More than one**, **Type differs** or **No metric**.
     Change any row's metric with its list, choose **Do not map** to
     skip it, or untick it. "Another address also goes here." warns
     you when two addresses would land on the same metric.
   - **Create n objects named after the addresses** is offered when the
     schema has a collection that holds objects by name. Choose the
     collection and the metric inside each object that gets the
     address. Each address becomes one new object, named after the
     address's name. Some names do not fit, because they contain `/` or
     `.` or the collection's naming rule refuses them. For such a name,
     the dialog offers the name with every run of characters other than
     letters, digits and `_` turned into one `_`, such as `Motor_1` for
     `Motor.1`. You
     can edit the names. The dialog refuses a name that is empty,
     repeats another, contains `/` or `.`, or breaks the collection's
     naming rule, and says which.
4. Press **Apply n**. The addresses go into the origin map in the same
   way a CSV import does, and the editor shows the result.
5. Check the result and press **Save**.

When some of the metrics already read an address, **Apply n** asks
the same question for all of them. **Replace address** replaces their
addresses, and **Set as preferred source** gives them the scanned
addresses as preferred sources and keeps their own. Metrics with no
address get the scanned address in both cases.

## Scan again and see what changed

Press **Re-scan** to scan the whole connection again. When the new
scan finishes, a change bar appears above the tree with a count for
each kind of change. Press a count to show only those addresses.

Count|What it means
---|---
**New**|In this scan and not the one before
**Changed**|The same address with a different type, access, kind or array size. A different name only shows as **Renamed**
**Gone**|In the scan before and not in this one. Shown only when the two scans can be compared
**Not seen this time**|In the scan before and not in this one, when the two scans cannot be compared
**Mapped but missing**|Metrics on this device whose address this scan did not find
**Mapped, not seen**|Metrics whose address this scan did not find, in a part of the device the scan did not fully cover

Gone and missing addresses are not in the tree, so the change bar lists
them. Press a missing metric in the change bar to select it.

Each metric is tested against the scan of the connection it reads
through. A metric's preferred source is tested against the scan of its
own connection, so a scan of the stream lists a metric whose preferred
address it did not find, and a scan of the controller does not.

Two scans can be compared only when both listed everything they could,
neither stopped at a limit, and both used the same options, the same
starting point and skipped the same parts of the device. When they
cannot be compared, the change bar says why:

- "This driver cannot list everything, so addresses it did not see are
  shown as not seen, not gone." MQTT scans are always like this,
  because a topic that was quiet while the scan listened is missing
  but not gone.
- "One of the scans stopped early, so addresses it did not reach are
  shown as not seen."
- "The two scans used different options, so they cannot be compared."
- "The two scans started in different places, so they cannot be
  compared."
- "The two scans skipped different parts of the device, so they cannot
  be compared."

"Mapped but missing" needs a scan of the whole device that listed
everything and did not stop at a limit. An address in a part of the
device the scan skipped on purpose is never called missing. For
example, OPC UA scans skip the Server object, so `CurrentTime` and
`ServerStatus` metrics are never flagged.

If the connection's settings changed after the scan, the panel says
"The connection's settings changed after this scan. Scan again to see
the device as it is now."

The panel keeps the last two complete scans. A failed or stopped scan
never replaces them.

## Scan one branch

A folder row has a **Scan this branch** button. The button scans only
that folder and puts the result in place of the folder in the current
scan, so the rest of the tree stays as it was. Use a branch scan to see
more of a device after a scan stopped at a limit, or to refresh one
part of a large device. The change bar then covers only that branch.
Branch scans need a complete scan of the connection first.

## Stop a scan

Press **Stop**. The driver stops within a few seconds, the panel says
"The scan was stopped. The last complete scan is still shown.", and the
previous scan stays as it was.

## What the panel can say

The panel works out what to show from the state of the Edge Agent, the
driver and the last scan, and shows the first of these that applies.

State|What the panel says|What to do
---|---|---
No panel|The Addresses button is missing|The driver's definition turns scanning off. Type addresses in the metric pane
Edge Agent offline|"Unable to scan because the Edge Agent is offline." There is no Scan button, and the scan options are under the button beside the message|Bring the Edge Agent back. A previous scan stays browsable
Edge Agent too old|"This Edge Agent can't scan. Upgrade it to the current ACS release." There is no Scan button|Upgrade the Edge Agent
Untrusted status|"The scan status for this connection was written by an Edge Agent that does not host it, so the panel ignores it."|Check that the device's connection is on the Edge Agent you expect. A scan from the right Edge Agent replaces the entry
Not deployed|"Save and deploy this connection before scanning it."|Save the device and wait for the Edge Agent to load its configuration, then press Scan
Driver cannot scan|"The REST driver can't list its addresses. Type them in the metric panel." There is no Scan button|Type addresses in the metric pane
Driver too old|"This driver was built before scouting. Update the driver image."|Deploy the driver image from your ACS release. For a driver from outside ACS, deploy an image built on a driver library from ACS 7.6.0 or later
Driver not running|"The driver isn't ready." followed by what the Edge Agent reported, which repeats that sentence and names the driver's status, such as `CONF` (a configuration problem), `ADDR` (an address it could not read) or `CONN` (it cannot reach the device)|Fix the driver's problem, which the device's status and the driver's log show, then press Try again
No permission|"Scanning needs the Scan device addresses permission." There is no Scan button|Ask an administrator to scan. You can still browse a scan that exists
Never scanned|"Not scanned yet" and "A scan asks the driver to list the addresses its device offers, so you can pick them instead of typing them. Data collection carries on while it runs.", with a Scan button under it|Press Scan
Sending|"Sending the request to the Edge Agent."|Wait a moment
Waiting|"The Edge Agent didn't record the request. Its log says why, and a missing grant is the usual cause."|The Edge Agent had not recorded the request 15 s after it was sent. Check its log and that service-setup has run for your ACS release, then press Try again
Refused|A reason from the codes table below|See the table
Queued|"The scan is waiting for the Edge Agent to start it."|Wait, or press Stop
Running|"Found 3,420 addresses, 41 s."|Wait, or press Stop
Found nothing|"The scan found no addresses." For MQTT: "Nothing was published in the 10 s window." For the simulator: "The scan found no addresses. Load a cassette first."|Check the options. For MQTT, try a longer window or other topic filters. For the simulator, load a cassette
Done|The tree|Use the addresses
Stopped|"The scan was stopped. The last complete scan is still shown."|Press Try again when you want a new scan
Failed or interrupted|A reason from the codes table below|See the table

The panel can also show these notes above the tree:

Note|What to do
---|---
"The scan stopped at the address limit, so it is not complete. Scan a branch to see more of it." The limit may also be the depth limit, the time limit, the size limit, or "parts the driver was not allowed to read"|Scan the branches you need one at a time
"The connection's settings changed after this scan. Scan again to see the device as it is now."|Re-scan
"The scan result could not be read." with the reason|The stored scan is damaged or could not be downloaded. Re-scan
"Showing the scan of 24 Nov 10:42 until this one finishes."|Nothing. The new scan replaces it when it finishes

### Codes

When a scan is refused or fails, the panel shows the plain-words text
for its code, followed by any detail the Edge Agent or driver gave.

Code|What the panel says|What to do
---|---|---
`REQUEST`|"The Edge Agent could not read the request."|The Admin UI and the Edge Agent may be from different releases. Upgrade them together
`UNDEPLOYED`|"The Edge Agent has not loaded this connection yet. Save and deploy it, then try again."|Save the device, wait for the Edge Agent, try again
`NODRIVER`|"The driver isn't ready." and the reason|Wait for the driver to start, or fix its configuration, then try again
`LIBRARY`|"This driver was built before scouting. Update the driver image."|As for "Driver too old" above
`BUSY`|"A scan is already running on this connection."|Press Follow the running scan
`LIMIT`|"The Edge Agent is already running as many scans as it allows. Try again when one finishes."|Wait for scans on other connections to finish
`NOTRUNNING`|"There was no scan to stop."|Nothing. The scan had already ended
`UNSUPPORTED`|"This driver can't list its addresses."|Type addresses in the metric pane
`OPTIONS`|"The driver did not accept the scan options." and which one|Fix the option the message names. For a branch scan, re-scan the whole connection first, because the folder may have gone
`CONN`|"The driver is not connected to the device." and the reason|Check that the device is reachable, then try again
`AUTH`|"The device refused the driver." and the reason|Check the connection's credentials. For MQTT, the broker may refuse the topic filters: give narrower ones
`CANCELLED`|"The scan was stopped."|Nothing. Someone pressed Stop, or the connection's settings changed during the scan
`ERR`|"The driver failed during the scan." and the reason|Check the driver's log, then try again
`TIMEOUT`|"The scan took too long, or the driver stopped answering."|Check the driver's log. Scan a branch to make the scan smaller
`LOST`|"Messages from the driver went missing, so the scan stopped."|Try again. If it repeats, check the Edge Agent's host for load
`INTERRUPTED`|"The Edge Agent or the driver restarted during the scan."|Try again
`STORE`|"The Edge Agent could not save the result." and the Files or ConfigDB answer|Check that service-setup has run for your ACS release, so the Edge Agent has its grants, and that the Files service is up
`AGENT`|"The Edge Agent failed during the scan." and the reason|Check the Edge Agent's log. A driver that sends invalid messages also gives this

## Load on the device and the Edge Agent

A scan is real work for the device. An OPC UA scan browses the server
one request at a time with a pause between requests, and backs off when
the server says it is busy. An MQTT scan opens a second, short-lived
connection to the broker and listens for 10 seconds by default. Data
collection carries on during both kinds of scan. Scan production
equipment when it can spare the load, and on a large server prefer a
branch scan to a full one.

On the Edge Agent, live data comes first. The agent works on a scan
only while it uses less than 60% of its CPU limit. The driver may send
only a few messages ahead of what the agent has handled, so a scan on a
busy or small Edge Agent takes longer instead of delaying data. The
project's end-to-end tests check this with the Edge Agent held to the
edge-agent chart's limits of 100m CPU and 200Mi memory. The tests fail
if a scan of about 50,000 addresses slows the delivery of the same
agent's data past the test's threshold.

## Drivers with their own metric panel

Some drivers replace the metric pane's standard fields with their own
panel. The **Pick from scan** button is then not shown. The Addresses
panel still works beside the driver's panel, so you can still drag
addresses onto metrics. A driver panel written for Edge Scout can
open the same address picker from a button of its own, but the driver
panel cannot start a scan.

## Related

- [Edge Scout design](../../design/edge-scout.md): how Edge Scout works and why

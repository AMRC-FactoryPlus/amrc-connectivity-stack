# Design preview

The design preview renders single screens of the ACS Admin against
fixture data, with no sign-in, no ConfigDB and no other services, so you
can see and screenshot a change without an ACS install. Set up the Admin
first, as the [developer guide](../docs/developer-guide.md) describes.

The preview is not part of the shipped application. `index.html` lives
in `preview/` rather than at the project root, so `vite build` does not
pick it up.

From `acs-admin`, start the development server (`bun run dev` works the
same):

```sh
npm run dev
```

Then open `http://localhost:5173/preview/index.html`. Each screen is a
surface, chosen by the `surface` query parameter after the hash:

| URL | Shows |
|---|---|
| `#/?surface=list` | the schema list |
| `#/schemas/draft/dddddddd-0000-4000-8000-000000000001?surface=editor` | the composer, mid-authoring |
| `#/schemas/4701e66e-0f77-42b0-8ddd-cef60db6ef4a?surface=editor` | a library schema, read-only |
| `#/schemas/draft/dddddddd-0000-4000-8000-000000000002/publish?surface=publish` | publish gate, breaking change (a rename and a removal) |
| `#/schemas/draft/dddddddd-0000-4000-8000-000000000003/publish?surface=publish` | publish gate, safe change that updates in place |
| `#/schemas/draft/dddddddd-0000-4000-8000-000000000004/publish?surface=publish` | publish gate, blocked on a draft component |
| `#/?surface=component-picker` | the component picker |
| `#/?surface=schema-picker` | the schema picker from the new device dialog |
| `#/?surface=raw` | the raw JSON escape hatch |
| `#/?surface=i3x-device` | a device with its i3X access button. Click the button for the dialog |
| `#/?surface=i3x-isa95` | the ISA-95 page, with the i3X access column |
| `#/?surface=isa95&empty=1` | the ISA-95 page on a fresh install, with no hierarchy yet. Either Enterprise button opens the name field for the first Enterprise |
| `#/?surface=isa95` | the ISA-95 page with its new, move and merge dialogs. `&demo=duplicate` opens the tree with a duplicate node selected, and `&demo=add` adds an Area that already exists |
| `#/?surface=isa95-picker` | the ISA-95 placement picker at the width of the device sidebar (352px) and of the new device dialog (552px). `&demo=warning` shows the picker's duplicate warning |
| `#/?surface=scout` | the Edge Scout Addresses panel with a scan and a previous scan, beside the real metric fields |
| `#/?surface=scout&state=running` | the same, mid-scan. Also `never`, `offline`, `noperm`, `refused`, `failed`, `unsupported`, `empty` and `truncated` |
| `#/?surface=scout&live=ask` | the panel with the Live values dialog open. `&live=on` turns live values on without the dialog, and a fake Edge Agent reads the rows on screen every 5 s, with one address that fails. Add `&dropped=7` for an agent that left 7 addresses out at its cap of 40 |
| `#/?surface=scout&reads=0` | the Live values switch disabled because the driver can't read values. `&reads=none` is an Edge Agent or driver that does not say whether it can read values. `state=offline` and `state=noperm` disable it too |
| `#/?surface=scout&open=0` | the metric pane with the Addresses panel closed. `&popout=1` starts the panel popped out into the large view |
| `#/?surface=depot-onboard&case=join` | the Gateway Depot onboarding form joining a cluster that has one control plane, as a control plane, with the even-number warning |
| `#/?surface=depot-onboard&case=three` | the same form joining a cluster that has two control planes |
| `#/?surface=depot-onboard&case=rejoin` | a replacement gateway that rejoins its cluster through another control plane |
| `#/?surface=depot-service&case=service` | a gateway that joined as a control plane, in service, with its update time |
| `#/?surface=depot-service&case=moving` | the same gateway while it moves its update time |
| `#/?surface=depot-log` | the Gateway Depot log viewer with an installer and setup log, each line with its time. `&old=1` is the same log from before the depot stamped its lines |
| `#/nav?surface=nav&acl=none&page=configdb` | the sidebar for one user, beside a page behind its access gate. `acl` is `none` (only the grants every principal gets), `empty` (no ACL entries at all), `device` (Device data on one device), `root` or `loading`, and `page` is a section key from `src/lib/access/sections.js`. With no `page` it shows Home, built from fixture i3X devices with a fake live stream, and `devices=n` sets how many devices root can read (one, a few cards, or a list). `page=visualiser` draws the visualiser from fake MQTT traffic, and `page=activity` shows Live Activity on the fixture i3X and its fake stream (add `&view=table` for the table) |
| `#/edge-clusters/c/nodes/n/devices/d0000000-0000-4000-8000-00000000c001?surface=nav&acl=device` | the device page for a user who can't read device configuration |
| `#/edge-clusters/c/nodes/n/devices/d0000000-0000-4000-8000-00000000c001?surface=nav&acl=root` | the device page for root, with the Publishing and historian switches in its sidebar. `&disabled=1` shows the device disabled |
| `#/edge-clusters/c0000000-0000-4000-8000-0000000000a1?surface=edge-cluster` | an edge cluster page with its Delete cluster button. Add `&delete=online` for a cluster that is still running, `&delete=none` for someone without Delete clusters, `&delete=running` for a delete under way, or `&delete=failed` for one that stopped, with Retry. `&demo=confirm` opens the confirmation. After Delete or Retry the page follows two steps, then a failure (or, from `failed`, the cluster going). `&reporting=no` is a cluster that has stopped reporting, so its hosts show Unknown, and `&reporting=unknown` one with no monitor in the Directory, which falls back to each host's Ready |
| `#/?surface=datasets-tree` | the Data Explorer Tree view: the hierarchy open down to CNC-05's spindle, three metrics pinned, arrival strips, metric lines and a fake live stream. `&fresh=1` starts with nothing open or pinned. The Datasets and Timeline tabs switch views as on the real page |
| `#/datasets?surface=nav&acl=root&page=datasets` | the Data Explorer Tree view inside the real navigation, with ⌘K search in the top bar. Search for a device or metric and choose it to open the tree at it. Open in Data view opens the pinned metrics in a sheet. `&sheet=1` opens the sheet on load |
| `#/data-explorer/datasets?surface=nav&acl=root&page=datasets&device=d4d4d4d4-0000-4000-8000-000000000001` | the Datasets view filtered to the datasets that include CNC-05: its own dataset, a spindle-only dataset, a union of both CNCs, the Machining cell equipment and a run on it. Leave out `device` for every dataset, or open `#/data-explorer/timeline?surface=nav&acl=root&page=datasets` for the Timeline view. Reload after changing the address |
| `#/?surface=device-connections` | the device sidebar's Connections panel in each of its states: online, offline with each cause, preferred sources, a missing connection and the empty states. Each row's menu changes its role or pause |
| `#/?surface=derived` | the derived metric editor with a Scale rule and its preview. `&rule=` picks another rule: `bit`, `map`, `formula`, `window`, `count`, `between` or `state`. Recent data reads a made-up history |
| `#/?surface=driver-ui` | the driver custom UI contract version 2 test document in a real sandboxed frame, with the Admin's picker. Add `&scan=none` for no scan, `&samples=1` to share samples, or `&v=1` to declare it as version 1, so the host ignores its version 2 messages and falls back to the standard fields |

The fixtures are real schemas from the AMRC library, plus a local fork
with a superseded v1, a draft carrying a construct the composer does not
model, and four devices so the blast radius figures are non-zero.

The i3X surfaces use `i3x-fixtures.js` instead: a small ISA-95
vocabulary, devices placed in it, and grants that reach one device by
every route the dialog shows. Giving and removing access change those
fixture grants, so both can be walked through.

Screenshots taken from the preview are in
[`docs/assets/schema-editor/`](../../docs/assets/schema-editor/) and
[`docs/assets/i3x-access-dialog/`](../../docs/assets/i3x-access-dialog/)
at the repository root.

# ACS Visualiser

The Visualiser (`acs-visualiser`) is a web page that draws the live Sparkplug traffic on the MQTT broker as a graph of nodes and devices, with an icon for each device's schema. This README is for contributors and for operators who run it on a wall display. To give a schema its own icon, see [Add a visualiser icon for a schema](../docs/guides/data/add-visualiser-icons.md).

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (ES modules), built for the browser with webpack and Tailwind CSS |
| Image | `ghcr.io/amrc-factoryplus/acs-visualiser` |
| Helm values key | `visualiser` in `deploy/values.yaml` |
| Factory+ service | None. The Visualiser is a client of the other services and does not register a service of its own |

## What the Visualiser does

The Visualiser is served on its own at `visualiser.<baseUrl>`. The Admin's **Visualiser** page shows the same view inside the Admin, from its own copy of the drawing code in `acs-admin/src/lib/visualiser/`, so this standalone page is mainly for full-screen displays.

The page signs in, finds the MQTT broker through the Directory, connects over WebSocket and subscribes to `spBv1.0/#`. Each birth adds a node or device to the graph, and each message is drawn as a packet moving across it (`public/packet.js`). A device that has sent nothing for `visualiser.idleFade.after` seconds (120 by default) starts to fade. Edge Agents publish only when a value changes, so a faded device has been quiet and is not necessarily broken.

For each schema it sees, the page asks the ConfigDB once for an icon from the **Schema icon** application (`65c0ccba-151d-48d3-97b4-d0026a811900`), and retries every 30 seconds if the ConfigDB cannot be reached. A schema with no icon is drawn as a plain circle.

**Sign-in.** When the chart's Keycloak is on, the page signs in through the `visualiser` Keycloak client, a public client that service setup creates by default (`serviceSetup.config.openidClients.visualiser`). Otherwise the page shows its own form, which asks for the Directory URL and a Kerberos user name and password. The user needs grants to read the Sparkplug topics on the broker and to read the Schema icon application.

**Wall displays.** A display with nobody to sign in can open the page with a Keycloak access token in the address, `https://visualiser.acs.example.com/?auth_token=<token>`, and the page skips sign-in. Mint the token from a Keycloak service-account client with a long token lifetime, and grant that account's principal the reads above. The comments on `serviceSetup.config.openidClients` in `deploy/values.yaml` describe how to set up such a client.

## Configuration

| Helm value | Default | Meaning |
|---|---|---|
| `visualiser.enabled` | `true` | Deploy the standalone Visualiser. The Admin's Visualiser page does not need it |
| `visualiser.image.repository` | `acs-visualiser` | The image to run. The registry and tag follow the chart-wide `acs` settings unless you set `visualiser.image.registry` or `visualiser.image.tag` |
| `visualiser.idleFade.after` | `120` | Seconds a device can go without a birth or data message before it starts to fade |
| `visualiser.idleFade.duration` | `600` | Seconds a device takes to fade fully once it has started |
| `visualiser.idleFade.opacity` | `0.4` | The opacity of a fully faded device, from 0 to 1. `1` turns fading off |
| `serviceSetup.config.openidClients.visualiser.enabled` | `true` | Create the `visualiser` Keycloak client |

The server (`bin/server.js`) serves the files in `public/` and a `/config.json` that the page reads as it starts. The chart sets its environment in `deploy/templates/visualiser/visualiser.yaml`:

| Variable | Meaning |
|---|---|
| `PORT` | The port to listen on. The chart sets `8080`, and the default is `80` |
| `DIRECTORY_EXTERNAL_URL` | The Directory URL the page uses, `directory.<baseUrl>` |
| `OIDC_DISCOVERY_URL` | Where to find Keycloak. With it set the page signs in through Keycloak, and without it the page shows its own form |
| `OIDC_CLIENT_ID` | The Keycloak client. Defaults to `visualiser` |
| `IDLE_AFTER`, `IDLE_FADE`, `IDLE_OPACITY` | From `visualiser.idleFade` |

## Interfaces

- **HTTP.** The page at `visualiser.<baseUrl>`, and `/config.json`.
- **Services it calls.** From the browser, as the signed-in user: the Directory, the ConfigDB (Schema icon application) and the MQTT broker over WebSocket.
- **Grants.** It needs no grants of its own, because it acts as the signed-in user.

## Develop

[Develop ACS](../docs/development/README.md) covers the shared setup. The browser code is in `public/`:

| File | What it does |
|---|---|
| `index.js` | Starts the page: reads `/config.json`, signs in and connects |
| `oidc.js` | Keycloak sign-in, and the `?auth_token=` bypass |
| `mqttclient.js` | Subscribes to the Sparkplug traffic and builds the graph |
| `vis.js`, `packet.js`, `style.js` | Draw the graph and the moving packets |
| `icons.js` | Fetches schema icons from the ConfigDB |

`lib/webpack.js` is the entry point webpack bundles, with the Factory+ libraries, into `public/webpack-modules.js` (`webpack.config.cjs`), and `public/webpack.js` re-exports that bundle to the page's modules. The image (`Dockerfile`) runs `npx webpack` and the Tailwind build, then `npm start`. It builds on the unpinned `node:lts-alpine` image rather than the ACS base images.

The Admin's copy of the drawing code is separate, so a change to how the graph is drawn usually needs making in both places.

## Test

The Visualiser has no automated tests, and `npm test` only prints an error. Test a change by building the image and opening the page against a development install.

## Related

- [Add a visualiser icon for a schema](../docs/guides/data/add-visualiser-icons.md)
- [ACS Admin](../acs-admin/README.md)
- [Authentication reference](../docs/reference/authentication.md)
- [Hostnames and ports](../docs/reference/hostnames-and-ports.md)

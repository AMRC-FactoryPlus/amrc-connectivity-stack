# ACS Admin

ACS Admin (the Admin) is the web console that operators and administrators use to look after an ACS install. In the Admin they manage devices, edge clusters, schemas, the ISA-95 hierarchy, datasets, live data and who may do what. To use the Admin, start with [Install ACS](../docs/getting-started/install-acs.md), which ends with you signed in to the Admin.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (Vue 3), with the in-tree i3X Explorer in TypeScript (React 18) |
| Image | `ghcr.io/amrc-factoryplus/acs-admin` |
| Helm values key | `admin` in `deploy/values.yaml` |
| Factory+ service | None. The Admin is a client of the other services and does not register a service of its own. |

## What the ACS Admin does

The Admin is a single-page application that nginx serves at `admin.<baseUrl>`. A request for the bare `<baseUrl>` is redirected there, so each install has one Admin address with one sign-in (`deploy/templates/admin/ingress.yaml`).

The Admin has no back end of its own. The browser calls the Factory+ services directly, and finds each service through the Directory at `<scheme>://directory.<baseUrl>`. For live data, the browser connects to the MQTT broker over WebSocket.

Every request carries the signed-in user's own credentials, so each service applies that user's grants and a user sees only what they are allowed to see. The Admin also checks the user's grants before it shows a page, so a page the user cannot read shows a "no access" message instead of loading for ever.

People sign in through Keycloak when the chart's `openid` service is on and its `admin` client is enabled, which is the default. The Admin is a public OpenID Connect client that uses the Authorization Code flow with PKCE, and keeps the tokens in memory only. When Keycloak is off, the Admin shows its own sign-in form instead, which checks a Kerberos user name and password.

The menu has the pages below, and shows each person only the pages their grants let them read.

| Page | Path | Purpose |
|---|---|---|
| Home | `/` | A start page that adapts to what the user can read |
| Data Explorer | `/data-explorer` | Browse the hierarchy with each row's data on a timeline, chart metrics live, and build, share and download datasets ([Data Access](../docs/services/data-access.md)) |
| Visualiser | `/visualiser` | Watch Sparkplug traffic move across the network as a graph |
| Live Activity | `/activity` | How each device is sending, as cards or a table with a live stream |
| Alerts | `/alerts` | Active device and configuration alerts from the Directory |
| Schemas | `/schemas` | The metric schemas devices publish against, and the [schema editor](../docs/services/schema-editor.md) |
| ISA-95 | `/isa95` | The ISA-95 hierarchy and where each device sits |
| Units | `/units` | The engineering units metrics are measured in |
| Gateway Depot | `/gateway-depot` | Provision new cell gateways ([Gateway Depot](../docs/services/gateway-depot.md)) |
| Bridges | `/bridges` | MQTT bridges to and from other brokers |
| Cassettes | `/cassette-decks` | Recorded device traffic to replay through the simulator driver |
| Access Control | `/access-control` | Principals, groups, permissions and grants |
| ConfigDB | `/configdb` | Applications, objects and their configuration in the ConfigDB |
| Files | `/files` | Files stored in the Files service |

The edge cluster, node and device pages (`/edge-clusters/...`) are reached from the edge cluster tree in the menu rather than from a menu entry of their own.

## Configuration

| Helm value | Default | Meaning |
|---|---|---|
| `admin.enabled` | `true` | Deploy the Admin |
| `admin.image.repository` | `acs-admin` | The image to run. The registry and tag follow the chart-wide `acs` settings unless you set `admin.image.registry` or `admin.image.tag` |
| `serviceSetup.config.openidClients.admin.enabled` | `true` | Create the Keycloak `admin` client and sign people in through Keycloak. With this or `openid.enabled` off, the Admin uses its own sign-in form |
| `briefcase.enabled` | `false` | Also controls whether the Admin shows the Release tab on a dataset page |

The Admin reads its settings when the container starts, not when the image is built. The chart writes the settings as a `.env` file in the ConfigMap `admin-env-config`, and the container substitutes them into `env.js` before it starts nginx (`deploy/templates/admin/admin.yaml`, `Dockerfile`).

| Variable | Set by the chart | Meaning |
|---|---|---|
| `SCHEME` | Yes, `https` when `acs.secure` is true, else `http` | The scheme of the service URLs |
| `BASEURL` | Yes, `acs.baseUrl` | The base domain. The Admin finds the Directory at `<SCHEME>://directory.<BASEURL>` |
| `OPENID_URL`, `OPENID_REALM`, `OPENID_CLIENT` | Only when Keycloak sign-in is on | The Keycloak address, realm and client (`admin`). With no `OPENID_URL` the Admin shows its own sign-in form |
| `BRIEFCASE_EXPORTER` | `true` only when `briefcase.enabled` is true | Shows the Release tab on a dataset page |
| `VERBOSE` | No | Debug log tags for the service client in the browser console |

## Interfaces

- Served paths: nginx listens on port 8080 and serves the Admin at `/` and the i3X Explorer at `/i3x-explorer/`, each with its own Content-Security-Policy (`.docker/nginx.conf`). The Admin uses hash routing, so a page address looks like `admin.<baseUrl>/#/data-explorer`. No Admin page frames the [i3X Explorer](i3x-explorer/FORK.md), so `/i3x-explorer/` opens upstream's web build on its own.
- Services the Admin calls: the Directory, ConfigDB, Auth, Command Escalation, Cluster Manager, Data Access, i3X, Files, Gateway Depot and User Admin over HTTP, with the user's token or password. The Admin also connects to the MQTT broker over WebSocket.
- ConfigDB and grants: the Admin writes the ConfigDB applications behind the pages it edits, such as edge cluster, node, connection and device configuration, schemas and ISA-95 placements. The Admin needs no grants of its own, because it acts as the signed-in user. [Manage users and permissions](../docs/guides/access/manage-users-and-permissions.md) explains which grants a user needs to see each part of the Admin.

## Develop

The [developer guide](docs/developer-guide.md) covers setting up, running the Admin against a cluster or against fixtures, how the code is laid out and how to add a page. The shared repository setup is in [Develop ACS](../docs/development/README.md).

In brief, from a fresh clone:

```sh
for lib in js-service-client js-rx-client js-rx-util js-sparkplug-app
do
    (cd "lib/$lib" && npm install --omit=optional)
done
cd acs-admin
npm ci
cp .env.example .env
npm run dev
```

Set `SCHEME` and `BASEURL` in `.env` to point at your install before you run `npm run dev`. The developer guide explains each setting.

To see the UI without a cluster, use the [design preview](preview/README.md).

## Test

```sh
cd acs-admin
npm test
```

`npm test` runs the Admin's Vitest suites in `test/`, then the i3X Explorer's suites with `i3x-explorer/vitest.config.js`.

In CI, `.github/workflows/acs-admin-tests.yaml` runs both on Node.js 24. The workflow runs on pull requests to `dev`, `main` or a `feature/**` branch that change anything under `acs-admin/`, `lib/js-*/` or `lib/edge-scout-schemas/`, or change the workflow file itself.

## Related

- [`useStore` reference](docs/useStore.md)
- [How ACS works](../docs/concepts/how-acs-works.md)
- [Hostnames and ports](../docs/reference/hostnames-and-ports.md)
- [Custom driver UIs](../docs/development/driver-custom-ui.md)

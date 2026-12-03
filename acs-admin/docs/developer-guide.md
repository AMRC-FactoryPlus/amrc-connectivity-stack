# ACS Admin developer guide

Run the ACS Admin web console (`acs-admin`) on your own machine, then change, test and build the Admin. The [Admin README](../README.md) describes what the Admin does for its users. [Develop ACS](../../docs/development/README.md) covers the setup shared by every part of ACS.

## What you need

- Node.js 24, which is what CI runs the Admin's tests on (`.github/workflows/acs-admin-tests.yaml`). The image build uses Bun 1.2.23 instead (`Dockerfile`). `bun run dev` and `bun run build` work the same as the npm scripts below.
- A clone of the repository. The Admin depends on the shared libraries in `lib/` through `file:` paths, so `acs-admin` must sit in its place in the monorepo.

## Set up

The linked libraries (`lib/js-service-client`, `lib/js-rx-client`, `lib/js-rx-util` and `lib/js-sparkplug-app`) are `file:` dependencies. npm links them rather than copying them, so each library finds its own dependencies in its own folder. From the repository root, install the libraries' dependencies first, then the Admin's:

```sh
for lib in js-service-client js-rx-client js-rx-util js-sparkplug-app
do
    (cd "lib/$lib" && npm install --omit=optional)
done
cd acs-admin
npm ci
```

`--omit=optional` leaves out the native GSSAPI module. The module needs the Kerberos development headers, and the browser build does not use it. CI runs the same sequence.

Check: `npm ci` finishes without errors and `node_modules/@amrc-factoryplus/service-client` is a symbolic link to the repository's `lib/js-service-client` folder.

## Run the Admin against a cluster

You need an ACS install you can reach from your machine, and a user on it.

1. Copy the example settings and fill them in:

   ```sh
   cp .env.example .env
   ```

   Set `SCHEME` to `http` or `https` and `BASEURL` to the install's `acs.baseUrl`, for example `acs.example.com`. The Admin finds the Directory at `<SCHEME>://directory.<BASEURL>`, and finds every other service through the Directory. Leave `OPENID_URL`, `OPENID_REALM` and `OPENID_CLIENT` empty. The [Admin README](../README.md#configuration) lists every variable.

2. Start the development server:

   ```sh
   npm run dev
   ```

3. Open `http://localhost:5173/` and sign in with your Kerberos user name and password.

Check: the Home page shows, with the menu entries your grants allow.

With no `OPENID_URL` the Admin shows its own sign-in form, which checks the user name and password against the install's KDC through the services. Keycloak sign-in is not used here because the install's `admin` Keycloak client accepts sign-ins only from `admin.<baseUrl>` and the bare `<baseUrl>` (`acs-service-setup/lib/openid.js`), not from `localhost`.

The Admin also builds and serves the in-tree i3X Explorer at `/i3x-explorer/`, although no Admin page frames it. The i3X Explorer has its own development server. To work on the i3X Explorer, run `npm run dev:i3x-explorer` (port 5174) in a second terminal. The Admin's development server sends `/i3x-explorer/` on to the i3X Explorer's server. If port 5174 is taken, run `npm run dev:i3x-explorer -- --port <port>` and set `I3X_EXPLORER_PORT=<port>` for `npm run dev`.

## Run the Admin without a cluster

The [design preview](../preview/README.md) renders single screens, such as the schema editor, the ISA-95 page, the Edge Scout panel and the navigation for different users, against fixture data with no sign-in and no services. With a `.env` in place (copied from `.env.example` as above), run `npm run dev` and open `http://localhost:5173/preview/index.html`. Use the preview to check a layout change. When you build a new screen, add a surface for the screen to the preview.

## How the code is laid out

| Path | What is there |
|---|---|
| `src/main.js` | The entry point. It defines the routes, the sign-in guard and the Pinia store setup |
| `src/App.vue` | The page frame: the navigation rail and panel, and the `PageGate` around each page |
| `src/pages/` | One folder or file per page, such as `Datasets/` (the Data Explorer and the dataset pages), `EdgeManager/`, `Schemas/` and `Home.vue` |
| `src/components/` | Components shared between pages, grouped by area |
| `src/components/ui/` | The base component library, generated with shadcn-vue on Reka UI and Tailwind CSS (`components.json`) |
| `src/store/` | Pinia stores. Most are made with `useStore` (see [useStore](useStore.md)) |
| `src/composables/` | Vue composables, such as the i3X client and live stream (`useI3xClient.js`, `useI3xLive.js`) |
| `src/lib/` | Plain modules with no Vue in them, such as sign-in (`oidc.js`), access rules (`access/`), schema logic (`schema/`) and Edge Scout (`scout/`) |
| `src/utils/` | Helper modules, mostly for the edge pages, such as `edgeAgentConfigUpdater.js` and `moveHost.js` |
| `test/` | The Vitest suites for the Admin |
| `preview/` | The design preview harness. Not part of the built application |
| `i3x-explorer/` | The in-tree copy of the i3X Explorer, a React app. [FORK.md](../i3x-explorer/FORK.md) records what was changed from upstream |
| `public/env.js` | The placeholder the container fills with the deployment's settings at start |
| `.docker/nginx.conf` | The nginx configuration of the image, including the Content-Security-Policy |

The Admin is built with Vue 3, Vite 5, Pinia, Vue Router (hash history), Tailwind CSS 3, RxJS, ECharts and the Monaco editor. The i3X Explorer adds React 18. Read the [i3X Explorer fork record](../i3x-explorer/FORK.md) before you change anything under `i3x-explorer/`.

Most of the Vue code in `acs-admin` uses 2-space indentation, single quotes and no semicolons, unlike the core services ([code style](../../docs/development/code-style.md)). Some modules in `src/lib/`, such as `oidc.js`, follow the core services' style. Match the file you are editing.

## How the Admin talks to the services

Sign-in leaves a service client in the `service-client` Pinia store (`src/store/serviceClientStore.js`). The client is an `RxClient` from `@amrc-factoryplus/rx-client`, which finds each service through the Directory and adds the user's credentials to every request.

- With Keycloak, `src/lib/oidc.js` runs the Authorization Code flow with PKCE and keeps the tokens in memory only. `oidc.js` renews the access token a minute before the token expires. A reload or a new tab goes back to Keycloak, which signs the user in again from its own session cookie without showing a form.
- With the Admin's own form, the client sends the user name and password, and the sign-in details are kept for the browser tab so a reload stays signed in (`src/lib/saved-login.js`).

To call a service from a component or store:

```javascript
import { useServiceClientStore } from '@/store/serviceClientStore.js'

const client = useServiceClientStore().client
const config = await client.ConfigDB.get_config(appUuid, objectUuid)
```

Well-known UUIDs, such as `UUIDs.Class.Device` and `UUIDs.App.DeviceInformation`, come from `@amrc-factoryplus/service-client`. Permission UUIDs that the Admin checks are in `src/lib/access/perms.js`, and each one must match the permission the service itself checks.

Most lists of ConfigDB objects come from stores made with `useStore`. A `useStore` store watches the members of a class and joins in the config entries of the applications you name, and updates as the ConfigDB changes. [useStore](useStore.md) explains how to make one.

## How pages are gated

A page whose data the user cannot read would never finish loading, because a refused ConfigDB watch sends nothing. The Admin therefore decides before it loads a page whether the user can read the page.

- Each route in `src/main.js` names its section in `meta.section`.
- `Sections` in `src/lib/access/sections.js` has one entry per section, with the menu group, title, path, icon, the noun the "no access" message uses, the blurb the Home page shows, and a `can` rule that checks the user's grants.
- `PageGate` (`src/components/PageGate.vue`) shows the page, a loading state or the "no access" message, from that rule.
- The menu lists only the sections the user can read, in the order of `Sections`, inside the groups in `NavGroups`.

A route with no `meta.section`, or a section key that is not in `Sections`, is not gated.

## Add a page

1. Add the page component under `src/pages/`.
2. Add a route to `routes` in `src/main.js` with `meta.section` set to a new key, and `meta.name` and `meta.icon`.
3. Add an entry with that key to `Sections` in `src/lib/access/sections.js`, with a `group` from `NavGroups`, and a `can` rule that asks for the same reads the page makes. Leave `group` out and set `nav: false` for a page that is reached from another page rather than from the menu.
4. If the page lists ConfigDB objects, make its store with `useStore` and start it when the page mounts.
5. Add a test under `test/`, and a surface to the design preview if the page has states worth seeing.

Check: the page shows in the menu for a user who has the grants, and a user without them sees the "no access" message instead.

## Test

```sh
npm test
```

`npm test` runs `vitest run ./test` for the Admin, then the i3X Explorer's suites with `i3x-explorer/vitest.config.js`. The Admin's tests run in Node with `vitest.config.js`. That config leaves out the plugin that needs a filled-in `.env`, so the tests need no `.env` and no cluster. Component tests mount Vue components in jsdom.

CI runs the same command on every pull request to `dev`, `main` or a `feature/**` branch that touches `acs-admin/`, `lib/js-*/`, `lib/edge-scout-schemas/` or the workflow file itself (`.github/workflows/acs-admin-tests.yaml`).

## Build

```sh
npm run build
```

`npm run build` builds the Admin into `dist/` and then the i3X Explorer into `dist/i3x-explorer/`.

The image (`Dockerfile`) builds with Bun from `bun.lock`, then copies `dist/` into an `nginx:alpine` image that listens on port 8080. The release's version tag goes into `src/lib/version.js` at build time, and the page header shows the version. At container start, `import-meta-env` writes the deployment's settings from the mounted `/.env` into `env.js`, which is a separate file so that the Content-Security-Policy needs no `unsafe-inline`.

## Change a dependency

The Admin has two lockfiles. CI installs from `package-lock.json` with `npm ci`. The image build installs from `bun.lock` with `bun install --frozen-lockfile`, which fails if `bun.lock` does not match `package.json`. When you add, remove or upgrade a dependency, update both lockfiles:

```sh
npm install <package>
bun install
```

Commit `package.json`, `package-lock.json` and `bun.lock` together.

## Related

- [Custom driver UIs](../../docs/development/driver-custom-ui.md), for the sandboxed frames the device page hosts
- [Testing ACS](../../docs/development/testing.md), for the tests in the rest of the repository

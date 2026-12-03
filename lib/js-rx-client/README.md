# Factory+ Rx service client (JavaScript)

`@amrc-factoryplus/rx-client` extends the [Factory+ service client](../js-service-client/README.md) so that a JavaScript service can follow changes in ConfigDB, Auth and Data Access as they happen, as `rxjs` Observables. Most central ACS services are built on it.

| | |
|---|---|
| Type | Library |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Package | `@amrc-factoryplus/rx-client` |
| Published | Not published. Use it from this repository. |

`RxClient` is a `ServiceClient` with three of its service interfaces replaced by extended versions. Everything the service client does still works, and the extended interfaces add methods that return Observables. Each Observable keeps a WebSocket open to the service's change-notify endpoint (`/notify/v2`) while something is subscribed, and emits a new value whenever the data changes, so a service reacts to changes without polling. If the WebSocket drops, the client tries again after 5 to 7 seconds and the Observable carries on.

## Install

Depend on the library by path, together with the service client it builds on:

```json
"dependencies": {
    "@amrc-factoryplus/rx-client": "file:../lib/js-rx-client",
    "@amrc-factoryplus/service-client": "file:../lib/js-service-client",
    "rxjs": "^7.8.1"
}
```

[Shared libraries](../../docs/development/libraries.md) explains why a service lists each library it imports, even when another library already depends on it.

## Usage

`RxClient` takes the same options as `ServiceClient`, which the [service client README](../js-service-client/README.md#options) lists:

```js
import { RxClient, UUIDs } from "@amrc-factoryplus/rx-client";

// Read the settings from the environment (DIRECTORY_URL and the rest)
const fplus = await new RxClient({ env: process.env }).init();

// Or give them directly
const fplus2 = new RxClient({
    directory_url:  "https://directory.acs.example.com",
    username:       "jane.smith",
    password:       "...",
    verbose:        "ALL",
});

// Print every General Information entry, again each time one changes
const sub = fplus.ConfigDB
    .search_app(UUIDs.App.Info)
    .subscribe(entries => console.log(entries.toJS()));
```

`search_app` emits an immutable Map (from the `immutable` package) from object UUID to config entry. The first value holds every entry the client can read, and each later value is the whole Map again after a change. Call `sub.unsubscribe()` when you no longer need the updates.

`init()` does nothing and returns the client. The services call it out of habit, and you can leave it out.

## API

The package exports `RxClient`, `NotifyV2`, `UUIDs` (the same object as in the service client) and `Interfaces`, which holds the extended interface classes.

### `fplus.ConfigDB`

| Method | Emits |
|---|---|
| `watch_config(app, obj)` | The config entry each time it changes, or `undefined` while it does not exist or cannot be read. |
| `watch_list(app)` | An immutable Set of the object UUIDs that have an entry for the application. |
| `watch_members(klass)`, `watch_subclasses(klass)` | An immutable Set of the members or subclasses of a class, including indirect ones. |
| `watch_direct_members(klass)`, `watch_direct_subclasses(klass)` | The same, direct relations only. |
| `watch_member_members(klass)`, `watch_members_subclasses(klass)`, `watch_powerset(klass)` | An immutable Map from each member (or subclass) of the class to the Set of its own members or subclasses. |
| `search_app(app, filter)` | An immutable Map from object UUID to config entry, for every entry of the application that matches `filter` (an object compared with each entry). |
| `search_app_changes(app, filter)` | `{ map, child, previous }`: the same Map, plus the UUID that changed (`child`) and the Map before the change. `child` and `previous` are `null` after a full snapshot. Use it to keep an index of a large application up to date one entry at a time. |
| `search_app_etags(app)` | `{ map, child }`, where `map` is one plain Map from object UUID to the ETag of its entry, updated in place. Read it inside the subscriber and do not keep it. |

`expand_members()`, `expand_subclasses()`, `expand_direct_members()` and `expand_direct_subclasses()` are `rxjs` operators. Pipe a stream of class UUID lists into one to get a stream of Maps from each class to its members or subclasses.

### `fplus.Auth`

| Method | Emits |
|---|---|
| `watch_acl(principal)` | The principal's permission entries (an array of `{ permission, target }`) each time they change. `principal` is a Kerberos name, a principal UUID, or a `[type, name]` pair. |
| `watch_acl_with_perm(principal, permission)` | A Set of the targets for which the principal has that permission. |

The extended Auth interface also answers `fetch_acl` and `check_acl` from the same watched permissions, so a service that checks permissions on every request does not ask the Auth service each time.

### `fplus.DataAccess`

`watch_metadata_list()`, `watch_single_metadata(uuid)`, `search_metadata(filter)`, `watch_structure_list()`, `watch_single_structure(uuid)`, `search_structure(filter)`, `watch_union_sources_list()` and `watch_session_sources_list()` follow the datasets in the Data Access service in the same way.

### `NotifyV2`

Each extended interface has a `notify` property, a `NotifyV2` object for that service. Use it to watch a route of your own:

- `notify.watch(url)` emits the response body each time it changes, or `undefined` for a 404 or error response.
- `notify.search(parent, filter)` emits an immutable Map of the children of `parent`.
- `notify.search_changes(parent, filter)` and `notify.search_map(parent, filter)` emit `{ map, child, ... }` as described for ConfigDB above.
- `notify.watch_full(url)` and `notify.search_full(parent, filter)` emit the full responses, status included.

The service must implement the notify v2 interface on that route. [Change-notify API (notify v2)](../../docs/reference/notify-v2.md) is the specification and lists the services that do.

The JSDoc comments in `lib/` are the full reference. `make docs` builds HTML from them into `docs/` with `jsdoc`.

## Develop

The extended interfaces are in `lib/configdb.js`, `lib/auth.js` and `lib/data-access.js`, and the WebSocket client is `lib/notify-v2.js`. The operators that several of these use, such as `rxx.cacheSeq`, come from [`@amrc-factoryplus/rx-util`](../js-rx-util/README.md). Follow the [code style](../../docs/development/code-style.md) of the files around your change.

## Test

The tests use the Node.js test runner with fakes and a local WebSocket server, so they need no cluster. Install the dependencies of this library and of the two libraries it links to, then run the tests:

```sh
(cd ../js-rx-util && npm install)
(cd ../js-service-client && npm install --omit=optional)
npm install
npm test
```

Lint with `make lint`. No CI workflow runs these tests on their own. A change here runs the tests of the services that use the library, such as `acs-files-tests.yaml` and `service-setup-tests.yaml`, and the import check on every pull request. [Testing](../../docs/development/testing.md) has the details.

## Related

- [Factory+ service client](../js-service-client/README.md): the options and the methods this client inherits.
- [Change-notify API (notify v2)](../../docs/reference/notify-v2.md): the protocol behind every Observable here.
- [Writing a central service](../../docs/development/writing-a-service.md): a service built on `RxClient`.
- [Shared libraries](../../docs/development/libraries.md): the other libraries in `lib/`.

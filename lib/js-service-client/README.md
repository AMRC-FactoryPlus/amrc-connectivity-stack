# Factory+ service client (JavaScript)

`@amrc-factoryplus/service-client` is the JavaScript client for the Factory+ services that ACS runs (the Directory, ConfigDB, Auth, Files and the rest). Almost every JavaScript service in this repository uses it (the Edge Agent drivers use the [driver library](../js-edge-driver/README.md) instead), and so can your own Node.js program or browser app when it needs to read from or write to an ACS install.

| | |
|---|---|
| Type | Library |
| Status | Stable |
| Language | JavaScript (ES modules), for Node.js and the browser |
| Package | `@amrc-factoryplus/service-client` |
| Published | npm, from GitHub releases tagged `js/service-client/v<version>` |

The client does three jobs for you. It finds each service's URL by asking the Directory, so you only configure one URL. It signs in to each service with Kerberos, a user name and password, or a Keycloak token, and keeps the service tokens it gets back. It wraps each service's HTTP API in a class with one method per operation, so you call `fplus.ConfigDB.get_config(app, obj)` instead of building the request yourself.

If you write a service that needs to follow changes as they happen, use [`@amrc-factoryplus/rx-client`](../js-rx-client/README.md), which extends this client with `rxjs` Observables. If you want to call the APIs from the command line instead, read [Call the ACS APIs](../../docs/guides/access/call-the-apis.md).

## Install

Inside this repository, depend on the library by path, as every service does:

```json
"dependencies": {
    "@amrc-factoryplus/service-client": "file:../lib/js-service-client"
},
"optionalDependencies": {
    "@amrc-factoryplus/gssapi": "file:../lib/js-gssapi"
}
```

The second entry installs the in-tree Kerberos module. [Shared libraries](../../docs/development/libraries.md) explains why each service declares it itself.

Outside this repository, install the package from npm:

```sh
npm install @amrc-factoryplus/service-client
```

Kerberos sign-in needs a native GSSAPI module. The client loads `@amrc-factoryplus/gssapi` if it is installed and the upstream `gssapi.js` (an optional dependency of this package) if it is not (`lib/deps.js`). Both need the Kerberos development headers to build (`libkrb5-dev` on Debian and Ubuntu). If you sign in with a password or a Keycloak token instead, you can install without them by adding `--omit=optional`.

The published versions come from separate library releases, so they can lag behind the code in this directory, and the `version` in `package.json` here is not the published version (the release workflow sets it from the tag).

## Usage

This program lists every device in ConfigDB with its name:

```js
import { ServiceClient, UUIDs } from "@amrc-factoryplus/service-client";

const fplus = new ServiceClient({ env: process.env });

const devices = await fplus.ConfigDB.class_members(UUIDs.Class.Device);
for (const uuid of devices) {
    const info = await fplus.ConfigDB.get_config(UUIDs.App.Info, uuid);
    console.log("%s %s", uuid, info?.name);
}
```

Run it with the Directory URL of your install and a credential, for example a user name and password:

```sh
export DIRECTORY_URL=https://directory.acs.example.com
export SERVICE_USERNAME=jane.smith
export SERVICE_PASSWORD='...'
node list-devices.js
```

Or with a Kerberos ticket, by leaving out `SERVICE_USERNAME` and `SERVICE_PASSWORD` and running `kinit` first. The client then uses the credentials cache that `KRB5CCNAME` names, or the default one. [Call a service with a Kerberos ticket](../../docs/guides/access/call-the-apis.md#call-a-service-with-a-kerberos-ticket) shows the `krb5.conf` a workstation needs.

The user you sign in as needs permission to list the class members and read the entries. ConfigDB answers 403 otherwise, and the method throws a `ServiceError`.

## Options

Pass options to `new ServiceClient({ ... })` as one object. If you pass `env` (usually `process.env`), the client reads the environment variables in the second column, and any option you also pass directly wins over the environment (`lib/service-client.js`).

| Option | Environment variable | Meaning |
|---|---|---|
| `directory_url` | `DIRECTORY_URL` | URL of the Directory. Required, unless you set the URL of every service you use. |
| `username` | `SERVICE_USERNAME` | User name for Basic sign-in. A name without `@` gets the service's realm added. |
| `password` | `SERVICE_PASSWORD` | Password for Basic sign-in. Without a user name and password the client uses Kerberos (GSSAPI). |
| `bearer_jwt` | | A Keycloak access token, or a function (it can be `async`) that returns one. When set, the client sends it to every service, including the MQTT broker. The function is called again with the rejected token when a service answers 401, so it can refresh. |
| `authn_url`, `configdb_url`, `mqtt_url` | `AUTHN_URL`, `CONFIGDB_URL`, `MQTT_URL` | Fixed URLs for the Auth service, ConfigDB and the MQTT broker, used instead of asking the Directory. |
| `files_url`, `dataAccess_url` | | Fixed URLs for the Files and Data Access services. |
| `verbose` | `VERBOSE` | Which log channels to print. See [Logging](#logging). |
| `mqtt_watchdog_timeout` | `MQTT_WATCHDOG_TIMEOUT` | If an MQTT client from this library stops trying to reconnect for this many seconds, the process exits so that Kubernetes restarts it. The value must be a whole number. Unset, empty or `0` turns the watchdog off. |
| `root_principal` | `ROOT_PRINCIPAL` | A Kerberos name that passes every permission check made with `Auth.check_acl` and `Auth.fetch_acl`. |
| `bootstrap_acl` | `BOOTSTRAP_ACL` | Permission entries to use before the Auth service is available, one per line as `principal:permission:target`. The realm is added to each principal. |
| `realm` | `REALM` | The Kerberos realm added to `bootstrap_acl` principals. |
| `bootstrap_uuids` | | Names for the permission and target UUIDs in `bootstrap_acl`. |
| `browser` | | Set to `true` in a browser. The client then uses the browser's own `fetch` and WebSocket MQTT. It does not detect a browser by itself. |
| `cache` | | Default HTTP cache mode for every request, such as `"no-cache"`. |
| `ws_timeout` | | How long, in milliseconds, to wait for a WebSocket to a service to open. The default is 20 seconds. |

The service-side code in ACS also passes `bootstrap_uuids` and its own settings through this object, which is why every service interface can read all the options.

## API

`ServiceClient` creates one object for each service the first time you use it, and keeps it. Each one wraps that service's HTTP API.

| Property | Class | What it does |
|---|---|---|
| `fplus.Directory` | `Directory` | Service records and URLs (`get_service_info`, `get_service_url`), and the Sparkplug address of a device (`get_device_info`, `get_device_address`). |
| `fplus.ConfigDB` | `ConfigDB` | Config entries (`get_config`, `get_config_with_etag`, `put_config`, `patch_config`, `delete_config`, `list_configs`, `get_all_configs`), objects (`create_object`, `mark_object_deleted`), classes (`class_members`, `class_subclasses`, `class_add_member` and the rest) and JSONPath queries (`search`, `resolve`). `put_config` and `patch_config` accept `{ etag }` and fail with status 412 if the entry has changed. |
| `fplus.Auth` | `Auth` | Permission checks (`check_acl`, `fetch_acl`), identities and principals (`whoami`, `whoami_uuid`, `resolve_principal`, `find_principal`, `create_principal`, `add_identity`, `delete_identity`) and grants (`list_grants`, `get_grant`, `find_grants`, `add_grant`, `set_grant`, `delete_grant`). |
| `fplus.CmdEsc` | `CmdEsc` | Sends a Sparkplug command to a device through the Command Escalation service (`request_cmd`, `rebirth`). |
| `fplus.MQTT` | `MQTTInterface` | `mqtt_client()` returns an [MQTT.js](https://github.com/mqttjs/MQTT.js) client connected to the ACS broker and signed in. `basic_sparkplug_node()` builds a minimal Sparkplug node on it. |
| `fplus.Files` | `Files` | Lists, downloads and uploads files in the File service. |
| `fplus.DataAccess` | `DataAccess` | Datasets in the Data Access service: list, read, create, update, delete and download. |
| `fplus.Git` | `Git` | Builds the URL of a repository on the ACS Git server, by UUID or by path (`repo_by_uuid`, `repo_by_path`), and gives an authenticated remote for `isomorphic-git` (`remote`). |
| `fplus.UserAdmin` | `UserAdmin` | Creates users through the User Admin service (`create_user`). |
| `fplus.Discovery` | `Discovery` | Looks up and overrides service URLs (`service_url`, `set_service_url`). |
| `fplus.Fetch` | `Fetch` | The signed-in HTTP client that the others use. `fplus.fetch({ service, url })` calls any Factory+ service by its UUID and returns a standard `Response`. |

Every service class also has `ping()` and `version_satisfies(range)`, which read the service's `/ping` route. Methods throw a `ServiceError` (with `service` and `status` properties) when the service answers with a status the method does not expect. Most reads of something that does not exist return `undefined`. `fplus.fetch` does not throw on a network failure and returns a `Response` with status 0 instead.

`fplus.uncached()` returns a second client with the same options that does not use the HTTP cache. Use it to read a value you are about to change.

The package also exports:

- `UUIDs`: the well-known UUIDs, grouped as `UUIDs.Class`, `UUIDs.App`, `UUIDs.Service`, `UUIDs.Permission`, `UUIDs.Special`, `UUIDs.Schema` and `UUIDs.Group` (`lib/uuids.js`).
- `Debug`: the logger behind `fplus.debug`.
- `Address`, `Topic`, `MetricBuilder` and `MetricTree`: Sparkplug addresses, topics and metric trees. `SpB` is the Sparkplug B payload encoder and decoder, and `SpB.decodeToNative` decodes with `Date` and `BigInt` values.
- `jwt_context` and `without_jwt`: the per-request Keycloak token that [`@amrc-factoryplus/service-api`](../js-service-api/README.md) sets, so that a service calls other services as the user who called it.
- Helpers that several services share: ISA-95 placements and the UNS hierarchy (`lib/isa95.js`), Edge Agent connection entries (`lib/edge-connection.js`), engineering units (`lib/eng-units.js`), name-based (version 5) UUIDs (`lib/uuid-v5.js`) and `k8sname`, which turns strings into a valid Kubernetes resource name.

The JSDoc comments in `lib/` are the full reference for each method.

Some parts are kept only for older code. `ConfigDB.watcher()` loads `@amrc-factoryplus/sparkplug-app` and `rxjs`, which this package does not install, so use the notify interface in `@amrc-factoryplus/rx-client` instead. `MQTT.sparkplug_app()` also needs `@amrc-factoryplus/sparkplug-app` installed. `Directory.register_service_url()` is not needed, because service setup registers service URLs. `init()` does nothing and returns the client, and the services in this repository still call it.

## Logging

`verbose` (or `VERBOSE`) is a comma-separated list of log channels. `ALL` or `1` prints every channel, and `!name` hides one channel, so `ALL,!token` prints everything except the token messages. The library logs on channels such as `fetch`, `token`, `service`, `discovery`, `mqtt`, `acl` and `configdb`. Use `fplus.debug.bound("my-channel")` to get a logging function for your own code:

```js
const log = fplus.debug.bound("report");
log("Found %s devices", devices.length);
```

## Develop

The code is in `lib/`, with one file per service class in `lib/service/`. Follow the [code style](../../docs/development/code-style.md) of the files around your change.

When you change this library, the services pick up the change the next time their dependencies are installed. [Shared libraries](../../docs/development/libraries.md) explains the copied and linked installs, and the import check that stops a library from using a package it does not declare.

`lib/unece-units.js` is generated. To rebuild it, download `Schema/UNECE_to_OPCUA.csv` from the OPC Foundation's UA-Nodeset repository and run:

```sh
node tools/gen-unece-units.js UNECE_to_OPCUA.csv
```

## Test

The tests use the Node.js test runner and need no cluster:

```sh
npm install --omit=optional
npm test
```

Lint with `make lint`, which runs `npx eslint lib`. No CI workflow runs these tests on their own. A change here runs the tests of the services that use the library (for example `acs-files-tests.yaml` and `service-setup-tests.yaml`), and the import check in `js-imports.yaml` on every pull request. [Testing](../../docs/development/testing.md) lists the workflows.

## Related

- [Call the ACS APIs](../../docs/guides/access/call-the-apis.md): signing in from a workstation with a ticket, a password or a token.
- [Authentication reference](../../docs/reference/authentication.md): which credentials each service accepts.
- [Change-notify API (notify v2)](../../docs/reference/notify-v2.md): the WebSocket interface that `rx-client` uses to follow changes.
- [Writing a central service](../../docs/development/writing-a-service.md): a complete service built on this library.
- [Shared libraries](../../docs/development/libraries.md): the other libraries in `lib/`.

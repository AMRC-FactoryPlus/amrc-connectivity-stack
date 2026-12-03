# Factory+ service API framework (JavaScript)

`@amrc-factoryplus/service-api` is the server half of a Factory+ HTTP service. Every JavaScript service in ACS that serves an HTTP API, such as ConfigDB, Auth, the Directory and Files, builds it with this library, so the sign-in rules, the `/ping` and `/token` routes and the change-notify WebSocket work the same way on every service. Use it when you write a new service.

| | |
|---|---|
| Type | Library |
| Status | Stable |
| Language | JavaScript (ES modules), Node.js only (not Windows) |
| Package | `@amrc-factoryplus/service-api` |
| Published | npm has an old version (0.0.2). Use it from this repository. |

`WebAPI` is an [Express 5](https://expressjs.com/) server with the Factory+ parts added. It checks the credentials on every request before your routes run, and accepts four kinds:

- **Basic**, a user name and password, checked against the Kerberos KDC. A user name without `@` gets the service's realm added.
- **Negotiate**, a Kerberos (GSSAPI) ticket.
- **Bearer** with a service token from the service's own `POST /token` route. A token lasts 3 hours.
- **Bearer** with a Keycloak access token (a JWT), when `OIDC_DISCOVERY_URL` is set.

After a successful check, `req.auth` holds the caller's identity: a Kerberos name such as `jane.smith@ACS.EXAMPLE.COM`, or a principal UUID for a Keycloak token. A request with no valid credentials gets 401, and if the service cannot reach Keycloak to check a token it answers 503. Your routes decide what the caller may do, usually by checking their permissions with the Auth service ([`fplus.Auth.check_acl`](../js-service-client/README.md#api)).

## Install

Depend on the library by path, with the client libraries it is used with:

```json
"dependencies": {
    "@amrc-factoryplus/rx-client": "file:../lib/js-rx-client",
    "@amrc-factoryplus/service-api": "file:../lib/js-service-api",
    "@amrc-factoryplus/service-client": "file:../lib/js-service-client"
},
"optionalDependencies": {
    "@amrc-factoryplus/gssapi": "file:../lib/js-gssapi"
}
```

The Kerberos checks need a native GSSAPI module, which the library takes from the service client. [Shared libraries](../../docs/development/libraries.md) explains the `optionalDependencies` entry.

## Usage

This is the shape of a service's entry point, `bin/api.js`, cut down from `acs-configdb/bin/api.js`:

```js
import { RxClient }             from "@amrc-factoryplus/rx-client";
import { APIError, WebAPI }     from "@amrc-factoryplus/service-api";

import { GIT_VERSION }          from "../lib/git-version.js";

const { env } = process;

const fplus = await new RxClient({ env }).init();

function routes (app) {
    app.get("/v1/thing/:uuid", async (req, res) => {
        const ok = await fplus.Auth.check_acl(
            req.auth, Perm.ReadThing, req.params.uuid, true);
        if (!ok) throw new APIError(403);

        res.json({ uuid: req.params.uuid });
    });
}

const api = await new WebAPI({
    ping:       {
        version:    "1.0.0",
        service:    Service.MyService,
        software:   {
            vendor:         "My Org",
            application:    "my-service",
            revision:       GIT_VERSION,
        },
    },
    debug:      fplus.debug,
    realm:      env.REALM,
    hostname:   env.HOSTNAME,
    keytab:     env.SERVER_KEYTAB,
    http_port:  env.PORT,
    max_age:    env.CACHE_MAX_AGE,
    routes,
}).init();

api.run();
```

`Perm.ReadThing` and `Service.MyService` stand for UUIDs your service defines in its `lib/constants.js`. Throw an `APIError` with an HTTP status from a route handler, and `WebAPI` sends that status. Do not write your own error handling around each route. A `ServiceError` from the service client (a failed call to another service) becomes 503, and any other error becomes 500.

[Writing a central service](../../docs/development/writing-a-service.md#2-serving-an-http-api) walks through a complete service, including the Kerberos keytab and Helm chart parts.

## API

### `WebAPI`

`new WebAPI(opts)`, then `await api.init()` to build the Express app, then `api.run()` to start listening. `api.app` is the Express app and `api.http` is the Node.js HTTP server.

| Option | Default | Meaning |
|---|---|---|
| `routes` | | A function that is called with the Express app and adds the service's routes. Required. |
| `ping` | | The object that `GET /ping` returns. ACS services put the service UUID, API version and software revision in it. |
| `realm` | | The Kerberos realm, added to Basic user names that have no `@`. |
| `hostname` | | The host name the service has an `HTTP/<hostname>` key for in its keytab. |
| `principal` | | The service principal, instead of `hostname`, for a key that is not an `HTTP/` principal. |
| `keytab` | | Path to the keytab that holds the service's key. |
| `http_port` | `80` | The port to listen on. |
| `max_age` | | If set, `GET` responses get `Cache-Control: max-age=<max_age>`. |
| `body_limit` | `100kb` | The largest request body accepted. |
| `body_type` | `json` | `json` decodes JSON and JSON merge-patch bodies. `raw` gives every body to the routes as a `Buffer`. |
| `request_timeout` | Node.js default (5 minutes) | How long, in milliseconds, a client has to send the whole request. Raise it for slow uploads. |
| `debug` | | The service client's `fplus.debug`, used for the request log on the `http` channel. |
| `public` | | A path pattern (as in Express) that may be called without credentials. |
| `session_length` | 3 hours | How long a token from `/token` lasts, in milliseconds. |
| `basic_cache_ms` | `60000` | How long a checked Basic password is trusted before the KDC is asked again. `0` turns the cache off. |
| `forward_jwt` | `true` | When a caller signs in with a Keycloak token, send the same token on the service's own calls to other services, so they act as the caller. Set `false` for a service that checks permissions itself and then acts with its own rights. |
| `oidc_discovery_url` | `OIDC_DISCOVERY_URL` | The Keycloak OpenID discovery URL. Without it, the service does not accept Keycloak tokens. |

The ACS services pass most of these from environment variables in `bin/api.js` (`REALM`, `HOSTNAME`, `SERVER_KEYTAB`, `PORT`, `CACHE_MAX_AGE` and others), and the Helm chart sets those variables. Two variables are read by the library itself: `OIDC_DISCOVERY_URL` and `NOTIFY_MAX_BUFFER`.

`WebAPI` also sets CORS headers on every response, logs each request with its status, and answers any route it does not know with 404.

### `Notify`

`Notify` serves the change-notify WebSocket at `/notify/v2`, which [`@amrc-factoryplus/rx-client`](../js-rx-client/README.md) and other clients use to follow changes. Create it after `api.init()`:

```js
const notify = new Notify({ api, log: fplus.debug.bound("notify") });
notify.watch("v1/thing/:uuid", (session, uuid) => watch_thing(session, uuid));
notify.search("v1/thing/", (session) => search_things(session));
notify.run();
```

`watch(path, handler)` answers WATCH requests for paths that match the pattern, and `search(path, handler)` answers SEARCH requests. Each handler gets the session (whose `principal` is the caller) and the values from the path.

- A WATCH handler returns an Observable of updates, or `undefined` if it cannot answer that path. The `Response` class in [`@amrc-factoryplus/rx-util`](../js-rx-util/README.md) builds an update with `toUpdate()`.
- A SEARCH handler returns `{ acl, full, updates }`: an `rxjs` operator that sends 403 while the caller lacks permission, an async function that returns the full set of children, and an Observable of updates to single children.

The handlers in `acs-auth/lib/notify.js` (WATCH) and `acs-configdb/lib/notify.js` (WATCH and SEARCH) are working examples.

When a client reads more slowly than updates arrive, `Notify` holds back its updates once more than `max_buffer` bytes are waiting to be sent, and then sends only the latest state. The default is the `NOTIFY_MAX_BUFFER` environment variable, or 8 MiB.

[Change-notify API (notify v2)](../../docs/reference/notify-v2.md) is the specification of the protocol.

### Other exports

| Export | What it does |
|---|---|
| `APIError` | An error with an HTTP `status`, for route handlers to throw. |
| `FplusHttpAuth` | The sign-in middleware that `WebAPI` uses, if you need it on another Express app. |
| `JwtVerifier`, `looks_like_jwt`, `AuthUnavailable` | The Keycloak token checks behind `FplusHttpAuth`. |
| `WatchFilter`, `SearchFilter` | The path matchers behind `Notify.watch` and `Notify.search`. |
| `forward(dest)` | Express middleware that passes a request on to another route of the same app, filling `:name` parts of `dest` from the request's parameters. |
| `jmp_match(value, filter)` | True if applying `filter` as a JSON merge patch to `value` would change nothing. SEARCH filters use it. |
| `json_equal(a, b)` | Compares two values as they would be written as JSON. |

## Develop

The code is in `lib/`: `webapi.js` (the server), `auth.js` and `jwt.js` (sign-in), `notify-v2.js` and `notify-outbox.js` (change-notify) and `util.js`. Follow the [code style](../../docs/development/code-style.md) of the files around your change, and lint with `make lint`.

## Test

The tests use the Node.js test runner and need no cluster or Kerberos:

```sh
(cd ../js-rx-util && npm install)
(cd ../js-service-client && npm install --omit=optional)
npm install
npm test
```

No CI workflow runs these tests on their own. A change here runs the tests of the services that use the library (for example `acs-files-tests.yaml`), and the import check on every pull request. [Testing](../../docs/development/testing.md) lists the workflows.

## Related

- [Writing a central service](../../docs/development/writing-a-service.md): a complete service built on this library.
- [Authentication reference](../../docs/reference/authentication.md): the credentials each ACS service accepts.
- [Change-notify API (notify v2)](../../docs/reference/notify-v2.md): the WebSocket protocol `Notify` serves.
- [Factory+ service client](../js-service-client/README.md): the client side, for calling other services.

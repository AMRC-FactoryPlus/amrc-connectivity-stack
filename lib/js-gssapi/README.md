# GSSAPI bindings for Node.js (ACS fork)

`@amrc-factoryplus/gssapi` gives Node.js the GSSAPI calls that the ACS services use to sign in with Kerberos. It is a fork of [gssapi.js](https://www.npmjs.com/package/gssapi.js) 2.0.1 that never asks the KDC for delegated credentials, and this page is for developers who need to know why it exists and how the services pick it up.

| | |
|---|---|
| Type | Library (fork) |
| Status | Stable |
| Language | C++ native module with a JavaScript wrapper, Node.js |
| Package | `@amrc-factoryplus/gssapi` |
| Published | Not published. Use it from this repository. |
| Upstream | gssapi.js 2.0.1, from `bitbucket:karoshealth/node-gssapi`, MIT licence |

The JavaScript API is the same as upstream. The one change in behaviour is described below.

## Install

The [service client](../js-service-client/README.md) loads this library when it is installed and falls back to the upstream `gssapi.js` when it is not. Because a `file:` dependency that a linked library declares is not installed for the service that uses it, each service that signs in with Kerberos declares the fork itself, as an optional dependency:

```json
"optionalDependencies": {
    "@amrc-factoryplus/gssapi": "file:../lib/js-gssapi"
}
```

Add the same block to a new service, or it gets upstream `gssapi.js` and its delegation requests.

The install step builds the native module with cmake-js. That needs `cmake`, a C++ compiler and the MIT Kerberos headers and libraries (`libkrb5-dev` on Debian and Ubuntu, `krb5-dev` on Alpine). The build is the same as upstream.

## No credential delegation

Upstream passes `GSS_C_DELEG_FLAG` to `gss_init_sec_context` every time. That makes libkrb5 ask the KDC for a forwarded ticket-granting ticket each time a client context is created, which is every time a Factory+ client fetches an HTTP token or connects to MQTT. An ACS service gets its ticket-granting ticket from a keytab, and that ticket is not forwardable, so the KDC refuses the request and logs a line like this one:

```text
TGS_REQ ... TGT NOT FORWARDABLE: authtime ...,
    sv1example@ACS.EXAMPLE.COM for krbtgt/ACS.EXAMPLE.COM@ACS.EXAMPLE.COM,
    KDC can't fulfill requested option
```

libkrb5 then drops the flag and carries on without delegation. Sign-in still works, but each token costs an extra round trip to the KDC and a KDC log line. When many services reconnect at once, that adds up to a lot of KDC traffic and log noise.

Nothing in Factory+ uses delegated credentials, because the server side (`acceptSecContext`) discards them, so this fork does not ask for delegation at all. If a service ever needs delegation, add it as an option on the context that needs it, not as a default for every context.

## API

The API is the upstream gssapi.js API, described by `dist/index.d.ts`. The C++ source is in `src/`, and `CMakeLists.txt` drives the build.

## Develop

Keep the API the same as upstream, so that the service client can still fall back to `gssapi.js`. If you change the native code, record the change in this README next to the delegation change.

## Test

The library has no tests of its own. To check a change, build a service that uses it and sign in to a running install, then check the KDC log has no `TGT NOT FORWARDABLE` lines for that service.

## Related

- [Factory+ service client (JavaScript)](../js-service-client/README.md): the library that loads this one.
- [Authentication](../../docs/reference/authentication.md): how ACS services sign in.
- [Shared libraries](../../docs/development/libraries.md): the other libraries in `lib/`.

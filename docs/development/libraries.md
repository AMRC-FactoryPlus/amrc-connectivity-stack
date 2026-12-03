# Shared libraries

This page lists the shared libraries in `lib/` and explains how services and drivers depend on them. It is for contributors who change a service or driver and need to know which library does what, and for anyone who wants to use an ACS library in their own code.

Every library lives in the same repository as the services that use it, and the services build against the copy in the same commit. That way a change to a library and the services that need it can go in one pull request, and a release of ACS always contains matching versions.

## The libraries

| Directory | Package or application | Language | What it is for | Used by |
|---|---|---|---|---|
| [`lib/js-service-client`](../../lib/js-service-client/README.md) | `@amrc-factoryplus/service-client` | JavaScript | The main Factory+ client. `ServiceClient` finds services through the Directory, signs in with Kerberos or a password, and gives access to Auth, ConfigDB, Directory, MQTT, Files and the other services. It also holds the well-known UUIDs (`UUIDs`) and Sparkplug helpers. | Almost every JavaScript service |
| [`lib/js-rx-client`](../../lib/js-rx-client/README.md) | `@amrc-factoryplus/rx-client` | JavaScript | `RxClient`, which extends `ServiceClient` with `rxjs` Observables, so a service can follow changes in ConfigDB and Auth as they happen. | Most JavaScript services |
| [`lib/js-rx-util`](../../lib/js-rx-util/README.md) | `@amrc-factoryplus/rx-util` | JavaScript | `rxjs` operators and helpers that several services share. | Most JavaScript services |
| [`lib/js-service-api`](../../lib/js-service-api/README.md) | `@amrc-factoryplus/service-api` | JavaScript | The HTTP side of a service: `WebAPI` (an Express server with Factory+ authentication and `/ping`), `APIError`, and change-notify helpers. | Every JavaScript service with an HTTP API |
| [`lib/js-pg-client`](../../lib/js-pg-client/README.md) | `@amrc-factoryplus/pg-client` | JavaScript | Logging, transactions and connection recovery on top of `node-postgres`. | `acs-auth`, `acs-configdb`, `acs-directory` |
| [`lib/js-sparkplug-app`](../../lib/js-sparkplug-app/README.md) | `@amrc-factoryplus/sparkplug-app` | JavaScript | `SparkplugApp`, which subscribes to Sparkplug messages on the MQTT broker and presents each node and device as `rxjs` Observables. | `acs-admin`, `acs-monitor` |
| [`lib/js-edge-driver`](../../lib/js-edge-driver/README.md) | `@amrc-factoryplus/edge-driver` | JavaScript | The base classes for a JavaScript driver: `PolledDriver` and `AsyncDriver`. | The JavaScript `edge-*` drivers |
| [`lib/js-gssapi`](../../lib/js-gssapi/README.md) | `@amrc-factoryplus/gssapi` | C++ and JavaScript | A fork of the `gssapi.js` Kerberos bindings that does not request credential delegation. See [The Kerberos (GSSAPI) fork](#the-kerberos-gssapi-fork). | Services that sign in with Kerberos |
| [`lib/js-json-schema-ref-parser`](../../lib/js-json-schema-ref-parser/README.md) | `@apidevtools/json-schema-ref-parser` | TypeScript | A copy of the upstream JSON Schema `$ref` parser, compiled to ES modules because the CommonJS version would not bundle into the Admin. | `acs-admin` |
| [`lib/edge-scout-schemas`](../../lib/edge-scout-schemas/README.md) | `@amrc-factoryplus/edge-scout-schemas` | JSON Schema and JavaScript | The JSON Schemas for every Edge Scout message, and the fixtures that the Edge Agent, the driver libraries and the drivers test against. | `acs-edge`, and the tests of `acs-admin`, `acs-service-setup` and the drivers |
| [`lib/py-edge-driver`](../../lib/py-edge-driver/README.md) | `amrc.factoryplus.edge_driver` | Python 3.13 or later | The Python driver library, a port of the JavaScript one. | No driver in this repository yet |
| [`lib/py-service-client`](../../lib/py-service-client/README.md) | `amrc.factoryplus.service_client` | Python 3.11 or later | A Factory+ client for Python services. | `acs-user-admin`, `acs-krb-keys-operator` |
| [`lib/py-python-kadmv`](../../lib/py-python-kadmv/README.md) | `python-kadmV` (module `kadmin`) | Python and C | Python bindings for the Kerberos admin interface (kadm5). | `acs-user-admin`, `acs-krb-keys-operator` |
| [`lib/rs-edge-driver`](../../lib/rs-edge-driver/README.md) | `rs-edge-driver` crate | Rust | The Rust driver library. | The Rust `edge-*` drivers |
| [`lib/java-service-client`](../../lib/java-service-client/README.md) | Java Factory+ client | Java | A Factory+ client for Java services. | `acs-mqtt`, `acs-metadb`, `acs-keycloak-spi` |
| `lib/java-base-pom` | `base-pom` (Maven parent POM) | Java | The Maven parent POM that `lib/java-service-client` builds on. | `lib/java-service-client` |
| [`lib/ex-service-client`](../../lib/ex-service-client/README.md) | application `:fplus` | Elixir | A Factory+ client for Elixir services. | `acs-ingest` |
| [`lib/ex-sparkplug`](../../lib/ex-sparkplug/README.md) | application `:sparkplug_b` | Elixir | Sparkplug B decoding, topics and host state. | `lib/ex-service-client`, `acs-ingest` |
| [`lib/erl-kerlberos`](../../lib/erl-kerlberos/README.md) | `kerlberos` | Erlang | A fork of the kerlberos Kerberos library. Its [`FORK.md`](../../lib/erl-kerlberos/FORK.md) lists every patch. | `lib/ex-service-client` |

For drivers, [Writing a driver](writing-a-driver.md) compares what the JavaScript, Python and Rust driver libraries support.

## Using a JavaScript library in a service

A service names each library it uses as a `file:` dependency in its `package.json`, with a path relative to the service's directory:

```json
"dependencies": {
    "@amrc-factoryplus/rx-client": "file:../lib/js-rx-client",
    "@amrc-factoryplus/service-client": "file:../lib/js-service-client",
    "rxjs": "^7.8.2"
}
```

List every library that your code imports in your own `package.json`, even when another library you use already depends on it. npm can skip a `file:` dependency that is declared only inside another `file:` library without reporting an error, which is why every service lists the Kerberos fork described below itself.

npm installs these dependencies in one of two ways, and the difference matters when you run tests on your own machine.

- **Copied, with `--install-links`.** npm copies each library into `node_modules` and installs the library's own dependencies there. The Dockerfiles (`npm install --save=false --install-links`) and `make setup` in a service directory (`npm install --no-save --install-links`, from `mk/acs.js.mk`) both do this. After you change a library, run the install again so the service gets the new copy.
- **Linked, which is npm's default.** npm links `node_modules/@amrc-factoryplus/<name>` to `lib/js-<name>`, so a change to the library takes effect at once. A linked library looks for its own dependencies in its own folder, so you must also run `npm install` in each `lib/js-*` directory the service uses. The CI test workflows do this, for example `.github/workflows/acs-files-tests.yaml`.

Add `--omit=optional` when you install on a machine without the Kerberos development headers (`libkrb5-dev` on Debian or Ubuntu), so npm leaves out the native Kerberos module. The tests do not need it. [Testing](testing.md) has the full commands.

The Docker builds can reach `lib/` because `mk/acs.docker.mk` and `.github/workflows/publish.yml` pass it to `docker buildx build` as an extra build context called `lib`, and each Dockerfile that uses a library copies it into the image with `COPY --from=lib`. This is why every library sits under `lib/` and not inside one service.

### The Kerberos (GSSAPI) fork

`lib/js-service-client` signs in to Factory+ services with Kerberos through GSSAPI. It loads `@amrc-factoryplus/gssapi` (the fork in `lib/js-gssapi`) if it is installed, and falls back to the upstream `gssapi.js` package if it is not (`lib/js-service-client/lib/deps.js`). The upstream package asks the KDC for a forwarded ticket every time a client signs in, which the KDC refuses for ACS service accounts because their tickets come from a keytab and are not forwardable, so each sign-in costs an extra refused request. The fork does not ask.

The fork is only installed when the service lists it itself, because the service client does not depend on it. So every service that signs in with Kerberos has this line in its `package.json`:

```json
"optionalDependencies": {
    "@amrc-factoryplus/gssapi": "file:../lib/js-gssapi"
}
```

Add the same line to a new service. It is an optional dependency so that `npm install` still works on a machine without the Kerberos headers. The fork is not published to npm.

## Other languages

- **Python.** A Python service depends on a library by path. `acs-user-admin/pyproject.toml` uses `{ path = "../lib/py-service-client", develop = true }`, and the Dockerfiles of `acs-user-admin` and `acs-krb-keys-operator` copy the libraries in from the `lib` build context.
- **Rust.** A driver in this repository depends on `lib/rs-edge-driver` by path. [Writing a Rust driver](rust-drivers.md#using-the-library-from-outside-this-repository) covers a driver kept elsewhere.
- **Elixir.** Projects use path dependencies such as `{:fplus, path: "../lib/ex-service-client"}`, which also brings in `lib/ex-sparkplug` and `lib/erl-kerlberos`. The `lib/ex-service-client` README explains how an application outside this repository takes all three from git.
- **Java.** `make -C lib` builds `lib/java-base-pom` and `lib/java-service-client` with Maven. Each ACS release publishes both to GitHub Packages (the `java-libs` job in `.github/workflows/publish.yml`).

## Published packages

Code outside this repository can use some of the libraries from a package registry. The published versions are made by separate releases, so they can lag behind the copy in `lib/`.

- **npm.** A GitHub release tagged `js/<name>/v<version>` publishes `lib/js-<name>` to npm (`.github/workflows/release.yaml` and `js-lib.yaml`), and the workflow sets the package version from the tag. So the `version` in a library's `package.json` is not the published version. [Making a release](releasing.md) describes the tags. Check the package on npm for the versions that exist. For example, `@amrc-factoryplus/edge-driver` on npm stops at 0.1.1, which comes before typed writes and Edge Scout, so a driver outside this repository cannot use those features from npm yet.
- **GitHub Packages (Maven).** `lib/java-base-pom` and `lib/java-service-client`, at the version of each ACS release.
- **Not published.** The Python and Elixir libraries, `lib/js-gssapi`, `lib/js-pg-client`, `lib/js-rx-client`, `lib/edge-scout-schemas` and `lib/js-json-schema-ref-parser`. Rust drivers outside this repository depend on `lib/rs-edge-driver` through git instead.

## Next steps

- [Writing a central service](writing-a-service.md) uses `lib/js-rx-client` and `lib/js-service-api` in a real service.
- [Writing a driver](writing-a-driver.md) uses the driver libraries.
- [Testing](testing.md) explains how to run each library's tests.

# ACS ConfigDB

ConfigDB is the Factory+ Config Store, the service where almost all ACS configuration lives. ConfigDB holds every object, with its classes and the JSON configuration that each application keeps for the object. Every other ACS service and the Admin read and write the ConfigDB.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-configdb` |
| Helm values key | `configdb` in `deploy/values.yaml` |
| Factory+ service | `ConfigDB` (`af15f175-78a0-4e05-97c0-2a0bb82b9f3b`) |

## What the ConfigDB does

ConfigDB stores two kinds of data in its own PostgreSQL database (`configdb`, on the chart's shared PostgreSQL server):

- Objects and classes. Every Factory+ thing, such as a device, a principal, a schema or an application, is an object with a UUID. Objects are grouped into classes, and a class can contain subclasses. [The ConfigDB object model](../docs/concepts/configdb-object-model.md) explains how objects and classes work.
- Configuration entries. For each application (itself an object), ConfigDB keeps one JSON document per object. An application can have a JSON Schema, and ConfigDB refuses an entry that does not match the schema.

Clients read and write over HTTP. A client that needs to follow a class or an entry watches it over the [notify/v2](../docs/reference/notify-v2.md) WebSocket instead of polling. ConfigDB checks every request against the caller's grants in the Auth service.

ConfigDB also runs as a Sparkplug node (`<acs.organisation>-Service-Core/Config_DB`) and announces changed configuration over MQTT. Clients find the ConfigDB URL through the Directory.

The chart backs up the ConfigDB database with `pg_dump` before every `helm upgrade`. [Back up and restore ACS](../docs/guides/operate/back-up-and-restore.md) covers the automatic backup, a manual backup and a restore.

## Configuration

| Helm value | Default | Meaning |
|---|---|---|
| `configdb.enabled` | `true` | Deploy ConfigDB. Nearly every other service needs ConfigDB |
| `configdb.verbosity` | `"ALL,!query,!acl,!notify-msg"` | Debug log tags, passed as `VERBOSE`. The default turns off the tags that log a payload on every request |
| `configdb.bodyLimit` | `100kb` | The largest request body ConfigDB accepts, and so the largest configuration entry |
| `configdb.classLookupInterval` | `1000` | The shortest time in milliseconds between the class lookups that ConfigDB runs for notify watchers when classes change |
| `configdb.mqttWatchdogTimeout` | `300` | Seconds with no MQTT connection and no attempt to connect, after which ConfigDB exits and Kubernetes restarts the pod. `0` turns the check off |
| `configdb.resources` | `{}` | Resource requests and limits for the `webapi` container. The comment in `deploy/values.yaml` gives the memory one large site measured |
| `configdb.backup.enabled` | `true` | Run a `pg_dump` of the ConfigDB before every `helm upgrade` |
| `configdb.backup.retention` | `5` | How many backups to keep |
| `configdb.backup.storageSize` | `1Gi` | The size of the backup volume |

The chart sets the service's environment in `deploy/templates/configdb/configdb.yaml`. Besides the standard settings every ACS service reads (`REALM`, `HOSTNAME`, `SERVER_KEYTAB`, `CLIENT_KEYTAB`, `PORT`, `DIRECTORY_URL`, `ROOT_PRINCIPAL`, `PGHOST`, `PGUSER`, `PGDATABASE`), ConfigDB reads these:

| Variable | Meaning |
|---|---|
| `BODY_LIMIT` | From `configdb.bodyLimit` |
| `CLASS_LOOKUP_INTERVAL` | From `configdb.classLookupInterval` |
| `VERBOSE` | From `configdb.verbosity` |
| `MQTT_WATCHDOG_TIMEOUT` | From `configdb.mqttWatchdogTimeout` |
| `BOOTSTRAP_ACL` | Grants that ConfigDB applies without asking the Auth service. Auth reads the ConfigDB as it starts, so the chart uses this variable to give Auth's own account the reads it needs |
| `SPARKPLUG_ADDRESS`, `DEVICE_UUID`, `HTTP_API_URL` | The Sparkplug node ConfigDB publishes as, and the URL it announces |
| `MQTT_DISABLE` | Set to any value to run without MQTT. The chart does not set it |
| `OIDC_DISCOVERY_URL` | Where to find Keycloak. When the variable is set, ConfigDB accepts Keycloak tokens as well as Kerberos |

Before the service starts, these init containers run in order:

1. `wait-for-kdc` waits for the KDC.
2. `db-init` creates or migrates the database with `sql/migrate.sql`.
3. `load-dumps` loads the JSON dumps in the `configdb-json-dumps` ConfigMap with `bin/load-dump.js`.

## Interfaces

- HTTP, `/v2`: the current API, for objects, class membership and subclasses, and configuration entries with ETags. The routes are in `lib/api-v2.js`, and [the object model](../docs/concepts/configdb-object-model.md#the-api) describes them.
- HTTP, `/v1`: the older API, kept for older clients. Most of its routes forward to `/v2`, and `/v1` adds config search (`/v1/app/:app/search`) and dump loading (`POST /v1/load`).
- HTTP, `/load`: loads a dump of objects, classes and configuration entries, checked against `dump-schema.yaml`. Service setup loads the ACS dumps through `/load` on every install and upgrade.
- HTTP, `/editor`: a small built-in web editor. The Admin's **ConfigDB** page is the normal way to browse and edit the ConfigDB.
- WebSocket, `/notify/v2`: change notification for configuration entries, class members and subclasses (`lib/notify.js`).
- MQTT: a Sparkplug node that announces changed applications, devices and schemas.
- Grants: ConfigDB checks the ConfigDB permissions, such as read and write on an application, and create and delete on objects. Service setup defines these permissions in `acs-service-setup/dumps/`.

## Develop

ConfigDB is the reference for how a core ACS service is built, so read the ConfigDB code before you write a new service. `bin/api.js` shows the bootstrap shape (an `RxClient`, the collaborators, a `WebAPI` with the routes, then `run()`). The permission checks are in `lib/auth.js`, and the change-notify pattern is in `lib/notify.js`.

[Develop ACS](../docs/development/README.md) uses ConfigDB as its worked example and takes you through installing ConfigDB's dependencies and running its tests. The image builds from `Dockerfile` on the ACS PostgreSQL base images (`acs-base-pg-build` and `acs-base-pg-run`). The `make` targets come from `mk/acs.js.mk`.

To run ConfigDB on your machine against a local PostgreSQL with stubbed authentication, or to run the notify load benchmark, follow `bench/README.md`.

## Test

```sh
cd acs-configdb
npm test
```

`npm test` runs `node --test 'test/*.test.js'`. Some suites need a migrated PostgreSQL database and skip without one, and [Develop ACS, step 4](../docs/development/README.md#step-4-run-the-configdb-tests) shows how to start one in Docker and run them all.

In CI, `.github/workflows/acs-configdb-tests.yaml` runs every suite against PostgreSQL 16. The workflow runs on pull requests to `dev`, `main` or a `feature/**` branch that change anything under `acs-configdb/` or `lib/js-pg-client/`, or change `acs-service-setup/lib/retired-drivers.js` or the workflow file itself.

## Related

- [How ACS works](../docs/concepts/how-acs-works.md)
- [Write a new service](../docs/development/writing-a-service.md)

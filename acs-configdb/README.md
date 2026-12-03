# ACS ConfigDB

ConfigDB is the Factory+ Config Store, the service where almost all ACS configuration lives: every object, its classes and the JSON configuration that each application keeps for it. Every other ACS service and the Admin read and write it. This README is for contributors and for operators who need to know how the service runs.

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

- **Objects and classes.** Every Factory+ thing, such as a device, a principal, a schema or an application, is an object with a UUID, and objects are grouped into classes, which can contain subclasses. [The ConfigDB object model](../docs/concepts/configdb-object-model.md) explains how this works.
- **Configuration entries.** For each application (itself an object), ConfigDB keeps one JSON document per object. An application can have a JSON Schema, and ConfigDB refuses an entry that does not match it.

Clients read and write over HTTP, and watch for changes over the [notify/v2](../docs/reference/notify-v2.md) WebSocket, so a service can follow a class or an entry instead of polling. Every request is checked against the caller's grants in the Auth service.

ConfigDB also runs as a Sparkplug node (`<acs.organisation>-Service-Core/Config_DB`) and announces changed configuration over MQTT. Clients find its URL through the Directory.

The chart backs up the ConfigDB database with `pg_dump` before every `helm upgrade`. [Back up and restore ACS](../docs/guides/operate/back-up-and-restore.md) covers the automatic backup, a manual backup and a restore.

## Configuration

| Helm value | Default | Meaning |
|---|---|---|
| `configdb.enabled` | `true` | Deploy ConfigDB. Nearly every other service needs it |
| `configdb.verbosity` | `"ALL,!query,!acl,!notify-msg"` | Debug log tags, passed as `VERBOSE`. The default turns off the tags that log a payload on every request |
| `configdb.bodyLimit` | `100kb` | The largest request body ConfigDB accepts, so also the largest configuration entry |
| `configdb.classLookupInterval` | `1000` | The shortest time in milliseconds between the class lookups that ConfigDB runs for notify watchers when classes change |
| `configdb.mqttWatchdogTimeout` | `300` | Exit, so Kubernetes restarts the pod, after this many seconds with no MQTT connection and no attempt to connect. `0` turns the check off |
| `configdb.resources` | `{}` | Resource requests and limits for the `webapi` container. The comment in `deploy/values.yaml` gives the memory one large site measured |
| `configdb.backup.enabled` | `true` | Run a `pg_dump` of the ConfigDB before every `helm upgrade` |
| `configdb.backup.retention` | `5` | How many backups to keep |
| `configdb.backup.storageSize` | `1Gi` | The size of the backup volume |

The chart sets the service's environment in `deploy/templates/configdb/configdb.yaml`. Besides the standard settings every ACS service reads (`REALM`, `HOSTNAME`, `SERVER_KEYTAB`, `CLIENT_KEYTAB`, `PORT`, `DIRECTORY_URL`, `ROOT_PRINCIPAL`, `PGHOST`, `PGUSER`, `PGDATABASE`), ConfigDB reads these:

| Variable | Meaning |
|---|---|
| `BODY_LIMIT` | From `configdb.bodyLimit` |
| `CLASS_LOOKUP_INTERVAL` | From `configdb.classLookupInterval` |
| `BOOTSTRAP_ACL` | Grants that ConfigDB applies without asking the Auth service. The Auth service reads the ConfigDB as it starts, so the chart gives Auth's own account the reads it needs here |
| `SPARKPLUG_ADDRESS`, `DEVICE_UUID`, `HTTP_API_URL` | The Sparkplug node ConfigDB publishes as, and the URL it announces |
| `MQTT_DISABLE` | Set to any value to run without MQTT. The chart does not set it |
| `OIDC_DISCOVERY_URL` | Where to find Keycloak, so ConfigDB accepts Keycloak tokens as well as Kerberos |

After an init container that waits for the KDC, two more init containers run before the service starts. `db-init` creates or migrates the database with `sql/migrate.sql`, and `load-dumps` loads the JSON dumps in the `configdb-json-dumps` ConfigMap with `bin/load-dump.js`.

## Interfaces

- **HTTP, `/v2`.** The current API: objects, class membership and subclasses, and configuration entries with ETags. The routes are in `lib/api-v2.js`, and [the object model](../docs/concepts/configdb-object-model.md#the-api) describes them.
- **HTTP, `/v1`.** The older API, kept for older clients. Most of its routes forward to `/v2`, and it adds config search (`/v1/app/:app/search`) and dump loading (`POST /v1/load`).
- **HTTP, `/load`.** Loads a dump of objects, classes and configuration entries, checked against `dump-schema.yaml`. Service setup loads the ACS dumps through it on every install and upgrade.
- **HTTP, `/editor`.** A small built-in web editor. The Admin's **ConfigDB** page is the normal way to browse and edit the ConfigDB.
- **WebSocket, `/notify/v2`.** Change notification for configuration entries, class members and subclasses (`lib/notify.js`).
- **MQTT.** A Sparkplug node that announces changed applications, devices and schemas.
- **Grants.** ConfigDB checks the ConfigDB permissions, such as read and write on an application, and create and delete on objects, which service setup defines in `acs-service-setup/dumps/`.

## Develop

ConfigDB is the reference for how a core ACS service is built, so read it before you write a new service. `bin/api.js` shows the bootstrap shape (an `RxClient`, the collaborators, a `WebAPI` with the routes, then `run()`), `lib/auth.js` shows the permission checks, and `lib/notify.js` shows the change-notify pattern.

[Develop ACS](../docs/development/README.md) takes you through installing ConfigDB's dependencies and running its tests as its worked example. The image builds from `Dockerfile` on the ACS PostgreSQL base images (`acs-base-pg-build` and `acs-base-pg-run`), and `make` targets come from `mk/acs.js.mk`.

`bench/README.md` describes how to run ConfigDB on your machine against a local PostgreSQL with stubbed authentication, and how to run the notify load benchmark.

## Test

```sh
cd acs-configdb
npm test
```

`npm test` runs `node --test 'test/*.test.js'`. Some suites need a migrated PostgreSQL database and skip without one. [Develop ACS, step 4](../docs/development/README.md#step-4-run-the-configdb-tests) shows how to start one in Docker and run them all. CI runs every suite against PostgreSQL 16 on every pull request that touches `acs-configdb/` or `lib/js-pg-client/` (`.github/workflows/acs-configdb-tests.yaml`).

## Related

- [The ConfigDB object model](../docs/concepts/configdb-object-model.md)
- [Back up and restore ACS](../docs/guides/operate/back-up-and-restore.md)
- [Change-notify API (notify v2)](../docs/reference/notify-v2.md)
- [How ACS works](../docs/concepts/how-acs-works.md)
- [Write a new service](../docs/development/writing-a-service.md)

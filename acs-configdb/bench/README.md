# ConfigDB notify benchmark and tests

The ConfigDB bench runs the real ConfigDB against PostgreSQL without
Kerberos or an Auth service, so you can measure and test the notify
interface on your own computer. Use the bench when you change
ConfigDB's notify code or its database access. The bench is not part of
the image.

- `server.js` starts ConfigDB as `bin/api.js` does (same `Model`, routes,
  `WebAPI` and `CDBNotify`). Clients log in with fixed Bearer tokens
  (`admin` is root, and `i3x`, `auth` and `nobody` have ACLs). ACLs go
  through the real rx-client Auth code, and MQTT is off. A second port
  (`BENCH_PORT`, default 8081) serves CPU and event-loop counters and a
  CPU profiler.
- `load.js` opens a realistic watcher load and then onboards devices:
  - `i3x`: one WebSocket watching `DeviceInformation` and `Info` for
    every Device, `Schema` and `Info` for every Schema, and the members
    of Device. New Devices get their own watches. The `i3x` load is
    heavier than acs-i3x itself makes, because acs-i3x uses one ETag
    SEARCH per app instead, as the
    [i3X design](../../acs-i3x/docs/design.md#configsync-syncts)
    describes.
  - `auth`: one WebSocket watching the members of Principal, Permission
    and each of their subclasses, and searching `Registration`.
  - `admin`: one WebSocket per `--admin-tabs`, watching the members of
    every class and searching `Info` and `Registration`, as an open
    Admin does.
  - Writes: for each device, `POST /v2/object`, `PUT Info` and `PUT
    DeviceInformation` (a ~4 KB document copied from an existing
    device), one device every `--interval` ms.
- `client.js` is a minimal notify client that records exactly what the
  server sends.

The tests in `../test` use the same server.

## Set up

You need Docker. The Node image needs the PostgreSQL client library
to build `pg-native`, which production uses. These steps use Node 24
and PostgreSQL 16, the versions the ConfigDB CI workflow
(`.github/workflows/acs-configdb-tests.yaml`) uses.

```sh
cd acs-configdb
docker network create cdb-bench
docker run -d --name cdb-bench-pg --network cdb-bench \
    -e POSTGRES_PASSWORD=pw postgres:16

# A Node 24 image with the build tools for pg-native
printf 'FROM node:24-alpine\nRUN apk add g++ make python3 krb5-dev postgresql16-dev\n' \
    | docker build -t cdb-bench-node -

# Install dependencies inside the container
docker run --rm -v "$PWD/..:/src" -w /src/acs-configdb cdb-bench-node \
    npm install --no-save --install-links
```

Create an empty ConfigDB database for the tests:

```sh
docker run --rm --network cdb-bench -v "$PWD/sql:/sql" -w /sql \
    -e PGHOST=cdb-bench-pg -e PGUSER=postgres -e PGPASSWORD=pw \
    -e SRV_DATABASE=configdb_test -e SRV_USER=sv1configdb \
    postgres:16 psql -q -d postgres -f migrate.sql
```

## Run the tests

```sh
docker run --rm --network cdb-bench -v "$PWD/..:/src" -w /src/acs-configdb \
    -e PGHOST=cdb-bench-pg -e PGUSER=postgres -e PGPASSWORD=pw \
    -e PGDATABASE=configdb_test \
    cdb-bench-node npm test
```

`notify.test.js`, `class-scope.test.js` and `retire-driver.test.js`
need the database, and skip themselves if `PGHOST` is not set. The
other tests need no database. The database tests create new objects on
every run, so you can run them again and again against the same
database. CI runs the same tests on every pull request that touches
ConfigDB.

## Run the benchmark

The benchmark needs a database with real data in it. Take a `pg_dump`
of the `configdb` database from a test install with a few thousand
objects, restore it, and migrate it with `sql/migrate.sql`:

```sh
kubectl -n <namespace> \
    exec -i postgres-1-0 -- su postgres -c "pg_dump -d configdb" > configdb.sql
docker exec -i cdb-bench-pg psql -q -U postgres \
    -c "create role op1pgadmin" -c "create role sv1configdb" \
    -c "create database configdb"
docker exec -i cdb-bench-pg psql -q -U postgres -d configdb < configdb.sql
docker run --rm --network cdb-bench -v "$PWD/sql:/sql" -w /sql \
    -e PGHOST=cdb-bench-pg -e PGUSER=postgres -e PGPASSWORD=pw \
    -e SRV_DATABASE=configdb -e SRV_USER=sv1configdb \
    postgres:16 psql -q -d postgres -f migrate.sql
```

If you want identical starting states, restore the database between
runs, because each run writes new Devices. For example, keep a copy
with `create database configdb_base template configdb` and recreate
`configdb` from it.

Start the server, then the load:

```sh
docker run -d --name cdb-bench-srv --network cdb-bench \
    -v "$PWD/..:/src" -w /src/acs-configdb \
    -e PGHOST=cdb-bench-pg -e PGUSER=postgres -e PGPASSWORD=pw \
    -e PGDATABASE=configdb \
    cdb-bench-node node bench/server.js

docker run --rm --network cdb-bench -v "$PWD/..:/src" -w /src/acs-configdb \
    cdb-bench-node node bench/load.js --host cdb-bench-srv \
    --devices 100 --interval 500 --admin-tabs 1

docker rm -f cdb-bench-srv
```

To measure with full logging, add `-e VERBOSE=1` to the server. To
write a CPU profile of the write phase, add
`--profile /src/acs-configdb/prof.cpuprofile` to `load.js`. The server
writes the profile, so the path is inside the server container. Open
the profile in Chrome DevTools.

`load.js` prints one line of JSON, with these main fields:

| Field | Meaning |
|---|---|
| `cpu_ms` | ConfigDB process CPU (user + system) from the first write until the server is idle again |
| `cpu_ms_per_write` | `cpu_ms` divided by the number of HTTP writes |
| `write_ms_p50`, `write_ms_p99` | HTTP latency of the writes |
| `eld_p99_ms`, `eld_max_ms` | Event-loop delay during the write phase |
| `messages`, `bytes` | Notify messages and bytes all clients received during the write phase |
| `subs` | Subscriptions held by each client |

## Related

- [`notify-search`](notify-search/README.md): the benchmark for notify SEARCH during a device import
- [ConfigDB](../README.md)
- [Testing](../../docs/development/testing.md)

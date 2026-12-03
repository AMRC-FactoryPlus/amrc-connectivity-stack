# ConfigDB notify SEARCH benchmark

The notify SEARCH benchmark measures ConfigDB's CPU and memory while
many devices are imported with an Admin session and an i3X-like client
watching. The benchmark also checks the notify v2 streams against the
real ConfigDB. Use the benchmark when you change ConfigDB's notify
SEARCH and WATCH code. These files are not part of the image.

- `server.js` runs the real ConfigDB code (`Model`, routes, `WebAPI`,
  `CDBNotify`, and the service-api `Notify`) against a local
  PostgreSQL. Kerberos, the Auth service and MQTT are stubbed. The
  server exposes counters on `/bench/stats`: CPU time, SEARCH `full()` calls,
  notify messages and bytes, event-loop delay, and peak memory.
- `drive.js` opens one Admin session (the SEARCH and class WATCH
  subscriptions the Admin opens when it loads)
  and i3X-like WATCHes on `Info` and `DeviceInformation` for 2,400
  devices. Then `drive.js` onboards devices: `POST /v2/object`,
  `PUT Info`, `PUT DeviceInformation` (a real ~4 KB body from the
  dump). `drive.js` can close and reopen the Admin session every K
  devices, as a page reload does.
- `verify.js` checks the exact message streams for SEARCH (with and
  without a filter), single-config WATCH, config list WATCH and class
  member WATCH, including a move to 403 and back, and a burst of writes
  while a SEARCH snapshot loads.
- `run.sh` runs one iteration from a fresh copy of the database.
- `matrix.sh` runs the standard scenarios several times and
  `summarise.js` prints median and range.

## Set up

You need Docker, Node 24 (the version the ConfigDB CI workflow uses),
and a ConfigDB dump.

```sh
cd acs-configdb
npm install --omit=optional
npm install --no-save immutable express   # imported by ConfigDB but not in its package.json
(cd bench/notify-search && npm install)

docker run -d --name nfspiral-pg -e POSTGRES_HOST_AUTH_METHOD=trust \
    -p 55470:5432 postgres:16
docker exec nfspiral-pg psql -U postgres -c "create database configdb_tpl"
docker exec -i nfspiral-pg psql -U postgres -d configdb_tpl < configdb.sql
```

The dump must be at the current schema version (`version` table = 14,
as `DB_Version` in `lib/model.js`). To take a dump from a test
install, run `kubectl -n <namespace> exec -i postgres-1-0 -- su postgres -c "pg_dump -d configdb" > configdb.sql`.
Errors about missing roles during the restore are harmless.

If `pg-native` fails to build, the bench uses the pure-JS `pg` driver.
The notify path does not depend on the driver.

## Run

```sh
# One run, with a CPU profile of the server:
CPU_PROF=1 bench/notify-search/run.sh try --devices 300 --conc 4 --reopen-every 50

# The standard scenarios, 3 runs each, summarised:
RUNS=3 bench/notify-search/matrix.sh <variant-name>

# Stream correctness (exits non-zero on any difference):
DRIVER=verify.js bench/notify-search/run.sh verify

# A slow client: the i3X session also watches the Device members, stops
# reading once its watches are open, and reads again 20 s after the
# import ends:
bench/notify-search/run.sh slow --devices 1000 --i3x-members --pause-i3x --hold 20
```

The slow-client run samples server memory and the bytes waiting in the
notify send buffers every second into `samples` in the result JSON,
with the phase times in `marks`. `i3x_check` says whether the i3X
session caught up with the database after it read again. On macOS, RSS
drops when the OS compresses idle pages, so compare `heap_mb` and
`buffered_mb`.

Results, logs and `.cpuprofile` files go to `bench/notify-search/out/`.

`matrix.sh` runs these scenarios:

| Scenario | Load |
|---|---|
| `burst-reload` | 300 devices, 4 writers back to back, Admin page reload every 50 devices |
| `steady-reload` | 300 devices at 5 per second, Admin page reload every 25 devices |
| `burst` | 300 devices, 4 writers, no reloads |
| `steady` | 300 devices at 5 per second, no reloads |

## Related

- [ConfigDB notify benchmark and tests](../README.md): the write-load benchmark and the test set-up
- [ConfigDB](../../README.md)

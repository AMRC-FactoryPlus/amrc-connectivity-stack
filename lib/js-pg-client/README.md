# Factory+ PostgreSQL client (JavaScript)

`@amrc-factoryplus/pg-client` is the database layer that the ACS services which keep their data in PostgreSQL use, which are Auth, ConfigDB and the Directory. It adds query logging, transactions with retries, a schema version check and recovery from dead connections on top of [`node-postgres`](https://node-postgres.com/).

| | |
|---|---|
| Type | Library |
| Status | Stable |
| Language | JavaScript (ES modules), Node.js only |
| Package | `@amrc-factoryplus/pg-client` |
| Published | Not published. Use it from this repository. |

## Install

Depend on the library by path:

```json
"dependencies": {
    "@amrc-factoryplus/pg-client": "file:../lib/js-pg-client"
}
```

The library uses the native `libpq` bindings (`pg-native`) when they are installed and the pure JavaScript client when they are not. The ACS services need the native bindings, because they sign in to PostgreSQL with Kerberos. Building them needs the `libpq` development headers (`libpq-dev` on Debian and Ubuntu).

## Usage

The connection settings come from the standard PostgreSQL environment variables (`PGHOST`, `PGDATABASE`, `PGUSER` and the rest), which `node-postgres` reads:

```js
import { DB } from "@amrc-factoryplus/pg-client";

const db = await new DB({
    debug:      fplus.debug,
    version:    3,
}).init();

const res = await db.query("select name from thing where uuid = $1", [uuid]);

await db.txn({ isolation: "serializable" }, async query => {
    const { rows } = await query("select count(*) from thing");
    await query("insert into thing_count (n) values ($1)", [rows[0].count]);
});
```

`debug` is the service client's `fplus.debug` (or any object with a `log(channel, ...)` method). The library logs on the `db` and `query` channels.

## API

### `new DB(opts)`

| Option | Default | Meaning |
|---|---|---|
| `debug` | | A `Debug` object for logging. Required. |
| `version` | | The database schema version the service needs. `init()` reads the single row of the `version` table and throws if it holds a different version. |
| `isolation` | `read committed` | The default transaction isolation level. |
| `readonly` | | Make transactions read-only by default. |
| `deferrable` | | Make transactions deferrable by default. |
| `connect_timeout` | 30000 | See [Connection recovery](#connection-recovery). |
| `query_timeout` | 60000 | See [Connection recovery](#connection-recovery). |
| `pool` | | Extra options for the `node-postgres` `Pool`. |

### Methods

- `await db.init()` checks the schema version, if one was given, and returns the `DB`.
- `await db.query(sql, params)` runs one query on a connection from the pool and returns the `node-postgres` result.
- `await db.txn(opts, work)` begins a transaction, calls `work(query)`, and commits when `work` returns, or rolls back if it throws. `opts` can override `isolation`, `readonly` and `deferrable` and can be left out (`db.txn(work)`). A serialization failure (SQLSTATE `40001`) runs `work` again on a new transaction, up to four times in all. So `work` must be safe to repeat.
- `db.pool` is the `node-postgres` pool, for anything else, such as a listening connection.

The module also exports `Pg` (the native `node-postgres` module, or the JavaScript one without the bindings) and `is_connection_error(err)`.

## Connection recovery

A connection which fails is never reused. `DB.query` and `DB.txn` hand a client back to the pool with the error whenever a query fails for any reason other than an ordinary SQL error, and the pool closes it. The next query opens a new connection.

A server which vanishes without closing its connections (a node reboot, a network partition) sends no error at all, so two timeouts turn silence into a failure:

| Option | Environment variable | Default | Meaning |
|---|---|---|---|
| `connect_timeout` | `PG_CONNECT_TIMEOUT_MS` | 30000 | How long to wait for a connection, new or from the pool |
| `query_timeout` | `PG_QUERY_TIMEOUT_MS` | 60000 | How long to wait for the reply to one query |

Both are in milliseconds and 0 means wait for ever. A service which runs a single query for longer than a minute needs a larger `query_timeout`.

`DB.txn` starts again on a new connection when `begin` fails on a dead one. It does not repeat a transaction which fails part way through.

If the server refuses the connection or its name does not resolve, the library logs the failure and tries again every 10 seconds, so a service started before its database waits for it.

## Develop

All the code is in `lib/index.js`. Follow the [code style](../../docs/development/code-style.md) of the file, and lint with `make lint`.

## Test

Some tests need a PostgreSQL server and are skipped unless `PGHOST` is set. The lock file pins a `libpq` binding that does not build on current Node.js, so install without it:

```sh
npm install --no-package-lock
PGHOST=localhost PGUSER=postgres PGPASSWORD=... PGDATABASE=postgres npm test
```

CI runs these tests, against a PostgreSQL server, in `acs-configdb-tests.yaml` whenever this library or ConfigDB changes. [Testing](../../docs/development/testing.md) has the details.

## Related

- [Shared libraries](../../docs/development/libraries.md): the other libraries in `lib/`.
- [Testing](../../docs/development/testing.md): running the database tests locally.

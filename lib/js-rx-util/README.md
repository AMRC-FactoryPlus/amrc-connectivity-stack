# Rx utilities (JavaScript)

`@amrc-factoryplus/rx-util` holds the `rxjs` operators and helpers that the ACS JavaScript services share, such as retry with backoff, cached shared sequences and a Kubernetes resource watcher. Use it when you write or change a service that works with Observables, before you write an operator of your own.

| | |
|---|---|
| Type | Library |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Package | `@amrc-factoryplus/rx-util` |
| Published | npm has an old version (0.0.3). Use it from this repository. |

## Install

Depend on the library by path:

```json
"dependencies": {
    "@amrc-factoryplus/rx-util": "file:../lib/js-rx-util",
    "rxjs": "^7.8.1"
}
```

The services import it under the name `rxx`, next to `rxjs` as `rx`:

```js
import * as rx  from "rxjs";
import * as rxx from "@amrc-factoryplus/rx-util";
```

## Usage

In a service with an [`RxClient`](../js-rx-client/README.md) called `fplus` and a logger called `log`, this keeps a sequence of the current set of devices running, retries with backoff when it errors or ends, and shares the latest value with every subscriber:

```js
const devices = rxx.rx(
    fplus.ConfigDB.watch_members(UUIDs.Class.Device),
    rxx.forever(5000, e => log("Device watch failed: %s", e)),
    rxx.shareLatest());
```

`rxx.rx(source, ...operators)` is the same as `rx.from(source).pipe(...operators)`, and most service code uses it in place of `.pipe`.

## API

All the exports come from `lib/index.js`. Where a function has a `snake_case` alias, both names work.

### Sequences and operators (`lib/util.js`)

| Export | What it does |
|---|---|
| `rx(source, ...operators)` | Applies the operators to `rx.from(source)`. |
| `retryBackoff(delay, log)` (`retry_backoff`) | An operator that resubscribes after an error. The first wait is `delay` milliseconds (5000 by default) and each later wait doubles, up to 64 times `delay`. The wait resets after a success. `log` is called with each error. |
| `forever(delay, log)` | `retryBackoff`, and also treats completion as an error (`StoppedError`), so the sequence is resubscribed if it ends. |
| `shareLatest(initial)` | An operator that shares one subscription to the source and replays the latest value to new subscribers. With an argument, new subscribers get `initial` until the first value arrives. The source is kept for one second after the last subscriber leaves, so a quick resubscribe does not restart it. |
| `cacheSeq({ factory, replay, initial, timeout })` | Wraps `factory`, a function from one argument to a sequence, so that calls with the same argument share one sequence. A sequence with no subscribers for `timeout` milliseconds (5000 by default) is dropped from the cache. `replay` and `initial` work as for `shareLatest`. |
| `jitterInterval(each, jitter)` | Emits `null` every `each` milliseconds plus a random delay of up to `jitter` milliseconds. |
| `logObserver(log, label)` (`log_observer`), `consoleObserver(label)` (`console_observer`) | Observers that log each value, error and completion, for debugging. |

### State (`lib/state.js`)

| Export | What it does |
|---|---|
| `withState(initial, accum)` | Like `rx.scan`, but `accum(state, value)` returns `[new_state, output]`, so the value sent downstream can differ from the state kept. |
| `asyncState(initial, accum)` | An async version of `withState`. It is deprecated because it does not handle concurrent values correctly. |

### Sets of items (`lib/starts-stops.js`)

These help a service run one task per item in a changing set, for example one watch per device.

| Export | What it does |
|---|---|
| `mapStartStops(factory)` | An operator for a sequence of immutable Sets. When an item appears it emits `factory(item)`, and that inner sequence ends when the item leaves the Set. |
| `startStops(sets)` | Splits a sequence of immutable Sets into a sequence of items that appeared and a sequence of items that went away. |
| `fromStartStops(starts, stops, factory)` | The second half of `mapStartStops`, for when you already have the two sequences. |

### Kubernetes (`lib/k8s-watcher.js`)

`k8sWatch(opts)` (`k8s_watch`) lists and then watches one kind of Kubernetes resource and emits an immutable Map of the current objects after each change. It retries with `forever` if the watch fails. The options are:

| Option | Meaning |
|---|---|
| `k8s` | The `@kubernetes/client-node` module. Your service installs it, because this library does not depend on it. |
| `kubeconfig` | A loaded `KubeConfig`. |
| `apiVersion`, `kind`, `namespace` | The resource to watch, for example `v1` and `Node`. Leave `namespace` out for a resource that is not namespaced. |
| `key`, `value` | Functions that pick the Map key and value from each object. The defaults are `metadata.uid` and the whole object. |
| `equal` | The equality test used to drop updates that change nothing. The default is `Immutable.is`. |
| `restart` | The first retry delay in milliseconds (5000 by default). |
| `debounce` | How long to wait for changes to settle before emitting, in milliseconds (100 by default). |
| `errors` | A function called with each error. |

`acs-edge-sync/lib/nodes.js` uses it to follow the nodes of an edge cluster. `K8sWatcher` is the class behind it.

### Values (`lib/optional.js`, `lib/response.js`)

- `Optional` holds a value or nothing, with `map`, `flatMap`, `filter`, `or` and `orElse`.
- `Response` holds an HTTP status, body and headers. A 2xx status is a success, 404 is empty and anything else is a failure, and `map`, `flatMap` and `ifOK` act on the body only for a success. [`@amrc-factoryplus/rx-client`](../js-rx-client/README.md) uses it for change-notify responses, and `toExpress(res)` sends one as an Express response.

## Develop

Follow the [code style](../../docs/development/code-style.md) of the files around your change, and lint with `make lint`, which runs `npx eslint lib`. If you add an import of another package, declare it in `package.json`, because the import check in CI fails otherwise ([Shared libraries](../../docs/development/libraries.md) explains why).

## Test

This library has no tests of its own, so `npm test` fails with "no test specified". A change here runs the tests of the services that use it, such as `acs-files-tests.yaml` and `service-setup-tests.yaml`. [Testing](../../docs/development/testing.md) lists the workflows.

## Related

- [Factory+ Rx service client](../js-rx-client/README.md): the Observables most services feed into these operators.
- [Writing a central service](../../docs/development/writing-a-service.md): a service built with `rxjs` and these helpers.
- [Shared libraries](../../docs/development/libraries.md): the other libraries in `lib/`.

# Edge Agent driver library (JavaScript)

`@amrc-factoryplus/edge-driver` is the library for writing an ACS Edge Agent driver in JavaScript. A driver is the program that talks to a device in its own protocol and hands the values to the Edge Agent, and this library does the Edge Agent side of that for you, so you only write the code that talks to the device.

| | |
|---|---|
| Type | Library |
| Status | Stable |
| Language | JavaScript (ES modules), Node.js |
| Package | `@amrc-factoryplus/edge-driver` |
| Published | npm, from GitHub releases tagged `js/edge-driver/v<version>`. The latest is 0.1.1, which comes before typed writes and Edge Scout. |

The JavaScript drivers in this repository are built on it: `edge-ads`, `edge-bacnet`, `edge-ftp`, `edge-modbus`, `edge-openprotocol`, `edge-pathfindr`, `edge-rtde`, `edge-sim`, `edge-test` and `edge-tplink-smartplug`. The same protocol has a [Rust library](../rs-edge-driver/README.md) and a [Python library](../py-edge-driver/README.md). [Writing a driver](../../docs/development/writing-a-driver.md) compares the three and walks through a complete JavaScript driver.

## How a driver works

Data moves along a south to north line. The device the driver reads from is south of it, and the Edge Agent and the rest of ACS are north. Data normally flows from south to north.

The Edge Agent runs each driver as a separate container in the Edge Agent's pod, and talks to it over a small MQTT broker inside that pod. The library connects to that broker, takes part in the protocol and calls methods on a **handler**, a class that you write and that does the device work.

The Edge Agent asks for data by **address**. An address is a string in a form the driver defines (a register number, a tag name, a URL path), which identifies one source of data on the device. An administrator enters addresses in the Admin when they configure a device, and the Edge Agent passes them to the driver unchanged. The driver's main job is to read an address when asked, or when the device sends a value, and return the data as a `Buffer`. The Edge Agent can then pick several metrics out of one `Buffer` by **path**, if the device's configuration says how the data is laid out.

The driver's own settings, such as host names, ports and credentials, come from the connection configuration in the Admin. The Edge Agent sends them when the driver starts and again whenever they change. Each time, the library creates a new handler from the new settings and then calls the old handler's `close` method, if it has one.

[Edge Agent and drivers](../../docs/concepts/edge-agent-and-drivers.md) explains where drivers fit in ACS, and the [driver protocol](../../docs/reference/edge-driver-protocol.md) is the specification the library follows.

## Install

Inside this repository, depend on the library by path:

```json
"dependencies": {
    "@amrc-factoryplus/edge-driver": "file:../lib/js-edge-driver"
}
```

Outside this repository, install it from npm:

```sh
npm install @amrc-factoryplus/edge-driver
```

The npm version does not yet have typed writes or Edge Scout, so a driver that needs them has to take the library from this repository for now.

## Usage

This is a complete driver that answers each poll with the current time as a 64-bit float:

```js
import { BufferX, PolledDriver } from "@amrc-factoryplus/edge-driver";

class ClockHandler {
    static create (driver, conf) {
        return new this();
    }

    async connect () {
        return "UP";
    }

    parseAddr (addr) {
        return addr == "now" ? addr : undefined;
    }

    async poll (spec) {
        return BufferX.fromDoubleBE(Date.now());
    }
}

const drv = new PolledDriver({
    env:        process.env,
    handler:    ClockHandler,
});
drv.run();
```

The library reads four environment variables, which the Edge Agent's Helm chart sets in the driver's container:

| Variable | Meaning |
|---|---|
| `EDGE_MQTT` | URL of the Edge Agent's driver broker. |
| `EDGE_USERNAME` | The driver's name on that broker. |
| `EDGE_PASSWORD` | The driver's password on that broker. |
| `VERBOSE` | Which log channels to print, such as `ALL` or `driver,clock`. See [Debug](docs/debug.md). |

## API

The package exports two driver classes. Use exactly one of them in a driver.

| Export | Use it when | Reference |
|---|---|---|
| `PolledDriver` | The device answers a request for one value. The Edge Agent asks for data on a schedule and the library calls the handler's `poll` method. | [PolledDriver](docs/polled.md) |
| `AsyncDriver` | The device sends values when it chooses and cannot be polled. The handler calls `driver.data` when a value arrives. | [AsyncDriver](docs/async.md) |

Both are built on a base class, `Driver`, which is not exported. [Driver and Handler](docs/driver.md) documents the methods every driver and handler share: connection status, addresses, writes, Edge Scout and live values.

The package also exports:

- `BufferX`, functions that build a `Buffer` from a number or JSON value and read one back ([BufferX](docs/bufferx.md)).
- `Debug`, the logger behind `driver.debug` ([Debug](docs/debug.md)).
- `redact(value)`, which returns a copy of a configuration with the values of keys that look secret (such as `password` or `token`) replaced by `***`, for logging.
- `ScoutError` and `ScoutStopped`, the errors a handler's `scout` method throws and sees ([Driver and Handler](docs/driver.md#scout)).

### Features and the Edge Agent version they need

| Feature | Handler opts in with | Edge Agent |
|---|---|---|
| Polled and async data, `cmd` writes as raw bytes | | Every version that runs drivers |
| Typed writes (`write(spec, type, value)`) | `static typedWrites = true` | ACS 7.0.0 or later |
| Edge Scout address scanning (`scout`) | `static scouts = true` | ACS 7.6.0 or later |
| Live values for Edge Scout (`read_values`) | `static reads = true` | ACS 7.6.0 or later |

A driver that opts in still runs with an older Edge Agent, but it gets no requests for that feature. A driver that sets `typedWrites` gets no writes at all from an Edge Agent older than ACS 7.0.0, because it no longer listens for `cmd`.

## Develop

The code is in `lib/`, with one file per class. `edge-test` is the reference driver, a polled driver that also implements Edge Scout scanning and live values. No driver in this repository uses typed writes yet. Follow the [code style](../../docs/development/code-style.md) of the files around your change.

This library has its own ESLint 8 configuration (`.eslintrc.yaml`), and `make lint` runs `npx eslint lib`.

## Test

```sh
npm ci
npm test
```

The tests use the Node.js test runner. One test runs a mosquitto broker in Docker and is skipped when Docker is not available. Set `SCOUT_MOSQUITTO=1` to make it fail instead of skip, as CI does.

CI runs the lint and the tests on Node.js 24 in `js-edge-driver-tests.yaml` when this library changes, and `edge-js-drivers.yaml` and the Edge Agent's tests run the drivers that use it. [Testing](../../docs/development/testing.md) lists the workflows.

## Related

- [Writing a driver](../../docs/development/writing-a-driver.md): a complete JavaScript driver, from the handler to the Docker image and the driver definition.
- [Edge Agent driver protocol](../../docs/reference/edge-driver-protocol.md): the specification of the protocol.
- [Edge Scout for driver authors](../../docs/development/edge-scout-for-drivers.md): how to add address scanning to a driver.
- [Edge Agent and drivers](../../docs/concepts/edge-agent-and-drivers.md): where drivers fit in ACS.

# Edge Agent driver library (Python)

`amrc.factoryplus.edge_driver` is the library for writing an ACS Edge Agent driver in Python. A driver is the program that talks to a device in its own protocol and hands the values to the Edge Agent, and this library does the Edge Agent side of that, so you only write the code that talks to the device.

| | |
|---|---|
| Type | Library |
| Status | Experimental |
| Language | Python 3.13 or later |
| Package | `amrc.factoryplus.edge_driver` |
| Published | Not published. Install it from this repository. |

The library is a port of the [JavaScript driver library](../js-edge-driver/README.md), with the same handler interface written in Python. The JavaScript README explains the concepts (addresses, specs, the handler and the connection status), and this README covers what is different in Python. No driver in this repository uses the Python library yet, which is why its status is Experimental. [Writing a driver](../../docs/development/writing-a-driver.md) compares the JavaScript, Python and Rust libraries.

## Install

The package is not on PyPI. Install it from a clone of this repository, with pip:

```sh
pip install ./lib/py-edge-driver
```

Or, in a Poetry project, as a path dependency:

```toml
[tool.poetry.dependencies]
"amrc.factoryplus.edge_driver" = { path = "../lib/py-edge-driver" }
```

It depends on `paho-mqtt` 2.

## Usage

This is a complete driver that answers each poll with the current time as a 64-bit float:

```python
import asyncio
import os
import time

from amrc.factoryplus.edge_driver import BufferX, Handler, PolledDriver


class ClockHandler(Handler):
    @classmethod
    def create(cls, driver, conf):
        return cls()

    async def connect(self):
        return "UP"

    def close(self, callback=None):
        return None

    def parseAddr(self, addr):
        return addr if addr == "now" else None

    async def poll(self, spec):
        return BufferX.fromDoubleBE(time.time() * 1000)


async def main():
    driver = PolledDriver(
        handler=ClockHandler,
        edge_mqtt=os.environ["EDGE_MQTT"],
        edge_username=os.environ["EDGE_USERNAME"],
        edge_password=os.environ["EDGE_PASSWORD"],
    )
    await driver.run()
    await asyncio.Event().wait()


asyncio.run(main())
```

`examples/test_driver.py` is a longer example, a port of the `edge-test` driver.

## How it differs from the JavaScript library

- **Settings are arguments.** The driver classes take `edge_mqtt`, `edge_username` and `edge_password` as keyword arguments and do not read the environment. The Edge Agent's Helm chart sets `EDGE_MQTT`, `EDGE_USERNAME` and `EDGE_PASSWORD` in the driver's container, so read them in your entry point as the example does.
- **Logging uses the `logging` module.** The library logs to the `driver` and `scout` loggers and does not read `VERBOSE`. Configure the level with `logging.basicConfig` or your own handlers.
- **`run()` returns.** `await driver.run()` starts the MQTT client in a background thread and returns, so keep the event loop running afterwards, as the example does. The handler is created and connected when the Edge Agent sends the configuration.
- **Handlers subclass `Handler`.** `create`, `connect` and `close` are abstract, so a handler must define all three. `parseAddr`, `cmd`, `poll` and the Edge Scout methods are optional.
- **`reconnect_delay` is in seconds.** The driver classes take an optional `reconnect_delay`, which the library passes to `asyncio.sleep`, so it is a number of seconds. The default is 500.
- **No typed writes.** The handler's `cmd(address, payload)` receives writes as raw bytes. There is no `typedWrites` or `write` method, so a Python driver cannot take typed writes.
- **Edge Scout.** Scanning and live values work as in JavaScript, with the Python names below.

`PolledDriver` takes `serial=True` as the JavaScript class does, with a queue of at most 20 poll requests. `AsyncDriver` has `await driver.data(spec, buf)`. `BufferX` is a module with the same `from...` functions as the JavaScript `BufferX`.

## Adding scouting

A driver can list the addresses its device offers, so an operator can
pick them in the Admin UI instead of typing them. This is Edge Scout.
The protocol is the [Scouting](../../docs/reference/edge-driver-protocol.md#scouting)
section of the driver protocol, and
[Driver and Handler](../js-edge-driver/docs/driver.md#scouts) describes
the same interface in JavaScript. The library does all of the protocol except producing
items: the subscription, the hello, `seq`, batching, the limits, the
time limit, cancel and errors.

Set `scouts = True` on the handler class and implement `scout`:

```python
from amrc.factoryplus.edge_driver import Handler, ScoutEnd, ScoutError

class MyHandler(Handler):
    scouts = True

    async def scout(self, request, out):
        if request.root is not None and not self.has_node(request.root):
            raise ScoutError("OPTIONS", f"Root {request.root} does not exist")

        for node in self.browse(request.root):
            if out.cancelled.is_set():
                break
            await out.add({
                "id": node.id, "parent": node.parent, "name": node.name,
                "kind": "value", "address": node.address, "type": "Double",
            })
            out.progress(visited=node.count)
            await out.pace()

        return ScoutEnd(exhaustive=True)
```

Without `scouts = True` the driver answers every scan with
`UNSUPPORTED`. The answer comes from the class, so a driver whose
configuration failed still answers correctly.

`request` is a `ScoutRequest` with `root`, `folder_id`, `options` and
`limits` (`items`, `depth`, `seconds`, `pace_ms` and `samples`). For a
branch scan the first item must have `id` equal to `folder_id`. An
item's `id` must come from the device alone, never from the scan's
root, so a node has the same `id` in a full scan and in a branch scan.

`out` is a `ScoutSink`:

* `await out.add(items)` queues one item or a list of them, and waits
  while batches go out. It raises `ScoutStopped` once the scan has
  stopped.
* `out.progress(visited=..., note=...)` records how far the scan has
  got. The library sends progress every 4 s.
* `await out.pace()` waits `limits["pace_ms"]`. Call it between
  southbound requests.
* `out.cancelled` is an `asyncio.Event` that is set when the scan
  stops: on cancel, on a new configuration, at the item cap or at the
  time limit.

Return a `ScoutEnd`, a dict with the same keys, or `None`. Raise
`ScoutError("OPTIONS" | "CONN" | "AUTH", message)` to fail the scan with
that code. Anything else raised ends the scan with `ERR`.

The library keeps to the limits itself as well. At the item cap `add`
raises and the scan ends truncated with reason `items`. Items deeper
than `limits["depth"]` are dropped and the scan ends truncated with
reason `depth`. At `limits["seconds"]` the scan ends truncated with
reason `seconds`, and a handler that has not returned 2 s after the
scan stopped is cancelled.

## Adding live values

The Edge Scout panel can show the current value of the addresses on
screen, read every 5 s while an operator has live values turned on.
[Live values](../../docs/development/edge-scout-for-drivers.md#live-values)
in the Edge Scout guide for driver authors describes it. It is separate from
scouting, so a driver can read values without scanning, or scan
without reading.

Set `reads = True` on the handler class and implement `read_values`:

```python
from amrc.factoryplus.edge_driver import Handler, ReadValue, ScoutError

class MyHandler(Handler):
    reads = True

    async def read_values(self, addresses):
        if not self.session.connected:
            raise ScoutError("CONN", "The PLC is not answering")
        out = []
        for address in addresses:
            try:
                v = await self.session.read(address)
                out.append(ReadValue(address, v.value, "Double", v.source_ms))
            except LookupError as e:
                out.append(ReadValue(address, error=str(e)))
        return out
```

`addresses` holds 1 to 40 addresses in the driver's canonical form.
Return one `ReadValue`, or a dict with the keys `address`, `value`,
`type`, `ts` and `error`, for each one. `type` is a Sparkplug type name
or `None`, `ts` is the source timestamp in ms since the epoch (or a
`datetime`) or `None`, and `error` is a short reason for an address
that can't be read.

`value` can be any value, because the library writes it as text: a
string as it is, a number or a boolean as JSON writes it (`1450.5`,
`true`), bytes decoded as UTF-8, and anything else as JSON. The text is
cut at 1024 characters and an error at 256.

Read on the connection the handler already has. Never open a session,
a subscription or a client for each read. Reads run beside a running
scan, and only while the driver is `UP`.

The library answers the read for you when the handler can't:

* `UNSUPPORTED` when the handler class does not set `reads = True`.
* `CONN` when the driver is not `UP` or has no working configuration,
  or when `read_values` raises `ScoutError("CONN", ...)`.
* `ERR` when `read_values` raises anything else or does not return a
  list.

A `read_values` that has not returned in 4 s is cancelled and the
library sends nothing, so the Edge Agent records a timeout for that
round. The library drops entries for addresses it did not ask for, and
adds an error entry for any address the handler left out.

## Tests

```sh
poetry install --with test
poetry run pytest
```

`tests/test_scout_mosquitto.py` runs mosquitto in Docker and is skipped
without Docker, unless `SCOUT_MOSQUITTO=1` is set.

CI runs these tests on Python 3.13 in `py-edge-driver.yaml` when this
library or `lib/edge-scout-schemas` changes. The Edge Scout tests check
every message the library sends against the schemas in
[`lib/edge-scout-schemas`](../edge-scout-schemas/README.md).

## Related

- [JavaScript driver library](../js-edge-driver/README.md): the concepts and the full handler reference.
- [Writing a driver](../../docs/development/writing-a-driver.md): how the three driver libraries compare, and the steps every driver needs.
- [Edge Agent driver protocol](../../docs/reference/edge-driver-protocol.md): the specification the library implements.
- [Edge Scout for driver authors](../../docs/development/edge-scout-for-drivers.md): adding scanning and live values.

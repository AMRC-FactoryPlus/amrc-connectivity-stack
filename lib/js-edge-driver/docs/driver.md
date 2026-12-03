# Driver and Handler

Every driver built with the JavaScript driver library uses the same `Driver` methods and implements the same `Handler` interface. A handler calls the `Driver` methods, and the library calls the `Handler` interface. The [library README](../README.md) explains what a driver is. [PolledDriver](polled.md) and [AsyncDriver](async.md) cover what differs between the two driver classes.

## Outline

The basic structure of any driver using this library looks like this:

```js
/* Import one of the driver classes */
import { PolledDriver } from "@amrc-factoryplus/edge-driver";

/* This implements the driver functionality */
class Handler {
    /* This is called to construct a handler */
    static create (driver, conf) { }

    /* This method is required */
    connect () { }

    /* PolledDriver also needs this */
    async poll (spec) { }

    /* These properties and methods are optional */
    static validAddrs;
    parseAddr (addr) { }
    async subscribe (specs) { }
    async close () { }
    async cmd (address, data) { }
    static typedWrites;
    async write (spec, type, value) { }
    static scouts;
    async scout (req, out) { }
    static reads;
    async read_values (addresses, signal) { }
}

const drv = new PolledDriver({
    env:        process.env,
    handler:    Handler,
});
drv.run();
```

A driver needs a handler class, which implements the driver functionality and must support the interface that the driver class in use requires. The program creates a driver object and passes it the handler class.

Every time the Edge Agent sends a new config, the library creates a new handler and then closes the old one. The driver then calls the handler's `connect` method, which should try to connect to the southbound device. The handler reports connection status and received data by calling methods on the driver.

The driver object needs the process environment to reach the Edge Agent, and reads the standard variables listed under [`constructor`](#constructor).

A driver must not rely on any method or property that the sections below don't document.

## `Driver` class

A `Driver` object represents the whole driver process and handles communication with the Edge Agent. The library does not export the `Driver` class itself, so create a `PolledDriver` or an `AsyncDriver`. Both classes extend `Driver`, and the handler can call the methods documented below.

### `constructor`

```js
const driver = new PolledDriver({
    env:        process.env,
    handler:    HandlerClass,
});
```

Set `env` to `process.env`, or a suitable substitute. The library uses the keys `EDGE_MQTT`, `EDGE_USERNAME` and `EDGE_PASSWORD` to start communication with the Edge Agent, and the key `VERBOSE` to configure the logger.

The `handler` property gives the handler class that implements this driver. The class must support the interface that the driver class in use requires, which adds to the `Handler` interface below.

### `debug`

```js
driver.debug.log(channel, message);
const log = driver.debug.bound(channel);
```

`debug` is a [Debug object](./debug.md) configured from the environment. The handler class should use `debug` for logging, usually through a function from `bound`.

### `run`

```js
driver.run();
```

`run` starts the communication with the Edge Agent and returns at once. The process keeps running while the connection to the Edge Agent's broker is open.

### `connUp`

```js
driver.connUp();
```

The handler calls `connUp` to report that the connection to the southbound device is established. If the handler's `connect` method returns a Promise, the handler should not call `connUp`.

### `connFailed`

```js
driver.connFailed();
```

The handler calls `connFailed` to report that the connection to the southbound device has failed. The handler should not call `connFailed` unless its `connect` method has already returned `UP`. After the call, the handler should not try to reconnect or produce any more data until the driver has reconnected.

### `connUnauth`

```js
driver.connUnauth();
```

The handler calls `connUnauth` to report an authentication problem with the southbound device. Call `connUnauth` only in the same circumstances as `connFailed`.

### `reconnect`

```js
driver.reconnect = 5000;
```

The handler can set `reconnect` to change the reconnection delay, in milliseconds. The default is 5000 (5 seconds).

## `Handler` interface

The handlers for both driver classes need to implement this interface, in addition to anything the driver class itself requires.

### `create`

```js
const handler = HandlerClass.create(driver, conf);
```

`create` is a static method that constructs a handler object. The library passes it the driver object the handler belongs to and the configuration received from the Edge Agent. The method should validate the configuration and return `undefined` if the configuration is invalid. Otherwise the method should construct and return a handler object.

`create` should not try to connect to the southbound device.

### `connect`

```js
handler.connect();
const status = await handler.connect();
```

The driver calls `connect` to start a connection to the southbound device. The method returns either `undefined` or a Promise to a string.

If `connect` returns `undefined`, the handler reports through the callback API, and the method must later call one of the `conn...` methods on the Driver to report the connection status. If `connect` returns a Promise, the Promise must resolve to one of the strings `"UP"`, `"CONN"` or `"AUTH"`, which reports the connection status directly.

If the connection is reported as failed, the driver calls `connect` again after a delay. The handler is responsible for cleaning up any previous connection properly.

### `validAddrs`

```js
const valid = HandlerClass.validAddrs.has(addr);
```

`validAddrs` is optional.

If a handler class has `validAddrs`, the property should be a Set of strings listing the valid addresses. `validAddrs` suits only drivers that have a fixed set of constant addresses, but it can replace a `parseAddr` method that only validates.

### `parseAddr`

```js
const spec = handler.parseAddr(addr);
```

`parseAddr` is optional.

`parseAddr` parses an address string and returns a data structure for the handler's own use, or `undefined` if the address is not valid. The library passes this value (the "spec") to the handler's other methods in place of the address. The library may call `parseAddr` at any time, including before the handler has connected.

The method should check the syntax of the string, but cannot perform any IO. `parseAddr` should be a pure function: it should produce the same result every time for the same argument. Without a `parseAddr` method, the library passes address strings through as they are.

If any address in a new address list is not valid, the library rejects the whole list and reports the status `ADDR` to the Edge Agent until a good list arrives.

### `subscribe`

```js
await handler.subscribe(specs);
```

`subscribe` is optional.

Once the handler is connected, the library calls `subscribe` whenever the Edge Agent changes the list of addresses it is interested in. The method gets an Array of specs as returned from `parseAddr`, and the handler can use them to set up subscriptions on the southbound device. If `subscribe` resolves to a false value, the library treats the connection as failed and reconnects.

### `cmd`

```js
await handler.cmd(address, data);
```

`cmd` is optional.

If the handler has a `cmd` method, the library calls it whenever the Edge Agent writes a value to the device as raw bytes. The method gets the address string exactly as it appears in the address list (not the parsed spec), and the value as a `Buffer`. The handler is responsible for decoding the buffer for that address.

The library calls only one of `cmd` and `write`. If the handler class sets `typedWrites`, the driver subscribes to typed writes and never calls `cmd`.

### `typedWrites`

```js
class MyHandler {
    static typedWrites = true;
    // ...
}
```

`typedWrites` is optional, and needs an Edge Agent from ACS 7.0.0 or later.

If a handler class sets this static property to `true`, the driver subscribes to typed writes and calls `write` instead of `cmd`. Without `typedWrites`, the driver calls `cmd`, even if the handler has a method called `write` for its own use.

### `write`

```js
await handler.write(spec, type, value);
```

The library calls `write` only when the handler class sets `typedWrites`, and then calls `write` for each typed write in place of `cmd`. The method gets the address spec as returned from `parseAddr`, the metric's Sparkplug type as a string (`"Int16"`, `"Float"`, `"String"` and so on) and the value as a JS value:

Type|Value
---|---
Boolean|boolean
Int8, Int16, Int32, UInt8, UInt16, UInt32|number
Int64, UInt64|BigInt
Float, Double|number, which may be NaN or infinite
String, Text, UUID|string
DateTime|number of milliseconds since the epoch

If the write fails, throw an error (or return a rejected Promise). The driver reports the failure to the Edge Agent as the answer to the write when the Edge Agent is waiting for one, and on the address's `err` topic when it is not.

An error whose `code` property is `RO`, `CMD` or another code from the protocol is reported with that code, and any other error as `ERR`. If a typed write doesn't fit its type, or names an address not in the current address configuration, the driver reports `CMD` without calling `write`.

### `close`

```js
await handler.close();
handler.close(done);
```

`close` is optional.

If the handler has a `close` method, the library calls it when a new configuration arrives, immediately before the library drops the old handler object. The method should do any cleanup needed before reconnecting, such as closing connections.

`close` supports both Promise-based and callback-based APIs. The library passes the method a callback, which the method can call to signal that cleanup is finished. Alternatively the method can return a Promise.

### `scouts`

```js
class MyHandler {
    static scouts = true;
    // ...
}
```

`scouts` is optional, and needs an Edge Agent from ACS 7.6.0 or later.

If a handler class sets this static property to `true`, the driver tells the Edge Agent that it can list its device's addresses. The driver then calls `scout` when an operator presses Scan in the Admin UI. Without `scouts`, the driver answers every scan with `UNSUPPORTED`, even if the handler has a method called `scout`. The answer comes from the class, so a driver whose configuration failed still answers correctly.

### `scout`

```js
const end = await handler.scout(req, out);
```

The library calls `scout` only when the handler class sets `scouts`. The method lists the addresses the southbound device offers. The [Scouting](../../../docs/reference/edge-driver-protocol.md#scouting) section of the driver protocol defines the exchange. The library does all of the protocol except producing items: the subscription, the hello, `seq`, batching, the limits, the time limit, cancel and errors.

`req` has these properties:

Property|Meaning
---|---
`root`|Where to start, in the driver's own terms, or null for the device's natural top
`folder_id`|For a branch scan, the `id` of the folder it replaces, or null. The first item must have this `id`
`options`|Driver-specific options, an object, which the handler checks
`limits`|`items`, `depth`, `seconds`, `pace_ms` and `samples`, already clamped

`out` has these properties:

Property|Meaning
---|---
`add(items)`|Queue an item or an array of items. Returns a Promise that resolves when they are queued, so a handler slows to the speed of the broker. It rejects with `ScoutStopped` once the scan has stopped
`progress({visited, note})`|Record how far the scan has got. The library sends progress every 4 s, with `found` counted from the items added
`pace()`|Returns a Promise that resolves after `limits.pace_ms`. Await it between southbound requests
`signal`|An `AbortSignal` that aborts when the scan stops: on cancel, on a new configuration, at the item cap or at the time limit
`limits`|The same as `req.limits`

Each item is an object, as the protocol describes:

```js
{ id: "ns=2;s=Line1/Speed", parent: "ns=2;s=Line1", name: "Speed",
  kind: "value", address: "ns=2;s=Line1/Speed", path: null,
  type: "Double", access: "rw", unit: "rpm" }
```

The `id` must come from the device alone, never from the scan's root, so a node has the same `id` in a full scan and in a branch scan. A value's `address` must be in the form the driver's own address parser accepts and prints.

Return an object with these properties, all optional:

Property|Meaning
---|---
`exhaustive`|`true` when the scan found everything there is, within its caps
`truncated`|`true` when a cap of the handler's own stopped the scan
`reason`|With `truncated`: `items`, `depth`, `seconds`, `size` or `partial_access`
`excluded`|Up to 8 parts of the device the scan skipped on purpose, as `{id, reason, prefixes}`

To fail the scan, throw `ScoutError` with a code:

```js
import { ScoutError } from "@amrc-factoryplus/edge-driver";
throw new ScoutError("OPTIONS", `Root ${req.root} does not exist`);
```

Use `OPTIONS` for a bad `root`, `folder_id` or option, and `CONN` or `AUTH` when the device can't be reached or refuses the driver. Anything else thrown ends the scan with `ERR` and its message.

The library also keeps to the limits itself, so a handler that misses one still ends the scan correctly:

* At the item cap `out.add` rejects, and the scan ends truncated with
  reason `items`.
* Items deeper than `limits.depth` are dropped, and the scan ends
  truncated with reason `depth`.
* At `limits.seconds` the scan ends truncated with reason `seconds`,
  even if `scout` never returns.
* A cancel or a new configuration ends the scan with `CANCELLED`.
* Items without an `id`, and `sample` unless `limits.samples` is set,
  are left out.

After the scan has stopped, `scout` has 2 s to return before the library ends the scan without it. Only one scan runs at a time.

### `reads`

```js
class MyHandler {
    static reads = true;
    // ...
}
```

`reads` is optional, and needs an Edge Agent from ACS 7.6.0 or later.

If a handler class sets this static property to `true`, the driver tells the Edge Agent that it can read live values. The driver then calls `read_values` while an operator has Live values turned on in the Admin UI's Addresses panel. Without `reads`, the driver answers every read with `UNSUPPORTED`.

### `read_values`

```js
const values = await handler.read_values(addresses, signal);
```

The library calls `read_values` only when the handler class sets `reads`, and only while the driver is `UP`. `addresses` is a list of 1 to 40 unique addresses in the driver's own form. Read them on the connection the handler already has, never on a new session or client, and return a list of objects:

Property|Meaning
---|---
`address`|One of the addresses asked for
`value`|The value. Strings are sent as they are, numbers and booleans as JSON writes them, and anything else as JSON. Use `null` for no value
`type`|A Sparkplug type name with no byte order, such as `Double`, or null
`ts`|The source timestamp, as ms since the epoch or a `Date`, or null
`error`|A short reason the address couldn't be read, or null

The order of the list does not matter. The library answers an address left out of the list with the error "The driver gave no value", and cuts values to 1024 characters and errors to 256.

Reads run beside a scan, never inside one. If the handler hasn't answered in 4 s, the library abandons the read and `signal` aborts. The Edge Agent records a timeout for that round. Throw `ScoutError` with `CONN` when the device can't be reached. Anything else thrown answers the read with `ERR` and its message.

## Related

- [Edge Agent driver protocol](../../../docs/reference/edge-driver-protocol.md):
  the specification the library implements.
- [Edge Scout for driver authors](../../../docs/development/edge-scout-for-drivers.md):
  how to add scanning and live values to a driver.

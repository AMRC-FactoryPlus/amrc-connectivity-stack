# Polled driver

This page is the reference for `PolledDriver`, the driver class for devices that answer a request for a value. It is for developers writing a JavaScript driver. Read [Driver and Handler](driver.md) first, because a polled handler also implements everything described there, including writes and Edge Scout.

For a polled driver, the Edge Agent runs the polling loop. It sends the driver a message asking it to read certain addresses, and the library then calls the handler's `poll` method for each one. The handler does not need to be clever. It reads the device and returns the result, and the Edge Agent decides what to publish (report by exception happens in the Edge Agent).

A polled driver can also write to the device, through `cmd` or typed writes, as [Driver and Handler](driver.md#cmd) describes. A device that sends data without being asked needs an [async driver](async.md) instead.

## Outline

The basic structure of a driver using this class looks like this:

```js
import { PolledDriver } from "@amrc-factoryplus/edge-driver";

/* This is the handler interface */
class Handler {
    /* This is called to create a handler */
    static create (driver, conf) { }

    /* Required by every driver */
    connect () { }

    /* Required by PolledDriver */
    async poll (spec) { }

    /* Optional, as for every driver */
    parseAddr (addr) { }
    async close () { }
}

const drv = new PolledDriver({
    env:        process.env,
    handler:    Handler,
    serial:     true,
});
drv.run();
```

## `PolledDriver` class

A `PolledDriver` object represents the whole driver process, and handles communication with the Edge Agent. It extends the `Driver` class described in [Driver and Handler](driver.md), and the handler can call the methods documented there.

### `constructor`

```js
const driver = new PolledDriver({
    env:        process.env,
    handler:    HandlerClass,
    serial:     true,
});
```

The `env` property is documented in [Driver and Handler](driver.md#constructor).

The `handler` property gives the handler class to use. This must support the `PolledHandler` interface documented below.

The `serial` property is optional. Each poll request from the Edge Agent lists one or more addresses, and the library reads the addresses in one request one after another. If `serial` is true, the library also handles one poll request at a time, so later requests wait in a queue and run in order. If it is false or left out, a new request starts even while an earlier one is still running. Use `serial: true` for a device that cannot answer several requests at once.

Two limits apply:

- Each poll request times out after 30 seconds, and the library logs the timeout.
- With `serial: true`, the queue holds at most 20 poll requests. A request that arrives while 20 are waiting is dropped, and the library logs "Poll queue size exceeded". If you see that message, the Edge Agent is asking for data faster than the device answers, so make the poll interval longer.

## `PolledHandler` interface

The handler class passed to a `PolledDriver` must implement the `Handler` interface documented in [Driver and Handler](driver.md), and also the method below.

### `poll`

```js
const buf = await handler.poll(spec);
```

This method is `async`, so its return value is wrapped in a Promise. The method accepts a spec as returned from `parseAddr` (or the address string, if the handler has no `parseAddr`), reads from the southbound device, and returns a `Buffer`. If the read cannot be performed, return `undefined`, and the library publishes nothing for that address.

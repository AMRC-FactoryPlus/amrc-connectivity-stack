# Async driver

`AsyncDriver` is the driver class for devices that send data when they choose and cannot be asked for a value. Read [Driver and Handler](driver.md) first, because an async handler also implements everything that page describes, including writes and Edge Scout.

An async handler subscribes to the device, if the device needs a subscription before it sends anything, and passes each value to the driver as it arrives. The handler needs no logic about what to publish, because the Edge Agent decides that and does the report by exception. A device that answers a request for a value needs a [polled driver](polled.md) instead.

## Outline

A driver built on `AsyncDriver` has this shape:

```js
import { AsyncDriver } from "@amrc-factoryplus/edge-driver";

/* This is the handler interface */
class Handler {
    /* This is called to create a handler */
    static create (driver, conf) { }

    /* Required by every driver */
    connect () { }

    /* Optional for every driver, but an async driver needs it to know
     * which addresses to send */
    async subscribe (specs) { }

    /* Optional, as for every driver */
    parseAddr (addr) { }
    async close () { }
}

const drv = new AsyncDriver({
    env:        process.env,
    handler:    Handler,
});
drv.run();
```

## `AsyncDriver` class

An `AsyncDriver` object represents the whole driver process and handles communication with the Edge Agent. `AsyncDriver` extends the `Driver` class in [Driver and Handler](driver.md), so the handler can call the methods documented there as well as those below.

### `constructor`

```js
const driver = new AsyncDriver({
    env:        process.env,
    handler:    HandlerClass,
});
```

[Driver and Handler](driver.md#constructor) documents the `env` property.

The `handler` property gives the handler class to use, which must support the `Handler` interface in [Driver and Handler](driver.md). `AsyncDriver` needs no other methods. In practice the handler implements `subscribe`, because `subscribe` is how the handler learns which addresses the Edge Agent wants and when to start sending.

### `data`

```js
driver.data(spec, buffer);
```

The handler calls `data` to pass a value to the Edge Agent. `buffer` is a `Buffer` holding the data.

`spec` says which address the data is for. Pass the same value the library gave the handler in `subscribe`, which is what `parseAddr` returned (or the address string, for a handler with no `parseAddr`). The library looks the spec up in a `Map`, so an object spec must be the same object, not an equal copy. The driver ignores a spec it is not expecting, such as one for an address the Edge Agent has since dropped.

`data` returns a Promise that resolves when the data has been written to the Edge Agent's broker. You usually do not need to await the Promise.

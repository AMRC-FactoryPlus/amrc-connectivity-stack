# Async driver

This page is the reference for `AsyncDriver`, the driver class for devices that send data when they choose and cannot be asked for a value. It is for developers writing a JavaScript driver. Read [Driver and Handler](driver.md) first, because an async handler also implements everything described there, including writes and Edge Scout.

The handler does not need to be clever. It subscribes to the device, if the device needs that before it sends anything, and passes each value to the driver as it arrives. The Edge Agent decides what to publish (report by exception happens in the Edge Agent). A device that answers a request for a value needs a [polled driver](polled.md) instead.

## Outline

The basic structure of a driver using this class looks like this:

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

An `AsyncDriver` object represents the whole driver process, and handles communication with the Edge Agent. It extends the `Driver` class described in [Driver and Handler](driver.md), and the handler can call the methods documented there and below.

### `constructor`

```js
const driver = new AsyncDriver({
    env:        process.env,
    handler:    HandlerClass,
});
```

The `env` property is documented in [Driver and Handler](driver.md#constructor).

The `handler` property gives the handler class to use. This must support the `Handler` interface documented in [Driver and Handler](driver.md). `AsyncDriver` needs no other methods, but in practice the handler implements `subscribe`, because that is how it learns which addresses the Edge Agent wants and when to start sending.

### `data`

```js
driver.data(spec, buffer);
```

The handler calls this to pass a value to the Edge Agent. `buffer` is a `Buffer` holding the data.

`spec` says which address the data is for. Pass the same value the library gave the handler in `subscribe`, which is what `parseAddr` returned (or the address string, for a handler with no `parseAddr`). The library looks the spec up in a `Map`, so an object spec must be the same object, not an equal copy. A spec the driver is not expecting, such as one for an address the Edge Agent has since dropped, is ignored.

This method returns a Promise which resolves when the data has been written to the Edge Agent's broker. Usually you do not need to await it.

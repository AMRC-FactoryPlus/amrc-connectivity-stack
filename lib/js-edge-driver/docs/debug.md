# Debug class

This page is the reference for `Debug`, the logger that the JavaScript driver library gives every driver as `driver.debug`. It is for developers writing a JavaScript driver.

```js
import { Debug } from "@amrc-factoryplus/edge-driver";

const debug = new Debug({ verbose: "ALL" });
debug.log("foo", "message");

const log = debug.bound("channel");
log("message");
```

`Debug` is a configurable logging class that works the same way as the class in [`@amrc-factoryplus/service-client`](../../js-service-client/README.md#logging). Log messages are sorted into channels, and the logger configuration chooses which channels to print.

Channel names are short strings chosen by the code that logs. Each message is printed with its channel name in front of it.

## `constructor`

```js
const debug = new Debug({ verbose: process.env.VERBOSE });
```

The constructor accepts an object of options. The only option is `verbose`, which should normally be set to the value of the `VERBOSE` environment variable. This is a comma-separated list of channel names.

Channels listed will have their messages logged. The channel `ALL`, or `1`, requests that every channel be logged. Without it, channels not listed are not logged. A channel name with `!` in front of it is suppressed (not logged), and a suppressed channel overrides a requested one, so `ALL,!driver` logs everything except the `driver` channel.

The library itself logs on the `driver` and `scout` channels. Handlers usually log on a channel of their own, named after the driver.

## `log`

```js
debug.log(channel, format, ...args);
```

Log a message to a given channel. The `format` and `args` parameters are passed to `util.format`, so `%s`, `%o` and the other `printf`-style codes work. The message is printed after the channel name, padded to 8 characters, and ` : `, for example `driver   : Connecting handler`.

## `bound`

```js
const log = debug.bound(channel);
```

Returns a log function bound to one channel.

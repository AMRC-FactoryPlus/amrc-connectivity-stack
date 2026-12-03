# Debug class

`Debug` is the logger that the JavaScript driver library gives every driver as `driver.debug`.

```js
import { Debug } from "@amrc-factoryplus/edge-driver";

const debug = new Debug({ verbose: "ALL" });
debug.log("foo", "message");

const log = debug.bound("channel");
log("message");
```

`Debug` is a configurable logging class that works the same way as the class in [`@amrc-factoryplus/service-client`](../../js-service-client/README.md#logging). The logger sorts messages into channels, and its configuration chooses which channels to print.

The code that logs chooses the channel names, which are short strings. The logger prints each message with its channel name in front.

## `constructor`

```js
const debug = new Debug({ verbose: process.env.VERBOSE });
```

The constructor accepts an object of options, and the only option is `verbose`. Normally you set `verbose` to the value of the `VERBOSE` environment variable, a comma-separated list of channel names.

The logger prints the messages of each listed channel. The channel `ALL`, or `1`, turns on every channel, and without `ALL` or `1` the logger prints only the listed channels. A channel name with `!` in front of it is suppressed (not logged), and a suppressed channel overrides a requested one. For example, `ALL,!driver` logs everything except the `driver` channel.

The library itself logs on the `driver` and `scout` channels. Handlers usually log on a channel of their own, named after the driver.

## `log`

```js
debug.log(channel, format, ...args);
```

Log a message to a given channel. The `format` and `args` parameters are passed to `util.format`, so `%s`, `%o` and the other `printf`-style codes work. The logger prints the message after the channel name, padded to 8 characters, and ` : `, for example `driver   : Connecting handler`.

## `bound`

```js
const log = debug.bound(channel);
```

Returns a log function bound to one channel.

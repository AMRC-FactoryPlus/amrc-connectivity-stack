# Sparkplug application library (JavaScript)

`@amrc-factoryplus/sparkplug-app` lets a JavaScript program watch Sparkplug B traffic on the ACS MQTT broker as `rxjs` Observables. Parts of the Admin and the `acs-monitor` service use the library to follow a node or device live.

| | |
|---|---|
| Type | Library |
| Status | Stable |
| Language | JavaScript (ES modules), for Node.js and the browser |
| Package | `@amrc-factoryplus/sparkplug-app` |
| Published | npm has an old version (0.0.6). Use it from this repository. |

A Sparkplug application is an MQTT client that reads the birth, death and data messages that edge nodes publish. `SparkplugApp` connects to the broker through the [service client](../js-service-client/README.md), so it signs in the same way as the rest of your program. The library subscribes to each MQTT topic only while something is watching the topic.

When you watch one device, the library asks for a rebirth, so you get the full list of metrics straight away. The library also turns the metric aliases in data messages back into names.

## Install

Depend on the library by path, next to the service client:

```json
"dependencies": {
    "@amrc-factoryplus/service-client": "file:../lib/js-service-client",
    "@amrc-factoryplus/sparkplug-app": "file:../lib/js-sparkplug-app",
    "rxjs": "^7.8.1"
}
```

Unlike the other libraries, this library takes `@amrc-factoryplus/service-client` and `@amrc-factoryplus/rx-util` from npm (`package.json`), not from `lib/`.

## Usage

The following program prints every new value of one metric of a device, given the device's UUID:

```js
import { ServiceClient }    from "@amrc-factoryplus/service-client";
import { SparkplugApp }     from "@amrc-factoryplus/sparkplug-app";

const fplus = new ServiceClient({ env: process.env });
const app = await new SparkplugApp({ fplus }).init();

const device = app.device({ device: "<device UUID>" });
device.metric("Device_Information/Model").subscribe(
    value => console.log("Model: %s", value));
```

`fplus.MQTT.sparkplug_app()` on a service client returns one shared `SparkplugApp` for that client, which saves you creating your own.

The user the client signs in as needs permission on the MQTT broker to subscribe to the device's topics, and permission to send a rebirth through the Command Escalation service. Without the rebirth permission, the device's metrics appear at its next birth instead of at once.

## API

### `SparkplugApp`

| Member | What it does |
|---|---|
| `new SparkplugApp({ fplus })` | Creates the application. `fplus` is a `ServiceClient` or `RxClient`. |
| `await app.init()` | Connects to the MQTT broker and returns the application. Call it before anything else. |
| `app.device(opts)` | Returns a `SparkplugDevice` for one node or device. See below. |
| `app.watch_address(address, types)` | An Observable of every message for a Sparkplug `Address` (from the service client), with the topic fields and the decoded payload merged into one object. `types` is a list of message types and defaults to `["BIRTH", "DEATH", "DATA"]`. |
| `app.watch_topic(topic)` | An Observable of `{ topic, payload }` for every message on an MQTT topic, which can contain `+` and `#`. The subscription is shared, and the application unsubscribes 5 seconds after the last subscriber leaves. |
| `app.failed_subscriptions` | An Observable of topics the broker refused to subscribe to, usually for lack of permission. |
| `app.mqtt` | The MQTT.js client. |

### `SparkplugDevice`

Pass `app.device()` exactly one way to find the device:

- `{ device: uuid }` looks up the device's address in the Directory.
- `{ node: uuid }` reads the node's Sparkplug address from ConfigDB.
- `{ address: "Group/Node/Device" }` uses a Sparkplug address string directly.

If the lookup cannot find the address, the `SparkplugDevice` tries again every 5 seconds.

| Member | What it does |
|---|---|
| `device.metric(name)` | An Observable of the values of one metric, from births and data messages. |
| `device.metrics` | An Observable of every metric object (name, value, type and timestamp) as it arrives. |
| `device.births` | An Observable of the device's births, as `{ address, factoryplus, metrics, aliases }`, which replays the latest birth to new subscribers. `factoryplus` is true when the birth carries the Factory+ UUID. |
| `device.packets` | An Observable of every message for the device. |
| `device.rebirth()` | An Observable that sends one rebirth request when you subscribe to it, retrying every 5 seconds until it succeeds. Subscribing to `births` does this for you. |

`SPAppError` is the error class the library throws, for example when `app.device()` gets none of the three ways to find a device.

## Develop

The code is in `lib/sparkplug-app.js` and `lib/sparkplug-device.js`. Follow the [code style](../../docs/development/code-style.md) of the files around your change.

## Test

The library has no tests of its own, so `npm test` fails with "no test specified". The Admin tests (`acs-admin-tests.yaml`) install the library. Some `acs-monitor` tests run `SparkplugApp` and `SparkplugDevice` against a fake MQTT client, but no CI workflow runs the `acs-monitor` tests. [Testing](../../docs/development/testing.md) lists the workflows.

## Related

- [Factory+ service client](../js-service-client/README.md): the client this library signs in with, and the `Address` and `Topic` classes.
- [Rx utilities](../js-rx-util/README.md): the shared `rxjs` helpers the library uses.
- [How ACS works](../../docs/concepts/how-acs-works.md): where Sparkplug fits in ACS.
- [Shared libraries](../../docs/development/libraries.md): the other libraries in `lib/`.

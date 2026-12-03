# Test driver (edge-test)

The Test driver makes up its values, so an operator can get live data into ACS with no device hardware, and contributors can test the Edge Agent and the Admin against a driver that always behaves the same way. Use it for trials and tests only, never as the source of real data.

| | |
|---|---|
| Type | Edge driver |
| Status | Stable, for testing |
| Language | JavaScript, on [`lib/js-edge-driver`](../lib/js-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-test` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **Test** |

## What the Test driver does

Each metric address names a wave (sine, sawtooth or constant), its period and peak value, and the way to pack the value into bytes. When the Edge Agent polls, the driver works out the wave's value at that moment and sends it as 4 or 8 raw bytes. The Edge Agent then reads those bytes as the metric's type, in the same way as it reads bytes from a real device, so the rest of ACS cannot tell the data is made up.

[See your first live data](../docs/getting-started/first-live-data.md) uses this driver to put a sine wave on screen, and is the quickest way to try it.

The driver also takes part in Edge Scout. A scan lists a made-up tree of test addresses, and live reads give a fixed value for each address, which makes the driver the test fixture for Edge Scout in the Edge Agent and the Admin.

The Rust driver [`edge-test-rs`](../edge-test-rs/README.md) takes the same addresses and sends the same bytes.

## Configuration

The driver has no settings of its own on the connection form. It reads the standard driver environment variables, which the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE` (see [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication)).

| Variable | Default | Meaning |
|---|---|---|
| `SCOUT_UNSUPPORTED` | Not set | `1` makes the driver answer that it cannot scan or read live values, for testing the Edge Agent's `UNSUPPORTED` and `NOREADS` answers. The chart does not set it. |

## Interfaces

- Edge Agent driver protocol over the Edge Agent's driver broker: `poll` and `data`, and `scout` for Edge Scout. The driver takes no writes.
- No southbound connection. The connection status goes `UP` as soon as the driver has its configuration.

## Driver connection and addresses

### Connection

| Field in the Admin | Value |
|---|---|
| **Driver** | **Test** |
| **Payload Format** | **Buffer**. The form starts on **Defined by Protocol**, and with that format the device gets no values. |
| **Poll Interval (ms)** | How often the Edge Agent asks for values. The form's default is 1000. |

The driver has no connection fields (the form's schema is empty).

### Addresses

An address has four parts separated by colons, `function:period:amplitude:packing`, for example `sin:10000:50:bd`.

| Part | Values | Meaning |
|---|---|---|
| `function` | `sin`, `saw` or `const` | `sin` is `amplitude * sin(2π t / period)`, so it swings between `amplitude` and `-amplitude`. `saw` rises from 0 to `amplitude` once each period, then drops back to 0. `const` is always `amplitude`. |
| `period` | A number of milliseconds | The length of one cycle. |
| `amplitude` | A number | The peak value. |
| `packing` | `bd`, `ld`, `bf` or `lf` | `bd` and `ld` send an 8-byte double, big-endian or little-endian. `bf` and `lf` send a 4-byte float, big-endian or little-endian. |

`t` is the time in milliseconds since the driver started, so two drivers started at different times are out of step. The period and amplitude may have decimals.

Because each value is sent on its own, the **Path** is always `0`, the offset of the value's first byte.

The metric's **Type** must match the packing, because the type tells the Edge Agent the size and byte order to read:

| Packing | Type |
|---|---|
| `bd` | DoubleBE |
| `ld` | DoubleLE |
| `bf` | FloatBE |
| `lf` | FloatLE |

A type with no `BE` or `LE` on the end (Double, Float) is read as little-endian, so it only gives the right value with `ld` or `lf`. A type that does not match gives values that are far too large or too small.

Examples:

| Address | Path | Type | What the metric shows |
|---|---|---|---|
| `sin:10000:50:bd` | `0` | DoubleBE | A sine wave between 50 and -50 that repeats every 10 seconds |
| `saw:60000:100:lf` | `0` | FloatLE | A ramp from 0 to 100 that restarts every minute |
| `const:1000:42:bd` | `0` | DoubleBE | Always 42 |

An address that does not have four parts, or has an unknown function or packing, or a period or amplitude that is not a number, is rejected. One bad address makes the driver reject the connection's whole address list, so the connection reports `ADDR` and none of its metrics gets a value until the address is fixed.

### Edge Scout

A scan, from the **Addresses** panel on the device page, lists a made-up tree of addresses. The tree depends only on the scan's options, so every scan with the same options lists the same items with the same ids.

Value `i` (counting from 0) has an address made from its number, such as `sin:1000:1:bd` for value 0 and `saw:1013:4:ld` for value 13, and its id is its address. Each folder splits its values into up to 4 sub-folders, until `depth` levels, and a folder with no values is left out. Folder ids are `f/` and the position of the folder at each level, counting from 0, such as `f/2/1`. A scan with `root` set to a folder id lists that folder.

| Option | Default | What it does |
|---|---|---|
| `size` | 100 | How many values to list, up to 1,000,000 |
| `depth` | 2 | How many folder levels to put them in, up to 32. With 0 the values are at the top |
| `delay_ms` | 0 | How long the device takes to answer each folder listing, up to 60,000 |
| `duplicates` | false | Send the first 10 values a second time, which the Edge Agent drops |
| `fail` | none | End the scan with this code: `OPTIONS`, `CONN`, `AUTH`, `ERR` or `UNSUPPORTED` |
| `hang` | false | Stop sending and never return, so the scan ends at its time limit |
| `after` | 0 | How many items to list before `fail` or `hang` takes effect |

The Admin's scan form shows `size`, `depth`, `fail`, `hang`, `delay_ms` and `duplicates`. An unknown option, or a `root` that is not a folder of the tree, ends the scan with `OPTIONS`.

### Live values

The driver answers the Edge Agent's live reads with a value that depends only on the address: the function a quarter of a period in. So `sin:4000:50:bd` reads `50`, `saw:1000:8:lf` reads `2` and `const:1000:2.5:ld` reads `2.5`, with type `Double` or `Float` from the packing. An address that is not a test address reads as the error "Not a test address".

Reads have no options of their own, so these keys in the connection's driver configuration control them. The Admin's form has no fields for them, so they are only for tests that write the configuration directly.

| Key | Effect |
|---|---|
| `read_fail` | A library code, such as `CONN` or `ERR`. Every read ends with it |
| `read_hang` | `true` makes every read go unanswered, so the library gives up after 4 seconds and the Edge Agent records `TIMEOUT` |

## Develop

The shared setup is in the [contributor tutorial](../docs/development/README.md). From this directory:

```sh
npm ci --install-links
npm test
npx eslint bin lib test
```

To build the image without pushing it, pass the `lib` directory as the `lib` build context:

```sh
docker buildx build --build-context lib=../lib -t edge-test:dev --load .
```

## Test

`npm test` runs `node --test test/*.test.js`. The scouting tests check every message against the schemas in `lib/edge-scout-schemas`, which they read by relative path, so run them from a full checkout.

CI runs ESLint and `npm test` in `.github/workflows/edge-js-drivers.yaml`, and the Edge Scout end-to-end test (`.github/workflows/scout-e2e.yaml`) runs the Edge Agent with this driver.

## Troubleshooting

| What you see | What to check |
|---|---|
| The device has no values | The connection's **Payload Format** must be **Buffer**, and each metric's **Path** must be `0`. |
| Values far too large or too small | The metric's **Type** does not match the packing. See the table under [Addresses](#addresses). |
| No metric on the connection has a value | One address is wrong, so the driver rejected them all. Check every address on the connection. |

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase. The driver id is the connection name when the name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long. Otherwise it is the name in lowercase with a hyphen for each run of other characters and the first 8 hex digits of the connection's UUID on the end, such as `line-1-plc-1a2b3c4d` for a connection named `Line 1 PLC`. On the edge host, as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

## Related

- [See your first live data](../docs/getting-started/first-live-data.md), the tutorial that uses this driver
- [Drivers](../docs/reference/drivers.md), the list of every driver
- [Scan device addresses](../docs/guides/edge/scan-device-addresses.md) and the [Edge Scout driver notes](../docs/guides/edge/scan-device-addresses-driver-notes.md#edge-test-and-edge-test-rs)
- [Writing a driver](../docs/development/writing-a-driver.md), which uses this driver as the JavaScript example

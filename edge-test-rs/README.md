# Rust test driver (edge-test-rs)

The Rust test driver is the Rust version of the [Test driver](../edge-test/README.md). It makes up its values in the same way, and it is the reference layout for contributors who write a Rust driver.

| | |
|---|---|
| Type | Edge driver |
| Status | Stable, for testing |
| Language | Rust, on [`lib/rs-edge-driver`](../lib/rs-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-test-rs` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **Test (Rust)**, hidden |

## What the Rust test driver does

Each address names a wave and the way to pack its value, and each poll returns the wave's value at that moment. For the same address and time it sends the same bytes as the JavaScript [`edge-test`](../edge-test/README.md) driver, so a Test connection can move to it with no change to its addresses.

Its driver definition, **Test (Rust)**, is hidden, so the Admin does not offer it for new connections. An operator who wants made-up data uses the **Test** driver. This driver is used by the Edge Agent's tests and as the example for Rust driver authors. [Writing a Rust driver](../docs/development/rust-drivers.md) covers the build, CI and publishing steps.

## Configuration

The driver reads the standard driver environment variables, which the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE`. `RUST_LOG`, if set, takes precedence over `VERBOSE`, as described in [`lib/rs-edge-driver`](../lib/rs-edge-driver/README.md).

The driver takes no connection details and accepts any configuration, except a bad `read_fail` or `read_hang` (see [Live values](#live-values)), which makes it report `CONF`.

## Interfaces

- Edge Agent driver protocol over the Edge Agent's driver broker: `poll` and `data`, and `scout` for Edge Scout. The driver takes no writes.
- No southbound connection.

## Driver connection and addresses

### Addresses

An address is `func:period:amplitude:packing`, for example `sin:3000:50:bd`. The period is in milliseconds and the time is measured from when the driver started.

| Part | Values |
|---|---|
| `func` | `const` (always the amplitude), `sin` (`a * sin(2π t / p)`), `saw` (`(a / p) * (t % p)`, rising from 0 to the amplitude) |
| `period` | A number of milliseconds |
| `amplitude` | A number |
| `packing` | `bd` or `ld` for an 8-byte double, big-endian or little-endian, `bf` or `lf` for a 4-byte float |

Set the connection's **Payload Format** to **Buffer**, each metric's **Path** to `0`, and the metric's **Type** to match the packing (`bd` DoubleBE, `ld` DoubleLE, `bf` FloatBE, `lf` FloatLE), as for the [Test driver](../edge-test/README.md#addresses).

The period and amplitude are read as JavaScript's `Number.parseFloat` reads them, because the JavaScript driver does: leading spaces are skipped and anything after the number is ignored, so `10abc` is 10. A period of 0 gives NaN for `sin` and `saw`.

An address that does not have four parts, or has an unknown function or packing, or a period or amplitude with no number at the start, is rejected and the connection reports `ADDR`.

### Edge Scout

A scan lists a made-up tree that depends only on the scan's options, so tests of the Edge Agent and the Admin get the same items every time, and the options can make a scan fail, hang or slow down on purpose. This tree is not the same as the one the JavaScript driver lists.

The tree has `size` values, numbered from 0, under `depth` levels of folders. Each folder at the bottom level holds up to 10 values, and each folder above it holds up to 10 folders, except at the top level, which has as many folders as it needs.

- Value `n` has the id `v<n>`, the name `Value <n>` and the address `<func>:1000:<n>:<packing>`. The function cycles through `const`, `sin` and `saw`, and the packing changes every 3 values through `bd`, `ld`, `bf` and `lf`, so value 7 is `sin:1000:7:bf`, a `Float`. Every value is read-only and has `detail` `{"index": n}`.
- A folder at level `k`, counting the top as 1, has the id `f<k>.<index>` and the name `Group <index>`, where the index is the number of its first value divided by 10 to the power of `depth - k + 1`. With `depth` 2, value 1234 sits in `f2.123`, which sits in `f1.12`.
- With `depth` 0 the values sit at the top, with no folders.

Items come depth first, each folder before what it holds. The ids depend only on `size` and `depth`, so a branch scan lists the same ids and parents as a full scan.

| Option | Default | Meaning |
|---|---|---|
| `size` | 100 | How many values, at most 1,000,000 |
| `depth` | 2 | How many levels of folders, at most 16 |
| `fail` | null | `OPTIONS`, `CONN`, `AUTH` or `ERR` ends the scan with that code after the first request, and `PANIC` panics there instead, which the library reports as `ERR` |
| `hang` | false | After the first request, wait forever and ignore a cancel, so the library's watchdog has to end the scan at `limits.seconds` |
| `delay_ms` | 0 | How long each request to the device takes, at most 60,000 |
| `duplicates` | false | List every value whose number ends in 0 twice, for the Edge Agent to drop |

A request lists up to 100 items, and the driver waits `limits.pace_ms` between two requests. An unknown option, a value of the wrong type or out of range, a `root` that is not a folder in the tree, or a `folder_id` that is not the same as `root`, ends the scan with `OPTIONS`. A null option means its default.

`root` null scans the whole tree, and a folder id scans what that folder holds. A branch scan, which sets `folder_id` to the same folder id, lists the folder itself first. `limits.depth` counts levels below the root: a folder at that level is listed with `more: true` and nothing under it, and the scan ends truncated with reason `depth`. Samples, when the scan asks for them, are the wave's value at the moment of the scan.

The largest scan the library allows, 50,000 items, needs `size` 45,000 with `depth` 2, which gives 45,000 values in 4,950 folders.

### Live values

The driver answers the Edge Scout panel's live values. Each address gets the value its wave has 250 ms after the clock starts, which never changes, so tests get the same value every time: `const:1000:7:bd` reads `7.0`, `sin:1000:2:bf` reads `2.0` and `sin:0:1:ld` reads `NaN`. A `bf` or `lf` address is a `Float` and the rest are `Double`, `ts` is null, and an address that does not parse gets the error `Not an address of this driver`.

A read has no options of its own, so two keys of the connection's configuration make reads misbehave for the conformance tests:

| Key | Default | Meaning |
|---|---|---|
| `read_fail` | null | `CONN` gives the library no reader, so every read ends with `CONN`. `ERR` panics in the reader, which the library reports as `ERR` |
| `read_hang` | false | The reader never answers, so the library abandons each read after 4 seconds and the Edge Agent records `TIMEOUT` |

## Develop

### Layout

```text
src/main.rs        logging, clock start and Driver::run, nothing else
src/lib.rs         the crate root, so the tests can reach the parts
src/addr.rs        address parsing, with unit tests
src/wave.rs        the device side: the bytes for an address at a time
src/handler.rs     the rs-edge-driver Handler and a lock-free Poller
src/scout.rs       the made-up tree that scans list, with unit tests
src/read.rs        the fixed values live reads give, with unit tests
tests/driver.rs    the driver end to end against a fake Edge Agent
tests/scout.rs     scans and reads end to end against a fake Edge Agent
tests/equivalence.rs   every value checked against the JS driver
```

`tests/driver.rs` borrows the fake Edge Agent from `lib/rs-edge-driver/tests/common/` with a `#[path]` module, so a driver needs no broker of its own to test READY, conf, addr, poll and data.

### Building

Both commands run from the top of the repository. Cargo runs in Docker, so you do not need Rust installed:

```sh
docker run --rm -v "$PWD":/w -w /w/edge-test-rs rust:1.99 cargo test
docker buildx build --build-context lib=lib -t edge-test-rs edge-test-rs
```

### Matching the JavaScript driver

`tests/equivalence/table.json` holds what the JavaScript driver's own handler returns for about 3,000 addresses and times, including odd spellings of numbers, float overflow, subnormals and NaN. `tests/equivalence/gen-table.mjs` makes it, and `tests/equivalence.rs` checks every row. To make the table again after changing the JavaScript driver, run this from the top of the repository:

```sh
docker run --rm -v "$PWD":/w -w /w node:22-alpine node edge-test-rs/tests/equivalence/gen-table.mjs
```

Two details make the bytes match:

- The sine uses the `libm` crate, which is the same fdlibm code V8 uses for `Math.sin`. Rust's own `sin` calls the platform's maths library, which rounds differently for some inputs, and the table has rows that catch it.
- NaN, from a period of 0, is the one value that is not byte-identical. JavaScript writes whatever NaN the CPU makes, and amd64 and arm64 set its sign bit differently, so the JavaScript driver itself differs between the two. The test only requires a NaN there.

## Test

`cargo test` runs the unit tests, the end-to-end tests and the equivalence table. CI runs `cargo fmt --check`, `cargo clippy` and `cargo test` in `.github/workflows/rust.yaml`, and the Edge Scout end-to-end test (`.github/workflows/scout-e2e.yaml`) runs the Edge Agent with this driver.

## Related

- [Test driver](../edge-test/README.md), the JavaScript version that the Admin offers
- [Writing a Rust driver](../docs/development/rust-drivers.md)
- [Edge Agent driver protocol](../docs/reference/edge-driver-protocol.md)
- [Edge Scout driver notes](../docs/guides/edge/scan-device-addresses-driver-notes.md#edge-test-and-edge-test-rs)

# REST driver (edge-rest)

The REST driver reads values from devices and services that answer HTTP requests, and writes values to them with HTTP POST. This page is for operators who connect an HTTP device to ACS and for contributors who work on the driver.

| | |
|---|---|
| Type | Edge driver |
| Status | Stable |
| Language | Rust, on [`lib/rs-edge-driver`](../lib/rs-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-rest` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **REST** |

## What the REST driver does

At each poll, the driver sends an HTTP GET for every address and passes each reply's body to the Edge Agent unchanged. The Edge Agent then picks values out of the body with the connection's payload format and each metric's path, so the same driver reads JSON, XML or text endpoints. A write to a metric is sent to the device as an HTTP POST.

Sites that upgraded from ACS 6 had their REST connections moved to this driver, with their details, addresses and metric paths unchanged (see [Upgrade to ACS 7](../docs/guides/operate/upgrade-to-v7.md#what-changes-for-a-rest-connection)).

## Configuration

The driver reads the standard driver environment variables, which the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE` (see [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication)). `RUST_LOG`, if set, takes precedence over `VERBOSE`. Everything else comes from the connection form below.

## Interfaces

- HTTP or HTTPS to the device. TLS trusts the Mozilla list of certificate authorities.
- Edge Agent driver protocol over the Edge Agent's driver broker: `poll` and `data` for reads, and typed writes on `write` answered on `result`. The driver cannot scan for addresses, so a scan from the **Addresses** panel ends with the answer that the driver does not support it.

## Driver connection and addresses

### Connection

| Field in the Admin | Key | Meaning |
|---|---|---|
| **Base URL** | `baseURL` | Put in front of every address, as text. Required. |
| **Authentication Method** | `authMethod` | `Basic` sends HTTP Basic authentication. `None`, the default, sends none. |
| **Username**, **Password** | `username`, `password` | Shown for `Basic`, and both must be filled in, or the driver reports `CONF`. |

The base URL and the address are joined as text, so `http://192.0.2.10/api` and `/status` give `http://192.0.2.10/api/status`. The base URL must be an `http` or `https` URL. It can also be `http://` or `https://` on its own when each address carries the rest of the URL. Anything else gives `CONF`.

Set the connection's **Payload Format** to the format the device answers in, such as JSON or XML, and each metric's path, in the field the Admin labels **JSON Path**, to the place of the value in the body, such as `$.status.value`.

### Addresses

An address, typed into the field the Admin labels **REST Endpoint**, is the rest of the URL after the base URL, such as `/api/status`. An address that does not make an `http` or `https` URL with the base URL gets no data and is logged once.

Each poll sends a GET for every address in it at once, with `Accept: */*`. Metrics that share an address share one request.

| Reply | What happens |
|---|---|
| `200` | The body is sent to the Edge Agent. |
| `200` with a body over 16 MiB less 64 KiB | No data for that address. The driver logs it once, until the address recovers. |
| Any other status, including `401` and `403` | No data for that address, logged once until it recovers. |
| No reply (refused, DNS, TLS or a timeout) | No data for that address, logged once until it recovers. |

The body limit is the most the driver's link to the Edge Agent carries. The driver reads the body in chunks and stops at the limit.

A read gives up 25 seconds after it starts, all its pages included, so every read finishes inside the Edge Agent's 30 second poll timeout. Redirects are followed up to 21 times, and gzip and deflate bodies are decoded.

### When the connection goes down

A failing address does not take the connection down, because a REST connection often has several endpoints feeding different devices. The driver reports `AUTH` (every failure was `401` or `403`) or `CONN` (any other failure) only when every address is failing and none has had a reply for a whole poll round. The Edge Agent then marks the devices offline.

- A poll round is the longest time between two polls of one address, plus a second, because each device has its own poll interval.
- Only the addresses in the Edge Agent's current address map count, and an address not yet polled counts as working.
- Any reply other than `401` or `403`, even a `404`, shows the server is there.

After `AUTH` or `CONN`, the driver sends a request to every failing address every 5 seconds, all at once, and reports `UP` once any of them gets a reply other than `401` or `403`. If the address map changes in the meantime, only the new map's addresses are tried, and an address new to the map brings the connection up straight away so it can be tried.

The driver protocol has no way for this driver to report a failed read on one address, so a failing address shows only in the driver's log.

### Pages

An address can hold a page counter, `${n:m}`, for an API that splits its answer across numbered pages. `n` is one digit to start from, and `m` is one character: a digit to stop before, or a letter or `_` for no stop number. For example, `/api/items?page=${1:_}` reads pages 1, 2, 3 and on.

The driver sends a GET for page `n`, then `n+1` and so on, with everything from the first `${` to the last `}` replaced by the page number. It stops when a page does not give `200`, when the stop number is reached, after 100 pages, or when the read's 25 seconds are up, and then uses the pages it has. The pages must be JSON. They are joined into one JSON array, with the items of each page that is an array and any other page as one item. Joined pages over the body limit give no data.

### Writes

The driver takes typed writes, so the Edge Agent reports a value as written only once the driver confirms it. Each write is a POST to the base URL and address, with `Content-Type: application/json` and the value alone as the body: `-2`, `true`, `"text"`, or a DateTime as milliseconds. Any `2xx` reply means it was written. NaN and the infinities cannot be sent as JSON, so they are refused with `CMD`.

The body is the value alone, whatever the payload format and the other metrics on the address, so a device that expects a JSON object with several fields cannot be written to with this driver.

## Develop

[Writing a Rust driver](../docs/development/rust-drivers.md) covers the build, CI and publishing steps. To build the image, from the top of the repository:

```sh
docker buildx build --build-context lib=lib -t edge-rest:dev --load edge-rest
```

```text
src/main.rs        logging and Driver::run, nothing else
src/lib.rs         the crate root, so the tests can reach the parts
src/addr.rs        addresses and page counters, with unit tests
src/config.rs      connection details and Basic auth, with unit tests
src/read.rs        replies to data or failures, paging, the deadline and size limit, with unit tests
src/health.rs      when failures take the connection down, with unit tests
src/http.rs        the HTTP client, reading bodies up to the limit
src/handler.rs     the rs-edge-driver Handler, Poller and writes
tests/driver.rs    the driver end to end against a fake Edge Agent and a stub server
```

## Test

```sh
cargo test
```

CI runs formatting, lint and tests in `.github/workflows/rust.yaml`. `.github/workflows/split-driver-golden.yaml` also runs the golden-output harness in `acs-edge/tests/golden` on every pull request that touches the driver. The harness runs the real Edge Agent with this driver and requires the same Sparkplug output as the REST connection built into Edge Agents before ACS 7, from recorded runs. To run it yourself, build the driver with `cargo build --release`, then from `acs-edge`:

```sh
GOLDEN_DRIVER=../edge-rest/target/release/driver GOLDEN_PROTOCOL=REST npx jest tests/golden -t "split driver"
```

## Troubleshooting

| What you see | What to check |
|---|---|
| The connection reports `CONF` | The base URL starts with `http://` or `https://`, and a Basic connection has both a username and a password. |
| The connection reports `AUTH` | The username and password. Every address answered `401` or `403`. |
| The connection reports `CONN` | The edge host can reach the base URL. No address got any reply. |
| One metric gets no value while others work | The driver's log for a line naming its address. The full URL answers `200` when you request it from the edge host. |

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase. The driver id is the connection name when the name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long. Otherwise it is the name in lowercase with a hyphen for each run of other characters and the first 8 hex digits of the connection's UUID on the end, such as `line-1-plc-1a2b3c4d` for a connection named `Line 1 PLC`. On the edge host, as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver
- [Connect a device](../docs/guides/edge/connect-a-device.md)
- [Edge Agent driver protocol](../docs/reference/edge-driver-protocol.md)
- [Upgrade to ACS 7](../docs/guides/operate/upgrade-to-v7.md), for sites that ran the REST connection built into older Edge Agents

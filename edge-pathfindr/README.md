# Pathfindr driver (edge-pathfindr)

The Pathfindr driver reads asset-tracking data from the [Pathfindr v5 API](https://portal.pathfindr.co.uk/api-v5-docs/) into ACS: where each tracked asset is, what condition it is in, how long it has been running, and the buildings, cells and zones it moves between. It is for sites that track assets with Pathfindr beacons and want that data in ACS alongside their other machine data.

| | |
|---|---|
| Type | Edge driver |
| Status | Stable |
| Language | JavaScript, on [`lib/js-edge-driver`](../lib/js-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-pathfindr` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **Pathfindr** |

## What the Pathfindr driver does

Pathfindr is a cloud service, so the driver talks to it over HTTPS from the edge cluster, signs in with OAuth2 client credentials, and serves each metric out of the API's answers. The generic [REST driver](../edge-rest/README.md) cannot do this, because it offers only no authentication or Basic authentication, and it has no way to stay inside Pathfindr's rate limit.

### The rate limit shapes the design

Pathfindr allows **120 API calls per minute across the whole tenant**. The Edge Agent polls each address at the connection's poll interval, which is 1000 ms by default in the Admin, so if every metric were one API call a handful of metrics would use up a site's whole budget.

The driver therefore **polls collections, not metrics**. The `/assets`, `/assets/runtimedata` and `/assets/activitydata` endpoints each return every asset in one paginated sweep, and every metric is served out of the cached result. The API cost depends on the size of the estate and the cache window, not on how many metrics you configure.

Addresses fall into three cost tiers:

- **Free.** `assets/SN1`, `location/SN1` and `attrs/SN1` read from the cached collection. Any number of them cost nothing beyond the sweep.
- **One call per asset.** `enviro/SN1`, `beacon/SN1`, `height/SN1` and `fluid/SN1` come from `/assets/{id}`, because the collection carries those fields as nulls and never fills them in. All of them for the same asset share one call, so temperature, humidity, battery and height together cost one request, not four.
- **One call per metric.** The history addresses. Pathfindr has no bulk history endpoint, so each is its own request every cache window. Use them sparingly on a large estate.

For a current temperature, use `enviro/SN1` rather than `envirohistory/SN1`. It is cheaper, and it is fresher: the asset's `enviro` block is stamped to the minute, while the history endpoint groups readings by the hour.

## Configuration

The driver reads the standard driver environment variables, which the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE` (see [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication)). Everything else comes from the connection form below.

## Interfaces

- HTTPS to the Pathfindr API, from the edge cluster. The edge host needs outbound access to the Pathfindr host.
- Edge Agent driver protocol over the Edge Agent's driver broker: `poll` and `data`. The driver takes no writes.
- A custom per-metric panel in its driver definition, which the Admin shows in the origin map editor.

## Driver connection and addresses

### Connection

| Field in the Admin | Key | Default | Meaning |
|---|---|---|---|
| **Base URL** | `baseURL` | | The host you log into, such as `https://portal.pathfindr.co.uk`. Required. |
| **Client ID** | `clientId` | | The OAuth2 client ID. Required. |
| **Client Secret** | `clientSecret` | | The OAuth2 client secret. Required. |
| **Cache Window (ms)** | `cacheMs` | 60000 | How long a collection sweep is reused |
| **Rate Limit (calls/min)** | `rateLimit` | 110 | The driver's own limit on calls a minute, below the vendor's 120 |
| **Maximum Pages** | `maxPages` | 20 | Pages fetched per sweep, 100 assets a page |
| **Request Timeout (ms)** | `timeout` | 15000 | The timeout for each request |
| **Filter by Part Number** | `filterPartNo` | | Limits the connection to one part number |
| **Filter by Serial Number** | `filterSerial` | | Limits the connection to one serial number |

Set the connection's **Payload Format** to **JSON**.

**What to put in Base URL.** The vendor's documentation writes the host as `https://[subdomain].pathfindr.co.uk`, which reads as though every customer gets a subdomain of their own. There is no wildcard DNS on `pathfindr.co.uk`, and the API is served from the same host you log into. If you use the portal at `https://portal.pathfindr.co.uk/dashboard`, your base URL is `https://portal.pathfindr.co.uk`.

You can confirm it with one call. A host that serves the API answers a request with no credentials with a 401, not a 404:

```sh
curl -s -o /dev/null -w '%{http_code}\n' \
  https://portal.pathfindr.co.uk/api/client/v5/assets
```

**Sizing the cache window.** A sweep costs one call per page per collection. At 100 assets that is 3 calls, and at 1000 it is 30. With the default 60 second window that is 3 or 30 calls a minute against a budget of 120.

If an estate is too large to sweep inside **Maximum Pages**, the driver fetches what it can and **logs a `TRUNCATED` warning that says how many pages it skipped**. Assets beyond the cap do not report. To fix it, in order of preference, limit the connection with **Filter by Part Number**, lengthen the cache window, or raise **Maximum Pages**.

**Bad credentials look like a server error.** Pathfindr answers bad credentials on its token endpoint with `500 {"message":""}`, not the `401 invalid_client` that OAuth2 specifies. The driver therefore treats any error from the token endpoint other than 502, 503 or 504 as an authentication failure and reports `AUTH`, and reports `CONN` only for those three gateway errors and when it cannot reach the host at all. If you test by hand, `500 {"message":""}` from `/oauth/token` almost always means the credentials are wrong.

### Addresses

An address names a piece of data, not an endpoint. The driver's panel in the Admin builds addresses for you, so this table is mostly for people who configure metrics by CSV or by hand.

| Address | Returns |
|---|---|
| `assets` | Every asset |
| `assets/<serial>` | One asset |
| `runtime`, `runtime/<serial>` | Runtime data: battery, runtime hours |
| `activity`, `activity/<serial>` | Activity durations |
| `location/<serial>` | The asset's `location_data` block |
| `attrs/<serial>` | Site-defined attributes, keyed by name |
| `enviro/<serial>` | Latest temperature, humidity and when they were recorded |
| `beacon/<serial>` | Beacon battery and last heartbeat |
| `height/<serial>` | Last known height above the floor, in cm (UWB tags) |
| `fluid/<serial>` | Latest fluid level reading |
| `envirohistory/<serial>` | Environmental history (its own API call) |
| `impacthistory/<serial>` | Impact history (its own API call) |
| `runtimehistory/<serial>` | Runtime history (its own API call) |
| `activityhistory/<serial>` | Activity history (its own API call) |
| `buildings/<id>` | One building |
| `buildings/<id>/cells`, `buildings/<id>/assets` | Building contents |
| `cells/<id>/zones`, `cells/<id>/assets` | Cell contents |

Serial numbers are the only identifier the driver uses for assets, because that is what is printed on the beacon and shown in the portal. Where an endpoint needs Pathfindr's internal numeric ID, the driver looks it up.

Each metric's path, in the field the Admin labels **JSON Path**, is a JSONPath into the answer, such as `$.location.building` or `$.latest_temperature`.

**Answers are flattened.** Pathfindr speaks JSON:API, so a raw asset arrives as `{data: {attributes: {serialno: ...}}}`. The driver unwraps this, so paths read `$.serialno` rather than `$.data.attributes.serialno`. The per-asset attribute list is also keyed by name, so a site-defined field is reachable as `$.attrs['Order Number']`. Pathfindr is not consistent about wrapping (collections are wrapped, a single asset is not, and the documented runtime example has no wrapper at all), and the driver handles all three.

### The driver's panel in the Admin

The driver definition carries a custom per-metric panel, which the Admin shows in the origin map editor in a sandboxed frame in place of the standard address and path fields. You pick the data you want and type a serial, and the panel fills in the address, JSONPath, Sparkplug type, engineering unit and limits together. The editor also offers the standard fields, for a metric the panel does not cover.

The panel describes the Pathfindr API, not your tenant. It cannot list your assets, and it has no network access at all. Read the serial off the beacon or the portal.

### Edge Scout

The driver cannot scan for addresses. A scan from the **Addresses** panel ends with the answer that the driver does not support it.

## Develop

The shared setup is in the [contributor tutorial](../docs/development/README.md). From this directory:

```sh
npm ci --install-links
npm test
docker buildx build --build-context lib=../lib -t edge-pathfindr:dev --load .
```

The panel's source is `ui/metric-panel.html`. `tools/inline-ui.js` copies it into `acs-service-setup/dumps/edge.yaml`, so edit the HTML file and run the tool, never the copy. `test/ui-sync.test.js` fails if the two differ.

## Test

`npm test` runs `node --test test/*.test.js`. The API tests start a fake Pathfindr on localhost that speaks the documented v5 shapes, including the paging quirk where links drop their query parameters. Nothing in the test suite calls the real service. CI runs the tests in `.github/workflows/edge-js-drivers.yaml`.

## Troubleshooting

| What you see | What to check |
|---|---|
| The connection reports `AUTH` | The client ID and secret. Pathfindr answers bad credentials with a 500. |
| The connection reports `CONN` | The edge host can reach the base URL over HTTPS, and the base URL is the portal host. |
| Some assets never report, and the log has a `TRUNCATED` line | The estate is larger than **Maximum Pages** allows. See "Sizing the cache window" above. |

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase. The driver id is the connection name when the name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long. Otherwise it is the name in lowercase with a hyphen for each run of other characters and the first 8 hex digits of the connection's UUID on the end, such as `line-1-plc-1a2b3c4d` for a connection named `Line 1 PLC`. On the edge host, as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver
- [Driver custom UI](../docs/development/driver-custom-ui.md), how a driver ships a panel like this one
- [Connect a device](../docs/guides/edge/connect-a-device.md)

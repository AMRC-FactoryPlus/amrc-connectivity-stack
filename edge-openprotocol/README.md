# Open Protocol driver (edge-openprotocol)

The Open Protocol driver receives events from tightening controllers over Open Protocol, the TCP protocol of Atlas Copco and Desoutter controllers. The driver can also select a parameter set and enable the tool. The Admin does not offer the driver yet, so the driver is for contributors and for sites that want to try it.

| | |
|---|---|
| Type | Edge driver |
| Status | Experimental |
| Language | JavaScript, on [`lib/js-edge-driver`](../lib/js-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-openprotocol` |
| Helm values key | None |
| Name in the Admin | None. There is no driver definition for it |

## What the Open Protocol driver does

The driver connects to the controller with the [`node-open-protocol-desoutter`](https://www.npmjs.com/package/node-open-protocol-desoutter) library and subscribes to the controller events that the connection's addresses name, such as the result of the last tightening. When the controller sends an event, the driver passes the event's data to the Edge Agent as JSON. The driver also accepts commands to select a parameter set and to enable or disable the tool.

The release workflow builds and publishes the image, but service-setup loads no driver definition for the driver, so the Admin does not list it as a driver. To use the driver, a contributor must first [add a driver definition](../docs/development/writing-a-driver.md#add-the-driver-definition). The driver began as a proof of concept and has no automated tests.

## Configuration

The driver reads the standard driver environment variables `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE`, which [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication) describes. For local runs, the driver also loads a `.env` file from its working directory if there is one.

## Interfaces

- Open Protocol over TCP to the controller, port 4545 by default.
- Edge Agent driver protocol over the Edge Agent's driver broker. The driver pushes events on `data` as they arrive, takes raw writes on `cmd`, and ignores `poll` and `write`.

## Driver connection and addresses

### Connection

The driver reads these keys from its configuration. Until a driver definition exists, the Admin has no form for them.

| Key | Default | Meaning |
|---|---|---|
| `host` | | The controller's IP address or hostname |
| `port` | 4545 | The controller's Open Protocol port |

The payload format for a device on this driver is **JSON**.

The connection reports `UP` once the controller accepts the connection, and `CONN` when the connection reports an error.

### Addresses

An address is the name of a controller event. The driver subscribes to these 22 names, and logs and ignores any other address:

```text
psetSelected, lockAtBatchDoneUpload, jobInfo, vin, lastTightening, alarm,
alarmStatus, alarmAcknowledged, multiSpindleStatus, multiSpindleResult,
lastPowerMACSTighteningResultStationData, jobLineControl,
multipleIdentifierResultParts, statusExternallyMonitoredInputs,
relayFunction, digitalInputFunction, userData, selectorSocketInfo,
toolTagID, automaticManualMode, openProtocolCommandsDisabled,
motorTuningResultData
```

The driver sends each event's data as the JSON that the library decodes from the controller's message, with the library's field names. Each metric's path is a JSONPath into that JSON.

If the controller refuses a subscription, the driver reports the connection as failed and tries again 5 seconds later.

### Commands

A write to a metric with one of these addresses sends a command to the controller. The Edge Agent sends the written value as raw bytes, and the driver reads the first byte as an unsigned 8-bit number.

| Address | Value | Command |
|---|---|---|
| `selectPset` | The parameter set number, 0 to 255 (a UInt8 metric) | Select that parameter set |
| `enableTool` | 1 to enable, anything else to disable (a UInt8 or Boolean metric) | Enable or disable the tool |

The driver does not report whether the controller accepted a command.

### Edge Scout

The Open Protocol driver cannot scan for addresses. A scan from the **Addresses** panel ends with the answer that the driver does not support scanning.

## Develop

Follow the [contributor tutorial](../docs/development/README.md) for the shared setup. Then, from the `edge-openprotocol` directory, install the dependencies and build the image:

```sh
npm ci --install-links
docker buildx build --build-context lib=../lib -t edge-openprotocol:dev --load .
```

## Test

The Open Protocol driver has no automated tests, and no CI workflow runs the driver. `npm test` is a placeholder that fails. Test changes against a controller before you open a pull request.

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver

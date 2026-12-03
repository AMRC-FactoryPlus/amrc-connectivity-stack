# FANUC FOCAS driver (edge-focas)

The FANUC FOCAS driver brings machine tool data into ACS from FANUC CNC controls (Series 0i, 16i, 18i, 21i, 30i, 31i, 32i and others). The driver reads status, positions, speeds, alarms, macro variables, parameters and PMC data over FOCAS Ethernet, the TCP protocol the control listens for on port 8193.

The driver has not been tested against a real control, so check it on one machine first, as [How far to trust the driver](#how-far-to-trust-the-driver) describes.

| | |
|---|---|
| Type | Edge driver |
| Status | Experimental |
| Language | Rust, on [`lib/rs-edge-driver`](../lib/rs-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-focas` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **FANUC FOCAS** |

## What the FOCAS driver does

Each time the Edge Agent polls, the driver makes one read from the control for each address and passes each answer to the Edge Agent as JSON.

The driver speaks the FOCAS protocol itself instead of using FANUC's `Fwlib32.dll` or `libfwlib32.so`. FANUC sells those libraries under licence and they cannot go in a public image. Without them, the driver runs on amd64 and arm64 like the other drivers.

The driver is read-only and never writes to the control.

### How far to trust the driver

FANUC does not publish the FOCAS wire format. The driver follows the open protocol analysis in [pyfanuc](https://github.com/diohpix/pyfanuc), and the tests in `src/protocol.rs` check that the request bytes match pyfanuc's worked examples.

The fake control that the tests run against (`tests/support/fake_cnc.rs`) was written from the same analysis. The tests therefore prove that the driver and the fake control agree, not that the driver reads a real machine correctly.

The meanings of the values have also been checked against FANUC's own FOCAS2 library documentation, which is the function reference and `fwlib32.h` from the FOCAS1/2 developer kit. That documentation covers the library calls, not the bytes on the wire, so it confirms what each field means and how numbers are scaled but not the byte layout. The documentation confirms:

- the `sysinfo` fields (`ODBSYS`) and their order
- the order of the `status` fields (`ODBST`), which is the same on
  Series 16/18/21, 16i/18i/21i, 0i, 30i/31i/32i and Power Mate i
- every `status` and `alarm` code listed below
- the PMC area codes and size codes (`pmc_rdpmcrng`)
- how macro variables are scaled, and that -1 places means empty
  (`cnc_rdmacro`)
- the axis rule for parameters (`cnc_rdparam`): 0 for no axis, 1 and
  up for one axis, -1 for every axis
- the error codes (`EW_FUNC` 1 to `EW_PROT` 7) named in the logs

Before you rely on the driver, run it against one real control and compare a few values with the control's own screens. [Known gaps](#known-gaps) lists the reads that need the closest check.

## Configuration

The driver reads the standard driver environment variables, which the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE` (see [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication)). `RUST_LOG`, if set, takes precedence over `VERBOSE`. Everything else comes from the connection form below.

## Interfaces

- FOCAS Ethernet over TCP to the control, port 8193 by default.
- Edge Agent driver protocol over the Edge Agent's driver broker: `poll` and `data`. The driver takes no writes.

## Driver connection and addresses

### Connection

| Field in the Admin | Key | Default | Meaning |
|---|---|---|---|
| **Hostname/IP** | `host` | | The control's IP address or hostname. Required. |
| **Port** | `port` | 8193 | The FOCAS port, set on the control's Ethernet settings. |
| **Timeout (ms)** | `timeout` | 5000 | How long to wait to connect and for each answer. |

The control must have its embedded Ethernet port (or a FOCAS Ethernet board) set up with FOCAS enabled. A control accepts only a few FOCAS sessions at once, often 5 to 20 depending on the model, and the driver uses one of them.

### Addresses

Each address, typed into the field the Admin labels **FOCAS Read**, is one read from the control. Every read answers with a JSON object, so set the connection's **Payload Format** to **JSON**. In each metric's path, in the field the Admin labels **JSON Path**, put a JSONPath that picks the value out. One address can feed several metrics and costs one read per poll for all of them.

| Address | Answer | Example path |
|---|---|---|
| `sysinfo` | `{"cnc_type": "31", "mt_type": "M", "series": "G4A1", "version": "14.0", "axes": 3, "max_axes": 8}` | `$.series` |
| `status` | `{"auto", "run", "motion", "mstb", "emergency", "alarm", "edit"}`, each a number | `$.run` |
| `alarm` | `{"active": true, "bits": 2}` | `$.active` |
| `program` | `{"running": 1234, "main": 1234}`, the O numbers | `$.running` |
| `speeds` | `{"feed": 500.0, "spindle": 1200.0}`, actual feed rate and spindle speed | `$.spindle` |
| `position` | `{"absolute": [...], "relative": [...], "machine": [...], "distance": [...]}`, one number per axis, in axis order | `$.machine[2]` |
| `macro:<n>` | `{"value": 12.345}`, or `null` for an empty variable | `$.value` |
| `param:<n>` | `{"values": [v]}` for a parameter with no axis | `$.values[0]` |
| `param:<n>:all` | `{"values": [...]}`, one per axis, for a parameter with an axis | `$.values[1]` |
| `param:<n>:<axis>` | `{"values": [v]}` for one axis, counting from 1 | `$.values[0]` |
| `pmc:<area><n>[:<size>]` | `{"value": 1234}`. Area is a letter (G F Y X A R T K C D M N E Z), size is `byte` (the default, 0 to 255), `word` or `long` (both signed, as FANUC stores them) | `$.value` |

A parameter either has an axis or has none, and the control refuses the wrong form with `EW_ATTRIB` (4). The parameter manual for the control says which kind each parameter is.

The `status` numbers are FANUC's codes, the same on Series 16/18/21, 16i/18i/21i, 0i, 30i/31i/32i and Power Mate i:

- `auto`: 0 MDI, 1 MEM, 2 none, 3 EDIT, 4 HANDLE, 5 JOG, 6 TEACH IN JOG, 7 TEACH IN HANDLE, 8 INC FEED, 9 REFERENCE, 10 REMOTE, 11 TEST
- `run`: 0 reset, 1 stop, 2 hold, 3 start, 4 MSTR (tool retract and recover, or JOG MDI)
- `motion`: 0 none, 1 moving, 2 dwell
- `mstb`: 0 other, 1 FIN
- `emergency`: 0 off, 1 emergency stop, 2 reset
- `alarm`: 0 none, 1 alarm, 2 battery low, 3 fan, 4 power supply warning, 5 FSSB warning, 6 insulation warning, 7 encoder warning, 8 PMC alarm
- `edit`: what the control is doing besides running, such as 1 editing, 2 searching or 7 program restart. The full list depends on the series and is in FANUC's `cnc_statinfo` documentation

The `alarm` address's `bits` hold a bit for each kind of alarm, and the meaning of each bit depends on the series. On a Series 30i, 31i, 32i, 0i-D or Power Mate i-A:

| Bit | Value | Alarm |
|---|---|---|
| 0 | 1 | Parameter switch on (SW) |
| 1 | 2 | Power off needed after a parameter change (PW) |
| 2 | 4 | I/O error (IO) |
| 3 | 8 | Program or operation alarm (PS) |
| 4 | 16 | Overtravel or external data (OT) |
| 5 | 32 | Overheat (OH) |
| 6 | 64 | Servo (SV) |
| 7 | 128 | Data I/O error (SR) |
| 8 | 256 | Macro alarm (MC) |
| 9 | 512 | Spindle (SP) |
| 10 | 1024 | Other (DS) |
| 11 | 2048 | Malfunction prevention (IE) |
| 12 | 4096 | Background program alarm (BG) |
| 13 | 8192 | Synchronisation error (SN) |
| 15 | 32768 | External alarm message (EX) |

On a Series 16i/18i/21i or 0i-A/B/C, bit 4 is overtravel, bit 5 overheat, bit 6 servo, bit 7 system alarm, bit 9 spindle and bit 15 an external alarm message. `$.active` is true for any alarm on any series.

If the control refuses a read, for example of a macro variable the control does not have, the metric gets no value and the driver logs a warning once. If the connection drops, the connection's status goes to `CONN` and the driver reconnects.

### Edge Scout

The driver cannot scan for addresses. A scan from the **Addresses** panel ends with the answer that the driver does not support scanning.

## Known gaps

- Real controls: the driver is untested on a real control, as [How far to trust the driver](#how-far-to-trust-the-driver) describes.
- Series 15 and 15i: FANUC lays out `status` differently on these series, so the driver's `status` fields are wrong for them.
- Parameter types: bit and byte parameters come back as a number from 0 to 255, so a signed byte parameter of -1 reads as 255. The driver does not decode real-number parameters, which 30i, 0i-D and Power Mate i-A have.
- Not yet read: axis names, spindle load, alarm messages, tool data and program text. pyfanuc either does not cover these or covers them only in part.

## Develop

[Writing a Rust driver](../docs/development/rust-drivers.md) covers how Rust drivers are built and published. To build the image, run this from the top of the repository:

```sh
docker buildx build --build-context lib=lib -t edge-focas:dev --load edge-focas
```

## Test

`cargo test` runs the unit tests, the client against the fake control over TCP (`tests/client.rs`), and the whole driver against a fake Edge Agent and the fake control (`tests/driver.rs`). CI runs `cargo fmt --check`, `cargo clippy` and `cargo test` in `.github/workflows/rust.yaml`.

## Troubleshooting

| What you see | What to check |
|---|---|
| The connection reports `CONN` | The control's FOCAS port is reachable from the edge host, FOCAS is enabled on the control, and the control has a free FOCAS session. |
| One metric gets no value, and the log warns about its address | The control refused the read. Check that the macro variable, parameter or PMC address exists on the control, and whether the parameter takes an axis. |

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase. The driver id is the connection name when the name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long. Otherwise the driver id is the name in lowercase, with a hyphen for each run of other characters and the first 8 hex digits of the connection's UUID on the end, such as `line-1-plc-1a2b3c4d` for a connection named `Line 1 PLC`. On the edge host, as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver
- [Connect a device](../docs/guides/edge/connect-a-device.md)

# Golden-output harness

The golden-output harness proves that a split driver makes the Edge Agent publish exactly the same Sparkplug output as the built-in connection it replaced. Run the harness when you change the Edge Agent or one of the drivers that replaced a built-in connection: `edge-rest`, `edge-mqtt`, `edge-opcua` and `edge-udp`. A new driver for another protocol has no recording to compare with, so it does not need this harness.

The harness takes a [driver fixture](../fixtures/drivers/README.md) and replays the fixture's device input from a fake device. The real Edge Agent code runs with the split driver against the fake device. The harness then compares what the agent publishes with what the agent published when the built-in connection ran the same fixture.

ACS 7 removed the built-in REST, MQTT, OPC UA and UDP connections from the Edge Agent, so the harness no longer runs the built-in side. Each built-in run was recorded once, before the code was removed, and the recordings are committed in `recorded/`. The harness compares a split driver with those recordings by the same rules it used against a live built-in run. [Recorded runs](#recorded-runs) says what a recording holds and what to do without the built-in code.

## Run the golden tests

Run `npm install --save=false --install-links` in `acs-edge` and `npm ci` in `lib/js-edge-driver`, then from `acs-edge`:

```sh
npx jest tests/golden
```

The command runs the committed samples, which are the generated samples in `../fixtures/drivers/samples` and the hand-made ones in `samples/` here. The hand-made `mqtt-batched` sample has JSON (Batched) payloads, which the generator can't make, with arrays and single objects on one device and wildcard addresses. `samples/mqtt-batched/make.mjs` writes that sample. Without `GOLDEN_DRIVER` the driver under test is the reference REST driver, so only the REST cases run.

| Test | What it shows |
|---|---|
| recorded runs | Every comparison below has its recording in `recorded/`. |
| self-check | The first sample of the protocol through the driver twice. The two runs must match, which shows the harness and the driver are deterministic. |
| negative check | The first sample of the protocol with one recorded value changed. The comparison with the recording must fail and name the metric. |
| split driver | Each sample of the protocol through the driver, against the recorded built-in run. The two must match. |
| dotted connection name | A REST connection named after a web address, which the move gives a driver id, against the recorded built-in run. |
| split driver after service-setup's move | The connections of the site in `acs-service-setup/test/<rest,mqtt,udp,opcua>-move/site.json` as service-setup's move left them (`moved.json`), through the driver, against the recorded built-in run of each connection as the site had it. `acs-service-setup/test/<protocol>-move.test.js` checks that the move gives exactly `moved.json`. REST and MQTT must also send the same credentials the built-in run did, MQTT over TLS where the connection uses it with the same client id, keep-alive and clean session. OPC UA must log in with the same security and credentials, and a write must reach the server and come back as the published value. |
| OPC UA several devices | The built-in OPC UA connection gave several devices' values to the wrong device. Its recorded run of a two-device connection must not match the driver, which is why the OPC UA move's recording is made one device at a time. |
| split driver DateTime | The built-in OPC UA connection published a DateTime as 0. The driver must publish the date where the recording has 0. |
| in-process driver | One REST sample through a small in-process driver, against the recorded built-in run, to cover that path. |

Each run prints the comparison, the CPU time it used and the DDATA messages it sent per device.

To run the private fixtures, cut to their first minute, with their recordings:

```sh
GOLDEN_FIXTURES=<private fixture dir> GOLDEN_SNAPSHOTS=<private recordings dir> GOLDEN_DURATION_MS=60000 \
    GOLDEN_DRIVER=<driver> GOLDEN_PROTOCOL=REST npx jest tests/golden -t "split driver"
```

The private recordings were made from the first 60,000 ms of each fixture, so `GOLDEN_DURATION_MS` must be 60000. Fixture names appear in the test names, so `-t` matches any part of a name. A heavy fixture may need a higher `GOLDEN_TIME_ALLOWANCE_MS`, as [Timing allowance](#timing-allowance) explains.

The harness reads these environment variables:

| Variable | Default | |
|---|---|---|
| `GOLDEN_FIXTURES` | the committed samples | A directory of fixtures to run instead. Use this for the private fixtures, which must never be committed. |
| `GOLDEN_SNAPSHOTS` | `recorded/` | Where the recorded built-in runs are. Set it with `GOLDEN_FIXTURES`: the private fixtures' recordings must never be committed either. |
| `GOLDEN_DURATION_MS` | whole fixture | Replay only the first part of each fixture. The replayed part must match the part the recording covers. |
| `GOLDEN_DRIVER` | the reference REST driver | A command line for the split driver under test, see below. |
| `GOLDEN_PROTOCOL` | `REST` | The fixtures `GOLDEN_DRIVER` is run against. |
| `GOLDEN_INTERVAL_MS` | 200 (400 on CI) | How long a fixture's poll interval takes in real time, for runs not compared with a recording (the self-check). A run compared with a recording goes at the recording's speed, see "Recorded runs". |
| `GOLDEN_TIME_ALLOWANCE_MS` | 100 (250 on CI) | The base timing allowance, see below. |
| `GOLDEN_VERBOSE` | | Let the agent's and driver's console output through. |
| `GOLDEN_STRICT_DDATA` | | Fail a split run that sends more DDATA messages for a device than the recorded built-in run. |

## Recorded runs

`recorded/<key>.json` holds one built-in run:

- the Sparkplug output the agent published, decoded: each birth's metrics, and each metric's DDATA values in order with their types and properties
- the DDATA message count per device
- the credentials the fake device saw, and the values written to the fake device
- the agent's CPU time per input message, which sets part of the timing allowance

Each timestamp is kept in fixture milliseconds after the first input. `snapshot.ts` writes and reads the format, and `references.ts` lists every recording the tests compare with and the run that made it.

The built-in connections' output depends on the replay speed, because the number of polls and samples that fall in an interval depends on the speed. A recording keeps the speed it was made at, a fixture interval every 400 ms of real time as on CI. A run compared with a recording goes at the recording's speed, whatever `GOLDEN_INTERVAL_MS` says. Before the built-in code went, every recording was checked against a fresh built-in run, and all of them matched.

The built-in connections are gone, so a recording can't be re-recorded from this tree. What to do instead depends on why you need a new recording:

- For a new sample, or a recording that needs making again, use the recorder in the git history. The recorder is `tests/golden/record.test.ts` at the commit that added `recorded/`, which still has the built-in connections. Check that commit out in a worktree, add the sample there, and run `GOLDEN_RECORD=1 GOLDEN_INTERVAL_MS=400 npx jest tests/golden/record.test.ts` (or `GOLDEN_RECORD=check` to compare a fresh built-in run with the existing recordings). Copy the new JSON into `recorded/` here. The Edge Agent's own code at that commit is older than this tree's, so say in the commit what changed in between that could affect the output.
- For a deliberate change to what the agent publishes, in the agent or in a driver, leave the recording as the built-in's behaviour. Either add a test that pins the difference, as `split driver DateTime` does for the built-in OPC UA connection's DateTime of 0, or edit the recording's JSON by hand in a commit that says what changed and why. Never overwrite a recording with a split driver's run, because the harness would then compare the driver with itself.
- The private fixtures' recordings were made the same way, from their first 60,000 ms, and are kept with the fixtures, outside the repository.

In the recordings `sample/opcua` and `opcua-move/cell.opcua`, `Metric_02` (path `mm`) and `Metric_07` (no path) read the same OPC UA node, and `Metric_02`'s values are a copy of `Metric_07`'s. The recorder removed every metric path from a built-in run whose payload format was "Defined by Protocol", because the built-in connection never used them. Removing the paths merged the two metrics into one and left `Metric_02` with no values. A built-in run with the paths kept, at the recorder's commit, gave `Metric_02` the same values as `Metric_07` to within 0.03 ms. The copy therefore matches what the built-in connection published on a real site, and each recording's `source` field notes the copy.

## Plug in a real driver

The Helm chart gives a split driver sidecar the agent's broker address and the driver's credentials in its environment, as `EDGE_MQTT`, `EDGE_USERNAME` and `EDGE_PASSWORD`. The harness does the same. Build the driver, then name its binary in `GOLDEN_DRIVER`:

```sh
GOLDEN_DRIVER=../edge-rest/target/release/driver GOLDEN_PROTOCOL=REST npx jest tests/golden -t "split driver"
```

A Rust driver built with Docker is a Linux binary, so run the harness in a Linux container too. Mount the repository, and keep `node_modules` in volumes so the host's copies are not touched. For `edge-udp`, from the repository root:

```sh
docker run --rm -v "$PWD":/w -w /w/edge-udp rust:1.99 cargo build --release --locked
docker run --rm -v "$PWD":/w -v acs-edge-nm:/w/acs-edge/node_modules \
    -v jsed-nm:/w/lib/js-edge-driver/node_modules node:22-trixie bash -c '
    cd /w/lib/js-edge-driver && npm ci && cd /w/acs-edge &&
    npm install --save=false --install-links &&
    GOLDEN_DRIVER=/w/edge-udp/target/release/driver GOLDEN_PROTOCOL=UDP \
        npx jest tests/golden -t "split driver"'
```

`GOLDEN_DRIVER` is split on spaces into a command and arguments. Run the binary directly, not through a shell or `npx`, because the harness reads the CPU time of the process it spawned.

In code, `driver.ts` has the two kinds of driver the harness accepts, and both are a `DriverSpec`:

- `spawned(name, command, args)` runs a command with the driver environment added. Real drivers run this way.
- `in_process(name, start)` calls `start(env)` in the test process and expects back something with `stop()`.

Pass a `DriverSpec` as `driver` to `run_agent()` in `harness.ts`, with the run at the recording's `speed`. Then compare the run with its recording: `compare_runs(recorded(key, fixture).run, run)`.

A run can also take these options:

- `entry`, a connection entry to run in place of the fixture's. An entry that is already `Driver` is run as it is.
- `secrets`, the values the agent fills `__FPSI__` placeholders from.
- `secure`, which keeps the connection's security and credentials where the fake device can check them (OPC UA).
- `commands`, which sends the agent DCMDs at fixture times.

`golden()` runs a fixture twice, each with a driver, and compares the runs. `merge_runs()` joins runs of one device each into one, and the OPC UA move's recording was made that way.

## How a run works

`harness.ts` `run_agent()` does one run:

1. The fake device for the fixture's protocol starts (`devices/`), and the connection config is pointed at it.
2. The connection's poll interval is shortened so that the fixture's interval takes the recording's interval in real time.
3. A connection not yet on `Driver` is switched to it with `move_entry()` from `lib/js-service-client/lib/edge-connection.js`, the call service-setup makes when it moves a connection, with the same payload format map (`migrate.ts`). A move case's entry is already as service-setup left it, and is run as it is.
4. The real `Translator` starts with a stand-in service client (`capture.ts`). The stand-in returns the connection as the agent's config and captures what the agent's Sparkplug node publishes. Each message goes through the Sparkplug B encoder the real client uses, and is decoded again for the comparison, so the comparison sees what would go on the wire.
5. The agent's own `DriverBroker` listens on a free local port with a temporary password file, and the driver is started against it.
6. The run ends when the fake device has delivered all its input.

`compare_runs()` then compares the run with its recording, which `references.ts` `recorded()` loads as a run.

Each protocol has its own fake device:

| Protocol | Fake device |
|---|---|
| REST | An HTTP stub. The n-th GET of a path gets the response that was current at fixture time n × interval, so both runs see the same sequence of responses however their poll timing differs. |
| MQTT | An Aedes broker. Once every topic has a subscriber it publishes the recorded messages in order, at their scaled times. For a connection over `mqtts`, `tls` or `wss` it also serves TLS with a certificate from a CA made with `openssl` for the run, which the agent (Node's default CA list) and the driver (`SSL_CERT_FILE`) trust while it runs. It accepts any credentials and records what each client connected with. A `__NOW_MS-<ms>__` in a payload becomes the send time less `<ms>`, for payloads that carry their own timestamps. |
| OPC UA | A node-opcua server with one variable per node. Security is off on both runs unless the run is `secure`: then the server offers every mode and the policies real connections use, trusts any client certificate, accepts any user, and records each login in `credentials`. Values the connection writes are recorded in `writes`. The connection samples four times per value change, so no change is missed or seen twice. |
| UDP | A sender that waits for the connection to bind its port, then sends each datagram to `127.0.0.1` at its scaled time. |

To add a kind of fake device, write a class implementing `FakeDevice` in `devices/device.ts` and add it to `Kinds` in `devices/index.ts`.

## What is compared

`compare.ts` compares the driver's run with the recorded built-in run:

- NBIRTH and each device's DBIRTH: the same metrics by name, with the same types, values and properties, sent the same number of times.
  Before counting, the comparison leaves out a DBIRTH that straight away repeats the same device's DBIRTH with the same metrics, because the repeat tells a consumer nothing new. Both runs are treated alike, and the recording keeps the repeats apart. The built-in MQTT connection sent one such repeat per device at startup, because the agent's `DeviceConnection.open()` emitted `open` at once and the MQTT client emitted `open` again when it connected. A split driver only reports `UP` once it is connected, so it sends one DBIRTH.
- DDATA: for each device and metric, the same sequence of values, with the same types and properties. The comparison ignores how values are grouped into DDATA messages, because the grouping depends on which response arrives first. Each run's DDATA message count per device is reported.
  A split driver may make the agent send fewer DDATA messages than the built-in connection, because the agent gathers the values a driver sends together, as [Gathering data](../../../docs/reference/edge-driver-protocol.md#gathering-data) in the driver protocol describes. If a split run sends more for a device, the report prints a warning, and with `GOLDEN_STRICT_DDATA=1` the run fails. More DDATA is only a warning for now because the Rust drivers' MQTT client writes each message to the socket on its own. The agent can then read the first value of an OPC UA notification before the rest arrive, and the notification comes out as two DDATA in about one run in three.
- DDEATH: the same number per device. A death mid-run means the device went away.

### Timing allowance

A DDATA metric's timestamp is when the agent handled the value, which can never match to the millisecond between two runs, recorded or not. Each timestamp is taken as an offset from the moment the fake device first delivered input in that run, and the two offsets may differ by at most the allowance.

The allowance is `GOLDEN_TIME_ALLOWANCE_MS` (100 ms) plus the agent's CPU time per input message in the slower run. For the recording, the CPU time is as measured when the recording was made. The CPU time is in the allowance because the agent stamps each metric as it works through a message, which spreads one message's metrics over the time the agent takes to handle the message. On the samples the CPU time adds 1 to 20 ms, and matching runs differ by under 40 ms. A large XML document read by a hundred metrics costs the agent about 200 ms a poll, which raises the allowance to about 300 ms.

Birth timestamps are not compared, because they record when a driver finished starting, not anything about the data. Nothing else has any allowance. Each run prints the allowance it used.

If the agent uses most of a CPU during a run, the agent cannot keep up at the sped-up rate. The agent's timestamps then drift further behind with every poll while the values still match, and the report says so. A run compared with a recording goes at the recording's speed, so raise `GOLDEN_TIME_ALLOWANCE_MS` instead, or give the run a less busy machine.

A failure prints one entry per difference, naming the message, device and metric, with the values side by side and the differing rows marked:

```text
DDATA Device_1/Metric_04 (Float): values differ
    #    recorded built-in                        split (edge-rest)
    0    242.02642822265625 @ +0.9 ms             249.02642822265625 @ +1.2 ms             <-- value
    1    244.91197204589844 @ +206.2 ms           244.91197204589844 @ +208.3 ms
```

## CPU time

Each run reports CPU time from the first input to the end of input, per input message and per DDATA message, and the startup cost separately.

- Agent: `process.cpuUsage()` of the test process. The agent's figure includes the fake device and the capture. Both do the same work in every run, so compare runs rather than reading the figure on its own. A recording's figure was measured on the machine that made the recording.
- Driver: a spawned driver's own CPU, from `/proc` on Linux or `ps` on macOS, to 10 ms. An in-process driver's CPU is in the agent's figure.

The runs are short, so these figures are indicative. For per-message costs to compare across changes, use the [CPU benchmark](../../bench/README.md) in `acs-edge/bench/`.

## Limits

- The fixtures are mostly synthetic, so real device timing, real payloads, server quirks and security all still need a check against a live device. [What synthetic input cannot prove](../fixtures/drivers/README.md#what-synthetic-input-cannot-prove) in the fixtures README covers these limits.
- Writes (DCMD) are exercised only by the OPC UA move cases. The fixtures hold device input only.
- Metrics a fixture lists as findings never get a value in either run, so they are compared only in the births.
- The reference REST driver in `rest-driver/` is test support, not a product driver. The product REST driver is `edge-rest`.
- A recording is the built-in connection's behaviour, bugs included. Where a driver deliberately differs, a test pins the difference (DateTime, several OPC UA devices).

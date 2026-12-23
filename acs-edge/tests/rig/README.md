# Split-driver cluster rig

The split-driver cluster rig is a set of mock devices shaped like a
site's real connections, with scripts that put matching Edge Agent
connections on a dev cluster. The scripts then record what the Edge
Agents publish, and compare the output from before and after the
version 7 upgrade. [RUNBOOK.md](RUNBOOK.md) is the runbook that uses
the rig.

| File | |
|---|---|
| `rig.ts` | The rig file and `rig_entry()`, the one place a connection is pointed at its mock. |
| `make-rig.ts` | Makes a rig, its Kubernetes manifests and a coverage report from connection configs. |
| `run-mocks.ts`, `mocks/` | The mocks: OPC UA server, HTTP server, MQTT broker and publisher, UDP sender. Each replays a synthetic fixture from `../fixtures/drivers` in a loop. A control API stops and starts mocks, and freezes, sets and drops the OPC UA, MQTT and REST ones. |
| `load.ts`, `remove.ts`, `acs.ts` | Create and delete the rig's Edge Agents, connections and devices through ConfigDB. Dry run unless `--yes`. |
| `check.ts` | Records the rig's Sparkplug output and compares two recordings, using the golden harness's decoder. `--watch` prints one metric's values as they were published. |
| `scenario.ts`, `scenario-checks.ts` | Runs a named scenario on a loaded rig and checks each device through the whole stack (see [Scenarios](#scenarios)). |
| `write.ts` | Sends one metric write through the Command Escalation service. |
| `batched.ts` | Makes the batched-payload change on one rig connection (see [The batched-payload change](RUNBOOK.md#the-batched-payload-change) in the runbook): payload format `JSON (Batched)` and the image pin removed together. |
| `local.ts` | Runs part of a rig on one machine with the real `Translator` and the split drivers. Every connection needs its driver, because the Edge Agent has had no built-in connections since ACS 7. |
| `examples/` | Made-up connection configs, one per protocol, in the export form `make-rig` reads. |
| `demo/`, `load-demo.ts`, `demo-run.ts`, `demo-checks.ts`, `scenario-io.ts`, `mocks/live.ts` | The Edge Agent showcase demo, Cell 4: its devices as data (`demo/cell4.json`), the plant model and its live mocks (`run-mocks --demo cell4`), the manifests of the plant's pod (`demo-manifests`), the loader (`load-demo`), and the walkthrough's actions and checks (`demo do`, `demo check`, `demo walk`). [`demo/README.md`](demo/README.md) is the walkthrough. |
| `Dockerfile` | The `acs-rig-mocks` image with every command above. Build it from the repository root. |

A rig made from real connection configs names real hosts, topics and
devices, so keep the configs, the rigs and the recordings outside this
repository. Only the made-up examples belong here.

To try the rig with the examples, build the drivers first as the
[golden harness README](../golden/README.md) describes, then run:

```sh
docker build -f acs-edge/tests/rig/Dockerfile -t acs-rig-mocks:dev .
docker run --rm -v "$PWD/acs-edge/tests/rig/examples:/in:ro" -v /tmp/rig:/out acs-rig-mocks:dev make-rig /out /in
docker run --rm -v /tmp/rig:/out -v "$PWD/edge-rest/target/release/driver:/drv/rest:ro" \
    acs-rig-mocks:dev local --rig /out/rig.json --only rest-1 --seconds 60 \
    --split REST=/drv/rest --out /out/local.json
```

`make-rig` and `load` still write connections in their built-in form, the state a site is in before it upgrades, so the rig can be loaded onto a cluster running version 6.

## Scenarios

A scenario checks what the rest of ACS makes of the rig, not only what
the Edge Agents publish. It asks the rig's Edge Agents to rebirth,
records their Sparkplug output and listens to the UNS. Then it checks
each rig device:

| Check | Passes when |
|---|---|
| `born` | The device sent a DBIRTH. |
| `values` | At least one metric the device's config reads got a value. |
| `directory` | The Directory has the device online at its node and device ID. |
| `uns` | A UNS message carried the device's UUID as its `InstanceUUID`. |
| `i3x` | i3X reads a Good value for the device from during the scenario. |
| `historian` | The historian, read through i3X, holds values from the scenario. |

Each stage stops as soon as every device has passed it, so a healthy
rig finishes in about a minute. `--timeout` (180 seconds by default)
bounds the run, and only a failing device makes it wait that long. A
check that depends on one that failed is skipped. i3X leaves out a
device with no schema or no ISA-95 placement, so such a device skips
the `i3x` and `historian` checks.

`--known` names a file of failures to expect, one `<node>/<device>
<check>` a line, such as a device the mocks cannot feed. Those are
reported as `KNOWN` and don't fail the scenario. Keep that file with
the rig, outside this repository.

```sh
rig scenario list
rig scenario run baseline --rig /rig/rig.json --known /rig/known.txt --out /rig/baseline.json
```

The command connects as a service client, so set `DIRECTORY_URL`,
`SERVICE_USERNAME` and `SERVICE_PASSWORD`. It prints a count per check
and each failure, and exits 1 if any check failed. `baseline` checks the rig as it is
loaded.

`two-connections` checks one device that reads through two rig OPC UA
connections on the same Edge Agent. Before you run the scenario, give
the device its second connection in the Admin and map at least one
metric through that connection. Port-forward the mocks' control API
from the rig's namespace, then name the device:

```sh
rig scenario run two-connections --rig /rig/rig.json --device <node>/<device> \
    --control http://localhost:9000 --out /rig/two-connections.json
```

The scenario stops each connection's mock in turn, waits until the
device shows the outage or `--outage` seconds (60 by default) pass,
then starts the mock again and waits for the device to recover. It
checks each outage:

| Check | Passes when |
|---|---|
| `stays alive` | The device sent no DDEATH and no DBIRTH. |
| `nulls` | Every metric that reads through the stopped connection was published as null. |
| `alert raised` | The connection's `Alerts/Connection/<driver>/Active` metric went true. |
| `others deliver` | The other connection's metrics kept getting values. |
| `recovers` | The stopped connection's metrics got values after its mock started again. |
| `alert cleared` | The alert went false again. |

It leaves every mock running at the end, even when a check fails. A
`--known` line for this scenario names the outage, such as
`Rig_A/Dev (opcua-1 stopped) recovers`.

`derived-metrics` checks the devices that have derived metrics. The rig
has none until you add them, which is a ConfigDB change: run the loader
again with `--derived`. It gives rules to two devices, the one on a
pushed connection (OPC UA, MQTT or UDP) and the one on a polled
connection (REST) with the most numeric metrics. Each rule goes into
the device's origin map as a `Derived` rule on a new metric, and onto
the device's tags in its Edge Agent's config, as the Admin UI saves
it. Run it before or after the upgrade, and as often as you like,
because it replaces the rules it added before.

```sh
rig load --rig /rig/rig.json --derived          # prints the writes
rig load --rig /rig/rig.json --derived --yes    # makes them
rig scenario run derived-metrics --rig /rig/rig.json --out /rig/derived-metrics.json
```

Each of the two devices gets `Derived_Scaled`, twice its first numeric
metric, and `Derived_Direct_Scaled`, the same reading taken by a direct
read of that metric's address and path. A device with two numeric
metrics also gets `Derived_State`, true when both are above zero. A
device with six gets `Derived_Joint_1` to `Derived_Joint_6`, six of its
metrics turned from radians to degrees as the joint angles of a
six-axis robot, in one group. `derived.ts` holds the rules.

The scenario finds the rule devices in the Edge Agent configs, asks
the rig to rebirth, and records until each device is born with a value
for every derived metric. Then it checks each device:

| Check | Passes when |
|---|---|
| `born` | The device sent a DBIRTH. |
| `birth properties` | Every derived metric is in the birth with `derived` true and a 12-digit `derivedRev`. |
| `values` | Every derived metric got a value. |
| `scale` | Each scaled result is its input times the scale, at the input's timestamp. |
| `direct read` | The direct read gives the same result as the metric input, at the same timestamp. |
| `group` | Every set of joint angles was published whole, with one timestamp. |
| `state` | The state rule gave Boolean values. |
| `directory` | The Directory has the device online. |
| `uns` | A UNS message carried each derived metric. |
| `i3x` | i3X reads a Good value from the scenario for each derived metric. |
| `historian` | The historian, read through i3X, holds values from the scenario for each. |

To take the rules away, load the rig again without `--derived` before
the upgrade, or delete the `Derived_` metrics in the Admin after it.

`preferred-source` checks one device whose metrics have a preferred
source on a second rig connection. Pick a connection that only pushes,
such as an MQTT or UDP mock, because a preferred source is meant for a
stream. Before you run the scenario, add that connection to the device
in the Admin, press "Add preferred source" on at least one metric that
has an ordinary address, and map it to an address of the stream.
Port-forward the mocks' control API, then name the device:

```sh
rig scenario run preferred-source --rig /rig/rig.json --device <node>/<device> \
    --control http://localhost:9000 --out /rig/preferred-source.json
```

The scenario asks the rig to rebirth and waits until the device takes
values from the stream. Then it stops the stream's mock, waits until
the metrics return to their ordinary source and the ordinary source
delivers, and starts the mock again. It checks:

| Check | Passes when |
|---|---|
| `takes over` | `Preferred_Source/<driver>/In_Use` went true and the metrics got values from the stream. |
| `stays alive` | The device sent no DDEATH and no DBIRTH after the stream stopped. |
| `returns` | `In_Use` went false after the stream stopped. |
| `no nulls` | No metric with a preferred source was published as null. |
| `ordinary delivers` | The metrics got values from their ordinary source after the return. |
| `takes over again` | `In_Use` went true once the stream started again. |
| `in order` | Every value of a metric was later than the one before it. |
| `no connection alert` | The device has no connection alert for the stream, which it uses only for preferred sources. |
| `no fault` | `Preferred_Source/<driver>/Fault` stayed `None`. |

It leaves the mock running at the end, even when a check fails. A
`--known` line names the device and the stream, such as
`Rig_A/Dev (preferred mqtt-1) no fault`.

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
| `write.ts` | Sends one metric write through the Command Escalation service. |
| `batched.ts` | Makes the batched-payload change on one rig connection (see [The batched-payload change](RUNBOOK.md#the-batched-payload-change) in the runbook): payload format `JSON (Batched)` and the image pin removed together. |
| `local.ts` | Runs part of a rig on one machine with the real `Translator` and the split drivers. Every connection needs its driver, because the Edge Agent has had no built-in connections since ACS 7. |
| `examples/` | Made-up connection configs, one per protocol, in the export form `make-rig` reads. |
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

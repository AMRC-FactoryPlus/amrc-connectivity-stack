# Split-driver cluster test

> [!NOTE]
> The steps below record how the version 7 split-driver upgrade was tested on a development cluster before ACS v7.0.0 was released, and the steps that build from a branch date from that time. Version 7 is now released, and the same steps are the manual for the rig in this folder. To upgrade a site to version 7, follow [Upgrade to version 7](../../../docs/guides/operate/upgrade-to-v7.md) instead.

The split-driver cluster test proves ACS version 7's split drivers on a
dev cluster before any production cluster is upgraded. Version 7 moves
the Edge Agent's built-in REST, MQTT, OPC UA and UDP connections into
split drivers (sidecar containers in the Edge Agent's pod).

The test puts mock devices shaped like a real site's connections on a
dev cluster, and loads Edge Agent connections that read the mocks in
their built-in form (the state a site is in today). The test then
records what the Edge Agents publish, upgrades to a test build of
version 7, records again and compares.

The tools are in this folder, `acs-edge/tests/rig/`, and its
[README](README.md) lists them. Everything that names a real site (the
connection configs, the rig made from them and the recordings) stays
in a private folder outside this repository.

You run every command that changes the cluster. The rig never changes a
cluster by itself, because the loader and the remover print what they
would do until you add `--yes`.

## What the test must show

The test was planned to show:

1. Upgrading from the current release to a test build of version 7,
   with built-in REST, MQTT, OPC UA and UDP
   connections present and publishing, works.
2. After the upgrade each connection has moved to its split driver, its
   sidecar is running, and its devices publish the same metrics as
   before, with no gap longer than one restart.
3. There is no move back. A version 6 `splitDrivers.<PROTO>: false` is
   refused with an `ERROR` line in the service-setup log, and the
   connections still move. For a site whose edge still runs version 6,
   `hold` holds a protocol's not-yet-moved connections on the built-in
   drivers, with an `ERROR` line counting them, and moves nothing back.
   An Edge Agent with no Edge Agent Deployment config keeps its built-in
   connections, with an `ERROR: Connection` line for each in the
   service-setup log. Those connections keep publishing while that agent
   runs a version 6 image.
4. Connections with dotted names work, and so do OPC UA writes. A UDP
   sender outside the cluster reaches the driver on the host port. A
   device goes offline when its server or broker is stopped, and comes
   back when the server or broker returns.
5. The CPU and memory of each Edge Agent and sidecar, before and after.
6. Each protocol's own checks, collected in [Protocol
   checks](#protocol-checks) below.

## What the rig is

| Part | Command | What it does |
|---|---|---|
| Generator | `rig make-rig` | Reads connection configs exported from a site (passwords redacted) and writes a rig: one Edge Agent per source Edge Agent, one connection per source connection, a mock port for each, made-up passwords, the Kubernetes manifests for the mocks, and a coverage report. |
| Mocks | `rig run-mocks` | One pod per protocol. Each connection gets its own mock, which is an OPC UA server with the same node ids, data types, security mode, policy and login, an HTTP server answering the same paths with JSON or XML of the same shape, or an MQTT broker of its own with a publisher sending the same topics and payload shapes. Values come from the driver fixture generator and change all the time. A UDP sender runs outside the cluster, as a real device would. |
| Loader | `rig load` | Creates the rig's Edge Agents, connections and devices through ConfigDB with the writes the Admin makes, in their built-in form. |
| Checker | `rig check` | Records the rig's Sparkplug output and compares two recordings. Read-only. |
| Writer | `rig write` | Sends one metric write through the Command Escalation service, for the OPC UA write check. |
| Remover | `rig remove` | Deletes everything the loader made. |
| Local runner | `rig local` | Runs mocks, real Edge Agents and the split drivers on one machine, for proving the rig before it goes on a cluster. |

All the tools are in one image, `acs-rig-mocks`, built from this
repository. The image is test support and is not published with ACS.

### What the rig changes from the source configs

A connection keeps its devices, metrics, addresses, paths, payload
formats, poll interval, OPC UA security mode and policy, and whether
it logs in. The rig changes only:

- the address the connection connects to, which becomes the mock's address.
- the connection's name. The rig puts its prefix (`Rig-`) in front, so
  you can find the rig's objects by that prefix.
- passwords, which are made up when the rig is made.
- MQTT over TLS and HTTPS. The rig turns these into plain MQTT and HTTP,
  because the Edge Agent would not trust a mock's certificate. So the
  rig cannot test TLS, and `coverage.md` lists every connection
  affected.

### What the rig cannot show

- Real device timing, real payloads and server quirks. The fixtures
  README in `acs-edge/tests/fixtures/drivers/` explains these limits.
- TLS, as above.
- Whether a real OPC UA server trusts the split driver's new client
  certificate. The mocks trust every certificate. The built-in
  connection already presented a new certificate from every new pod, so
  a real server is expected to trust the driver too (see PR #911).
- MQTT brokers shared between connections. Each rig connection has a
  broker of its own.

## Before you start

You need:

- the dev cluster's kubeconfig, and ACS admin credentials on it.
- Docker on your machine, and SSH with sudo to the dev cluster's node
  (to load the mock image into k3s).
- the private folder with the connection configs and the rigs made
  from them.
- for the upgrade, permission to publish a pre-release of this
  repository (see [Making a release](../../../docs/development/releasing.md)).

Set these variables in every terminal you use, and replace the parts in
angle brackets.

```sh
export KUBECONFIG=<path to the dev cluster's kubeconfig>
export ACS_DOMAIN=<the dev cluster's ACS domain>
export RIG=<private folder>/rig/full          # or rig/subset, see "Full rig or subset"
export EDGE_NS=<the edge cluster's namespace>
export DIRECTORY_URL=http://directory.$ACS_DOMAIN
export SERVICE_USERNAME=admin
export SERVICE_PASSWORD="$(kubectl -n factory-plus get secret admin-password -o jsonpath='{.data.password}' | base64 -d)"
alias rig='docker run --rm -e DIRECTORY_URL -e SERVICE_USERNAME -e SERVICE_PASSWORD -e MQTT_URL -v "$RIG":/rig acs-rig-mocks:dev'
```

The `rig` alias runs the image on your machine with the rig folder at
`/rig`. If the cluster is only reachable on a VPN, connect first. If the
cluster serves HTTPS, use `https://` in `DIRECTORY_URL`.

### Full rig or subset

Use the full rig: one Edge Agent for every source Edge Agent and one
connection for every source connection. The subset (a list of source
configs in a file) is the fallback for a cluster with too little room,
and still covers every feature `coverage.md` lists.

Each rig Edge Agent's own Deployment values ask for 50m of CPU, half the
Edge Agent chart's default, because rig agents read mocks and sit mostly
idle. The chart's defaults for real sites don't change. A request is not
a limit, so an agent that needs more CPU still gets it when the node has
CPU to spare.

Memory stays at the chart's 200 MiB, except for the two agents with over
1,000 metrics. Those two ask for 512 MiB, and used about 300 MiB in a
local run. The first lines of `coverage.md` give the rig's total
requests.

Check the cluster has room before step 3:

```sh
kubectl describe nodes | grep -A8 "Allocated resources"
kubectl get nodes -o custom-columns=NAME:.metadata.name,CPU:.status.allocatable.cpu,MEMORY:.status.allocatable.memory
kubectl top nodes
```

Subtract each node's `cpu` and `memory` Requests from what the node has
allocatable. The full rig needs 1,510m CPU and 7,320 MiB. Of that, the
Edge Agents need 1,450m and 6,424 MiB, and the mock pods 60m and 896
MiB.

The dev cluster the test was written for had 4 CPU and 15,993 MiB
allocatable, with 915m CPU and 1,748 MiB already requested. After the
full rig's requests, that cluster had 1,575m CPU and 6,925 MiB left free
to request, where the chart's defaults would have left 125m.

The upgrade itself asks for almost nothing more. The central services
request no CPU apart from InfluxDB, which is already counted. Edge
Agents restart one pod at a time (`Recreate`), so no extra pod waits
beside an old one.

In actual use, the dev cluster used 371m CPU and 6,556 MiB before the
rig. The whole rig, run as one local process, used 0.6 to 1.1 CPU and
850 MiB. Expect roughly 1.5 to 2 CPU and 11 GiB in use with the rig
running.

#### How to tell the rig doesn't fit

A pod that doesn't fit stays `Pending`. After steps 3 and 4, and after
the upgrade, run:

```sh
kubectl get pods -A --field-selector=status.phase=Pending
kubectl describe pod -n <namespace> <pod> | sed -n '/^Events:/,$p'
```

`0/1 nodes are available: 1 Insufficient cpu` (or `memory`) means the
node is full. If the node is full, remove the full rig (step 11), set
`RIG=<private folder>/rig/subset`, and start again at step 3. A pod that
is `Pending` for another reason, such as an image it can't pull or a
volume, shows that reason instead, and the subset won't help.

## The steps

Times are for a single-node dev cluster. The longest wait is the test
build.

| Step | What | Time |
|---|---|---|
| 1 | Check the cluster | 5 min |
| 2 | Build the image and load it into k3s | 15 to 20 min |
| 3 | Start the mocks | 5 min |
| 4 | Load the built-in connections | 10 min |
| 5 | Record the before state | 20 min |
| 6 | Make a test build | 60 min, unattended |
| 7 | The batched-payload change, then upgrade | 30 min, with a recording running across it |
| 8 | Record the after state and compare | 20 min |
| 9 | The specific checks | 45 min |
| 10 | Check a version 6 `false` is refused | 15 min |
| 11 | Clean up | 10 min |

### 1. Check the cluster

1. Version 7 needs the edge clusters to get the new charts, as
   "Edge charts" in
   [Upgrade to version 7](../../../docs/guides/operate/upgrade-to-v7.md#edge-charts)
   explains. Check nothing has committed to the edge Helm charts'
   `main`:

   ```sh
   git ls-remote http://git.$ACS_DOMAIN/git/shared/helm refs/heads/main refs/heads/acs
   ```

   You should see the same commit hash on both lines. If they differ,
   merge `acs` into `main` straight after the upgrade in step 7, or the
   moved connections get no data.

2. A pinned agent's sidecars would use an image that doesn't exist, so
   check no Edge Agent Deployment pins its own image (`values.image`):

   ```sh
   kubectl get helmrelease -n $EDGE_NS -o json | jq -r '.items[] | [.metadata.name, (.spec.values.image // "none" | tostring)] | @tsv'
   ```

   You should see `none` for every Edge Agent.

3. Note what already runs, so you can check later that the rig didn't
   disturb it:

   ```sh
   kubectl get pods -n $EDGE_NS -o wide
   ```

### 2. Build the image and load the image into k3s

From the root of this repository, on the commit you are testing:

1. Build the image for your machine, which runs the loader, checker
   and UDP sender:

   ```sh
   docker build -f acs-edge/tests/rig/Dockerfile -t acs-rig-mocks:dev .
   ```

2. Build the image for the cluster's nodes, which are `amd64` here. On
   an Apple silicon Mac the build runs under emulation and takes about
   10 minutes.

   ```sh
   docker buildx build --platform linux/amd64 -f acs-edge/tests/rig/Dockerfile -t acs-rig-mocks:amd64 --load .
   ```

3. Load the image into k3s on each node that will run the mocks:

   ```sh
   docker save acs-rig-mocks:amd64 | ssh <user>@<node> sudo k3s ctr images import -
   ```

   You should see `unpacking docker.io/library/acs-rig-mocks:amd64`.
   Check with:

   ```sh
   ssh <user>@<node> sudo k3s ctr images ls | grep acs-rig-mocks
   ```

If the cluster can pull from a registry you can push to, push the
image there instead and make the rig with `--image <that reference>`.

### 3. Start the mocks

The rigs in the private folder are already made. To make one again,
for example after the configs change:

```sh
docker run --rm -v <private folder>:/p acs-rig-mocks:dev make-rig /p/rig/full /p/configs /p/rig/udp-example.json --image acs-rig-mocks:amd64 --batched <busiest MQTT config name> --pin-tag <the cluster's ACS version, e.g. v6.24.0>
```

For the subset, use `/p/rig/subset` and add
`--subset /p/rig/subset.txt`.

`--batched` names the config shaped like the site's busiest agent, which
[The batched-payload change](#the-batched-payload-change) in step 7
describes. In that config, the `$.value` topics publish arrays, and its
Edge Agent pins its image to `--pin-tag`, as the real one does.

Making a rig again gives new passwords, so load the connections again
after it (step 4).

1. Start the mocks:

   ```sh
   kubectl apply -f "$RIG/mocks.yaml"
   ```

   The manifest creates the namespace `acs-rig`, a Secret holding the
   rig, and one Deployment and Service per protocol.

2. Wait for the mocks:

   ```sh
   kubectl -n acs-rig rollout status deploy --timeout=5m
   kubectl -n acs-rig logs deploy/rig-mqtt | tail
   ```

   Each mock logs `Started <id> on port <port>`, and the last line is
   `<n> <protocol> mocks running`. A pod with the heavy MQTT
   connections takes up to a minute to make its data.

3. The offline, reconnect and write checks need each pod's control API,
   so keep a port open to each one in a spare terminal:

   ```sh
   kubectl -n acs-rig port-forward svc/rig-opcua 9001:9000 &
   kubectl -n acs-rig port-forward svc/rig-mqtt 9002:9000 &
   kubectl -n acs-rig port-forward svc/rig-rest 9003:9000 &
   curl -s localhost:9001/status | jq -c '.[] | {id, clients, delivered}'
   ```

#### If the mocks don't start

- A pod stuck in `Pending` doesn't fit. Follow
  [How to tell the rig doesn't fit](#how-to-tell-the-rig-doesnt-fit).
- `ErrImageNeverPulled` or `ImagePullBackOff` means the image is not on
  the node. Repeat step 2.3 on that node.
- A pod that restarts with `OOMKilled` needs more memory. The manifests
  ask for no limit, so check the node is not out of memory.
- A mock that logs `EADDRINUSE` has two connections on one port, because
  someone edited the rig file by hand. Make the rig again.

### 4. Load the built-in connections

1. See what the loader would write:

   ```sh
   rig load --rig /rig/rig.json
   ```

   The loader prints the edge cluster and Edge Agent chart it found. For
   each rig Edge Agent, the loader then prints the objects and configs
   it would create. The output ends
   `<n> writes would be made (dry run: rerun with --yes)`. If the
   cluster has more than one edge cluster, the loader stops and lists
   them, and you add `--cluster <uuid>`.

2. Load the connections:

   ```sh
   rig load --rig /rig/rig.json --yes
   ```

   Loading takes about a minute. Running the loader again is safe,
   because the loader finds the same objects, rewrites the same values,
   and leaves alone anything the upgrade has moved.

   Each device gets the origin map the Admin would have saved for it,
   rebuilt from its tags. The upgrade's ISA-95 placement step places
   each device from the hierarchy in that map, so the device's
   `Device_Information/ISA95_Hierarchy` metrics are the same after the
   upgrade.

   A rig loaded by an older loader had no origin maps, and the upgrade
   placed all of that rig's devices at the organisation. Placements are
   never replaced, so remove such a rig with
   `rig remove --rig /rig/rig.json --yes` (which now deletes the
   placements too) and load the rig again before the next run.

3. Wait for the Edge Agents. The edge cluster deploys each one within a
   few minutes:

   ```sh
   kubectl get pods -n $EDGE_NS -l factory-plus.app=edge-agent -w
   ```

   You should see one `edge-agent-rig-...` pod per rig Edge Agent,
   `1/1 Running`. Before the upgrade the pods have no sidecars, because
   every connection is built in. The one Edge Agent made with
   `--batched` runs the pinned image:

   ```sh
   kubectl get helmrelease -n $EDGE_NS -o json | jq -r '.items[] | select(.spec.values.image) | [.spec.values.name, (.spec.values.image | tostring)] | @tsv'
   ```

   The command should print exactly one line: the `--batched` agent with
   `{"default":{"tag":"<pin tag>"}}`.

   Then restart any rig Edge Agent that started before its sealed
   passwords reached the cluster. The loader seals the passwords and
   creates the agents in the same run, and an agent can start first.
   Such an agent logs `Error reading secret ... ENOENT` once at startup
   and never tries again. The agent never connects, so its mocks show
   `clients` of 0. To find and restart these agents:

   ```sh
   for p in $(kubectl get pods -n $EDGE_NS -l factory-plus.app=edge-agent -o name | grep edge-agent-rig-); do
     kubectl logs -n $EDGE_NS $p | grep -q 'Error reading secret' && echo $p
   done
   kubectl delete -n $EDGE_NS <each pod printed>
   ```

   The new pods read the passwords. The first run on the dev cluster
   needed a restart for 3 of the 29 agents.

4. Check the mocks have clients:

   ```sh
   curl -s localhost:9001/status | jq -c '.[] | {id, name, clients, refused}'
   ```

   Every OPC UA and MQTT mock should have `clients` of 1 or more and
   `refused` of 0. REST mocks count requests in `delivered`.

5. Start the UDP sender on your machine, outside the cluster, sending to
   the edge node's address. Leave the sender running for the rest of the
   test:

   ```sh
   docker run --rm --name rig-udp -v "$RIG":/rig acs-rig-mocks:dev run-mocks --rig /rig/rig.json --protocol UDP --udp-target <edge node address> --control-port 9004
   ```

   Before the upgrade, the built-in UDP connection listens inside the
   Edge Agent's pod, which nothing outside the cluster can reach. The
   UDP device publishes no data until the move opens the host port, and
   that gap is expected. No site has a UDP connection today.

#### If loading fails

- `401` from the loader means the credentials are wrong or the variables
  are not exported.
- An Edge Agent pod in `CrashLoopBackOff` needs its log
  (`kubectl logs -n $EDGE_NS <pod> --previous`).
- Two source OPC UA connections have a device with no addresses, and the
  built-in connection crashes the whole Edge Agent on such a device
  (`BadNothingToDo`). Those two agents crash-loop before the upgrade.
  The crash is the finding, so note it and carry on.
- An Edge Agent pod stuck in `Pending` doesn't fit. Follow
  [How to tell the rig doesn't fit](#how-to-tell-the-rig-doesnt-fit).
- A mock with `refused` above 0 is being sent the wrong password. Run
  `rig load --yes` again, which reseals the password.
- A mock with `clients` and `refused` both 0 has an agent that never
  connected. Look for `Error reading secret` in that agent's log and
  restart the agent (step 4.3).

### 5. Record the before state

1. Record for 15 minutes:

   ```sh
   rig check record --rig /rig/rig.json --seconds 900 --label before --rebirth --out /rig/before.json
   ```

   `--rebirth` asks each rig Edge Agent to send its births again at the
   start, as the Admin's Rebirth button does, so the checker learns
   every metric's name. The rebirth request is the only thing the
   checker sends. If the checker can't reach the broker, set `MQTT_URL`
   to the broker's address from your machine (for example
   `mqtt://mqtt.$ACS_DOMAIN`) and run the recording again.

   At the end the checker prints one line per device:

   ```
   Rig_Example/Device_1 [MQTT Rig-example]: 16 metrics born, 12/12 read metrics got values, 12 changed, 0.98 DDATA/s, longest gap 1.1 s, 1 DBIRTH, 0 DDEATH
   ```

   Every device should be born, and most read metrics should get values.
   Read metrics that get none are the fixture's findings (listed in
   `coverage.md`) or the built-in connection's own bugs. For example, on
   a multi-device OPC UA connection the built-in connection gives values
   only to the last device.

2. Take the resource baseline:

   ```sh
   kubectl top pods -n $EDGE_NS --containers | tee "$RIG/top-before.txt"
   kubectl top pods -n acs-rig --containers
   ```

### 6. Make a test build

A test build is a pre-release of the branch, as
"Test builds of a branch" in
[Making a release](../../../docs/development/releasing.md#test-builds-of-a-branch)
describes. The pre-release builds every image and publishes the Helm
chart at that version.

1. A protocol whose move is not merged stays built in after the upgrade.
   Check every protocol's PRs, listed in
   [Protocol checks](#protocol-checks), are merged into the branch you
   build from.

2. Publish the pre-release, with the next free number in place of `N`:

   ```sh
   git fetch origin --tags
   sha=$(git rev-parse origin/<branch>)
   gh release create v7.0.0-dev.N --target "$sha" --prerelease --title "v7.0.0-dev.N" --notes "Test build of <branch> for the dev-cluster test. Not for production."
   ```

3. Wait for the `Choose release type` run and the publish jobs it
   starts:

   ```sh
   gh run list --workflow release.yaml --limit 1
   gh run watch <run id>
   ```

   The run takes about an hour. When the run is green, the images
   `ghcr.io/amrc-factoryplus/<image>:v7.0.0-dev.N` exist, including
   `edge-rest`, `edge-mqtt`, `edge-udp` and `edge-opcua`.

#### If the build fails

A failed image job leaves the release without that image. Fix the
failure on the branch and publish the next number. Don't reuse a tag.

### 7. Upgrade

1. In a second terminal, start a recording that runs across the whole
   upgrade:

   ```sh
   rig check record --rig /rig/rig.json --seconds 2700 --label upgrade --out /rig/upgrade.json
   ```

2. Make the batched-payload change on the connection shaped like the
   site's busiest one.
   [The batched-payload change](#the-batched-payload-change) below says
   what the change proves and what to expect.

   ```sh
   rig batched --rig /rig/rig.json --connection <its id, from coverage.md: the one with mqtt:array-topics>
   rig batched --rig /rig/rig.json --connection <the same id> --yes
   ```

   The first command prints the writes it would make:

   - the connection's payload format to `JSON (Batched)` in its
     connection config
   - the same in its Edge Agent config, for the connection and every
     device
   - the image pin removed from its Edge Agent's Deployment

   The second command makes the writes. The Edge Agent reloads its
   config at once, and its pod restarts on the chart's image within a
   few minutes. The following command prints nothing once the pin is
   gone:

   ```sh
   kubectl get helmrelease -n $EDGE_NS -o json | jq -r '.items[] | select(.spec.values.image) | .spec.values.name'
   ```

   Wait 5 minutes, then go on.

3. Upgrade:

   ```sh
   helm repo update amrc-connectivity-stack
   helm upgrade acs amrc-connectivity-stack/amrc-connectivity-stack -n factory-plus --version 7.0.0-dev.N --reset-then-reuse-values --set serviceSetup.config.splitDrivers.REST=true --set serviceSetup.config.splitDrivers.MQTT=true --set serviceSetup.config.splitDrivers.OPCUA=true --set serviceSetup.config.splitDrivers.UDP=true
   ```

   `--reset-then-reuse-values` takes the new chart's defaults and keeps
   your own values. The `--set` lines move every protocol even if the
   chart's default for one is still off.

4. Watch the service-setup Job and find its summary line:

   ```sh
   kubectl -n factory-plus get jobs
   kubectl -n factory-plus logs job/<service-setup job> -c split-drivers -f | grep -i "split\|connection"
   ```

   You should see a line per connection moved, then
   `Split drivers: <n> connections moved, 0 repaired, 0 already right, ...`,
   where `<n>` is the number of rig connections plus any others on the
   cluster.

5. Watch the Edge Agents restart with their sidecars:

   ```sh
   kubectl get pods -n $EDGE_NS -l factory-plus.app=edge-agent -w
   ```

   Each rig Edge Agent restarts once or twice. Afterwards each pod has
   one more container per connection than before (`2/2`, `3/3` and so
   on). List the containers:

   ```sh
   kubectl get pods -n $EDGE_NS -l factory-plus.app=edge-agent -o jsonpath='{range .items[*]}{.metadata.labels.factory-plus\.name}{": "}{range .status.containerStatuses[*]}{.name}={.ready} {end}{"\n"}{end}'
   ```

   Every `driver-<id>` container should be `true`.

6. If step 1.1 showed different hashes, merge `acs` into `main` of the
   chart repository now, as "Edge charts" in
   [Upgrade to version 7](../../../docs/guides/operate/upgrade-to-v7.md#edge-charts) says.

#### The batched-payload change

The busiest Edge Agent at the site the test was written for had one MQTT
connection, 7 devices and 2,721 metrics. That agent ran a hand-built
image pinned in its Deployment, and had to move to the standard image
before version 7.

The agent's devices read two kinds of topic. Some topics publish one
JSON object per message, and others publish a JSON array of
`{value, timestamp}` items. The hand-built image handles both under
`JSON`. The standard image needs `JSON (Batched)` for the arrays, and
from version 7 (PR #894) the standard image also reads a single object
under `JSON (Batched)`. The change is therefore the payload format and
the pin together.

The image pin also has to go before the version 7 upgrade, because a
split driver sidecar takes its image tag from the same setting. No
driver image exists at the old tag.

The rig's copy of that connection publishes arrays on its `$.value`
topics and objects on the rest. The copy's Edge Agent pins the image tag
the cluster runs. The dev cluster can't run the hand-built image, so
before the change the rig's copy runs the standard image under `JSON`.
Under `JSON`, the standard image reads the objects and drops the arrays.

What to look for, in the upgrade recording and in the comparison of step
8:

- Between the change and the upgrade, on the version 6 image, the array
  metrics start getting values and the object metrics stop. Every
  version 6 release rejects a payload that isn't an array under
  `JSON (Batched)` ("payload must be an array" in the Edge Agent log).
  On the rig the gap lasts until the upgrade. On a live site the gap
  would last until the site is upgraded, so the change must not be made
  on a live site while the site runs version 6. Either of these orders
  avoids the gap:
  - Upgrade the site to version 7 with
    `serviceSetup.config.splitDrivers.MQTT` set to `hold`, so its MQTT
    connections stay built in and the pinned agent keeps its image. Then
    make the change, and upgrade again with `MQTT: true`.
  - Release the version 7 reading of single objects as a version 6 patch
    first.
- After the upgrade, on the standard version 7 image and moved to the
  MQTT split driver, every object metric has values again, and the array
  metrics keep theirs. In step 8 the comparison with `before.json` lists
  the array metrics as getting values only after (a warning) and nothing
  as stopped. That comparison proves the change gives the same data as
  before, plus the array data that the hand-built image gave and the
  standard image under `JSON` didn't.
- No `ImagePullBackOff` on the agent's `driver-` container, because the
  pin is gone.

#### If the upgrade fails

- `ImagePullBackOff` on a `driver-` container means the edge cluster has
  the old charts (step 1.1) or the image is missing from the test build
  (step 6). Merge the charts or publish the image. There is no move
  back, so the connection's data returns when its sidecar starts.
- If the summary line has a `failed` count above 0, the line above the
  summary names the connection.

### 8. Record the after state and compare

1. Record for 15 minutes once every pod is ready:

   ```sh
   rig check record --rig /rig/rig.json --seconds 900 --label after --rebirth --out /rig/after.json
   ```

2. Compare:

   ```sh
   rig check compare /rig/before.json /rig/after.json
   ```

   The comparison prints a table with each device's DDATA per second and
   metrics per DDATA before and after, its longest gap after, and its
   result: `ok`, `EXPECTED`, `WARN` or `FAIL`. The comparison then lists
   the failures, the warnings and the expected differences, one line
   each, and exits non-zero only if something failed.

   The comparison fails a device when:

   - a metric it was born with before is missing after, or a new one
     appears, or a type changed.
   - a read metric that got values before gets none after.
   - its DDATA rate rose above 3 times (a split driver must not
     multiply the broker's load, see PR #908).
   - its metric values per second fell below half. The check counts
     values, not DDATA messages, because the Edge Agent groups values
     that arrive together. A REST device whose 8 addresses each sent a
     DDATA every poll before may send its values in fewer, fuller DDATA
     after, and that is not a slowdown.

   The comparison reports the differences the move is meant to make as
   `EXPECTED`, not as failures:

   - a device the built-in connection starved now publishing. On a
     multi-device OPC UA connection the built-in connection gave values
     only to the last device.
   - DateTime metrics getting values, where the built-in sent none.
   - the UDP device publishing, because before the upgrade nothing
     outside the cluster could reach the built-in UDP connection.
   - ISA-95 hierarchy metrics added to a device that had none. The
     upgrade places such a device at the organisation.
   - fewer values on the one device of a connection that got values
     before, when the built-in starved the connection's other devices
     and the connection's total values per second held up. The
     built-in OPC UA connection put every device's values into that one
     device, so before the move that device sent the whole connection's
     values.

   The comparison warns when:

   - the DDATA rate rose above 1.5 times, or above 3 times while metrics
     are newly getting values, which add messages of their own.
   - no birth was seen.
   - other metrics get values only after.
   - there are more DDEATHs after.

   The comparison matches metrics by name. A recording that starts while
   the agents are running gets DDATA before the rebirth's DBIRTH, and
   DDATA names metrics only by alias. The recorder names those metrics
   from the device's first DBIRTH in the same recording. The recorder
   leaves out any metric it can't name and counts them in a warning, so
   record with `--rebirth`.

   Summaries made by an older recorder still hold `(alias N)` metrics,
   and the comparison skips and counts those too. The values per second
   in such a summary count the alias values, so the rate checks are
   fair. A named metric's own count still misses its values from before
   the device's DBIRTH.

   Watch how long a device's DBIRTH takes after `--rebirth`, but don't
   fail the test on it. On the first dev cluster run, one device's
   DBIRTH came about 200 s after the rebirth request in the 15-minute
   "after" recording. A later 5-minute run saw that device's DBIRTH
   after 1.6 s. The device's values still count from the start of the
   recording, because the recorder names them from that DBIRTH. Note a
   delay that long in the test results.

   In the local runs, REST, MQTT and UDP devices matched exactly, with
   the same metrics and the same DDATA rates. OPC UA devices sent the
   same values in more DDATA messages after the move, from 1.2 to 2.4
   times as many with the grouping from PR #908 in. The comparison
   reports that rise as a warning, and the rise is expected. On a
   multi-device OPC UA connection, the devices the built-in connection
   starved get values after the move, which shows as expected.

3. Read the upgrade recording's gaps:

   ```sh
   rig check compare /rig/before.json /rig/upgrade.json
   ```

   The `longest gap` column is each device's longest time without data
   across the upgrade. The longest gap should be no longer than the
   Edge Agent's restarts, a few minutes at most. Ignore the rate column
   here, because the recording includes the outage.

4. Take the resource figures after the upgrade:

   ```sh
   kubectl top pods -n $EDGE_NS --containers | tee "$RIG/top-after.txt"
   ```

   Compare each rig Edge Agent's `edge-agent` container with
   `top-before.txt`, and note each `driver-` container's CPU and
   memory. Record the figures with the test results.

### 9. The specific checks

#### Dotted names

The rig has REST connections with dots and spaces in their names. Check
that each one has a driver id in the service-setup log, such as
`rig-api-example-org-1a2b3c4d`, that its sidecar is running, and that
its device passes the comparison.

#### UDP from outside the cluster

With the sender from step 4.5 running:

1. The UDP Edge Agent's Deployment has a host port:

   ```sh
   kubectl get deploy -n $EDGE_NS -l factory-plus.name=<UDP rig agent> -o jsonpath='{.items[0].spec.template.spec.containers[*].ports}'
   ```

   You should see `hostPort` with the connection's port and `UDP`.
2. On the node, the portmap rule exists:

   ```sh
   ssh <user>@<node> sudo iptables -t nat -S | grep <port>
   ```
3. The UDP device now publishes. The device's line in the after
   recording has values and a DDATA rate close to the sender's (one
   datagram a second for the example). The sender's own count is on its
   control port. Run `curl -s localhost:9004/status` from inside the
   sender's container, or read the sender's log.
4. Stale UDP connection tracking would stop the data, so restart the
   Edge Agent pod mid-stream and check data resumes within a minute:

   ```sh
   kubectl delete pod -n $EDGE_NS -l factory-plus.name=<UDP rig agent>
   ```

#### OPC UA writes

Pick an OPC UA device and one of its metrics with an address from
`coverage.md` or `rig.json`, then run:

```sh
rig write --rig /rig/rig.json --connection <opcua id> --device <device id> --metric <metric name> --value <value>
curl -s localhost:9001/status | jq '.[] | select(.id=="<opcua id>") | .writes'
```

The mock lists the write with the node id and value, and the device's
next DDATA has the written value until the mock's data replaces it. The
writer sends the metric's Sparkplug type, so a config type such as
`FloatLE` is sent as `Float`. No source connection marks a metric as
writable, so the check only shows that the write path works.

#### Offline and back

Stop one mock of each protocol, wait, and start the mock again:

```sh
curl -s -X POST localhost:9001/mocks/<opcua id>/stop
sleep 120
curl -s -X POST localhost:9001/mocks/<opcua id>/start
```

Run a short recording around the outage
(`rig check record ... --seconds 300 --label outage --out /rig/outage.json`).
Each device on the stopped connection should get a DDEATH within about a
minute and a DBIRTH after the mock starts again. For REST, the split
driver marks devices offline only when every endpoint has failed for a
whole poll round, so wait at least that long. Repeat the check for one
MQTT (`localhost:9002`) and one REST (`localhost:9003`) mock.

The built-in MQTT connection sends no DDEATH when its broker stops, and
its devices go quiet and are born again when the broker returns. The
split MQTT driver sends a DDEATH and a DBIRTH, so run this check after
the upgrade. Expect the before state to differ.

#### A value that changes while the connection is down

The reconnect check tests the OPC UA driver's reconnect fix. After a
short network drop in which the server stays up, the driver must report
a value that changed during the drop, even though the value does not
change again. A server restart doesn't test the fix, because the driver
then makes a new session and subscription and reads every value afresh.

Run the check after the upgrade on one OPC UA connection. If you want
the same check for the MQTT and REST drivers, run it on one MQTT and one
REST connection too.

The mocks' control API holds values still and cuts connections with
the server left running:

| Request | What it does |
|---|---|
| `POST /mocks/<id>/freeze` | Hold every value where it is. The replay carries on underneath, but nothing is applied. |
| `POST /mocks/<id>/set` with `{"address": ..., "value": ...}` | Change one address once: an OPC UA node id (the value as the node's type), an MQTT topic (the payload, or a bare value on an array topic) or a REST path (the body, held until `thaw`). |
| `POST /mocks/<id>/drop?seconds=<n>` | Cut every client's connection and reset any new one for `n` seconds (default 30). The server stays up, so the client sees a network drop, not a restart. |
| `POST /mocks/<id>/thaw` | Go back to the replay. |

Pick an OPC UA connection, one of its devices and one numeric metric,
with its node id, from `rig.json`. Then, in two terminals:

1. Start a recording that watches the metric, from the checker's shell:

   ```sh
   rig check record --rig /rig/rig.json --seconds 240 --label reconnect --out /rig/reconnect.json --watch <rig node>/<device id>/<metric name>
   ```

2. In the other terminal, freeze the mock, wait for the metric to
   settle, drop the clients for 60 seconds, change the value 10
   seconds into the drop, and leave it still:

   ```sh
   M=localhost:9001/mocks/<opcua id>
   curl -s -X POST $M/freeze; sleep 30
   curl -s -X POST "$M/drop?seconds=60"; sleep 10
   curl -s -X POST $M/set -d '{"address": "<node id>", "value": 4321}'
   ```

3. When the recording ends, thaw the mock:

   ```sh
   curl -s -X POST $M/thaw
   ```

The `--watch` lines list every value the metric was published with, and
the seconds since the recording started. The check passes if a DDATA or
DBIRTH has `4321` after the drop ends, which is about 40 s plus the
driver's reconnect time. The check fails if the metric stays at the
frozen value to the end of the recording. A DDEATH during the drop, then
a DBIRTH, is expected.

`curl -s localhost:9001/status` shows `frozen` and, during a drop,
`dropped_until`. The same requests work on MQTT (`localhost:9002`) and
REST (`localhost:9003`) mocks. UDP mocks have no clients to drop.

### Protocol checks

Each protocol's PR asked for its own checks at the cluster test. The
lists below collect those checks, as of 2026-11-17.

#### REST (PR #903)

- every REST connection's data continues with no gap longer than one
  restart (steps 7 and 8).
- the new `WARNING: branch main of shared/helm has commits of its own`
  line, if the chart repository has its own commits.
- whether any Deployment pins its own image tag (step 1.2).
- the sidecars' CPU and memory (step 8.4).
- the Admin offers one REST driver, called "REST", for new
  connections, and shows moved connections with it.

#### MQTT (PR #909)

- the upgrade itself, data continuity, and `kubectl top` of a moved
  agent (steps 7 and 8).
- a connection with wildcard topics and TLS, and `ws` or `wss`
  brokers. The rig has no TLS or WebSockets (see above), so those need
  a real broker.
- the Admin offers one MQTT driver for new connections.
- the heaviest MQTT connection: compare the Edge Agent's and sidecar's
  CPU before and after (step 8.4), and check no messages are lost at
  its peak rate (its DDATA rate in step 8.2).
- an Edge Agent whose Deployment sets `values.image.default` must
  have that removed before the upgrade, or its sidecar can't pull.

#### OPC UA (PR #905 and PR #911)

- each security policy: the rig has None, Basic256, Basic256Sha256 and
  Aes128_Sha256, with and without a login.
- metric paths cleared and payload formats rewritten from "Defined by
  Protocol" when the connection moves: check values and timestamps
  after the move (step 8).
- multi-device connections: after the move every device gets values,
  where the built-in connection gave them only to the last device.
- paths stay gone after the Admin saves a moved device (its
  DriverDef has `metricPaths: false`), and are gone from DBIRTH.
- a DateTime metric shows a date, where the built-in published 0.
- an OPC UA mock stopped mid-run marks its devices offline, and they
  rebirth when it starts again.
- a value changed during a short network drop, and still after it, is
  reported after the driver reconnects (step 9,
  [A value that changes while the connection is down](#a-value-that-changes-while-the-connection-is-down)).
- DDATA rate after the move (PR #908): the comparison warns above 1.5
  times the built-in rate and fails above 3 times or below half. The
  golden harness measured about 2 times (2.1 DDATA/s against 1.0 for
  113 metrics at 1 s), so expect the warning, not a failure.
- `OPCUA: false` is refused (step 10) and data carries on.
- whether each real server trusts the driver's certificate, which the
  mocks can't show. The built-in connection already presented a new
  self-signed certificate from every new pod (the certificate is kept in
  an `emptyDir`), so a server that kept working across Edge Agent
  restarts should accept the driver's.

#### UDP (PR #907 and PR #904)

1. The `split-drivers` summary line counts the UDP connection as moved,
   the Admin shows its driver as "UDP", and the Edge Agent pod has a
   running `driver-<id>` container.
2. The Deployment's values have `hostPorts` for the connection's port
   and the node has the portmap rule for it. Datagrams from outside the
   cluster reach the driver (step 9).
3. Data continues at the device's rate after a restart, and the driver
   logs no drops at that rate. Restart the agent pod mid-stream and
   check data resumes.
4. With two Edge Agents pinned to one host, each with a built-in UDP
   connection on the same port, both connections move. The first keeps
   the port and its data, and the second has no `driver-` container and
   an `ERROR` line naming both connections and the port. Both Edge Agent
   pods start with their other connections working. Change the second
   connection's port in the Admin and save it, and its sidecar starts
   and gets data. The rig has one UDP connection, so this check needs a
   second one made by hand.
5. `UDP: false` is refused (step 10) and data carries on.
6. The sidecar's CPU and memory at the device's rate.
7. Change the port and check it moves. Check any firewall or
   NetworkPolicy, and the receive buffer after raising
   `net.core.rmem_max` on the node.

#### Grouped DDATA (PR #908)

PR 908 lists no cluster checks of its own, so its check is the DDATA
rate check in step 8. The PR's `DRIVER_DATA_WAIT_MS` setting was off by
default then. The default is now 10 ms, which gathers each OPC UA
notification into one DDATA, as
[Gathering data](../../../docs/reference/edge-driver-protocol.md#gathering-data)
in the Edge Agent driver protocol explains. With that default, the OPC
UA DDATA rate should match the built-in's.

### 10. Check a version 6 `false` is refused

Version 7 has no built-in connections, so there is nothing to move
back to.

1. Record a baseline with everything moved:
   `rig check record --rig /rig/rig.json --seconds 600 --label moved --rebirth --out /rig/moved.json`.
2. Upgrade with a version 6 setting that asked for a move back:

   ```sh
   helm upgrade acs amrc-connectivity-stack/amrc-connectivity-stack -n factory-plus --version 7.0.0-dev.N --reuse-values --set serviceSetup.config.splitDrivers.OPCUA=false
   ```

3. The service-setup log has `ERROR: serviceSetup.config.splitDrivers.OPCUA is false`,
   and the summary line counts every connection as already right. No
   `driver-` container goes.
4. Record (`--label refused`) and compare with `moved.json`: they should
   match.
5. Upgrade again with `--set serviceSetup.config.splitDrivers.OPCUA=hold`.
   The log has `ERROR: serviceSetup.config.splitDrivers.OPCUA is 'hold',
   so 0 OPCUA connection(s) stay on the built-in`: every connection has
   already moved, and `hold` moves none back. The comparison with
   `moved.json` matches. Upgrade once more without the `hold` setting.

### 11. Clean up

1. See what the remover would delete:

   ```sh
   rig remove --rig /rig/rig.json
   ```

   The remover lists the rig's Edge Agents (by UUID and by any Edge
   Agent named `Rig_...`), their connections and devices.
2. Delete the rig's objects:

   ```sh
   rig remove --rig /rig/rig.json --yes
   ```

   The edge cluster removes the Edge Agents' pods within a few
   minutes.
3. Stop the UDP sender and remove the mocks:

   ```sh
   docker stop rig-udp
   kubectl delete namespace acs-rig
   ```

4. Check what was there before is still there, as in step 1.3, and
   remove the image from the node if you want the space back:

   ```sh
   ssh <user>@<node> sudo k3s ctr images rm docker.io/library/acs-rig-mocks:amd64
   ```

## Trying the rig on one machine

`rig local` runs a few rig connections, real Edge Agents and the split
drivers, all in one process with a local MQTT broker. The local runner
records the output as `rig check record` would. Every chosen connection
needs its driver in `--split`, because the Edge Agent has had no
built-in connections since version 7.

For a built-in run to compare with, build the rig image under another
name, such as `acs-rig-mocks:v6`, from a tree that still has built-in
connections (a version 6 tag). Build the drivers as the golden harness
README describes, then run:

```sh
docker run --rm -v <private folder>:/p acs-rig-mocks:v6 local --rig /p/rig/full/rig.json --only <id,...> --seconds 120 --label built-in --out /p/rig/local/before.json
docker run --rm -v <private folder>:/p -v "$PWD/edge-rest/target/release/driver:/drv/rest:ro" acs-rig-mocks:dev local --rig /p/rig/full/rig.json --only <id,...> --seconds 120 --label split --split REST=/drv/rest --out /p/rig/local/after.json
docker run --rm -v <private folder>:/p acs-rig-mocks:dev check compare /p/rig/local/before.json /p/rig/local/after.json
```

`--outage <id>:<from s>:<length s>` stops a mock during the run, and
`--write <id>:<device>:<metric>:<value>:<at s>` sends one write. The
image is Debian-based, so drivers built in `rust:1.99` run in it.

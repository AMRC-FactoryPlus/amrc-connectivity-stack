# Edge Agent (`acs-edge`)

The Edge Agent runs on an edge cluster and publishes the values its drivers read from devices as Sparkplug messages.

| | |
|---|---|
| Type | Edge service |
| Status | Stable |
| Language | TypeScript |
| Image | `ghcr.io/amrc-factoryplus/acs-edge` (amd64 and arm64) |
| Helm values key | Not in the central chart. Each Edge Agent is deployed to an edge cluster by the [`edge-agent` edge chart](../edge-helm-charts/charts/edge-agent/README.md) |
| Factory+ service | None. Each Edge Agent is a Sparkplug edge node |

## What the Edge Agent does

Each Edge Agent is one Sparkplug edge node. You create a node in the Admin with **Add Node** on an edge cluster's page, and ACS deploys its Edge Agent to that cluster as a Kubernetes pod.

The agent signs in to the central services with its own account, `nd1/<cluster>/<node name>`, and asks the Auth service for its UUID and Sparkplug address. Then the agent reads its configuration from the ConfigDB entry for its UUID in the **Edge Agent config** application (`aac6f843-cfee-4683-b121-6943bfdf9173`). The Admin writes that entry from the node's connections, devices and origin maps.

The agent speaks no device protocol itself. Every connection runs a driver, which is a separate program that talks one protocol to a device. In a deployed agent each driver is a sidecar container in the agent's pod, unless the connection is set up for an external driver that runs elsewhere. The agent has had no built-in protocols since ACS 7.0.0, so it does not start a connection of any type other than a driver.

The drivers connect to the driver broker, a small MQTT broker that the agent runs itself. The agent sends each driver its settings and the addresses to read, and receives the values on topics under `fpEdge1/<driver id>/`. The agent decodes the values into the metrics of each device's schema and publishes births, then changed values, to the central MQTT broker. A Sparkplug command for a metric goes back the same way to the driver that owns the device.

The Edge Monitor sends the `Node Control/Reload Edge Agent Config` command when the configuration entry changes. On that command the agent closes every connection and the driver broker, and starts again in the same process with the configuration it then reads.

[Edge Agent and drivers](../docs/concepts/edge-agent-and-drivers.md) explains nodes, connections, devices and drivers for operators, and [Connect a device](../docs/guides/edge/connect-a-device.md) shows the steps in the Admin.

## Configuration

The agent reads its settings from environment variables. In a deployed agent the `edge-agent` chart sets the variables, and the chart's [README](../edge-helm-charts/charts/edge-agent/README.md) lists its values.

| Variable | Set by the chart | Default | Meaning |
|---|---|---|---|
| `DIRECTORY_URL` | Yes | None | The URL of the central Directory, which the agent uses to find the other services. |
| `SERVICE_USERNAME` | Yes, as `nd1/<cluster>/<node name>` | None | The agent's account. The Auth service must know it as a Sparkplug node, or the agent keeps retrying. |
| `SERVICE_PASSWORD` | Yes, from the Secret `edge-agent-secrets.<node>` | None | The account's password. |
| `EDGE_MQTT` | Yes, `mqtt://localhost`, or `mqtt://0.0.0.0` when `externalIPs` is set | None, required | The address the driver broker listens on. Only `mqtt://` URLs work, and the port defaults to 1883. |
| `EDGE_PASSWORDS` | Yes, `/usr/app/driver-passwords` | None | A directory with one file per driver, named after the driver id and holding that driver's password with no trailing newline. |
| `EDGE_DEBUG_USER` | Only when `driverDebugUser` is set | None | A driver broker username that may publish and subscribe to every topic, for watching the driver traffic. The debug user needs a password file in `EDGE_PASSWORDS` like any driver. |
| `POLL_INT` | Yes, from `poll_interval` | 30 | Seconds between retries while the agent cannot fetch its identity or configuration. |
| `DRIVER_FILE_LIMIT` | Yes, from `driverFileLimit` | 10485760 | The largest file, in bytes, the agent fetches from the Files service for a driver to write to its device (`edge-ftp`). |
| `DEBUG` | Yes, from `debug` | Off | `true` prints the agent's debug log. |
| `VERBOSE` | Yes, from `verbosity` | None | The service client's debug channels, such as `ALL,!token,!service,!sparkplug`. |
| `SECRETS_PATH` | No | `/etc/secrets` | Where the agent reads the secrets that replace `__FPSI__<uuid>` placeholders in its configuration. |
| `DRIVER_WRITE_TIMEOUT` | No | 10000 | Milliseconds the agent waits for a driver to confirm a typed write before it gives up. |
| `DRIVER_DATA_WAIT_MS` | No | 10 | Milliseconds the agent holds driver data to gather values that arrive together into one DDATA, up to 100. |
| `MQTT_URL` | No | From the Directory | The central MQTT broker to publish Sparkplug to. Set it only for local testing, to send the output to a broker of your own. |

In a deployed agent, a variable the chart does not set keeps its default. The [Edge Scout reference](../docs/reference/edge-scout.md#edge-agent-settings) lists the Edge Scout settings, `SCOUT_MAX_BYTES` and the other `SCOUT_*` variables.

`acs-edge/.env.example` lists `CONFIG_URL`, `NODE_ID`, `keytab` and `LOCAL`, and `acs-edge/environment.d.ts` declares `CONFIG_URL`, `NODE_ID` and `PASSWORD`. The agent reads none of these variables, so go by the table above.

## Interfaces

- Sparkplug: the agent publishes NBIRTH, DBIRTH, DDATA and deaths for its node and devices on the central MQTT broker. The NBIRTH has the commands `Node Control/Rebirth`, `Node Control/Reload Edge Agent Config`, `Node Control/Payload Compression` and `Node Control/Scout` (start or cancel an Edge Scout scan). Each device has `Device Control/Rebirth`, `Device Control/Reboot`, `Device Control/Polling Interval` and `Device Control/Publish Interval`.
- Driver broker: an MQTT 3.1.1 broker (Aedes) inside the agent, at `EDGE_MQTT`. Each driver signs in with its driver id as both username and client id, and may use only the topics under `fpEdge1/<driver id>/`. The [Edge Agent driver protocol](../docs/reference/edge-driver-protocol.md) is the full specification.
- ConfigDB: the agent reads its **Edge Agent config** entry and, for the `edge-sim` driver, cassettes. The agent reads and writes the Edge Scout status and live values entries, and creates and deletes its own scan snapshot objects.
- Files: the agent uploads, reads back and deletes its own Edge Scout snapshots, and downloads files for `edge-ftp` write commands.
- Auth: the agent looks up its own UUID and Sparkplug address.

The **Active Edge Agent** role in `acs-service-setup/dumps/helm.yaml` holds the grants for these reads and writes. The chart puts every Edge Agent account in that role.

## Develop

Build the agent, run it on your own machine against an ACS install, then point a driver at it. [Develop ACS](../docs/development/README.md) covers the shared set-up, including the libraries and the image build.

### What you need

- Node.js 22 and npm 11.6.0. The npm that ships with Node.js 22 crashes on the `file:` dependencies, so install 11.6.0 with `npm install -g npm@11.6.0`.
- On Linux, the Kerberos development headers (`libkrb5-dev` on Debian and Ubuntu), which the service client's optional GSSAPI module needs to build. Without them, add `--omit=optional` to the install command.

### Build

```sh
cd acs-edge
npm install --save=false --install-links
echo 'export const GIT_VERSION="local";' > lib/git-version.js
npm run build
```

`npm install --install-links` copies the `lib/js-*` libraries into `node_modules`, so run the install again after you change a library. The agent imports `lib/git-version.js`, which the Docker build writes with the Git revision. A local build needs the file written by hand, as above. Git ignores `lib/git-version.js`. `npm run build` compiles the agent into `build/` and copies the JSON schemas there.

### Run the agent

The agent needs a running ACS install and an Edge Agent account, because it fetches its identity and configuration from the central services before it does anything else. Your own Kerberos ticket is not enough, because the Auth service must know the account as a Sparkplug node.

1. Create a node in the Admin with **Add Node** on an edge cluster's page, or pick an existing one. The node's account is `nd1/<cluster>/<node name>`.

2. Get the account's password from the Secret `edge-agent-secrets.<node>` on the edge cluster. Clusters made in the Admin use the namespace `fplus-edge`. In the Secret's name, `<node>` is the node name in lowercase, with each run of characters other than letters, digits and hyphens replaced by a hyphen. For example, a node named `Cell-01-Gateway` has the Secret `edge-agent-secrets.cell-01-gateway`.

   ```sh
   kubectl -n fplus-edge get secret edge-agent-secrets.cell-01-gateway \
       -o jsonpath='{.data.keytab}' | base64 -d
   ```

3. Create a file named `.env` in `acs-edge` (Git ignores it), or export the same variables in your shell.

   ```sh
   DIRECTORY_URL=https://directory.acs.example.com
   SERVICE_USERNAME=nd1/cell-01/Cell-01-Gateway
   SERVICE_PASSWORD=<the password from step 2>
   EDGE_MQTT=mqtt://127.0.0.1:1883
   EDGE_PASSWORDS=driver-passwords
   POLL_INT=5
   DEBUG=true
   ```

   A relative `EDGE_PASSWORDS` path is read from the directory you start the agent in.

4. Start the agent.

   ```sh
   npm run local
   ```

   Check: the log starts with `Starting ACS Edge Agent version local`, then shows the agent fetching its identities and configuration, and then a line that starts `driver: Listening:` once the driver broker is up. If the agent repeats `Failed to fetch identities` every `POLL_INT` seconds, the Directory URL or the account is wrong.

> [!WARNING]
> If the node's agent is also running on its edge cluster, your local copy publishes as the same Sparkplug node and the two interfere. To keep your copy's output off the real broker, set `MQTT_URL` to a broker on your machine, such as `mqtt://localhost:1883`.

### Run a driver against your agent

A driver signs in to the driver broker with its driver id and the password in the file of that name in `EDGE_PASSWORDS`. The driver id is the connection's name in the agent's configuration. If the connection's name is not a valid container name, the Admin gives the connection a generated id instead, as [Connection name](../docs/reference/edge-driver-protocol.md#connection-name) in the driver protocol explains. Use a connection that is in your node's configuration, because the agent only talks to the drivers its configuration names.

1. Make a password file for the driver, with no trailing newline. Any password works, as long as the agent and the driver use the same one. Git ignores the `driver-passwords` directory, which is in `acs-edge/.gitignore`.

   ```sh
   mkdir -p driver-passwords
   printf '%s' 'a-test-password' > driver-passwords/test-1
   ```

2. Wait for the agent's `driver: Listening:` line, because the agent starts its driver broker only after it has fetched its configuration. Then, in another terminal, start the driver with the same broker URL as the agent's `EDGE_MQTT` and the driver id as its username. For the JavaScript test driver:

   ```sh
   cd edge-test
   npm ci --install-links
   EDGE_MQTT=mqtt://127.0.0.1:1883 EDGE_USERNAME=test-1 \
       EDGE_PASSWORD=a-test-password node bin/driver.js
   ```

   Check: the agent's log shows `driver: AUTH: test-1, test-1` and then the driver subscribing to `fpEdge1/test-1/active`, `conf`, `addr`, `cmd/#` and `poll`.

If the driver cannot sign in, the agent's log gives the reason.

| Log line | Meaning |
|---|---|
| `Unknown user <id>` | There is no file named `<id>` in `EDGE_PASSWORDS`. Check the path and that the file name matches the driver's `EDGE_USERNAME`. |
| `Bad password for <id>` | The file does not hold exactly the driver's `EDGE_PASSWORD`. Look for a trailing newline or space in the file. |
| `No password for <id>` | The driver sent no password. `No password for undefined` means it sent no username either, so `EDGE_USERNAME` and `EDGE_PASSWORD` are not set in the driver's environment. |
| `Invalid client-id <client> for <id>` | The driver's MQTT client id is not its username. The driver libraries use the driver id for both, so this only happens with a hand-written client. |

With `EDGE_MQTT=mqtt://localhost` the driver broker can listen on the IPv6 address `::1` only, so a driver that resolves `localhost` to `127.0.0.1` gets "connection refused". To avoid the error, give the agent and the driver the same numeric address, as in the steps above.

To run several Edge Agents and drivers on one machine with mock devices and no cluster, use the `local` command of the [split-driver cluster rig](tests/rig/README.md).

### Build the image

The image build needs the `lib` directory as a named build context, so build the image with `make build` from `acs-edge`. `make build` pushes the image to the registry in your `config.mk`, and [the Makefile reference](../mk/README.md) lists the targets and settings.

## Test

```sh
cd acs-edge
npm install --save=false --install-links
(cd ../lib/js-edge-driver && npm ci)
npx jest
```

`lib/js-edge-driver` needs its own install because the golden-output tests run a reference driver built on that library.

In CI, `.github/workflows/acs-edge-tests.yaml` runs `npx jest --ci` on Node.js 22, then type-checks the cluster rig with `npx tsc -p tests/rig --noEmit`. Two more workflows, `split-driver-golden.yaml` and `scout-e2e.yaml`, test the agent with real drivers.

| Directory | What it holds |
|---|---|
| `tests/lib/` | Unit tests for the agent's code. |
| `tests/golden/` | The [golden-output harness](tests/golden/README.md), which checks that a driver makes the agent publish the same Sparkplug output as the connection it replaced. |
| `tests/fixtures/drivers/` | [Driver fixtures](tests/fixtures/drivers/README.md), the saved device input the golden harness and the rig replay. |
| `tests/scout/` | Edge Scout tests, including the [end-to-end test](tests/scout/e2e/README.md) with real drivers. |
| `tests/rig/` | The [split-driver cluster rig](tests/rig/README.md), maintainer tooling for checking the version 7 upgrade on a test cluster. |
| `bench/` | The [CPU benchmark](bench/README.md), which measures the agent's CPU time per message. |

[Testing ACS](../docs/development/testing.md) covers the tests of every component.

## Related

- [Writing a driver](../docs/development/writing-a-driver.md), and the driver libraries `lib/js-edge-driver`, `lib/rs-edge-driver` and `lib/py-edge-driver`.
- [Drivers](../docs/reference/drivers.md), the drivers that ship with ACS.
- [`docs/TODO.md`](docs/TODO.md), open design notes on the agent's connection code.

# Gateway Depot

The Gateway Depot turns a blank PC into a Factory+ cell gateway without anyone typing on the PC. A cell gateway is a small PC set up as an ACS edge cluster, with one network port on the site network and one on a machine's own network.

To provision a gateway, follow [Provision a cell gateway](../docs/guides/edge/provision-a-cell-gateway.md). The [Gateway Depot reference](../docs/services/gateway-depot.md) covers the trust model, the HTTP API, the ConfigDB and Auth objects and the Helm values.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (ES modules), with shell and Python on the gateway |
| Image | `ghcr.io/amrc-factoryplus/acs-gateway-depot` |
| Helm values key | `gatewayDepot` in `deploy/values.yaml` (on by default) |
| Factory+ service | `Gateway Depot` (`4e298f74-4ae9-4da6-ba80-7a08de4036a6`) |

## What Gateway Depot does

A person writes the depot stick to a USB drive and boots a blank PC from it. A *scout* on the stick reports the PC's serial number, network ports and disks to this service and waits. Once someone approves the PC on the Admin's **Gateway Depot** page, the Ubuntu install runs unattended. On first boot an *agent* on the gateway starts calling the service for jobs.

When someone onboards the gateway, the service creates an edge cluster and asks the [Cluster Manager](../acs-cluster-manager/README.md) for an enrolment token. The service then gives the gateway a job that installs K3s and runs the edge cluster bootstrap. The [reference](../docs/services/gateway-depot.md#how-provisioning-works) describes each stage, and the joining and replacing of gateways.

The gateway only ever calls out to the service. Gateways send no Factory+ credentials, so the routes they use (`/v1/box/...` and `/v1/payload/...`, set as `PUBLIC` in `lib/routes.js`) skip HTTP authentication. Instead, each gateway proves who it is with a secret it made up on its first call. Every response carries `Cache-Control: no-store`, because the Admin polls the API to show gateways as they arrive.

The directory holds the service and the files it serves or builds:

| Folder | Holds |
|---|---|
| `bin/`, `lib/` | The service |
| `gateway/` | What the service serves to a gateway: the scout and agent (`agent/agent.py`), the setup scripts (`start.sh` and `sh/`), the systemd units, and `versions.env`, which pins K3s and Ubuntu Server |
| `stick/` | The scripts that build the depot stick: `fetch.sh` downloads and checks the Ubuntu image and K3s, `build-stick.sh` builds the stick, and `bake.sh` builds it in the cluster, `fetch-stick.sh` downloads the stick at boot for the small stick, and `boot-from-disk.sh` starts the stick on a machine that already runs Ubuntu, with no USB stick |

The service code is in these files:

| File | Does |
|---|---|
| `bin/api.js` | Entry point. Reads the environment and starts the `WebAPI` |
| `lib/routes.js`, `lib/api-v1.js` | The HTTP routes under `/v1` |
| `lib/depot.js` | The gateways and the stages they go through |
| `lib/store.js` | Keeps lasting facts in ConfigDB and live ones, such as when a gateway last called, in memory |
| `lib/clusters.js` | Lists, creates and enrols edge clusters |
| `lib/autoinstall.js` | Builds the Ubuntu installer settings for one gateway |
| `lib/payload.js`, `lib/tar.js` | Serve the setup scripts as an archive that is identical every time, and the K3s binary |
| `lib/stick.js`, `lib/mirror.js` | Serve the depot stick, and the Ubuntu packages the stick leaves out, from the shared volume |
| `lib/errors.js` | An error whose message is written for the person using the Admin |
| `lib/constants.js` | The UUIDs the service uses |

## Configuration

The chart template is `deploy/templates/gateway-depot/gateway-depot.yaml`. The template runs one replica with the `Recreate` strategy on the `gateway-depot-storage` claim, and the claim carries `helm.sh/resource-policy: keep`.

When `gatewayDepot.stick.enabled` is on, the template also runs a Job, `gateway-depot-stick-r<release revision>`, on every install and upgrade. The Job runs `stick/bake.sh` to write the stick to the same volume. Because the volume attaches to one node, the Job runs on the service's node. The [reference](../docs/services/gateway-depot.md#helm-values) lists the Helm values.

The service reads these environment variables (`bin/api.js`):

| Variable | Set by the chart from | Meaning |
|---|---|---|
| `PUBLIC_URL` | `https://gateway-depot.<acs.baseUrl>` (`http` when `acs.secure` is false) | The address gateways call the service on, which goes into the stick and the installer settings |
| `REGISTRY_MIRROR`, `APT_MIRROR`, `APT_MIRROR_KEY`, `APT_MIRROR_KEY_SHA256`, `APT_MIRROR_ORIGIN` | `gatewayDepot.gateway.*` | Mirror settings every gateway gets. Empty means none |
| `ADMIN_USER` | `gatewayDepot.gateway.adminUser` | The gateway's admin user. The default is `fplusadmin` |
| `GATEWAY_LOCALE`, `GATEWAY_KEYBOARD`, `GATEWAY_TIMEZONE` | `gatewayDepot.gateway.locale`, `keyboard`, `timezone` | Defaults are `en_GB.UTF-8`, `gb` and `Europe/London` |
| `GATEWAY_CA`, `GATEWAY_CA_FILE` | `gatewayDepot.gateway.privateCA` or `privateCASecret` | Whether ACS uses a private CA, and the path of its certificate. `GATEWAY_CA_FILE` is set only when `privateCASecret` is |
| `STICK_DIR` | `/depot/stick`, only when `gatewayDepot.stick.enabled` is on | Where the service finds the stick the Job builds, and the Job's index of the Ubuntu image the service serves packages from |
| `GATEWAY_DIR`, `K3S_DIR` | Not set | Where the gateway files and the K3s binaries are. The defaults are `gateway/` and `k3s/` in this directory |
| `PORT`, `HOSTNAME`, `REALM`, `CLIENT_KEYTAB`, `SERVER_KEYTAB`, `ROOT_PRINCIPAL`, `DIRECTORY_URL`, `VERBOSE`, `KRB5_CONFIG`, `CACHE_MAX_AGE` | Set by the chart | The standard ACS service settings |

The service signs in as `sv1gatewaydepot`, from a `KerberosKey` in the same template. The service checks each caller's permission itself and then acts with its own rights, so it does not pass a caller's token on to other services (`forward_jwt: false`).

The gateways are amd64, so the image build downloads the pinned amd64 K3s binary into `k3s/` and checks its checksum. The run image adds `openssl` to hash the gateway's admin password, and `bash`, `curl` and `xorriso` for `stick/bake.sh`.

## Interfaces

- HTTP API: routes for people and routes for gateways. The Admin calls the routes for people, which need the `Provision gateways` permission. The routes for gateways need no credentials. The [reference](../docs/services/gateway-depot.md#http-api) lists every route.
- ConfigDB: each approved gateway is a `Cell gateway` object with a record in the `Cell gateway provisioning` application and hashes in `Cell gateway provisioning private state`. The service also creates an `Edge cluster` object for each cluster it onboards, with the cluster's name and its `Edge cluster configuration` entry. The classes, applications, permission and service role come from `acs-service-setup/dumps/gateway-depot.yaml`.
- Auth: the service checks that each person who calls a route for people holds `Provision gateways`.
- Cluster Manager: the service asks the Cluster Manager for an enrolment token for each gateway it onboards.
- The Admin: the **Gateway Depot** page under **Edge** is the only user interface.

## Develop

Read the [contributor tutorial](../docs/development/README.md) for the shared setup first, then install the dependencies with npm 11.6.0 and `--install-links`, as [Testing ACS](../docs/development/testing.md#install-the-dependencies-first) explains:

```sh
npm install -g npm@11.6.0
cd acs-gateway-depot
npm install --install-links
```

To run the service outside the cluster:

1. Set `PUBLIC_URL` and the other variables above.
2. Give the service a reachable Directory, ConfigDB, Auth and Cluster Manager, and credentials for an account in the Gateway Depot service role.
3. Run `node bin/api.js`. `package.json` has no `start` script.

Without a `k3s/` folder the service starts but cannot serve K3s to gateways. `stick/fetch.sh` downloads and checks the Ubuntu image and the K3s binary into `cache/`, so you can set `K3S_DIR` to that folder.

To build and push an image of your change, follow [Build and push a service image](../docs/development/README.md#step-6-build-and-push-a-service-image) with `make -C acs-gateway-depot`. `make` runs ESLint over `bin` and `lib` first. The Makefile sets `k8s.deployment` to `gateway-depot` for `make deploy`.

The service serves the setup scripts in `gateway/` while a gateway installs, so a change to those scripts reaches gateways with the next image and needs no new stick. The Job builds a new stick only when the scout, the build script, the service address, the Ubuntu version or the private CA certificate has changed.

## The small stick and boot-from-disk

With `gatewayDepot.stick.bootOverHttp`, `bake.sh` runs `build-stick.sh -n`, which also builds a small stick of the installer's kernel and initrd, about 120 MB. `fetch-stick.sh` replaces the initrd's `casper-premount/20iso_scan`. At boot it asks each network port for a DHCP address in turn, downloads the full stick over plain HTTP into memory, checks it against the SHA-512 on the kernel command line and points the installer at it. The installer then runs as if it had booted from the full stick.

To move a machine that already runs Ubuntu onto the depot without a visit, run `stick/boot-from-disk.sh -u <service address>` on it as root, over SSH. It downloads the kernel, initrd and kernel options over HTTPS, adds a boot entry for them, sets that entry for the next boot only, and reboots. GRUB only loads about 100 MB, so this works on firmware that cannot load a large initrd. If the download fails, the machine reboots into its old system. The scout reports that the machine started this way, and the installer then reboots into the new system when it finishes, where a machine started from a USB stick powers off. Once the machine is approved and the disk is erased, a failed install needs someone at the machine.

## Test

```sh
cd acs-gateway-depot
npm test
```

`npm test` runs the Node.js test runner over `test/*.test.js`, which covers the gateway stages, edge cluster creation, the package mirror, the stick and the tar archive. No CI workflow runs these tests, so run them before you open a pull request.

Two scripts test the gateway side in QEMU virtual machines that have a northbound (site) and a southbound (machine) network port, as a real gateway does. The comment at the top of each script explains its options.

- `test/vm.sh` boots a depot stick in a virtual machine, installs it, and starts, logs in to and stops the installed gateway.
- `test/e2e.sh` does what a person does in the Admin: the script boots a blank virtual machine from the stick, approves it, waits for the install, boots it and onboards it. `test/e2e.sh` needs `DEPOT_URL`, `DEPOT_USER` and `DEPOT_PASSWORD` for a test install and an account with the `Provision gateways` permission:

  ```sh
  DEPOT_URL=https://gateway-depot.acs.example.com DEPOT_USER=<user> DEPOT_PASSWORD=<password> \
      test/e2e.sh amd64 cell-01
  ```

`test/switch.py` is a small network switch that `test/vm.sh` uses to put several virtual machines on one network. `test/local-depot.js` runs this service on your machine with Factory+ replaced by fakes, so `test/vm.sh` gateways can be approved, installed and onboarded with `curl` and no ACS install.

## Related

- [Add an edge cluster](../docs/guides/edge/add-an-edge-cluster.md), the bootstrap the depot runs for you
- [Edge clusters](../docs/concepts/edge-clusters.md)

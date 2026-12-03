# Service setup

Service setup is the Kubernetes Job that loads the fixed configuration ACS needs into the central services, and moves existing configuration forward, on every install and upgrade. This README is for contributors who change the setup steps or add a migration. To add a class, permission, grant or service registration, read the [dump files README](dumps/README.md) instead, and operators waiting for an upgrade to finish should read [Wait for setup to finish](../docs/guides/operate/upgrade.md#wait-for-setup-to-finish).

| | |
|---|---|
| Type | Central service (a Job) |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-service-setup` |
| Helm values key | `serviceSetup` in `deploy/values.yaml`. The Job always runs |
| Factory+ service | None |

## What service setup does

The chart starts a new Job called `service-setup-<random>` on every `helm install` and `helm upgrade`. It signs in as the `admin` account, with the password from the `admin-password` Secret, and waits for the services it needs. Every step must give the same result however many times it runs, because the Job runs on every upgrade and retries after any failure.

The Job runs these containers in order, each only after the one before has succeeded:

1. **`service-setup`** runs the main setup (`ServiceSetup.run()` in `lib/service-setup.js`):
   1. Waits for the Directory, then loads the early dumps (those marked `#-EARLY`).
   2. Waits for Auth and ConfigDB, then creates the install's local objects, such as the shared Git repository group and the edge roles, and records their UUIDs so dumps can refer to them as `Local.*`.
   3. Runs the fixups for older configurations (`lib/fixups.js`).
   4. Loads every dump in `dumps/` and in the chart's `service-setup-dumps` ConfigMap, in the order their `#-REQUIRE` lines give.
   5. Creates the shared Git repositories in `serviceSetup.config.repoMirror` (as `shared/<name>`).
   6. Runs the migrations: Edge Agent configs, Auth groups, edge deployment charts, ISA-95 placements for unplaced devices and the engineering unit vocabulary.
   7. With OpenID on, sets up the Grafana role permissions and the Keycloak realm, its Factory+ user federation and its clients.
2. **`edge-helm-charts`** publishes this release's edge Helm charts to the Git server. It runs the [`edge-helm-charts`](../edge-helm-charts/README.md) image (`edgeHelm` in the values), not this one.
3. **`split-drivers`** runs this image with `SS_STEP=split-drivers` (`ServiceSetup.run_split_drivers()`). It moves Edge Agent connections from built-in drivers to their split driver images, and warns about connections on drivers this release has removed. It runs after `edge-helm-charts` so the new driver charts exist first. The [upgrade to v7](../docs/guides/operate/upgrade-to-v7.md) guide explains the settings that hold a protocol back.
4. **`load-schemas`** loads the schema library, when `acs.schemas.load` is on. It runs the `acs.schemas` image.
5. **`restart-mqtt`** runs `kubectl rollout restart` on the MQTT broker, and on the OpenID service if it is on, so they pick up the new configuration.

The code is split by job:

| File | Does |
|---|---|
| `bin/service-setup.js` | Entry point. Runs the main setup, or the step `SS_STEP` names |
| `bin/check-yaml.js` | Lints the dump files |
| `lib/service-setup.js` | The order of the steps |
| `lib/dumps.js` | Loads the dump files and resolves their YAML tags |
| `lib/local-uuids.js` | Creates and records the install's local objects |
| `lib/fixups.js` | Repairs configurations from older releases, using `lib/edge-scout.js`, `lib/remove-dataset-maker.js` and `lib/remove-edge-permission-group.js` |
| `lib/git-repos.js` | The shared Git repositories |
| `lib/manager-devices.js`, `lib/auth-group.js`, `lib/deployment-charts.js`, `lib/isa95-placement.js`, `lib/eng-units.js` | The migrations |
| `lib/grafana-permissions.js`, `lib/openid.js` | Grafana roles and the Keycloak realm |
| `lib/split-drivers.js`, `lib/retired-drivers.js` | The split-driver step |
| `lib/uuids.js` | The names `!u` tags can use in dumps |

## Configuration

The chart template is `deploy/templates/service-setup.yaml`. The `serviceSetup.config` value is passed to the Job whole as JSON. The setup code reads the shared Git repositories to create (`repoMirror`), the Grafana role permissions (`grafanaPermissions`), the Keycloak clients (`openidClients`) and the split-driver settings (`splitDrivers`) from it. `serviceSetup.enabled` is in `deploy/values.yaml`, but no template reads it, so the Job always runs.

The main container reads these environment variables:

| Variable | Set by the chart to | Meaning |
|---|---|---|
| `SS_CONFIG` | `serviceSetup.config`, as JSON | The setup config |
| `ACS_CONFIG` | JSON with `organisation`, `namespace`, `domain`, `k8sdomain`, `secure`, `realm` and `directory` | The install settings, which dumps use through the `!acs` tag |
| `EXTRA_DUMPS` | `/dumps`, the `service-setup-dumps` ConfigMap | Dumps the chart writes, such as `service-urls.yaml`, which registers each enabled service's URL in the Directory |
| `GIT_CHECKOUTS` | `/data` | A working folder for Git checkouts |
| `SS_STEP` | Unset, or `split-drivers` | Which step to run |
| `DIRECTORY_URL`, `SERVICE_USERNAME`, `SERVICE_PASSWORD`, `VERBOSE` | The internal Directory, `admin` and the `admin-password` Secret | The standard ACS client settings |
| `OPENID_URL`, `OPENID_REALM` and the other `OPENID_*` variables, `AUTH_INTERNAL_URL` | Set only when `openid.enabled` is on | The Keycloak setup |

`shared/flux-system/` holds an old Flux export that nothing reads. The Flux manifests edge clusters use come from the `flux-system` edge chart in `edge-helm-charts/charts/flux-system/`.

## Interfaces

- **Directory, Auth and ConfigDB.** Writes service registrations, grants, groups, classes, objects and config entries from the dumps and the migrations.
- **Git server.** Writes a Git repository config entry in ConfigDB for each shared repository, which the Git server reads.
- **Keycloak.** With OpenID on, creates and updates the realm, its Factory+ user federation and its clients, and gives each client that has a service account a Factory+ principal.
- **Kubernetes.** The `restart-mqtt` container restarts the `mqtt` and `openid` Deployments, with the `service-setup` service account and role the chart creates.

## Develop

Read the [contributor tutorial](../docs/development/README.md) for the shared setup first, then install the dependencies with npm 11.6.0 and `--install-links`, as [Testing ACS](../docs/development/testing.md#install-the-dependencies-first) explains:

```sh
npm install -g npm@11.6.0
cd acs-service-setup
npm install --install-links
```

The image build writes `lib/git-version.js`, and the file is not in the repository. To run setup from a checkout, create it first:

```sh
echo 'export const GIT_VERSION="dev";' > lib/git-version.js
```

`npm start` runs `node bin/service-setup.js`. It needs `SS_CONFIG`, `ACS_CONFIG`, `DIRECTORY_URL` and an administrator's credentials for a test install, and it changes that install's configuration, so run it only against an install you can rebuild.

A new migration goes in its own file in `lib/`, as a function the main setup calls in `run()`. It must find out what still needs doing and do only that, so a second run changes nothing. Add a test with the fake ConfigDB in `test/fake-cdb.js`.

To build and push an image of your change, follow [Build and push a service image](../docs/development/README.md#step-6-build-and-push-a-service-image) with `make -C acs-service-setup`. The Makefile sets no `k8s.deployment`, because setup runs as a Job, so `make deploy` does not apply. A new Job starts on the next `helm upgrade` of a test install that uses your image.

## Test

```sh
cd acs-service-setup
npm test
make lint
```

`npm test` runs the Node.js test runner over `test/*.test.js`, which covers the migrations, the fixups, the split-driver move and the OpenID settings. Some tests read `deploy/values.yaml`, so they need the whole repository. `make lint` runs ESLint over `bin` and `lib`, then `node bin/check-yaml.js`, which checks every dump file, as the [dump files README](dumps/README.md#test) explains.

The `Service setup tests` workflow (`.github/workflows/service-setup-tests.yaml`) runs `npm test` on pull requests into `dev`, `main` and `feature/**` that change `acs-service-setup`, the JavaScript libraries it uses, `deploy/values.yaml` or the test fixtures it reads. The `acs-chart-values.yaml` workflow runs `deploy/test/split-drivers-values.sh`, which checks that the `splitDrivers` settings reach the Job through Helm's merge of a site's values.

## Troubleshooting

- **The Job keeps restarting.** The Job retries on failure up to 9999 times, so a step that fails keeps the Job running. Read the log of the container that failed. [The service-setup Job never completes](../docs/guides/operate/troubleshooting.md#the-service-setup-job-never-completes) lists the usual causes.
- **The log says it is waiting for a service.** Setup polls the Directory, Auth and ConfigDB every 3 seconds until each reports a version it supports. Check that those pods are running.

## Related

- [Dump files](dumps/README.md)
- [Install ACS](../docs/getting-started/install-acs.md)
- [Upgrade ACS](../docs/guides/operate/upgrade.md)
- [Upgrade to v7](../docs/guides/operate/upgrade-to-v7.md)
- [Troubleshooting](../docs/guides/operate/troubleshooting.md)

# Testing ACS

Each ACS component is built and tested on its own, and a GitHub Actions workflow runs its tests on a pull request. CI runs only the workflows whose paths the pull request touches, so before you open a pull request, run the tests for each component you changed. The commands below are the ones CI runs.

If you have not set up a development environment yet, start with the [contributor tutorial](README.md).

## JavaScript and TypeScript

### Install the dependencies first

The JavaScript services and drivers depend on the shared libraries in `lib/js-*` through `file:` dependencies, such as `"@amrc-factoryplus/service-client": "file:../lib/js-service-client"`. You need:

- Node.js 22, which the JavaScript service and driver images run on. CI runs most suites on Node.js 22 and a few (the Admin, ConfigDB and the JavaScript driver library) on Node.js 24.
- npm 11.6.0. The npm that ships with Node.js 22 crashes on `file:` dependencies, so install the version CI and the base images use:

  ```sh
  npm install -g npm@11.6.0
  ```

You can install a package's dependencies in either of these ways, and CI uses both:

1. Copy the libraries in. Run `npm install --no-save --install-links` in the package folder, the same command that `make setup` runs. npm copies each `lib/js-*` library into the package's `node_modules` and installs the library's dependencies there, as the Docker builds do. `--no-save` stops npm writing a `package-lock.json` into a folder that does not track one. A new lock file there would make `make build` refuse to run. If you then change a library, run the install again to copy the change in.
2. Link the libraries. Run `npm install` in each `lib/js-*` library the package uses, then in the package itself. npm links each library instead of copying it, so the package sees a change to a library at once. A linked library finds its own dependencies in its own folder, so each library needs its own install.

The service client has an optional native module, `@amrc-factoryplus/gssapi`, that needs the Kerberos development headers to build (`libkrb5-dev` on Debian and Ubuntu). The client loads the module only when it is installed. The unit tests do not use the module, so if you do not have the headers, add `--omit=optional` to each `npm install`.

### Run the tests

Run `npm test` in the package folder. The test framework differs between packages:

| Framework | Packages |
|---|---|
| Node.js test runner (`node --test`) | `acs-auth`, `acs-briefcase`, `acs-cluster-manager`, `acs-cmdesc`, `acs-configdb`, `acs-directory`, `acs-files`, `acs-gateway-depot`, `acs-monitor`, `acs-placement-watcher`, `acs-service-setup`, `edge-ftp`, `edge-pathfindr`, `edge-sim`, `edge-test`, `lib/edge-scout-schemas`, `lib/js-derived-metrics`, `lib/js-edge-driver`, `lib/js-pg-client`, `lib/js-rx-client`, `lib/js-service-api`, `lib/js-service-client` |
| Vitest | `acs-admin` (the Admin and the i3X Explorer suites), `acs-data-access`, `lib/js-json-schema-ref-parser` |
| Jest | `acs-edge`, `acs-i3x` |
| No tests yet | `acs-edge-sync`, `acs-git`, `acs-mcp`, `acs-opcua-server-edge`, `acs-visualiser`, `edge-ads`, `edge-bacnet`, `edge-modbus`, `edge-openprotocol`, `edge-rtde`, `edge-tplink-smartplug`, `lib/js-gssapi`, `lib/js-rx-util`, `lib/js-sparkplug-app` |

In the packages with no tests, `npm test` fails, either because there is no test script or because the script only prints "no test specified".

Some packages need more than `npm test`:

- `acs-admin`: CI installs the linked libraries' dependencies (`lib/js-service-client`, `lib/js-rx-client`, `lib/js-rx-util` and `lib/js-sparkplug-app`, each with `--omit=optional`), then runs `npm ci` and `npm test` in `acs-admin`.
- `acs-edge`: CI runs `npx jest --ci`, then type-checks the cluster test rig with `npx tsc -p tests/rig --noEmit`. The golden-output tests run the reference driver on `lib/js-edge-driver`, so run `npm ci` in `lib/js-edge-driver` as well.
  The Edge Agent's devices, driver connections and Sparkplug node take a clock (`acs-edge/lib/clock.ts`) for every time they read and every timer they set, and `tests/lib/clock.test.ts` fails if their code reads the system time directly. To test a timing rule without waiting, pass a `ManualClock` from `acs-edge/tests/support/manual-clock.ts` and move time with `advance()`.
  `acs-edge/tests/support/fakes.ts` has the fakes the Edge Agent tests share: `FakeBroker` for the driver broker, and `FakeSparkplugClient` with `fake_fplus` for the Sparkplug client a node connects through. Use these in a new test rather than writing another fake.
- `acs-configdb`: three suites need a migrated PostgreSQL database and are skipped without one, with the message "set PGHOST etc. to a migrated ConfigDB database". The [contributor tutorial](README.md#run-the-database-tests) shows how to run them against PostgreSQL 16 in Docker.
- `lib/js-pg-client`: the tests need a PostgreSQL server and `libpq-dev`. Install with `npm install --no-package-lock`, because the lock file pins a libpq binding that is too old to build on current Node.js. Then run `npm test` with `PGHOST`, `PGUSER`, `PGPASSWORD` and `PGDATABASE` set.
- `lib/js-derived-metrics`: `npm test` compiles the TypeScript to `build/` and runs the tests there. The tests never wait on real time, because every test that depends on time moves a simulated clock. `npm run bench` runs the benchmark. `npm run replay` runs a captured sequence of events through the engine, for turning a wrong result seen on an Edge Agent into a test. The Edge Agent's own tests of derived metrics, in `acs-edge/tests/lib/derivedDevice.test.ts`, drive a device through a fake broker on a `ManualClock`.
- `lib/js-edge-driver`: one test runs a mosquitto broker in Docker and is skipped when Docker is not available. Set `SCOUT_MOSQUITTO=1`, as CI does, to make it fail instead of skip.

### Lint

ESLint lints the packages that have an `eslint.config.mjs` (or `.eslintrc.yaml` in `lib/js-edge-driver`). In a package whose Makefile sets `eslint=`, `make lint` lints the folders it lists, and `make build` runs `make lint` first. CI lints only `edge-test` (`npx eslint bin lib test`) and `lib/js-edge-driver` (`npx eslint lib`).

### Check the library imports

The shared libraries are installed into every service image, so a library that imports a package it does not declare breaks services at runtime. From the repository root, check every library with:

```sh
node mk/tools/check-imports.mjs lib/js-*
```

## Python

`lib/py-edge-driver` needs Python 3.13 and Poetry 2:

```sh
cd lib/py-edge-driver
pip install 'poetry>=2,<3'
poetry install --with test
poetry run pytest
```

As in the JavaScript driver library, one test runs mosquitto in Docker, and `SCOUT_MOSQUITTO=1` makes that test fail instead of skip.

`acs-briefcase` has JavaScript unit tests and a check of a sample briefcase with the BagIt and RO-Crate validators and pyarrow:

```sh
cd acs-briefcase
npm install --install-links
pip install pyarrow==26.0.0 bagit==1.9.0 roc-validator==0.13.1
npm test
out=$(mktemp -d)
node test/validate/make-sample.js "$out"
python test/validate/check.py "$out"/*.zip
```

`acs-user-admin` and `lib/py-service-client` have tests in a `tests/` folder, but no CI workflow runs them.

## Rust

The Rust driver library and every Rust driver use Rust 1.99, the version the driver images are built with. Run these checks from the project folder, for example `lib/rs-edge-driver` or `edge-test-rs`:

```sh
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

The integration tests of two drivers need more than Rust:

- `edge-mqtt` runs some tests against a real mosquitto broker. These tests need `mosquitto`, `mosquitto_passwd` and `openssl` on your `PATH`. The scan tests also need mosquitto's dynamic security plugin, which the Debian and Ubuntu packages include. Without these tools the tests are skipped. Set `EDGE_MQTT_MOSQUITTO=1`, as CI does, to make them fail instead of skip.
- `edge-opcua` runs its integration tests against a node-opcua server from the `acs-edge` dependencies, and only when `EDGE_OPCUA_SERVER_TESTS` is set:

  ```sh
  (cd ../acs-edge && npm install --save=false --install-links)
  EDGE_OPCUA_SERVER_TESTS=1 cargo test --test opcua --test clock --test refused --test scout
  ```

[Writing a Rust driver](rust-drivers.md) covers the rest of the Rust driver workflow.

## Elixir

`acs-ingest`, `lib/ex-sparkplug` and `lib/ex-service-client` each pin Elixir and Erlang in a `.tool-versions` file. CI runs these steps in each project with `MIX_ENV=test`:

```sh
mix deps.get
mix format --check-formatted
mix compile --warnings-as-errors
mix credo
mix test
```

Tests tagged `:acs_local` need a running ACS test cluster and are excluded by default.

## Java

The Keycloak extension in `acs-keycloak-spi` has unit tests and Testcontainers integration tests, but no CI workflow runs them. The extension builds against the Java libraries in `lib/`, so `make -C lib` first installs those libraries into the local Maven repository in `lib/mvn`. If Java and Maven are not installed under `/usr`, the Maven settings in [the Makefile reference](../../mk/README.md#settings) apply.

```sh
make -C lib
cd acs-keycloak-spi
mvn -B test      # unit tests
mvn -B verify    # unit and integration tests, needs Docker
```

## Helm charts

| Check | Command (from the repository root) | Notes |
|---|---|---|
| Lint the ACS chart | `helm lint ./deploy/` | This is the `lint` check that every pull request into `dev` must pass. CI uses Helm 3.6.3. |
| Render the service-setup Job with a site's values | `deploy/test/split-drivers-values.sh` | CI runs it with Helm 3.17.3, 4.0.0 and 4.2.3, because Helm 3 and 4 merge values differently. |
| Render the Edge Agent chart | `edge-helm-charts/test/edge-agent/run.sh` | Compares the output for each case in `edge-helm-charts/test/edge-agent/cases` with the expected file. `UPDATE=1` rewrites the expected files, so use it only for an intended change and check the diff. |

## Driver end-to-end tests

The workflows below test the Edge Agent and the drivers together. These workflows need several drivers built and extra services, so they usually run only in CI, on your pull request. To run one locally, follow the setup steps in its workflow file.

- `split-driver-golden.yaml` builds each Rust driver that replaced a connection built into older Edge Agents and runs the golden-output harness in `acs-edge/tests/golden` against the driver. The harness checks that the driver's Sparkplug output matches the recorded output of the old connection.
- `scout-e2e.yaml` runs the Edge Scout end-to-end test (`acs-edge/tests/scout/e2e.test.ts`) with the Edge Agent, mosquitto, a node-opcua server and several drivers. The test is skipped unless `SCOUT_E2E=1` is set.
- `edge-opcua.yaml` runs the OPC UA driver's integration tests against a node-opcua server.

### Golden-output harness and the move tests

Version 7 removed the Edge Agent's built-in REST, MQTT, OPC UA and UDP connections and moved each connection to a driver (`edge-rest`, `edge-mqtt`, `edge-opcua` or `edge-udp`). The [golden-output harness](../../acs-edge/tests/golden/README.md) in `acs-edge/tests/golden` shows that each of these drivers makes the Edge Agent publish the same Sparkplug output as the built-in connection it replaced. The built-in code is gone, so the harness compares against recorded runs of the built-in connections. The runs were recorded before the built-in code was removed and are committed in `acs-edge/tests/golden/recorded/`. The harness README says what to do now that those runs cannot be recorded again.

Run the harness when you change the Edge Agent or one of those four drivers. A new driver for another protocol has nothing recorded to compare with, so it does not need the harness. To run the harness, run `npm install --save=false --install-links` in `acs-edge` and `npm ci` in `lib/js-edge-driver`, then run this from `acs-edge`:

```sh
npx jest tests/golden
```

If `GOLDEN_DRIVER` is not set, the harness runs only the REST cases, against the reference REST driver. The harness README explains how to run the harness against a built driver.

The harness gives the Edge Agent each case's config in form 2 (`version: 2`, with `connections` and `devices`), converted from the recorded form 1 config by the shared conversion in `lib/js-service-client`. Two further cases run the same config in form 1, and in form 2 with keys the Edge Agent does not know, so both must publish the recorded output too. A device on several connections has its own tests in `acs-edge/tests/lib/multiConnection.test.ts`: one case per row of the alive rule, and a manual clock in place of real time.

The move tests in `acs-service-setup/test/` (`rest-move.test.js`, `mqtt-move.test.js`, `udp-move.test.js` and `opcua-move.test.js`) check that service-setup's move turns the site in each folder's `site.json` into exactly the connections in its `moved.json`. The golden harness replays those moved connections through the drivers, so together the move tests and the harness show that a moved site publishes what it did before. The move tests run with the rest of the service-setup tests (`npm test` in `acs-service-setup`).

### Cluster test rig

The [cluster test rig](../../acs-edge/tests/rig/README.md) in `acs-edge/tests/rig` tests the same move on a development cluster. The rig runs mock OPC UA, HTTP, MQTT and UDP devices and puts Edge Agent connections that read them onto the cluster through ConfigDB. The rig then records what the Edge Agents publish and compares two recordings, such as one from before an upgrade and one from after. The rig's loader and remover only print what they would do until you add `--yes`. The [runbook](../../acs-edge/tests/rig/RUNBOOK.md) describes how the version 7 upgrade was tested with the rig. A rig [scenario](../../acs-edge/tests/rig/README.md#scenarios) checks each rig device through the whole stack: born with values, online in the Directory, on the UNS, read by i3X and held by the historian. The `two-connections` scenario stops each of a device's two OPC UA mocks in turn and checks that the device stays alive while the stopped connection's metrics go null and its alert is raised. The `derived-metrics` scenario checks the derived metrics that `load --derived` gives two rig devices, on the wire and in the Directory, the UNS, i3X and the historian.

A rig made from a site's real connection configs names real hosts, topics and devices, so keep those configs, the rig and its recordings outside the repository. Only the made-up examples in `acs-edge/tests/rig/examples/` belong in the repository. CI does not run the rig, but `acs-edge-tests.yaml` type-checks the rig's code.

## Documentation

The `docs.yaml` workflow checks the links in every Markdown file with [lychee](https://lychee.cli.rs). To run the same check as a pull request does, install lychee and run this from the repository root:

```sh
lychee --offline --include-fragments --hidden --extensions md \
  --root-dir "$PWD" \
  --exclude-path '(^|/)\.git/' --exclude-path '(^|/)node_modules/' \
  --exclude-path '(^|/)lib/erl-kerlberos/' --exclude-path '(^|/)acs-admin/i3x-explorer/' \
  -- .
```

`--offline` checks only links to files in the repository and the anchors in them. A weekly run of the same workflow also checks external links. `.lycheeignore` lists the URL patterns that are never checked, such as `example.com` placeholders.

## CI workflows

Every workflow below runs on pull requests, and `docs.yaml` also runs once a week. Most workflows run only when the pull request changes the paths listed. Only `lint` is a required check, so check the results of the others yourself before you ask for a review.

| Workflow | Pull requests into | Runs when these change | What it runs |
|---|---|---|---|
| `helm-lint.yml` (job `lint`, required) | `dev`, `main`, `testing/v4` | Anything | `helm lint ./deploy/` |
| `js-imports.yaml` | `dev`, `main`, `testing/v4` | Anything | `node mk/tools/check-imports.mjs lib/js-*` |
| `docs.yaml` | `dev`, `main`, `feature/**` | Any `*.md` file, `.lycheeignore` | lychee link check (offline), plus a weekly run with external links |
| `acs-admin-tests.yaml` | `dev`, `main`, `feature/**` | `acs-admin`, `lib/js-*`, `lib/edge-scout-schemas` | Admin and i3X Explorer Vitest suites |
| `acs-chart-values.yaml` | `dev`, `main`, `feature/**` | `deploy`, `acs-service-setup/lib/split-drivers.js` | `deploy/test/split-drivers-values.sh` on three Helm versions |
| `acs-configdb-tests.yaml` | `dev`, `main`, `feature/**` | `acs-configdb`, `lib/js-pg-client`, `acs-service-setup/lib/retired-drivers.js` | ConfigDB and pg-client tests against PostgreSQL 16 |
| `acs-directory-tests.yaml` | `dev`, `main`, `feature/**` | `acs-directory`, `lib/js-*` | Directory tests |
| `acs-edge-tests.yaml` | `dev`, `main`, `feature/**` | `acs-edge`, `lib/js-service-client`, `lib/js-edge-driver`, `lib/js-derived-metrics`, `lib/edge-scout-schemas`, the split-driver code and move fixtures in `acs-service-setup` | Edge Agent Jest suites and the test rig type check |
| `acs-files-tests.yaml` | `dev`, `main`, `feature/**` | `acs-files`, `lib/js-service-client`, `lib/js-service-api`, `lib/js-rx-client`, `lib/js-rx-util` | File service tests |
| `acs-i3x-tests.yaml` | `dev`, `main`, `feature/**` | `acs-i3x`, `lib/js-*` | i3X Jest suites, with the Kerberos headers and CMake for the native GSSAPI module |
| `acs-placement-watcher-tests.yaml` | `dev`, `main`, `feature/**` | `acs-placement-watcher`, `lib/js-service-client`, `lib/js-rx-client`, `lib/js-rx-util` | Placement watcher tests |
| `briefcase.yaml` | `dev`, `main` | `acs-briefcase` | Unit tests and the sample briefcase validators |
| `data-access-tests.yaml` | `dev`, `main` | `acs-data-access`, `lib/js-*` | Data Access Vitest suites |
| `edge-agent-chart.yaml` | `dev`, `main`, `feature/**` | `edge-helm-charts/charts/edge-agent`, `edge-helm-charts/test/edge-agent` | Edge Agent chart render comparison |
| `edge-js-drivers.yaml` | `dev`, `main`, `feature/**` | `edge-test`, `edge-sim`, `edge-ftp`, `edge-pathfindr`, `lib/js-edge-driver`, `lib/edge-scout-schemas` | Tests for each JavaScript driver, and ESLint for `edge-test` |
| `edge-opcua.yaml` | `dev`, `main`, `feature/**` | `edge-opcua`, `lib/rs-edge-driver`, the `acs-edge` package files | OPC UA driver integration tests |
| `elixir.yaml` | `dev`, `main` | `lib/ex-*`, `lib/erl-*`, `acs-ingest`, `lib/js-service-client/lib/uuids.js` | Format, compile, Credo and tests for each Elixir project |
| `js-edge-driver-tests.yaml` | `dev`, `main`, `feature/**` | `lib/js-edge-driver`, `lib/edge-scout-schemas` | ESLint and tests, with mosquitto |
| `js-derived-metrics-tests.yaml` | `dev`, `main`, `feature/**` | `lib/js-derived-metrics` | Derived metrics rule library tests, and its build |
| `js-service-client-tests.yaml` | `dev`, `main`, `feature/**` | `lib/js-service-client` | Service client library tests |
| `py-edge-driver.yaml` | `dev`, `main`, `feature/**` | `lib/py-edge-driver`, `lib/edge-scout-schemas` | Poetry and pytest, with mosquitto |
| `rust.yaml` | `dev`, `main`, `feature/**` | `lib/rs-*`, any `Cargo.toml`, `Cargo.lock` or `*.rs` file | `cargo fmt`, `cargo clippy` and `cargo test` in every Rust project |
| `scout-e2e.yaml` | `dev`, `main`, `feature/**` | The Edge Agent, the Rust and JavaScript drivers it uses, and the libraries they share | Edge Scout end-to-end test |
| `service-setup-tests.yaml` | `dev`, `main`, `feature/**` | `acs-service-setup`, `lib/js-service-client`, `lib/js-rx-client`, `lib/js-rx-util`, `deploy/values.yaml`, Edge Scout schemas and driver fixtures | service-setup tests |
| `split-driver-golden.yaml` | `dev`, `main`, `feature/**` | The Rust split drivers, `acs-edge`, the driver fixtures and the move fixtures | Golden-output harness for each Rust driver |

Each workflow also runs when its own file changes. The workflow files in [`.github/workflows`](../../.github/workflows) hold the exact path lists.

`release.yaml`, `publish.yml` and `js-lib.yaml` build and publish releases and do not run on pull requests. [Making a release](releasing.md) describes these workflows.

## Where to go next

- [Code style](code-style.md) for the conventions reviewers check.
- [Contributing](../../CONTRIBUTING.md) for the branch, commit and review rules.

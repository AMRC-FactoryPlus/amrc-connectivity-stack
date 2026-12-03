# Develop ACS

This tutorial takes you from a fresh clone of the AMRC Connectivity Stack (ACS) to a passing test run for one service and one driver, and then to an image of your change in a container registry you control. It is for anyone who wants to change ACS code. The branch, commit and review rules are in [Contributing](../../CONTRIBUTING.md).

ACS is a monorepo, so every central service, edge driver, shared library and the Helm chart live in this one repository, each in its own folder with its own build. You do not need to build all of ACS to work on one part of it. The steps below use the ConfigDB service (`acs-configdb`) and the reference test driver (`edge-test`) as examples, and the same pattern works for the other JavaScript components.

## What you need

| Tool | Version | Why |
|---|---|---|
| Git | Any recent version | To clone the repository and sign your commits |
| Node.js | 22 | The JavaScript service and driver images run on Node.js 22 |
| npm | 11.6.0 | The npm that ships with Node.js 22 crashes on the `file:` dependencies the services use. Step 3 installs 11.6.0. |
| Docker | With Buildx | To build images, and to run PostgreSQL for the database tests |
| GNU make | 4.0 or later | To build images with the shared Makefiles |
| PostgreSQL client (`psql`) | 16 | Only for the ConfigDB database tests |

> [!WARNING]
> macOS ships GNU make 3.81, which does not understand the `!=` assignments in `mk/acs.git.mk`. With it, `make` builds images with an empty tag, such as `ghcr.io/amrc-factoryplus/acs-configdb:`. Install a newer make (with Homebrew, `brew install make`, which installs it as `gmake`) and use that.

Other parts of ACS need more tools: Rust 1.99 for the Rust drivers, Elixir and Erlang (versions in each project's `.tool-versions`) for `acs-ingest` and `lib/ex-*`, Python 3.13 and Poetry 2 for `lib/py-edge-driver`, and a JDK with Maven for the Java components. [Testing](testing.md) lists what each one needs.

The [dev container](../../.devcontainer/README.md) has most of these tools in one place, if you use VS Code or the Dev Containers CLI. Read its README for the tools it leaves out.

## Step 1: get the code

If you do not have write access to the repository, [fork it on GitHub](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/fork) first and clone your fork instead.

```sh
git clone https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack.git
cd amrc-connectivity-stack
git switch -c ab/my-change
```

The clone checks out `dev`, the default branch, which is where all work goes. Name your branch with your initials and a short description, as in `ab/my-change`.

**Check:** `git branch --show-current` prints your branch name.

## Step 2: find your way around

| Path | What it holds |
|---|---|
| `acs-*/` | The central services and the images that run in the central cluster, such as `acs-configdb`, `acs-auth` and `acs-admin` (the Admin web UI). `acs-edge` is the Edge Agent. |
| `edge-*/` | The edge drivers, one folder per protocol, such as `edge-modbus` and `edge-opcua`, plus `edge-test` and `edge-test-rs`, the reference drivers for JavaScript and Rust. `edge-helm-charts/` holds the charts that run on edge clusters. |
| `lib/` | Shared libraries in JavaScript, Python, Rust, Java, Elixir and Erlang. [Libraries](libraries.md) lists them. |
| `deploy/` | The ACS Helm chart. |
| `mk/` | The shared Makefile fragments every component Makefile includes. [The Makefile reference](../../mk/README.md) explains them. |
| `docs/` | The documentation. |
| `.github/workflows/` | The CI workflows. [Testing](testing.md) lists what each one runs. |

The JavaScript services use the shared libraries through `file:` dependencies in their `package.json`, for example `"@amrc-factoryplus/service-client": "file:../lib/js-service-client"`. Most of the JavaScript libraries have no build step of their own, so npm installs them with the service that uses them.

## Step 3: install npm 11.6.0

```sh
npm install -g npm@11.6.0
```

**Check:** `npm --version` prints `11.6.0`.

## Step 4: run the ConfigDB tests

```sh
cd acs-configdb
npm install --no-save --install-links
npm test
```

`--install-links` copies each `lib/js-*` library ConfigDB uses into its `node_modules` and installs the library's own dependencies, which is what the Docker build does. `--no-save` stops npm writing a `package-lock.json` into the folder, because ConfigDB does not track one and an untracked file would stop the image build in step 6. This is the install that `make setup` runs. If you change a library later, run the same install again to copy the change in.

The service client has an optional native module that needs the Kerberos development headers (`libkrb5-dev` on Debian and Ubuntu). The tests do not use it, so if you do not have the headers, run `npm install --no-save --install-links --omit=optional` instead.

**Check:** the summary at the end of the test output reports no failures, and three suites are skipped with the message "set PGHOST etc. to a migrated ConfigDB database".

### Run the database tests

The three skipped suites need a PostgreSQL database with the ConfigDB schema. Start PostgreSQL 16 in Docker, still in `acs-configdb`:

```sh
docker run -d --name configdb-pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:16
```

**Check:** `docker exec configdb-pg pg_isready -U postgres` prints `accepting connections`. If it does not yet, wait a few seconds and run it again.

Create the database and run the migrations, then run the tests against it:

```sh
export PGHOST=localhost PGUSER=postgres PGPASSWORD=pw
(cd sql && SRV_DATABASE=configdb SRV_USER=configdb psql -d postgres -q -f migrate.sql)
PGDATABASE=configdb npm test
```

**Check:** the summary reports no failures and nothing skipped.

Remove the database container when you have finished:

```sh
docker rm -f configdb-pg
```

## Step 5: run a driver's tests

`edge-test` is the reference JavaScript driver. It uses the driver library in `lib/js-edge-driver`.

```sh
cd ../edge-test
npm ci --install-links
npm test
npx eslint bin lib test
```

**Check:** the tests report no failures and ESLint prints nothing.

To build the driver's image on your machine without pushing it anywhere, run Docker directly. The component Dockerfiles reach the shared libraries through a build context named `lib`, so pass the `lib` folder as that context:

```sh
docker buildx build --build-context lib=../lib -t edge-test:dev --load .
```

**Check:** `docker image ls edge-test` lists the `dev` tag.

## Step 6: build and push a service image

The shared Makefiles build an image and push it in one step, so you need a registry you can push to. Go back to the repository root and create a file called `config.mk`, which Git ignores:

```make
registry=registry.example.com/my-org
base_version=v4.1.0
suffix=-ab1
```

- `registry` replaces the default, `ghcr.io/amrc-factoryplus`, which only the ACS release workflow can push to.
- `base_version` is the version of the ACS base images that the JavaScript and PostgreSQL service Dockerfiles build from. Without it, the build asks for base images tagged with the latest ACS release, which do not exist. `v4.1.0` is the value of `BASE_JS_VERSION` at the top of `.github/workflows/publish.yml` in ACS 7.12.0, so check that file for the current value. Elixir services use `BASE_EX_VERSION` instead, which you set in the service's own `config.mk` (see [the Makefile reference](../../mk/README.md#settings)).
- `suffix` is added to the image tag, which is otherwise the latest Git tag, so your image does not look like a release.

Commit your change first, because the build refuses to run when the component's folder has uncommitted changes. The build also runs ESLint, which needs the dependencies you installed in step 4. Then sign in to your registry and run the build (use `gmake` on macOS):

```sh
docker login registry.example.com
make -n -C acs-configdb
make -C acs-configdb
```

`make -n` prints the commands without running them, so you can check the image name before anything is pushed. The real build runs ESLint, then `docker buildx build --push`.

**Check:** the `docker buildx build` line in the `make -n` output has `-t "registry.example.com/my-org/acs-configdb:v7.12.0-ab1"`, where the version is the latest tag in your clone, and after the real build your registry has that image.

## Step 7: try your image on a test cluster

To run your image in a test installation of ACS, override that component's image in your Helm values. The `image` section of each ACS component in the chart accepts `registry`, `tag` and `pullPolicy`:

```yaml
configdb:
  image:
    registry: registry.example.com/my-org
    tag: v7.12.0-ab1
    pullPolicy: Always
```

Apply it with a `helm upgrade` that uses the same chart version the cluster already runs and your full values file, as [Upgrade ACS](../guides/operate/upgrade.md) describes. If your registry needs credentials, list a pull secret in `acs.imagePullSecrets`.

After that, `make deploy` in a component folder rebuilds and pushes the image, restarts the component's Deployment and follows its logs. It works in components whose Makefile sets `k8s.deployment` (ConfigDB's is `configdb`), and uses your current `kubectl` context. Set `k8s.namespace` to the namespace ACS runs in:

```sh
make -C acs-configdb deploy k8s.namespace=my-namespace
```

> [!WARNING]
> Only do this on a cluster you use for testing. `make deploy` restarts the component straight away.

## Step 8: open a pull request

Push your branch and open a pull request against `dev`. The pull request template asks what the change does and why, how to test it, and what the release notes should say. Before you open it, read [Contributing](../../CONTRIBUTING.md), which covers signed commits, the review rules and the checks that must pass.

## Where to go next

- [Testing ACS](testing.md): test commands for every language and the CI workflow list.
- [Code style](code-style.md): the conventions reviewers check.
- [Writing docs](writing-docs.md): the voice and structure rules for docs and READMEs.
- [Shared libraries](libraries.md): what each shared library does.
- [Writing a driver](writing-a-driver.md) and [Writing a Rust driver](rust-drivers.md).
- [Driver-supplied configuration UIs](driver-custom-ui.md) and [Edge Scout for driver authors](edge-scout-for-drivers.md): optional driver features.
- [Writing a central service](writing-a-service.md).
- [ACS Makefiles](../../mk/README.md): every target and `config.mk` variable.
- [Making a release](releasing.md): how changes on `dev` become a release.
- [Design records](../design/README.md): the reasoning behind past design decisions.

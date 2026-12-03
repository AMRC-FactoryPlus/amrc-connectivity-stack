# ACS base images

The ACS base images are the container images that the ACS JavaScript, PostgreSQL-backed and Elixir services build from and run on. A change to a base image changes what every service image built on it contains.

| | |
|---|---|
| Type | Tool (base images) |
| Status | Stable |
| Language | Dockerfiles |
| Image | `ghcr.io/amrc-factoryplus/acs-base-<kind>`, six images listed below |
| Helm values key | None. The images are not deployed on their own |
| Factory+ service | None |

## What the base images provide

Each service image is built in two stages. The build stage has compilers and development headers, and the smaller run stage has only what the service needs at run time. The base images supply both stages, so the services share one set of system packages and one place to update them.

| Image | Built from | What it adds |
|---|---|---|
| `acs-base-js-build` | `node:22-alpine` | Compilers, Python and the Kerberos and libedit development headers, which the native GSSAPI module needs, and npm 11.6.0 |
| `acs-base-js-run` | `node:22-alpine` | The Kerberos libraries and `k5start`, which the services use to keep a Kerberos ticket from their keytab |
| `acs-base-pg-build` | `acs-base-js-build` | The PostgreSQL 16.1 client programs and libraries, such as `psql` and `libpq`, built from source with GSSAPI support because the Alpine package has none |
| `acs-base-pg-run` | `acs-base-js-run` | The PostgreSQL programs and libraries from `acs-base-pg-build`, so a service can connect to PostgreSQL with Kerberos and its `db-init` container can run `psql` |
| `acs-base-ex-build` | `hexpm/elixir:1.20.5-erlang-29.1.2-alpine-3.24.4` | Hex and rebar3 |
| `acs-base-ex-run` | `alpine:3.24.4` | Only the libraries the Erlang runtime needs. There is no `k5start`, because the Elixir services sign in to Kerberos themselves |

Services whose database needs `psql`, such as the ConfigDB, Auth and the Directory, use the `pg` pair. Most other JavaScript services use the `js` pair, and the Elixir service (`acs-ingest`) uses the `ex` pair.

The Elixir and Alpine versions in `Dockerfile.ex-build`, the Alpine version in `Dockerfile.ex-run` and the versions in each Elixir project's `.tool-versions` must match, so change all of them together.

## Configuration

The base images have their own version numbers, separate from ACS releases. The versions in use are set in `.github/workflows/publish.yml`:

| Variable | Value in ACS 7.12.0 | Images |
|---|---|---|
| `BASE_JS_VERSION` | `v4.1.0` | `js-build`, `js-run`, `pg-build` and `pg-run` |
| `BASE_EX_VERSION` | `v1.0.0` | `ex-build` and `ex-run` |

On every release build, CI checks whether the base images for those versions already exist in the registry and builds only the missing ones. CI therefore does not build a change to a base image Dockerfile until you raise the matching version in `publish.yml`. The `js` and `ex` images are built for `linux/amd64` and `linux/arm64`, and the `pg` images for `linux/amd64` only.

Each service's `Dockerfile` takes the base image version as the `base_version` build argument, and CI passes the version from `publish.yml`.

## Interfaces

- Images: the six images above, at `ghcr.io/amrc-factoryplus/acs-base-<kind>:<version>`.
- Build argument: service `Dockerfile`s start with `ARG base_version` and `FROM ${base_prefix}-js-build:${base_version}` (or `pg` or `ex`).

## Develop

To build a service image on your machine, tell `make` which base image version to use. `mk/acs.js.mk` and `mk/acs.ex.mk` default `base_version` to the latest Git tag of the repository, such as `v7.12.0`, and the default does not work because no base image has that tag. Put the line below in a `config.mk` in the repository root:

```make
base_version=v4.1.0
```

For an Elixir service, put `base_version=v1.0.0` in a `config.mk` in that service's own folder, which overrides the root one. [Makefile fragments](../mk/README.md) explains `config.mk` and the other `make` settings.

To build the base images themselves, run `make` in this folder. `make` builds all six and pushes them to `ghcr.io/amrc-factoryplus`, tagged with the latest Git tag unless you set `version`. Only maintainers can push to that registry, so set `registry` to your own registry and `version` to the version you want:

```sh
cd acs-base-images
make registry=registry.example.com/my-org version=v4.2.0-test
```

To change a base image for a release, edit its Dockerfile and raise `BASE_JS_VERSION` or `BASE_EX_VERSION` in `publish.yml` in the same pull request. CI then builds the new image.

## Test

The base images have no tests of their own. Before you raise the version, build a service on the new base image and run its tests, for example the ConfigDB tests in [Develop ACS](../docs/development/README.md).

## Related

- [Release ACS](../docs/development/releasing.md)

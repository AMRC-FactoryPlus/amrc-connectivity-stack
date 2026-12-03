# ACS Makefiles

The `mk` folder holds the Makefile fragments that every component Makefile in the AMRC Connectivity Stack (ACS) includes. The fragments provide the targets and settings you use to build images on your own machine and try a change on a test cluster. For a first walk through building an image, follow the [contributor tutorial](../docs/development/README.md).

Releases are not built with these Makefiles. The GitHub Actions workflow `.github/workflows/publish.yml` builds and publishes every release image, so the Makefiles need to work only for local development.

## What you need

- GNU make 4.0 or later, or another make that supports POSIX `!=` assignments. macOS ships GNU make 3.81, which does not support `!=`. Under GNU make 3.81 the image tag comes out empty, so install a newer make on macOS (Homebrew installs it as `gmake`).
- Docker with Buildx, because image builds use `docker buildx build` with a named build context.
- Git, because image tags come from `git describe`.
- For some targets: `kubectl` (the deploy targets), `helm` (the `deploy` chart), `crane` (components that set `flatten`), a JDK and Maven (the Java libraries, `acs-mqtt` and `acs-metadb`), and Elixir (`setup` and `lint` in `acs-ingest`).

## Running a target

Run `make TARGET` in a component folder, or `make -C FOLDER TARGET` from anywhere. Add `-n` to print the commands without running them, which is a safe way to check an image name before anything is built or pushed.

Running `make` with no target runs `all`.

## Targets

| Target | Available in | What it does |
|---|---|---|
| `all` | Every component | The default. In an image component it runs `build`. In `lib` it builds the Java libraries. In `deploy` it packages and pushes the Helm chart. |
| `build` | Image components | Checks the component's folder has no uncommitted changes, then runs `docker buildx build --push` for `${platform}` with the tag `${image}` and the build context `lib=../lib`. **It always pushes.** In JavaScript components it runs `lint` first. If the Makefile sets `flatten`, it then runs `crane flatten` on the pushed image. |
| `pull` | Image components | Pulls `${image}`. Because `build` pushes the image, use this to get a copy in your local Docker image store. |
| `run` | Image components | Pulls `${image}` and starts `/bin/sh` in it. It does not build. |
| `setup` | JavaScript and Elixir components | JavaScript: `npm install --no-save --install-links`. Elixir: `mix deps.get`. |
| `lint` | JavaScript components that set `eslint`, Elixir components, `deploy` | JavaScript: `npx eslint` over the folders in `eslint`. Elixir: `mix format --check-formatted`, `mix compile --warnings-as-errors` and `mix credo`. `deploy`: `helm lint .`. |
| `update` | JavaScript components | Runs `npm update` and commits the result. Needs a clean folder. |
| `dev` | JavaScript components | Starts a shell in the base build image (`${base_image}:${base_version}`) with the folder mounted at `/local` and your `~/.npmrc` mounted. |
| `deploy` | Components whose Makefile sets `k8s.deployment` | Runs `all`, then `restart`, then `logs`. In other components it fails. |
| `restart` | As `deploy` | `kubectl rollout restart` on the Deployment, then waits for the rollout. |
| `logs` | As `deploy` | Follows the Deployment's logs from the last 5 minutes, for the container named in `k8s.container` or the default container. |
| `alllogs` | As `deploy` | Follows the logs of every container in the Deployment. |
| `down` | As `deploy` | Scales the Deployment to 0 replicas. |
| `up` | As `deploy` | Scales the Deployment to `k8s.replicas` (default 1) and waits for the rollout. |
| `clean` | Every component | Does nothing unless the component defines it. Java components remove `target`, `lib` removes its local Maven repository (`lib/mvn`) and `deploy` removes packaged charts. |
| `amend` | Image components, the root and `lib` | Runs `git commit --amend -C HEAD -a`, which adds every change to tracked files to the last commit and keeps its message. |

`deploy` and the targets after `deploy` in the table run `kubectl` with your current context, plus `-n ${k8s.namespace}` and `--kubeconfig=${k8s.kubeconfig}` when those are set. A new image reaches the cluster on `restart` only if the Deployment uses your image and pulls it again, so set the component's `image.registry`, `image.tag` and `image.pullPolicy: Always` in your Helm values first. The [contributor tutorial](../docs/development/README.md#step-7-try-your-image-on-a-test-cluster) shows how.

### The top-level Makefile

`make` in the repository root runs `all` in each folder listed in the top-level `Makefile`, with `lib` first, so it builds and pushes every listed image. `setup`, `lint` and `clean` recurse the same way. `all`, `setup` and `lint` first check that the whole repository has no uncommitted changes.

The list does not include every component. `acs-base-images`, `acs-openmetadata`, `acs-opensearch`, `edge-ads`, `edge-openprotocol`, `edge-rtde` and the Rust drivers (`edge-focas`, `edge-mqtt`, `edge-opcua`, `edge-rest`, `edge-test-rs` and `edge-udp`) have Makefiles but are built only when you run `make` in their own folder.

The recursion runs one folder at a time. To run several folders at once, set `SUBDIRS_PARALLEL` in the environment:

| Variable | Default | Meaning |
|---|---|---|
| `SUBDIRS_PARALLEL` | Not set (one at a time) | A number of folders to build at once, or `auto` for the number of CPUs. |
| `SUBDIRS_SERIAL_FIRST` | `lib` | The folder built on its own before the others start. |
| `SUBDIRS_LOG_DIR` | `build-logs` | Where each folder's output goes in parallel mode, as `<folder>.log`. |

In parallel mode each folder prints a PASS or FAIL line when it finishes, and a summary follows at the end.

## Settings

Every Makefile reads `config.mk` in the repository root, then `config.mk` in its own folder, so a setting in a component's `config.mk` wins. Git ignores both files. Each line is `variable=value` with no quoting, and the value runs to the end of the line. You can also set any variable on the command line, as in `make -C acs-configdb suffix=-test`.

| Variable | Default | Meaning |
|---|---|---|
| `registry` | `ghcr.io/amrc-factoryplus` | The registry and path images are pushed to. Set it to a registry you can push to, because only the release workflow can push to the default. |
| `version` | The latest Git tag (`git describe --tags --abbrev=0`) | The version part of the image tag. |
| `suffix` | Empty | Added to the end of the version, for example `-test`, so a local image does not look like a release. |
| `base_version` | The latest Git tag | The tag of the ACS base images that JavaScript, PostgreSQL and Elixir services build from. The default does not work, because the base images have their own versions. Set it to `BASE_JS_VERSION` from `.github/workflows/publish.yml` (`v4.1.0` in ACS 7.12.0) for JavaScript and PostgreSQL services, and to `BASE_EX_VERSION` (`v1.0.0` in ACS 7.12.0) for Elixir services. Because the two differ, set the Elixir value in the Elixir component's own `config.mk`. |
| `base_image` | `ghcr.io/amrc-factoryplus/acs-base-js-build` | The image `make dev` starts. |
| `platform` | `linux/amd64` (`linux/amd64,linux/arm64` in `acs-edge`) | The platforms Buildx builds for. Set `linux/amd64` to save time on a multi-platform component. |
| `acs_npm` | Not set | Another npm registry for `@amrc-factoryplus` packages, passed to the Docker build as the `acs_npm` build argument. |
| `git.allow_dirty` | Not set | Set it (to anything) to build with uncommitted changes in the folder. |
| `git.pull` | Not set | Set it (to anything) to run `git pull --ff-only` before building. |
| `helm.version` | `${version}${suffix}` without its leading `v` | `deploy` only: the chart version to package. The `deploy` folder does not read the version from Git, so set `helm.version` (or `version`) when you package the chart there. |
| `k8s.namespace` | Not set | The namespace for the deploy targets. |
| `k8s.kubeconfig` | Not set | A kubeconfig file for the deploy targets. |
| `k8s.container` | Not set | The container `logs` follows, in a Deployment with more than one. |
| `k8s.replicas` | `1` | The replica count `up` scales to. |
| `kubectl` | `kubectl` | The `kubectl` command to run. |
| `JAVA_HOME`, `M2_HOME`, `MVN` | `/usr`, `/usr`, `${M2_HOME}/bin/mvn` | Java and Maven locations for the Java components. The defaults suit Linux package installs, so set them on other systems. |

The image name is `${registry}/${repo}:${version}${suffix}`. The top-level `Makefile` also mentions a `tag` setting. The fragments set `tag` from `version` and `suffix` after they read `config.mk`, so a `tag` line in `config.mk` has no effect. Set `version` and `suffix` instead, or pass `tag=...` on the command line, which does override `tag`.

## Writing a component Makefile

A component Makefile sets `top` and includes `acs.init.mk` first, then sets its variables, then includes the fragment for its kind of build. `acs-placement-watcher/Makefile`, a JavaScript service, looks like this:

```make
top=..
include ${top}/mk/acs.init.mk

repo?=acs-placement-watcher
k8s.deployment?=placement-watcher

eslint=	bin lib

include ${mk}/acs.js.mk
```

- `top` is the relative path to the repository root. `acs.init.mk` sets `mk` to this folder and reads the `config.mk` files.
- `repo` is the image repository name. Use `?=` so a `config.mk` can change it.
- `k8s.deployment` is the name of the component's Deployment in the ACS chart, which turns on the deploy targets. Leave it out when the Deployment has no fixed name, as in `acs-edge`.
- `eslint` lists the folders `lint` checks.

Include the fragment that matches the component:

| Fragment | Use it for | What it adds |
|---|---|---|
| `acs.js.mk` | JavaScript services and drivers | `setup`, `lint`, `update`, `dev` and the `base_version` build argument, then everything in `acs.docker.mk` |
| `acs.ex.mk` | Elixir services (`acs-ingest`) | `setup`, `lint` and the `base_version` build argument, then everything in `acs.docker.mk` |
| `acs.docker.mk` | Any other image, such as a Rust driver (`edge-test-rs`) | `build`, `pull`, `run`, and includes `acs.git.mk`, `acs.k8s.mk` and `acs.oci.mk` |
| `acs.mvn.mk` | Java builds, with `acs.docker.mk` for an image | The `${mvn}` command and a `clean` that removes `target` |
| `acs.subdirs.mk` | Folders that hold other components (the root and `lib`) | `all`, `setup`, `lint` and `clean` run in each folder in `subdirs` |

Every Makefile includes `acs.init.mk` itself, for the settings and the empty default targets. The fragments above include the rest: `acs.git.mk` (the version from Git, the clean-folder check and `amend`), `acs.k8s.mk` (the deploy targets) and `acs.oci.mk` (the image name). `tools/recurse` runs the recursion for `acs.subdirs.mk`. `tools/check-imports.mjs` checks that each `lib/js-*` library declares every package it imports, as [Testing](../docs/development/testing.md#check-the-library-imports) describes.

A new component that CI should build also needs an entry in `.github/workflows/publish.yml`. If `make` in the root should build the component, add it to the top-level `Makefile` too.

The Makefiles are kept close to POSIX and compatible with [GNU make](https://www.gnu.org/software/make/manual/make.html) and [PDP make](https://frippery.org/make/), so keep them that way when you change them.

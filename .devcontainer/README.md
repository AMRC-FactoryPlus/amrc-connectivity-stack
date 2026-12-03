# Dev container

This folder defines a development container for working on the AMRC Connectivity Stack (ACS) in VS Code or with the Dev Containers CLI. It is for contributors who want most of the build tools in one place without installing them on their own machine. The [contributor tutorial](../docs/development/README.md) covers the same work without the container.

## Tools in the dev container

The container is based on `mcr.microsoft.com/devcontainers/javascript-node:22-bookworm` and adds:

- Node.js 22, the version the JavaScript images run on.
- Docker (Docker-in-Docker), so you can build images and run the `make` targets that call Docker.
- `kubectl` and `helm`.
- Python 3.11.
- Rust, the latest stable release.
- A JDK 17 and Maven, Kerberos client tools and headers (`libkrb5-dev`, `krb5-user`) and `build-essential`, installed when the container is first created.
- The GitHub CLI and zsh.
- The Claude Code CLI. The container sets `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.

Some of these differ from what CI uses, so check them before you rely on the container for a component:

| Tool | In the container | What CI and the images use |
|---|---|---|
| npm | The version that ships with the Node.js 22 image | 11.6.0. Run `npm install -g npm@11.6.0`, because older npm crashes on the `file:` dependencies the services use. |
| Python | 3.11 | 3.13. `lib/py-edge-driver` needs 3.13 or later, so it does not install in the container. |
| Rust | Latest stable | 1.99. Run `rustup toolchain install 1.99` and set `RUSTUP_TOOLCHAIN=1.99` to match CI. |
| Elixir and Erlang | Not installed | The versions in each project's `.tool-versions`. `acs-ingest`, `lib/ex-*` and `lib/erl-kerlberos` need them. |
| JDK | 17 | CI builds the Java libraries, `acs-mqtt` and `acs-metadb` with JDK 25 and a Java 17 target. |

## Start the container

1. Open the repository in VS Code and run **Dev Containers: Reopen in Container**, or from the command line in the repository root:

   ```sh
   devcontainer up --workspace-folder .
   ```

2. The first start runs `onCreateCommand`, which installs the Kerberos packages, build tools, JDK and Maven with `apt-get`.
3. Install npm 11.6.0 and each component's dependencies before you work on it. The container does not install any. For a JavaScript service, run this in its folder:

   ```sh
   npm install -g npm@11.6.0
   npm install --no-save --install-links
   ```

   This is the install that `make setup` runs in the folder. `--no-save` stops npm writing a `package-lock.json` into a folder that does not track one, which would make the image build refuse to run. [Testing](../docs/development/testing.md) explains the install options.

## Use your kubeconfig (optional)

By default `kubectl` and `helm` in the container have no cluster contexts, because their config file, `/home/node/.kube/config`, is empty. To use a cluster from inside the container, give the container one kubeconfig file from your machine.

`devcontainer.json` mounts the file named by the `KUBE_HOST_DIR` environment variable, read from the environment of the program that starts the container (`${localEnv:KUBE_HOST_DIR}`), at `/home/node/.kube/config`. If the variable is not set, it mounts `/dev/null`, so the container still starts. Set it in the shell you start VS Code or `devcontainer up` from:

```sh
export KUBE_HOST_DIR="$HOME/.kube/config"
devcontainer up --workspace-folder .
```

`devcontainer.env.example` documents the same variable, as a template for a `devcontainer.env` file that Git ignores.

- `KUBE_HOST_DIR` must name a single file, not a folder. To use contexts from several files, merge them on your machine first, for example with `KUBECONFIG=a:b kubectl config view --flatten > merged`, and point `KUBE_HOST_DIR` at the result.
- To keep some contexts out of the container, point it at a separate file that holds only the contexts you want.
- Contexts that sign in through a cloud plugin (`gcloud`, `aws`, `az` and similar) need that plugin installed in the container too, because the mount shares only the file.

## Forwarded ports

The container forwards port 3000, the usual port for a Node.js service API, and port 5173, the Vite development server for `acs-admin`. Forward others in VS Code as you need them.

# ACS Git server

The Git server (`acs-git`) is the Factory+ service that hosts the Git repositories ACS uses to deploy to edge clusters, with sign-in and permissions from Factory+. [Git server](../docs/services/git-server.md) shows how to clone, mirror and grant access to the repositories.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-git` |
| Helm values key | `git` in `deploy/values.yaml` |
| Factory+ service | `Git` (`7adf4db0-2e7b-4a68-ab9d-376f4c5ce14b`) |

## What the Git server does

Edge clusters deploy with Flux, which reads what to run from Git repositories. Many edge clusters cannot reach the internet, so ACS runs its own Git server on the central cluster. The Git server holds `shared/helm`, the edge Helm charts that service setup commits on every install and upgrade. The server also holds one `cluster/<name>` repository of Flux manifests for each edge cluster, which the Cluster Manager creates.

The server runs Git's own `git-http-backend` as a CGI program behind an Express app, so any Git client can clone and push over HTTP. The server finds each repository and checks each request through Factory+:

- A repository is a ConfigDB object of the Git repository class (`d25f2afc-1ab8-4d27-b51b-d02314624e3e`), with an entry in the Git repository configuration application (`38d62a93-b6b4-4f63-bad4-d433e3eaff29`). The entry's `path`, such as `shared/helm`, gives the repository its address.
- A clone or fetch needs the `Pull` permission on the repository, and a push needs `Push`. Grants on a repository group (class `b03d4dfe-7e78-4252-8e62-af594cf316c9`) cover every repository in it.
- A repository with a configuration entry and no storage yet is created, empty, on first access.

The server also has these features:

- Mirroring: a configuration entry's `pull` property names an external repository and branch to copy into a branch here, on an interval (one hour by default). Credentials for a private repository come from Kubernetes Secrets mounted at `/git-secrets` (`lib/auto-pull.js`).
- Hooks: a configuration entry's `hooks` property names a hook to run when a branch moves. The one hook, `schemas`, loads the metric schemas in the branch into the ConfigDB (`lib/hooks/schemas.js`).
- Status: the server tracks the latest commit of every branch of every repository. The server publishes these commits in the birth of its Sparkplug node (`<acs.organisation>-Service-Core/Git`) and through change-notify, so a client can see when a branch moves.

The server keeps repository data on the `git-storage` PersistentVolumeClaim (2Gi). The claim has the `helm.sh/resource-policy: keep` annotation, so uninstalling the chart leaves the claim in place. Deleting a repository's configuration entry does not delete the repository's storage.

## Configuration

| Helm value | Default | Meaning |
|---|---|---|
| `git.enabled` | `true` | Deploy the Git server. Edge deployments need the Git server |
| `git.image.repository` | `acs-git` | The image to run. The registry and tag follow the chart-wide `acs` settings unless you set `git.image.registry` or `git.image.tag` |
| `git.verbosity` | `"ALL,!service,!token"` | Debug log tags, passed as `VERBOSE` |
| `git.mqttWatchdogTimeout` | `300` | Seconds with no MQTT connection and no attempt to connect, after which the Git server exits and Kubernetes restarts the pod. `0` turns the check off |
| `git.credentialsSecrets` | Not set | A list of Secret names to mount at `/git-secrets` for mirroring private repositories. The key is not in `deploy/values.yaml`, and [Mirror a private repository](../docs/services/git-server.md#mirror-a-private-repository) shows how to use the key |

The size of the storage claim is fixed at 2Gi in `deploy/templates/git/git.yaml`, and no Helm value changes the size.

The chart sets the service's environment in the same file. Besides the standard settings every ACS service reads (`REALM`, `HOSTNAME`, `SERVER_KEYTAB`, `PORT`, `DIRECTORY_URL`, `VERBOSE`), the Git server reads these:

| Variable | Meaning |
|---|---|
| `DATA_DIR` | Where the storage claim is mounted. The repositories are in `repo/` under it, one directory per repository UUID |
| `DATA_CHANGED_FIFO` | A named pipe that Git's `post-update` hook writes to after a push, so the server sees the change at once |
| `GIT_EXEC_PATH` | Where the image's Git keeps `git-http-backend` |
| `HTTP_API_URL` | The external URL, `git.<baseUrl>`, used in the Sparkplug birth |
| `SECRETS_DIR` | Where the mirroring credentials are mounted |
| `MQTT_WATCHDOG_TIMEOUT` | From `git.mqttWatchdogTimeout` |

Before the server starts, these init containers run in order:

1. `wait-for-kdc` waits for the KDC.
2. `chown-storage` gives the storage to the server's user.
3. `init-data` creates the `repo/` directory and the named pipe.

## Interfaces

- Git over HTTP: `/git/<group>/<name>` addresses a repository by path and `/uuid/<UUID>` by its object UUID. The server accepts a Factory+ user name and password, a Kerberos ticket, or a Keycloak access token when Keycloak is on.
- HTTP, `/v1/status` and `/v1/status/<UUID>`: the branches and commits of every repository, or of one.
- HTTP, `/v1/storage`: `GET` lists the repository directories in storage and `DELETE /v1/storage/<UUID>` removes one for good. Both need the `Manage_Storage` permission with a wildcard target.
- WebSocket, `/notify/v2`: change notification for both `/v1/status` paths (`lib/notify.js`).
- MQTT: a Sparkplug node whose birth lists every repository and the commit of each branch (`lib/sparkplug.js`). [MQTT interface](../docs/services/git-server.md#mqtt-interface) lists the metrics.
- ConfigDB: the server reads the Git repository configuration application and the repository classes, and the `schemas` hook writes metric schemas.
- Grants: the permissions are in `lib/uuids.js` (`Git.Perm`): `Pull`, `Push` and `Manage_Storage`, which the server checks, and `Create` and `Delete`, which are defined but not checked. [Git server permissions](../docs/services/git-server.md#permissions) explains which one each action needs.

## Develop

[Develop ACS](../docs/development/README.md) covers the shared setup: Node.js, npm 11.6.0 and installing a service with `npm install --install-links`. The image builds from `Dockerfile` on the ACS base images, adds Git, and installs `hooks/post-update` as the hook every repository uses. The `make` targets come from `mk/acs.js.mk`.

## Test

The Git server has no automated tests, and `npm test` only prints an error. Test a change by deploying it to a development install and cloning, pushing and mirroring a repository.

## Related

- [Manage edge deployments](../docs/guides/edge/manage-edge-deployments.md)
- [Edge clusters](../docs/concepts/edge-clusters.md)
- [Change-notify API (notify v2)](../docs/reference/notify-v2.md)

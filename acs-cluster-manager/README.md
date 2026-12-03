# Cluster Manager

The Cluster Manager is the central side of ACS edge management. The service sets up each edge cluster's Git repository and accounts, serves the bootstrap script, issues enrolment tokens, seals secrets, and deletes nodes and clusters. To add an edge cluster, follow [Add an edge cluster](../docs/guides/edge/add-an-edge-cluster.md). The [Edge management reference](../docs/reference/edge-management.md#cluster-manager-http-api) documents the HTTP API.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-cluster-manager` |
| Helm values key | `clusterManager` in `deploy/values.yaml` (on by default) |
| Factory+ service | `Cluster manager` (`2706aa43-a826-441e-9cec-cd3d4ce623c2`) |

## What the Cluster Manager does

An edge cluster starts as an `Edge cluster configuration` entry in ConfigDB, which the Admin or the [Gateway Depot](../acs-gateway-depot/README.md) writes. The Cluster Manager watches those entries. For each new or changed cluster, the Cluster Manager:

1. Writes the cluster's Sparkplug group.
2. Creates the `op1flux/<cluster>` and `op1krbkeys/<cluster>` accounts.
3. Creates the cluster's repository on the [Git server](../docs/services/git-server.md) and commits the generated Flux manifests into it.
4. Marks the cluster `ready`.

Once the cluster is `ready`, the Cluster Manager serves a bootstrap script for the cluster. A person (or the Gateway Depot) runs the script on the edge cluster to install Flux and join the cluster to ACS. [Edge clusters](../docs/concepts/edge-clusters.md) explains the whole process.

After setup, the Cluster Manager goes on serving the cluster:

- Enrolment tokens let the bootstrap script join a cluster without an administrator's password. A token is the password of a short-lived Kerberos principal, `op1enrol/<cluster>`, which the Cluster Manager creates with `kadmin` (`lib/enrol.js`). The KDC's ACL (`deploy/templates/identity/kdc.yaml`) lets that principal create keys for the cluster's own accounts and nothing else.
- When a person types a password into a connection, the Admin sends the password to the Cluster Manager to be sealed. The Cluster Manager encrypts the password with `kubeseal` and the cluster's public certificate, and commits the SealedSecret to the cluster's repository (`lib/secrets.js`, `lib/kubeseal.js`).
- The Cluster Manager deletes nodes and clusters on request, in an order that tolerates being stopped part way and run again (`lib/node-delete.js`, `lib/cluster-delete.js`).

The Cluster Manager also pins the Flux version for edge clusters (`FLUX_VERSION` in `lib/actions.js`), and sets a cluster up again when the cluster's recorded Flux version differs.

The code is in these files:

| File | Does |
|---|---|
| `bin/edge-deployment.js` | Entry point |
| `lib/app.js` | Builds the collaborators and the `WebAPI` from the environment |
| `lib/clusters.js` | Watches cluster configs and status, and runs the actions for each cluster in order |
| `lib/actions.js` | The `Update` and `Delete` actions that set a cluster up or take it apart |
| `lib/edge-deploy.js` | The HTTP routes under `/v1` |
| `lib/checkout.js`, `lib/git-http.js` | Git checkouts of the cluster repositories, with a timeout and retries |
| `lib/manifests.js`, `lib/krbkeys.js` | The Flux and `KerberosKey` manifests written to each cluster repository |
| `lib/enrol.js` | Enrolment tokens |
| `lib/secrets.js`, `lib/kubeseal.js` | Sealed secrets |
| `lib/node-delete.js`, `lib/cluster-delete.js` | Node and cluster deletes |
| `lib/uuids.js` | The UUIDs the service uses |

## Configuration

The chart templates are in `deploy/templates/cluster-manager/`. The Helm values are `clusterManager.enabled`, `clusterManager.image` and `clusterManager.verbosity` (debug log tags, default `ALL,!service,!token`).

The service reads these environment variables (`lib/app.js`):

| Variable | Set by the chart to | Meaning |
|---|---|---|
| `REALM` | `identity.realm` | The Kerberos realm, used for principal names and `kadmin` |
| `CLIENT_KEYTAB`, `SERVER_KEYTAB` | `/keytabs/client`, `/keytabs/server` | Keytabs for `sv1clustermanager` and the service's `HTTP/` principals |
| `HOSTNAME`, `PORT` | `clusters.<namespace>.svc.cluster.local`, `8080` | The HTTP principal's host name and the port to listen on |
| `EXTERNAL_DOMAIN` | `acs.baseUrl` | The domain the central services are on. The bootstrap script uses it to reach the KDC at `kdc.<acs.baseUrl>` and `kadmin.<acs.baseUrl>` |
| `ORGANISATION_PREFIX` | `acs.organisation` | Prefix for each cluster's Sparkplug group ID (`<organisation>-<cluster>`) |
| `EXTERNAL_URL` | `https://clusters.<acs.baseUrl>` (`http` when `acs.secure` is false) | The base of the bootstrap URLs the service hands out |
| `KRBKEYS_IMAGE` | The `acs-krb-keys-operator` image | The image the bootstrap script runs to join a cluster |
| `GIT_CHECKOUTS_DIR` | `/data`, an `emptyDir` | Where the service keeps its Git checkouts |
| `GIT_EMAIL` | `sv1clustermanager@<acs.baseUrl>` | The author of the service's commits |
| `GIT_TIMEOUT_MS` | Not set | Socket timeout for Git requests. The default is 30000 |
| `DIRECTORY_URL`, `VERBOSE`, `KRB5_CONFIG`, `OIDC_DISCOVERY_URL` | Set by the chart | The standard ACS service settings |

The chart also sets `KUBESEAL_TEMP` and `HTTP_API_URL`, which the current code does not read.

The image adds `kubeseal` 0.21.0 and the `kadmin` client (from the `krb5` package) to the ACS JavaScript run image.

## Interfaces

- HTTP API: every route starts with `/v1/cluster/<uuid>`. Only `GET /v1/cluster/<uuid>/bootstrap` needs no authentication. The [Edge management reference](../docs/reference/edge-management.md#cluster-manager-http-api) lists every route and the permission it checks.
- ConfigDB: reads `Edge cluster configuration` entries and the Flux and bootstrap templates. Writes each cluster's setup status, Sparkplug address and Git repository configuration. The classes, applications, permissions and the `Cluster manager` service role come from `acs-service-setup/dumps/clusters.yaml`. The JSON files in this directory's `dumps/` folder are not loaded by anything.
- Auth: creates the cluster's Flux and Kerberos Keys accounts and adds them to their roles, and checks callers' permissions on the HTTP routes.
- Git server: creates a repository per cluster and pushes the generated manifests and sealed secrets to it.
- KDC: runs `kadmin` as `sv1clustermanager` to create and delete `op1enrol/*` principals and to delete a deleted cluster's principals.

## Develop

Read the [contributor tutorial](../docs/development/README.md) for the shared setup first, then install the dependencies with npm 11.6.0 and `--install-links`, as [Testing ACS](../docs/development/testing.md#install-the-dependencies-first) explains:

```sh
npm install -g npm@11.6.0
cd acs-cluster-manager
npm install --install-links
```

The image build writes `lib/git-version.js`. To run the service from a checkout, create the file first:

```sh
echo 'export const GIT_VERSION="dev";' > lib/git-version.js
```

`npm start` runs `node bin/edge-deployment.js`. To run the service outside a cluster, you need:

- the variables above
- a reachable Directory, ConfigDB, Auth and Git server
- keytabs for `sv1clustermanager` and its `HTTP/` principal
- `kubeseal` and `kadmin` on the `PATH`, for the routes that use them

In practice, most changes are tested with the unit tests and then on a test install.

To build and push an image of your change, follow [Build and push a service image](../docs/development/README.md#step-6-build-and-push-a-service-image) with `make -C acs-cluster-manager`. The Makefile sets `k8s.deployment` to `cluster-manager` for `make deploy`.

## Test

```sh
cd acs-cluster-manager
npm test
```

`npm test` runs the Node.js test runner over `test/*.test.js`, which covers the Git retries, the periodic recheck of cluster configs, sealed secrets, and node and cluster deletes. No CI workflow runs these tests, so run them before you open a pull request.

## Troubleshooting

### The service restarts on its own

A restart after an install or upgrade is expected. The Cluster Manager reads its service-setup config and the Flux and bootstrap templates once at start. When service-setup changes any of them, the service exits and Kubernetes restarts it with the new ones.

If the service finds no service-setup config at all, it waits 2 minutes and exits. The service keeps doing so until the [service-setup Job](../acs-service-setup/README.md) has run.

### A cluster change is noticed late

A new or deleted cluster can take a while to be noticed. The service follows ConfigDB change notifications, and also reads every cluster config again every 5 minutes in case the notifications stop.

### The bootstrap URL answers 404

The cluster is not `ready` yet. `GET /v1/cluster/<uuid>/status` shows the setup status, and the service's log shows the action that failed.

## Related

- [Manage edge deployments](../docs/guides/edge/manage-edge-deployments.md)
- [Edge Sync](../acs-edge-sync/README.md), which applies the deployments on each edge cluster

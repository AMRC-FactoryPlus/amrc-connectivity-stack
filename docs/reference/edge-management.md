# Edge management reference

ACS manages edge clusters through the Cluster Manager HTTP API, the bootstrap script, a set of ConfigDB applications, Kubernetes custom resources and the Edge Monitor. [Add an edge cluster](../guides/edge/add-an-edge-cluster.md) and [Manage edge deployments](../guides/edge/manage-edge-deployments.md) cover the tasks, and [Edge clusters](../concepts/edge-clusters.md) explains the ideas behind them.

## Components

| Component | Runs on | Does |
|---|---|---|
| Cluster Manager (`acs-cluster-manager`) | Central cluster, at `clusters.<baseUrl>` | Sets up each edge cluster's Sparkplug group, Git repository and accounts, serves the bootstrap script, issues enrolment tokens, seals secrets, and deletes nodes and clusters |
| Edge Sync (`acs-edge-sync`) | Each edge cluster | Turns the cluster's Edge deployment entries into Flux `HelmRelease` and `GitRepository` objects, and reports the cluster's hosts and Sealed Secrets certificate to ConfigDB |
| Edge Monitor (`acs-monitor`, `bin/edge-monitor.js`) | Each edge cluster | A Sparkplug Node named `Monitor` in the cluster's group. Checks that Edge Agents are alive and running the current config |
| Kerberos Keys operator (`acs-krb-keys-operator`) | Central cluster and each edge cluster | Creates Kerberos principals and Factory+ accounts from `KerberosKey` resources, and random secrets from `LocalSecret` resources |
| Flux | Each edge cluster | Pulls the cluster's Git repository and the edge Helm charts from the central Git server, and installs the charts |
| Sealed Secrets | Each edge cluster | Decrypts secrets that the Cluster Manager sealed with the cluster's public key |

The edge-side components come from the `edge-cluster` Helm chart (`edge-helm-charts/charts/edge-cluster/`), which Flux installs after bootstrap.

## Cluster Manager HTTP API

The Cluster Manager is the Factory+ service `2706aa43-a826-441e-9cec-cd3d4ce623c2` (Clusters). Its external URL is `https://clusters.<baseUrl>` (`http://` when `acs.secure` is `false`). Every route is under `/v1`. Callers authenticate with Basic, Negotiate or a Keycloak JWT, the usual Factory+ HTTP schemes that [Call the APIs](../guides/access/call-the-apis.md) describes. The only route that needs no authentication is `GET /v1/cluster/<uuid>/bootstrap`.

In the table, `<uuid>` is the edge cluster's UUID, which the Admin shows as **Edge Cluster UUID** on the cluster page. The permission target is the cluster UUID.

| Method and path | Permission | Does |
|---|---|---|
| `GET cluster/<uuid>/bootstrap` | None | Returns the bootstrap script as `text/plain`, or 404 until the cluster is set up |
| `POST cluster/<uuid>/bootstrap-url` | Manage clusters | Returns the bootstrap URL as a JSON string, or 404 until the cluster's setup status is `ready` |
| `POST cluster/<uuid>/enrol` | Manage clusters | Issues an enrolment token. 404 until the cluster is ready |
| `DELETE cluster/<uuid>/enrol` | Manage clusters | Revokes the cluster's enrolment token. 204, or 404 for an unknown cluster |
| `GET cluster/<uuid>/status` | Manage clusters | Returns the Cluster Manager's private setup status for the cluster |
| `GET cluster/<uuid>/secret-access` | None | Returns `{"manage": bool, "create": bool}` for the caller |
| `PUT cluster/<uuid>/secret/<namespace>/<name>/<key>` | Manage secrets, or Create secrets for a new key | Seals the request body into key `<key>` of the SealedSecret `<name>` |
| `DELETE cluster/<uuid>/secret/<namespace>/<name>/<key>` | Manage secrets | Removes a key from a SealedSecret |
| `GET cluster/<uuid>/node/<node>/delete` | Manage clusters | Says what deleting the node would remove |
| `DELETE cluster/<uuid>/node/<node>` | Manage clusters | Starts deleting the node. Answers 202 at once |
| `GET cluster/<uuid>/delete` | Delete clusters | Says what deleting the cluster would remove, and how a running delete is going |
| `DELETE cluster/<uuid>` | Delete clusters | Starts deleting the cluster. Answers 202 at once, or 409 while it is online |

### Permissions

The permissions are in the "Cluster manager permission" group. The Administrator group holds all of them.

| Permission | UUID | Allows |
|---|---|---|
| Manage clusters | `a40acff8-0c61-4251-bef3-d8d53e50cdd0` | Bootstrap, enrolment tokens, setup status and node deletes |
| Manage secrets | `07fba27a-0d01-4c07-875b-d25345261d3a` | Setting any key of a sealed secret, and deleting keys |
| Create secrets | `a558eb08-e3fc-449f-8492-ae4f2514714b` | Adding a key that does not exist yet. A write to an existing key gets 403. Create secrets is enough for the Admin, which saves each password under a new key |
| Delete clusters | `52824e33-e416-4ce8-b094-02b2dfc658ab` | Deleting an edge cluster. Delete clusters is separate from Manage clusters so that the Gateway Depot, which holds Manage clusters, cannot delete clusters |

### Enrolment tokens

An enrolment token lets the bootstrap script join a cluster to ACS without an administrator's Kerberos password. The steps for using a token are in [Add an edge cluster](../guides/edge/add-an-edge-cluster.md#enrolment-tokens).

`POST /v1/cluster/<uuid>/enrol` returns:

```json
{
  "principal": "op1enrol/Cell_01@ACS.EXAMPLE.COM",
  "token": "<token>",
  "expires": 1795084865618,
  "bootstrap": "https://clusters.acs.example.com/v1/cluster/<uuid>/bootstrap"
}
```

- The token is the password of the Kerberos principal `op1enrol/<cluster name>`, which the Cluster Manager creates with an expiry of 30 minutes. The KDC enforces the expiry. `expires` is in milliseconds since 1970.
- The KDC's ACL lets that principal create and set keys for `op1krbkeys/<cluster name>` and `op1flux/<cluster name>` and nothing else, so a token works for one cluster only.
- The principal has no account in the Auth service, so a token carries no Factory+ permissions.
- A new token for a cluster deletes the old principal first, so the earlier token stops working.
- The Gateway Depot uses tokens to onboard gateways, and revokes each token once it has been used.

### Secrets

Passwords that a person types into a connection in the Admin never reach ConfigDB. The Admin sends each password to the Cluster Manager. The Cluster Manager encrypts the password with the edge cluster's public key (the `kubeseal_cert` that Edge Sync reports), wraps it in a SealedSecret and commits the SealedSecret to the cluster's Git repository. Flux applies the SealedSecret on the edge cluster, where Sealed Secrets turns it back into a Kubernetes Secret that the Edge Agent configuration refers to. Nobody can read a secret back through the API.

`PUT` and `DELETE` on the secret routes accept a `dryrun` query parameter. Auth does not show callers their own ACL entries unless they hold Read ACL, so the Admin calls `GET secret-access` on the Cluster Manager instead.

### Deleting a node

`GET cluster/<uuid>/node/<node>/delete` returns `{"allowed": false}` when the caller lacks Manage clusters. Otherwise it returns `allowed: true` with `node`, `name`, `cluster`, `connections` and `devices`, listing what a delete would remove. A node of another cluster gets 409 and anything that is not an edge node gets 404.

When the Cluster Manager gets `DELETE cluster/<uuid>/node/<node>`, it works in this order:

1. Removes the node's Edge deployment entry, so Edge Sync removes the Edge Agent's HelmRelease and the edge Kerberos Keys operator removes the agent's account.
2. Waits up to 5 minutes for the agent's Kerberos identity to go. If the identity has not gone (for example because the cluster is offline), the Cluster Manager removes the identity, the role membership and the Sparkplug address itself.
3. Deletes the node's devices and connections, the sealed secret file `edge-agent-sensitive-information-<node>` in the cluster repository, and grants for or on the node.
4. Deletes the node object last, which takes its remaining config entries with it.

Each step tolerates having been done already, so you can start a delete that stopped part way again. A node delete leaves behind the agent's disabled Kerberos principal (`nd1/<cluster>/<node>`) and the node's Directory history.

### Deleting a cluster

`GET cluster/<uuid>/delete` returns `{"allowed": false}` when the caller lacks Delete clusters. Otherwise it returns `allowed: true` with `cluster`, `name`, `configured`, `set_up`, `online` (the cluster's Edge Monitor and Edge Agents that the Directory says are online), `nodes`, `deployments` and `job`. `job` is `null`, or the delete that is running or has failed as `{ state, step, error }`.

The Cluster Manager deletes only an offline cluster, because a running cluster would go on using the accounts it removed and its Kerberos Keys operator would put back what it deleted. `DELETE cluster/<uuid>` answers 409 with `{"online": [...]}` while any part of the cluster is online. A delete runs these steps, and `job.step` names the one in progress:

1. **Revoking enrolment**: revokes the enrolment token.
2. **Removing nodes and deployments**: deletes each node as above without waiting for the edge, and each other deployment with its grants.
3. **Removing accounts**: removes the `op1sync` and `op1monitor` accounts (their grants, Kerberos identity, Sparkplug address and object), and deletes the KDC principals `op1krbkeys`, `op1flux`, `op1sync`, `op1monitor` and `op1enrol` for the cluster.
4. **Removing configuration**: removes the `op1flux` and `op1krbkeys` accounts, then deletes the Edge cluster configuration entry, the setup status, the cluster's Sparkplug group and its Git repository configuration.
5. **Removing repository**: removes the cluster's repository from the Git server's disk.
6. **Removing permissions**: removes grants on the cluster.
7. **Removing cluster**: deletes the cluster object, which takes its remaining config entries with it.

Each step tolerates having been done already, so a failed delete can be retried from the same route.

## Cluster setup

When an Edge cluster configuration entry appears, the Cluster Manager:

1. Writes a Sparkplug address entry for the cluster with the group ID `<acs.organisation>-<cluster name>`.
2. Creates the `op1flux/<cluster name>` and `op1krbkeys/<cluster name>` accounts, grants Flux the Pull from repo permission on the cluster, and adds each account to its role.
3. Writes a Git repository configuration for the cluster and initialises the repository with a `README.md`, an empty `by-hand` directory for manifests added by hand, and generated Flux manifests under `edo/cluster/`.
4. Marks the setup status `ready`, after which the bootstrap URL and enrolment tokens are available.

The Cluster Manager pins Flux `2.7.5` for edge clusters. When a cluster's recorded Flux version differs, the Cluster Manager sets the cluster up again. The cluster repository holds a `flux-system` Kustomization that points at `./flux-system` in the edge Helm charts repository, and that Kustomization is how Flux on the edge cluster gets upgraded.

Do not rename a cluster after it is bootstrapped, because its Kerberos principals are named after the cluster and would no longer match.

## Bootstrap script

The Cluster Manager serves the script from the Bootstrap script entry in ConfigDB, with three files added: `self-link.yaml`, the cluster's own Flux manifests, `flux-system.yaml`, the Flux install manifests from the `flux-system` directory of the edge Helm charts repository, and `edge-cluster.yaml`, the `helm-charts` GitRepository and the `edge-cluster` HelmRelease read from `edo/cluster` in the cluster's own repository. The bootstrap script is a POSIX shell script that unpacks some manifests into a temporary directory and runs `kubectl` against the current kubeconfig context. The script runs these steps:

1. If `kubectl get nodes` fails, stops with `I don't appear to have access to a cluster. Maybe you need to set KUBECONFIG?`.
2. Prints `Deploying to edge cluster:` and the node list, then waits for Return (not with a token).
3. Checks for an existing Flux (`flux-system/helm-controller`). If the script finds one, it skips installing Flux and checks the Flux CRD versions.
4. Creates the namespace from the cluster configuration (`fplus-edge` for clusters made in the Admin).
5. Prints `Joining edge cluster to central cluster...` and runs the Pod `edge-bootstrap` from the Kerberos Keys operator image. The Pod has cluster-admin rights in that namespace and a `krb5.conf` that points at `kdc.<baseUrl>` and `kadmin.<baseUrl>` over TCP. Without a token the script attaches to the Pod, which prompts `ACS admin user:` and `Password:`. With `ACS_ENROL_TOKEN` set, the script passes the token in the Secret `edge-enrol`, waits for the Pod to finish and then deletes the Secret.
6. The Pod creates keys for `op1krbkeys/<cluster>` and `op1flux/<cluster>` and stores them in the Secrets `krb-keys-keytabs` and `flux-secrets` on the edge cluster. The Pod talks to kadmin directly, so no other central service sees the keys.
7. If `flux-secrets` does not exist, stops with `Cluster join failed! (wrong password or expired token?)`.
8. Prints `Installing Flux...` (unless Flux was already there), then `Installing edge cluster components...`.
9. Applies `edge-cluster.yaml`, once the Flux CRDs are ready. This installs the edge cluster chart and the CRDs it ships, such as `SealedSecret` and `KerberosKey`. The `self-link` Kustomization checks every object in the repository before it applies any, so on a new Kubernetes cluster whose repository already holds a `SealedSecret` it would wait for a CRD that only the chart in that same repository installs.
10. Applies the `self-link` manifests, waits for the `self-link` Kustomization and prints `Done.`

Running the script again is safe, because the script first deletes anything a failed earlier run left behind.

## ConfigDB applications

| Application | UUID | Key | Written by | Read by |
|---|---|---|---|---|
| Edge cluster configuration | `bdb13634-0b3d-4e38-a065-9d88c12ee78d` | Cluster | Admin, Gateway Depot | Cluster Manager |
| Edge cluster setup status | `f6c67e6f-e48e-4f69-b4bb-bfbddcc2a517` | Cluster | Cluster Manager | Cluster Manager |
| Edge cluster status | `747a62c9-1b66-4a2e-8dd9-0b70a91b6b75` | Cluster | Edge Sync | Admin, Cluster Manager |
| Bootstrap script | `a807d8fc-63ff-48bb-85c7-82b93beb606e` | Itself | Service setup | Cluster Manager |
| Flux template | `72804a19-636b-4836-b62b-7ad1476f2b86` | Itself | Service setup | Cluster Manager |
| Edge deployment | `f2b9417a-ef7f-421f-b387-bb8183a48cdb` | Node or deployment | Admin | Edge Sync, Cluster Manager, Admin |
| Helm chart template | `729fe070-5e67-4bc7-94b5-afd75cb42b03` | Helm chart | Service setup, administrators | Edge Sync, Cluster Manager, Admin |
| K8s resource template | `88436128-09a3-4c9c-b7f4-b0e495137265` | Resource kind | Service setup | Edge Sync, Cluster Manager |
| Edge Agent config | `aac6f843-cfee-4683-b121-6943bfdf9173` | Node | Admin | Edge Agent, Edge Monitor |
| Git repository configuration | `38d62a93-b6b4-4f63-bad4-d433e3eaff29` | Repository | Service setup, Cluster Manager, administrators | Git server |

The classes involved are Edge cluster (`f24d354d-abc1-4e32-98e1-0667b3e40b61`), Edge Agent (`00da3c0b-f62b-4761-a689-39ad0c33f864`), Edge deployment (`e6f6a6e6-f6b2-422a-bc86-2dcb417a362a`), Helm chart (`f9be0334-0ff7-43d3-9d8a-188d3e4d472b`) and System Helm chart (`a5c54a2e-8f7b-4b2a-9e8d-3f7c9e7d1c6a`). The Git repository class "Shared repo" has a UUID that service setup generates per install, so look it up in **Platform > ConfigDB**.

### Edge cluster configuration

| Field | Type | Meaning |
|---|---|---|
| `name` | string, required | The cluster name, which forms the Sparkplug group ID and the Kerberos principal names. The Admin writes the Sparkplug-safe form of the name you type |
| `namespace` | string, required | The Kubernetes namespace on the edge cluster. The Admin always writes `fplus-edge` |
| `chart` | UUID | The Helm chart template for the cluster. The Admin writes the `helm.cluster` value of its service config. If absent, the Cluster Manager uses its own default |
| `bare` | boolean, default `false` | Leave Flux's own manifests out of the cluster repository, for a cluster that already runs Flux |
| `values` | object | Helm values merged over the chart template's values. The Admin's **Bare Deployment** option sets `bare: true` and writes `{"sealedSecrets": {"enabled": false}}` here, so the `edge-cluster` chart does not install Sealed Secrets a second time |

Do not change an entry after the cluster is bootstrapped.

### Edge cluster setup status

The setup status is private to the Cluster Manager. Its `ready` property becomes `true` when setup has finished, and the bootstrap URL is not available until then.

### Edge cluster status

Edge Sync writes the cluster status from the Kubernetes Node objects on the edge cluster. An entry exists once the cluster has been bootstrapped.

| Field | Meaning |
|---|---|
| `hosts` | An array with one object per host: `hostname` (the `kubernetes.io/hostname` label), `arch`, `k8s_version`, `os_version`, `control_plane` (boolean), `ready` (the Kubernetes Ready condition) and `specialised` (the value of a `factoryplus.app.amrc.co.uk/specialised` taint, if the host has one) |
| `kubeseal_cert` | The X.509 certificate used to seal secrets for this cluster |

### Flux template

The Flux template is an object that maps file names in the cluster repository to arrays of manifest templates. String values of the form `{{template}}` are replaced with `namespace`, `helm` (the generated HelmRelease for the cluster chart), `url.self` (the cluster's repository) and `url.helm` (the edge Helm charts repository). With `bare` set, the Cluster Manager leaves out `flux-system.yaml`.

### Edge deployment

Each Edge Agent or other edge deployment has one entry, keyed by the object's UUID. Edge Sync on each cluster reads the entries whose `cluster` is its own.

| Field | Meaning |
|---|---|
| `name` | The deployment name. For an Edge Agent, the Sparkplug Node ID |
| `cluster` | The UUID of the edge cluster |
| `hostname` | The host to run on. Absent means Floating, which lets Kubernetes choose any host the deployment tolerates |
| `chart` | The UUID of a Helm chart template |
| `values` | Helm values merged last, over the template's values. For an Edge Agent the Admin writes `values.drivers`, the driver sidecars of its connections |
| `createdAt` | When the Admin created the entry |
| `charts` | Deprecated array of chart UUIDs, still read when `chart` is absent |

### Helm chart template

| Field | Meaning |
|---|---|
| `chart` | Required. The path of the chart within its source repository |
| `values` | Required. Helm values. Strings of the form `"{{uuid}}"`, `"{{name}}"` and `"{{hostname}}"` are replaced with the deployment's UUID, name and host. `hostname` is empty for a Floating deployment |
| `source` | The UUID of the Git repository that holds the chart. If absent, the edge Helm charts repository (`shared/helm`) is used |
| `prefix` | A Kubernetes-safe prefix for the HelmRelease name. Required when `chart` contains a slash |

Edge Sync merges the Helm values in this order, the last one winning:

1. Values from Edge Sync itself: `cluster` (the cluster name), `realm` and `directory_url`.
2. The template's `values`, with templates filled in.
3. The deployment's `values`.

ACS ships the templates below. The **New Edge Deployment** dialog in the Admin offers members of the Helm chart class and hides members of the System Helm chart class.

| Object name | Chart | Class | Offered in New Edge Deployment |
|---|---|---|---|
| Edge cluster | `edge-cluster` | System Helm chart | No |
| Edge Agent | `edge-agent` | System Helm chart | No (the Admin uses it for **Add Node**) |
| UNS Bridge | `uns-bridge` | System Helm chart | No (the Admin uses it on the **Bridges** page) |
| Modbus-REST adapter | `modbus-rest` | Helm chart | Yes |
| Edge MQTT broker | `mqtt-broker` | Helm chart | Yes |
| OPC UA Server | `opcua-server` | Helm chart | Yes |
| NTP Server | `ntp-server` | Helm chart | Yes |

The charts themselves are in `edge-helm-charts/charts/`. Each ACS install or upgrade writes that release's charts to the `acs` branch of the `shared/helm` repository on the central Git server, and moves `main` to match only if nobody has committed to `main`. Edge clusters deploy from `main`.

### K8s resource template

There is one entry per Kubernetes resource kind that Edge Sync manages: `GitRepository` (`source.toolkit.fluxcd.io/v1`) and `HelmRelease` (`helm.toolkit.fluxcd.io/v2`). Each entry has a `template`, a manifest with `{{...}}` placeholders, and a `resources` list of the API versions and kinds that Edge Sync replaces. Do not change these entries.

### Edge Agent config

The Edge Agent reads its configuration from this entry when it starts. The entry's contents are private to the Admin and the Edge Agent. The Edge Agent publishes the revision it is running over Sparkplug, and the Edge Monitor compares that revision with the entry's current ETag.

The entry is in form 2, which has `version: 2`, a `connections` list and a `devices` list. A device names its first connection in `connection` and any further ones in `connections`, and a metric that reads through a connection other than the first names it in its own `connection` key. `requiredConnections` lists the connections the device cannot be online without. Form 1, the earlier form, nested each device under its one connection in `deviceConnections`. Service-setup converts every stored entry to form 2 when ACS is upgraded, and an Edge Agent that is given a form 1 entry converts it in memory. The Edge Agent publishes the newest form it reads as the `Config_Format` node metric, and the Admin refuses to save a form 2 entry for an Edge Agent that does not publish it. An Edge Agent from before form 2 given a form 2 entry runs no devices until it is upgraded. The design record is [Multiple connections per device](../design/2026-12-01-multiple-connections-design.md), and `acs-edge/schema/schema.json` describes both forms.

## Kubernetes objects on an edge cluster

These objects are all in the cluster's namespace, `fplus-edge` for clusters made in the Admin.

| Object | Name |
|---|---|
| GitRepository for the cluster's own repository | `self-link` |
| Kustomization that applies the cluster's own repository | `self-link` |
| GitRepository for the edge Helm charts | `helm-charts` |
| HelmRelease for the `edge-cluster` chart | `edge-cluster-<cluster uuid>` |
| HelmRelease for each deployment | `<chart or prefix>-<deployment uuid>`, labelled `factoryplus.app.amrc.co.uk/uuid=<deployment uuid>` and `app.kubernetes.io/managed-by=edge-sync.factoryplus.app.amrc.co.uk` |
| GitRepository for each extra chart source | `helm-<source uuid>` |
| Secrets made at bootstrap | `krb-keys-keytabs`, `flux-secrets` |
| Kustomization that keeps Flux itself up to date (not with **Bare Deployment**) | `flux-system` |

Flux runs in the `flux-system` namespace, and the `edge-cluster` chart installs Sealed Secrets in the `sealed-secrets` namespace.

The `edge-cluster` chart makes four `KerberosKey` resources, for `op1krbkeys`, `op1flux`, `op1sync` and `op1monitor`, each with the cluster name as the second part of the principal. Each Edge Agent adds one more, for `nd1/<cluster>/<node>`.

## Custom resources

KerberosKey, SparkplugNode and LocalSecret all have API version `factoryplus.app.amrc.co.uk/v1`.

### KerberosKey

A KerberosKey tells the Kerberos Keys operator to create a Kerberos principal and, optionally, a Factory+ account. On an edge cluster the operator may only create principals whose second part is the cluster's name, which limits the damage a compromised edge cluster can do. The main fields are:

| Field | Meaning |
|---|---|
| `type` | `Disabled`, `Random`, `Password`, `PresetPassword`, `Trust` or `PresetTrust` |
| `principal` | The principal name |
| `secret` | Where to store the key, as `<secret name>/<key>` |
| `account.uuid` | The UUID of an existing ConfigDB object to use as the account. Not with `class` |
| `account.class` | The class to create a new account object in. Not with `uuid` |
| `account.name` | The name to give a new account object |
| `account.groups` | Auth groups to add the account to |
| `account.sparkplug` | A Sparkplug address to create: `node`, and `group`, which on an edge cluster defaults to the cluster's group |
| `account.aces` | Accepted but ignored. The operator logs `Granting explicit ACEs is no longer supported` |

The operator records the account's UUID in the annotation `krbkeys.factoryplus.app.amrc.co.uk/account-uuid`.

### SparkplugNode

The Edge Agent chart creates one SparkplugNode per agent to tell the Edge Monitor what to watch.

| Field | Meaning |
|---|---|
| `uuid` | The UUID of the Sparkplug Node. The Edge Monitor looks up its Sparkplug address in ConfigDB. Give either `uuid` or `address` |
| `address` | The Sparkplug address of a Node that is not registered in ConfigDB. Not with `uuid`, and not for Edge Agents |
| `edgeAgent` | `true` for an ACS Edge Agent. Config checks only run for Edge Agents |
| `interval` | The liveness check interval, which sets the rebirth and Offline timings below. Default `3m` |
| `secrets` | SealedSecrets to watch. A change makes the Edge Monitor tell the agent to reload its config. The Edge Agent chart lists `edge-agent-sensitive-information-<uuid>` |

For each SparkplugNode resource, the Edge Monitor publishes a Sparkplug Device named after the Node ID of the watched Node. That Device carries the Node's Offline alert.

### LocalSecret

A LocalSecret tells the Kerberos Keys operator to put a generated value into a key of a Secret. Its fields are `secret`, `key` and `format`, and `format` must be `Password`. The Edge Agent chart uses LocalSecrets for driver passwords, and the OPC UA Server chart uses one to make its client password.

## Edge Monitor timing

The Edge Monitor treats a Node as up from any packet (normally its NBIRTH) until its NDEATH, which the MQTT broker publishes as the Node's will when its session drops. With the default interval of 3 minutes:

- The Monitor may miss packets while it starts or while its own MQTT connection is down. If a whole interval then passes without an NBIRTH from the Node, or a whole interval passes after the Node's NDEATH, the Monitor sends a rebirth request. While the Node stays silent, the Monitor repeats the request with a delay that doubles each time, up to 8 intervals (24 minutes). The Monitor adds up to a quarter of each delay at random, so that many Nodes are not asked at once.
- If the Monitor sees no packets at all from the Node for 3 intervals (9 minutes) after it starts or after an NDEATH, it raises an Offline alert. The alert clears when the Node publishes again.
- If an Edge Agent publishes a config revision that differs from the current ETag of its Edge Agent config entry, the Monitor sends the NCMD `Node Control/Reload Edge Agent Config`.

The Admin uses the Monitor to decide whether a cluster is reporting. When the Directory says the cluster's `Monitor` Node is offline, the cluster page shows **Stopped reporting** and the host status as **Unknown**.

## Related

- [Git server](../services/git-server.md)
- [Gateway Depot](../services/gateway-depot.md)

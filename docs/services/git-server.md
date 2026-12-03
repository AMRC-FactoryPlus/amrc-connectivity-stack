# Git server

This page is for operators who need to read or change the Git repositories that drive edge clusters, and for developers who integrate with the Git server. It explains why ACS runs its own Git server, which repositories it holds, how to clone them, how to mirror an external repository (including a private one), and the server's configuration, API, permissions and Helm values.

## Why ACS runs a Git server

ACS uses [Flux](https://fluxcd.io) to control edge clusters, and Flux reads what to deploy from Git repositories. Many edge clusters cannot reach the internet, so ACS runs its own Git server (`acs-git`) on the central cluster, where every edge cluster can reach it.

The server is part of Factory+ like any other service. You sign in with the same Factory+ identity you use everywhere else, its configuration lives in the ConfigDB, and its permissions are in the Auth service.

The server can also mirror external repositories into internal ones. This is useful when the central cluster can reach the internet but the edge clusters cannot.

## The repositories ACS creates

Every repository has a path of two parts, `<group>/<name>`, and belongs to a repository group.

| Path | Created by | Holds |
| --- | --- | --- |
| `shared/helm` | The service-setup Job, from `serviceSetup.config.repoMirror` in the Helm values | The edge Helm charts. On every install and upgrade, the `edge-helm-charts` step of the service-setup Job commits this release's charts to the `acs` branch, and moves `main` to match if nobody has committed to `main` by hand |
| `cluster/<cluster name>` | The Cluster Manager, when you create an edge cluster | The Flux manifests for that edge cluster |

Edge clusters deploy from `main` of `shared/helm`. If you commit your own changes to `main`, later upgrades still update `acs`, but no longer move `main`, so you merge `acs` into `main` yourself. [Manage edge deployments](../guides/edge/manage-edge-deployments.md) explains how edge deployments use these charts.

The `shared/...` repositories are members of the **Shared repo** group and the `cluster/...` repositories are members of the **Edge cluster repo** group. Both groups are objects of the **Git repository group** class (`b03d4dfe-7e78-4252-8e62-af594cf316c9`), and each repository is an object of the **Git repository** class (`d25f2afc-1ab8-4d27-b51b-d02314624e3e`). A grant on a group applies to every repository in it.

## Clone a repository

The server is at `https://git.<acs.baseUrl>` (or `http://` when `acs.secure` is false). Each repository has two URLs.

* `https://git.<acs.baseUrl>/git/<group>/<name>`, by path, for example `/git/shared/helm`.
* `https://git.<acs.baseUrl>/uuid/<uuid>`, by the repository's ConfigDB object UUID.

To clone a repository, you need the **Pull from repo** permission on it. Administrators have every Git permission. Git asks for a username and password, and you give your Factory+ username and password. A username without `@` has the Kerberos realm added.

```sh
git clone https://git.acs.example.com/git/shared/helm
```

The server also accepts a Kerberos ticket (HTTP Negotiate), if your Git client supports it and you have a ticket from `kinit`. [Call the APIs](../guides/access/call-the-apis.md) explains how to get a ticket from a workstation.

To push, you need the **Push to repo** permission on the repository. Do not push to a branch that the server pulls from an external repository, because the next pull overwrites it (see [Mirror an external repository](#mirror-an-external-repository)).

**Check:** `git ls-remote https://git.acs.example.com/git/shared/helm` lists the `main` and `acs` branches.

## Repository configuration

Each repository is controlled by one entry in the **Git repository configuration** ConfigDB application (`38d62a93-b6b4-4f63-bad4-d433e3eaff29`), on the repository's object. The service-setup Job, the Cluster Manager, or an administrator creates these entries.

Creating the entry makes the repository available, and removing it makes the repository unavailable again. If an entry is deleted and then created again, the repository comes back with the same contents and history, because the server keeps the storage. Only the server's `DELETE /v1/storage/:uuid` endpoint removes a repository's storage for good.

An entry is an object with these properties.

* `path` (required) is the path of the repository, as `<group>/<name>`. The `/git/` URL only works for a path with exactly two parts. If more than one repository has the same path, none of them can be reached by path until the clash is fixed.
* `pull` (optional) sets up automatic pulls from external repositories. It maps each local branch name to an object with these properties.
    * `url` (required) is the URL of the remote repository.
    * `ref` (required) is the branch or tag to pull from the remote repository.
    * `interval` is how often to pull, as a duration such as `1h` or `30m`, or `never` to pull only once when the server starts. The default is `1h`.
    * `merge` names another local branch to move along with the pulled branch (see below).
    * `auth` holds credentials for a private repository. Its one property, `secretRef`, names the credentials (see [Mirror a private repository](#mirror-a-private-repository)).
* `hooks` (optional) maps a branch name to the name of a hook to run when that branch moves (see [Hooks](#hooks)).

The ConfigSchema for the application is in `acs-service-setup/dumps/git.yaml`, so ConfigDB refuses an entry with the wrong shape.

You can read and edit these entries in the Admin under **Platform > ConfigDB**. Open the **Git repository configuration** application and select the repository. The service-setup Job writes the entries for the repositories in `serviceSetup.config.repoMirror` again on every install and upgrade, so change those repositories in the Helm values, not in the ConfigDB.

## Mirror an external repository

The supported way to add a shared repository is the `serviceSetup.config.repoMirror` Helm value. Each key becomes a repository at `shared/<key>`, with `name` as its display name and `pull` as the `pull` property of its configuration. The service-setup Job creates or updates it on the next install or upgrade.

This example adds `shared/example`, which keeps the local `upstream` branch in step with `main` of a public repository, and moves the local `main` branch with it until someone commits to `main` by hand. Keep the `helm` entry, because edge clusters need it.

```yaml
serviceSetup:
  config:
    repoMirror:
      helm:
        name: Edge Helm charts
        pull: {}
      example:
        name: Example repository
        pull:
          upstream:
            url: https://github.com/my-org/example.git
            ref: main
            interval: 1h
            merge: main
            auth: {}
```

The empty `auth` object is needed even for a public repository (see the warning below).

**Check:** after the upgrade, `git ls-remote https://git.acs.example.com/git/shared/example` lists the `upstream` and `main` branches.

A pulled branch always matches the remote. The server ignores any local commits on it and moves the branch to the remote commit. Changing `url` or `ref` makes the server pull at once, and the branch moves to the new commit whatever its relation to the old one.

A `merge` branch is moved as follows. If it sits at the same commit as the pulled branch before a pull, the server moves it to the pulled commit after the pull. Otherwise it is left alone. So the `merge` branch follows the remote until a local administrator makes their own commits on it, after which they merge from the pulled branch by hand. To make the branch follow the remote again, hard-reset it to the pulled branch.

> [!WARNING]
> In v7.12.0, every `pull` entry must have an `auth` object, even for a public repository. The server reads `auth.secretRef` from each pull entry without checking that `auth` is there, so a pull entry with no `auth` object can stop automatic pulls for every repository. For a public repository, give an empty `auth` object (`auth: {}`).

## Mirror a private repository

The server can sign in to a private external repository over HTTPS with a username and password, or a username and access token. It does not support SSH keys. The credentials come from a Kubernetes Secret that the chart mounts into the Git server's pod.

1. Create a Secret in the release namespace. Each key in the Secret holds one set of credentials, in one of two formats.

   ```yaml
   apiVersion: v1
   kind: Secret
   metadata:
     name: git-credentials
     namespace: <namespace>
   type: Opaque
   stringData:
     # JSON format
     example-token: |
       {
         "username": "oauth2",
         "password": "<access token>"
       }
     # username:password format
     example-login: "my-user:<password>"
   ```

   The `username:password` format only works when the password has no `:` in it. Use the JSON format for a password or token that has one.

2. In your Helm values, list the Secret in `git.credentialsSecrets`, and give the repository's pull entry an `auth.secretRef` that names the **key**, not the Secret. Then upgrade the release.

   ```yaml
   git:
     credentialsSecrets:
       - git-credentials
   serviceSetup:
     config:
       repoMirror:
         helm:
           name: Edge Helm charts
           pull: {}
         private-example:
           name: Private example
           pull:
             main:
               url: https://github.com/my-org/private-repo.git
               ref: main
               interval: 1h
               auth:
                 secretRef: example-token
   ```

   The chart mounts every Secret in `git.credentialsSecrets` at `/git-secrets` in the Git server's pod. Each key of each Secret becomes a file in that directory, so the `example-token` key above is the file `/git-secrets/example-token`, and that file name is what `secretRef` names.

**Check:** the Git server's log shows `Successfully loaded credentials for <uuid>@main`, and `git ls-remote https://git.acs.example.com/git/shared/private-example` lists the `main` branch.

```sh
kubectl -n <namespace> logs deployment/git
```

The server keeps credentials in memory after it first reads them. It reads them again only after an authentication failure or a restart, so after you change a Secret, restart the server.

```sh
kubectl -n <namespace> rollout restart deployment/git
```

`git.credentialsSecrets` is not listed in the chart's `deploy/values.yaml`. It is read by `deploy/templates/git/git.yaml`, and is empty unless you set it.

### Troubleshooting a private mirror

* **The log says `Secret not found: <name>`.** Check that the Secret exists in the release namespace, that it is listed in `git.credentialsSecrets`, and that `secretRef` is a key in it, not the Secret's name. You can list the mounted keys with `kubectl -n <namespace> exec deployment/git -- ls /git-secrets`.
* **The log says `Invalid credentials format in secret`.** The key holds neither valid JSON with `username` and `password`, nor `username:password` with exactly one `:`.
* **The log says `Authentication failed`.** The external repository refused the credentials. Check that they are right and can read the repository. For a GitHub access token, use the JSON format with the username `oauth2` and the token as the password.
* **The pod does not start after you add `credentialsSecrets`.** A Secret in the list does not exist. Create it, or remove it from the list.

Kubernetes Secrets are only as protected as your cluster makes them. Whether they are encrypted at rest depends on the cluster's configuration.

## Hooks

A hook is code in the Git server that runs when a branch moves. The `hooks` property of a repository's configuration names a hook for each branch, for example `"hooks": { "main": "schemas" }`. The server records the commit each hook last ran on, so a hook runs once per new commit, including after a restart.

The server has one hook, `schemas`. It checks out the branch, reads every file under `schemas/` named `<name>-v<version>.yaml`, and loads each one into the ConfigDB as a metric schema, with `source` set to the pull URL of the branch. It skips any schema whose stored `source` is different, so it never overwrites a schema from another source or one written in the [schema editor](schema-editor.md).

The chart does not set up any hooks. On install and upgrade, the library schemas are loaded by the `load-schemas` step of the service-setup Job instead, from the `acs-schemas` image named in `acs.schemas.image`.

## HTTP API

The server's base URL can also be found through the Directory, under the service UUID `7adf4db0-2e7b-4a68-ab9d-376f4c5ce14b`. All endpoints need Factory+ authentication.

| Method | Path | Does | Needs |
| --- | --- | --- | --- |
| Git | `/uuid/:uuid/...` | The Git smart HTTP protocol for the repository with this UUID | Pull from repo, or Push to repo for a push |
| Git | `/git/:group/:name/...` | The same, for the repository with this path | As above |
| `GET` | `/v1/storage` | A JSON array of the UUIDs of every repository that has storage on disk. A repository that is in the ConfigDB but has never been used is not listed. A repository that was removed from the ConfigDB but is still listed keeps its contents and history if it is created again | Manage repo storage on the null UUID |
| `DELETE` | `/v1/storage/:uuid` | Deletes the storage of a repository for good. If the repository is still in the ConfigDB, or is created again, it starts empty | Manage repo storage on the null UUID |
| `GET` | `/v1/status` | A JSON array of the UUIDs of every configured repository | Authentication only |
| `GET` | `/v1/status/:uuid` | The repository's branches, as an object mapping each branch name to its commit SHA-1. In v7.12.0 a request for a UUID that is not a configured repository gets no response, so set a timeout on the client | Authentication only |

The server also offers both `/v1/status` paths through the change-notify interface, so a client can watch them. See [Change-notify API](../reference/notify-v2.md).

## Permissions

The Git server uses these permissions in the Auth service. All of them are members of the **Git permission** group (`c0c55c78-116e-4526-8ff4-e4595251f76c`).

| Permission | UUID | Grant it on |
| --- | --- | --- |
| Pull from repo | `12ecb694-b4b9-4d2a-927e-d100019f7ebe` | A repository UUID, or a repository group |
| Push to repo | `b2d8d437-5060-4202-bcc2-bd2beda09651` | A repository UUID, or a repository group |
| Manage repo storage | `7fd8a8c1-6050-4950-97bd-a35bb83ff750` | The null UUID. There is no per-repository storage permission |
| Create repo | `3668660f-f949-4657-be76-21967144c1a2` | Defined, but not checked by the server in v7.12.0 |
| delete repo | `55870092-91b6-4d5e-828f-7637d080bf1c` | Defined, but not checked by the server in v7.12.0 |

Administrators hold the whole Git permission group on every target. The Cluster Manager may pull from both repository groups, push to the edge cluster repositories and manage storage. Each edge cluster's Flux account may pull from the Shared repo group, and from its own cluster's repository.

## MQTT interface

The Git server publishes as a Sparkplug node, at `<acs.organisation>-Service-Core/Git`. Its birth certificate describes the state of every repository.

* `Schema_UUID` is `ee115c26-2ad6-4846-a771-da0cf6401399` (Git Server v1).
* `Instance_UUID` is the UUID of the Git server node.
* `Repositories` is a folder with a sub-folder named for the UUID of each configured repository. Each sub-folder has these metrics.
    * `Schema_UUID` is `1bc8b1c1-e5e6-4777-814b-67bc58aaad62` (Git Repo v1).
    * `Instance_UUID` is the UUID of the repository (the same as the folder name).
    * `Branches` is a folder with a metric for each branch. The value is the full SHA-1 of the branch.

## Helm values

| Value | Default | Meaning |
| --- | --- | --- |
| `git.enabled` | `true` | Run the Git server. Edge clusters need it |
| `git.image.repository` | `acs-git` | The image to run |
| `git.verbosity` | `ALL,!service,!token` | Debug log tags. `1` logs everything, and an empty string logs nothing |
| `git.mqttWatchdogTimeout` | `300` | Seconds with no MQTT connection and no attempt to connect before the server exits so that Kubernetes restarts it. `0` turns the check off |
| `git.credentialsSecrets` | not set | Secrets to mount at `/git-secrets` for private mirrors (see [Mirror a private repository](#mirror-a-private-repository)) |
| `serviceSetup.config.repoMirror` | `helm` (Edge Helm charts, no pulls) | Repositories the service-setup Job creates under `shared/`. Each key is the repository name, with `name` (the display name) and `pull` (as in the repository configuration) |
| `edgeHelm.repoPath` | `shared/helm` | The repository the service-setup Job publishes the edge Helm charts to |

The server runs as one replica with the `Recreate` strategy, and keeps its repositories on the `git-storage` persistent volume claim.

## Related

* [Edge clusters](../concepts/edge-clusters.md), how Flux and these repositories drive edge clusters.
* [Add an edge cluster](../guides/edge/add-an-edge-cluster.md), which creates a `cluster/...` repository.
* [Schema editor](schema-editor.md), for how schemas reach the ConfigDB.

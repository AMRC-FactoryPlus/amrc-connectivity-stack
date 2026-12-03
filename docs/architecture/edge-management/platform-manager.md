# Edge cluster platform: k3s and Flux

Each ACS release pins one tested pair of k3s and Flux versions for edge
clusters. The Cluster Manager moves every edge cluster to that pair, one
step at a time, and the Admin UI's Platform Manager page shows the whole
estate against it.

ACS installs Flux and k3s on edge clusters, so it keeps them current.
ACS doesn't install the central cluster's Kubernetes or Flux, so it only
reports them.

## The release pin and ladder

`edge-helm-charts/charts/platform/ladder.yaml` is published with the edge
charts, so it reaches the central `shared/helm` repo as
`platform/ladder.yaml` on branch `acs`. The Cluster Manager reads it from
there.

```yaml
pin:
  k3s: v1.35.10+k3s1
  flux: 2.9.6
images:
  k3s_upgrade: rancher/k3s-upgrade   # tag is the k3s version with + as -
  flux_cli: ghcr.io/fluxcd/flux-cli  # tag is v<flux version>
  kubectl: rancher/kubectl:v1.30.3@sha256:...
k3s:                                 # one per minor, oldest first
  - version: v1.28.15+k3s1
    built: 2024-10                   # month the k3s binary was built
    digest: sha256:...               # of rancher/k3s-upgrade at that tag
flux:                                # one per minor, oldest first
  - version: 2.7.5
    kubernetes: ["1.32", "1.34"]     # supported range, inclusive
    removes: [source.toolkit.fluxcd.io/v1beta1, ...]
    cli_digest: sha256:...
kubernetes:                          # upstream end of support, for warnings
  "1.35": 2027-02-28
central:
  kubernetes: ["1.33", "1.36"]       # what this release supports centrally
```

The last entries of `k3s` and `flux` are the pin. The others are the
steps on the way. A cluster below the first entry of either list is below
the floor and gets no steps.

`edge-helm-charts/test/ladder.test.js` fails the build if:

- the pin isn't the last entry of each list;
- a k3s minor is skipped, or a Flux minor is skipped;
- k3s build months go backwards (the k3s upgrade image refuses a target
  built earlier than the running binary);
- the pin pair is outside the pin Flux's Kubernetes range;
- any image has no digest;
- there's no `charts/flux-system-v<version>` folder for a Flux version;
- Gateway Depot's `K3S_VERSION` isn't the k3s pin.

## Flux versions on the edge

Each Flux version in the ladder has a folder made with
`flux install --export`: `charts/flux-system-v2.7.5/`,
`charts/flux-system-v2.8.8/` and so on. The old shared folder
`charts/flux-system/` stays at 2.7.5 for clusters not yet moved, and the
build check stops it changing.

Each cluster's repo has `edo/cluster/flux-system.yaml`, a Kustomization
called `flux-system` that applies one of those folders with
`prune: true`. A Flux step changes its `path`. The file is never moved
or removed, because a commit that drops it makes Flux delete its own
controllers. The path comes from the cluster's platform state
(`flux.folder`), so the Cluster Manager's cluster setup writes the same
path.

## Settings

*Edge cluster platform settings* (`086d28a6-8d4e-48b1-b180-6249c7a8d7b5`),
one entry per cluster, written through the Cluster Manager:

| Key | Values | Default |
| --- | --- | --- |
| `mode` | `follow`, `approve` (each step waits for someone to approve it) or `off` | `follow` |
| `ring` | `canary`, `early` or `main` | `main` |
| `window` | `{days, start, end, timezone}`, or `"any"` | every day 05:00 to 03:30 UTC, which avoids the Depot's 04:00 reboot |
| `hold` | `{reason, by, at}` | none |
| `approved` | `{step, by, at}`, the step someone approved | none |
| `resumed` | `{by, at}`, when someone last resumed it, which clears a failed step from before then | none |

A cluster with no entry follows the release, in ring `main`, inside the
default window.

## Platform state

*Edge cluster platform state* (`a36397b0-df82-49f0-8896-365cf07d1a23`),
written by the Cluster Manager for every cluster that reports:

```yaml
status: stepping       # see below
reason: image-pull     # for blocked and waiting-ring
detail: "edge-gw-1 can't pull rancher/k3s-upgrade:v1.35.10-k3s1."
error: "...raw error text..."
pin: {k3s: v1.35.10+k3s1, flux: 2.9.6}
current: {k3s: [v1.34.13+k3s1], flux: 2.8.8}
flux: {folder: flux-system-v2.8.8}
step:                  # the step under way, or next with phase "waiting"
  id: k3s-v1.35.10+k3s1
  kind: k3s            # or flux
  from: v1.34.13+k3s1
  to: v1.35.10+k3s1
  phase: pull          # waiting, then k3s: pull, plans, verify. flux: check, migrate, verify
  servers: [edge-gw-1]
  agents: []
  images: [rancher/k3s-upgrade:v1.35.10-k3s1@sha256:...]
  started: 2026-12-02T14:00:00Z
path:                  # every step from now to the pin
  - {id: flux-2.9.6, kind: flux, to: 2.9.6, state: done}
  - {id: k3s-v1.35.10+k3s1, kind: k3s, to: v1.35.10+k3s1, state: current}
pull: {version, images, hosts: {h: {state, reason}}, checked}  # edge-sync's pull test for a k3s step
waiting_for: [<cluster uuid>]
history:               # newest first, at most 20
  - {id, kind, from, to, started, finished, result: done|failed, by: follow|<principal>}
since: 2026-12-02T14:00:00Z
```

| `status` | When |
| --- | --- |
| `on-pin` | Flux and every node's k3s are on the pin |
| `stepping` | a step is under way |
| `waiting-window` | the next step is ready and the window is closed |
| `waiting-approval` | mode is `approve` and a step is ready |
| `waiting-ring` | a cluster in an earlier ring hasn't reached this step yet |
| `held` | someone held the cluster |
| `blocked` | `reason` is `image-pull`, `node-not-ready`, `no-report`, `step-failed`, `repo-check`, `no-controller` or `no-path` (no ladder version can move it) |
| `below-floor` | edge Flux is older than the first ladder entry, or k3s is |
| `reinstall` | an agent node is more than 3 minor versions behind its control plane |
| `reported-only` | a node isn't k3s, k3s or Flux is already newer than the pin (ACS never moves either down), or the cluster's repo has no `flux-system` Kustomization, which means ACS didn't install its Flux |
| `off` | mode is `off` |

## One step

Each step moves Flux or k3s, never both, and only to a version the other
supports. Flux steps go first when both are possible, because they
restart no nodes. Before any step the Cluster Manager checks the cluster
isn't held, the window is open, the report is less than 30 minutes old
and every control-plane node is Ready.

A k3s step:

1. **pull**: edge-sync runs a pod on each moving node with the step's
   images and reports whether each pulled.
2. **plans**: the Cluster Manager writes system-upgrade-controller Plans
   to `edo/platform/k3s-upgrade.yaml`, with the window as `spec.window`.
3. **verify**: the step is done when every node reports the new version.
   A failing upgrade Job, reported by edge-sync, blocks it as
   `step-failed`.

A Flux step:

1. **check**: the Cluster Manager reads every YAML file in the cluster's
   repo and blocks the step as `repo-check`, naming the file, if any uses
   an API version the new Flux removes.
2. **migrate**: it writes a Job to `edo/platform/flux-migrate.yaml` that
   runs `flux migrate` with the current Flux's CLI, and waits for
   edge-sync to report the Job done and one stored version per Flux CRD.
3. **switch**: in a separate commit it removes the Job and points
   `edo/cluster/flux-system.yaml` at the new folder. edge-sync asks Flux
   to reconcile `self-link` and `flux-system` straight away, because
   `flux-system` otherwise waits up to 3 hours.
4. **verify**: the step is done when every Flux controller reports the
   new version. If the `flux-system` Kustomization is still failing 15
   minutes after the switch, the Cluster Manager points it back at the
   old folder, where the old controllers are still running, and blocks
   the cluster as `step-failed`.

A blocked `step-failed` cluster stays blocked until someone resumes
it. Other blocks clear by themselves once the cause is fixed. edge-sync
runs a failed pull test again every 10 minutes.

Each step only moves Flux to a version that supports the cluster's
oldest k3s, and only moves k3s to a minor version the cluster's Flux
supports, so a 1.32 cluster on Flux 2.7 goes k3s 1.33, Flux 2.8, k3s
1.34, Flux 2.9, k3s 1.35. A new cluster starts on the pinned Flux, and
the Cluster Manager's cluster setup keeps whatever folder a cluster is
on when it rewrites the repo.

## Images

The k3s upgrade image, the Flux CLI and kubectl come from the public
registries unless `clusterManager.platformRegistries` in the ACS values
maps a registry to a mirror, for example
`{"docker.io": "registry.example.com/dockerhub"}`. The pull test proves
each node can reach them whichever way it pulls.

## What edge-sync reports

edge-sync sends its cluster's status to the Cluster Manager with
`PATCH /v1/cluster/:cluster/edge-status`, which takes it only from that
cluster's own `op1sync` account:

| Key | Content |
| --- | --- |
| `hosts` | each node's hostname, k3s version, control plane, Ready |
| `upgrade_controller` | whether system-upgrade-controller runs |
| `kubeseal_cert` | the sealing certificate |
| `pull` | the last pull test: `{version, images, hosts: {h: {state, reason}}, checked}` |
| `flux` | `{version, controllers: {name: version}, stored: {crd: [versions]}, ready, message, migrate: {name, state, reason}}` |
| `upgrade` | failing k3s upgrade Jobs: `{failing: [{node, reason}]}` |
| `reported` | when edge-sync last reported, at least every 5 minutes |

## The Cluster Manager's API

| Route | Who | What |
| --- | --- | --- |
| `GET /v1/platform` | Manage clusters or Manage edge cluster platform, per cluster | `{pin, release, central, clusters}` |
| `GET /v1/cluster/:c/platform` | the same, on the cluster | `{settings, state, manage}` |
| `PUT /v1/cluster/:c/platform` | Manage edge cluster platform on the cluster | replace `mode`, `ring`, `window` |
| `POST /v1/cluster/:c/platform/hold` | the same | `{reason}` |
| `POST /v1/cluster/:c/platform/resume` | the same | clears the hold and a failed step, and records `resumed` |
| `POST /v1/cluster/:c/platform/approve` | the same | `{step}`, the id of the step waiting for approval; 409 if it isn't the one waiting |

`GET /v1/platform` returns:

```yaml
pin: {k3s, flux, release: 8.0.0}
release:                    # the ACS release check
  running: 8.0.0
  newest: 8.1.0             # null when it can't be read
  checked: <time>
  error: <why the release list couldn't be read>
  next: {k3s, flux, kubernetes: ["1.34", "1.37"]}
  checks: [{id: edges-on-pin, ok, detail}, {id: no-stuck-steps, ...},
           {id: flux-migrated, ...}, {id: central-kubernetes, ...}]
  change: {kind: flux, name, namespace, from, to}       # or
  change: {kind: helm, release, namespace, chart, to}
central:
  kubernetes: {version: v1.35.1+k3s1, distribution: k3s}
  flux: {installed, version}
  acs_by_flux: {name, namespace} | null
  warnings: ["Kubernetes 1.35 ends support on 28 Feb 2027 ..."]
clusters:
  - uuid, hosts (hostname, k8s_version, control_plane, ready),
    flux (version), settings, state, manage, reported
```

The release check reads the chart index from the HelmRepository Flux
deploys ACS from, or from `clusterManager.releases.url` for a plain Helm
install. Each ACS chart carries its edge pin and central Kubernetes range
as annotations (`factoryplus.app.amrc.co.uk/edge-pin`,
`factoryplus.app.amrc.co.uk/kubernetes`), so the index says what the next
release needs.

## Gateway Depot

Gateway Depot's `K3S_VERSION` is the k3s pin. It creates new clusters at
the pin and joins a gateway at the version its control plane runs, from
binaries for the pin and the previous ladder entry. A control plane
running neither gets "Upgrade this cluster first". Bootstrap refuses an
edge cluster that isn't k3s.

# Edge clusters

This page explains what an ACS edge cluster is, how the central cluster sets one up and controls it, and what happens on the edge when a deployment is created, changed or moved. It is for operators planning an ACS installation and for evaluators who want to know how ACS reaches the shop floor. The steps to add a cluster are in [Add an edge cluster](../guides/edge/add-an-edge-cluster.md).

## What an edge cluster is

ACS runs on two kinds of Kubernetes cluster. The central cluster runs the shared services (the MQTT broker, ConfigDB, Auth, the Kerberos KDC, the historians and the Admin), and is described in [How ACS works](how-acs-works.md). An edge cluster is a separate Kubernetes cluster made of machines on the shop floor, or of virtual machines, and it runs the Edge Agents that collect data from devices. No Edge Agent runs on the central cluster.

The edge machines are kept in clusters of their own for two reasons. The first is flexibility, because the central cluster can run on a managed or cloud Kubernetes service while the edge runs a lightweight distribution such as K3s that suits small machines. The second is security, because anyone with physical access to a machine in a Kubernetes cluster can compromise the whole cluster, so keeping shop floor machines out of the central cluster limits what an attacker could reach.

How machines are grouped into edge clusters is a local decision. A single edge cluster is a reasonable choice, and a site can also make one cluster per building or per production area. A machine can only belong to one cluster.

Each edge cluster is one Sparkplug group. The Cluster Manager names the group `<organisation>-<cluster name>`, where `<organisation>` is the `acs.organisation` value in the Helm chart (`acs-cluster-manager/lib/actions.js`) and the cluster name is the name given in the Admin, with punctuation removed, each word capitalised and spaces turned into underscores. A cluster created as "Building 1" on an install with `acs.organisation: MyOrg` publishes under the group `MyOrg-Building_1`. The chart's default for `acs.organisation` is not a site's own name, so set it before creating the first cluster.

## What runs where

The central cluster holds the desired state of every edge cluster, and each edge cluster runs a small set of operators that read that state and apply it.

| Runs on | Component | What it does for edge clusters |
|---|---|---|
| Central | Cluster Manager (`acs-cluster-manager`, served at `clusters.<baseUrl>`) | Sets up each new cluster's Sparkplug group, accounts and Git repository, serves the bootstrap script, issues enrolment tokens, seals secrets and deletes nodes and clusters. |
| Central | Git server (`acs-git`) | Holds one repository per edge cluster and the shared repository of edge Helm charts, `shared/helm`. |
| Central | ConfigDB | Holds the cluster configuration, every edge deployment and every Edge Agent configuration. |
| Central | KDC (`acs-identity`) | Holds the Kerberos accounts that edge components sign in with. |
| Edge | Flux | Pulls manifests and Helm charts from the central Git server and applies them to the edge cluster. |
| Edge | Edge Sync (`acs-edge-sync`) | Reads the cluster's edge deployments from ConfigDB and turns them into Flux resources. Reports the cluster's hosts back to ConfigDB. |
| Edge | Kerberos keys operator (`acs-krb-keys-operator`) | Creates Kerberos accounts for the edge components and Edge Agents in the central KDC. |
| Edge | Edge Monitor (`acs-monitor`) | Checks that each Edge Agent is publishing and is running its latest configuration. |
| Edge | Sealed Secrets controller | Decrypts secrets that were sealed on the central cluster. Left out when the cluster is created as a bare deployment. |

The edge components come from the `edge-cluster` Helm chart in `edge-helm-charts/charts/edge-cluster`. On the central cluster, a Central Monitor watches the Edge Monitors of all clusters.

## How the central cluster controls an edge cluster

The central cluster never calls the Kubernetes API of an edge cluster. Every change flows from the centre to the edge through two channels that the edge pulls from, ConfigDB and the central Git server, so once bootstrap has finished, nothing on the central side needs inbound access to the edge.

```mermaid
flowchart LR
    subgraph central["Central cluster"]
        admin["Admin"]
        cdb["ConfigDB"]
        cm["Cluster Manager"]
        git["Git server<br/>cluster repo + shared/helm"]
    end
    subgraph edge["Edge cluster"]
        sync["Edge Sync"]
        flux["Flux"]
        agent["Edge Agent pod"]
    end
    admin -- "edge deployment entry" --> cdb
    cm -- "cluster manifests, sealed secrets" --> git
    cdb -- "change notifications" --> sync
    sync -- "HelmRelease and GitRepository" --> flux
    git -- "pulled every 3 minutes" --> flux
    flux -- "installs chart" --> agent
```

The Git server holds two kinds of repository for the edge.

- **The cluster repository.** The Cluster Manager creates one repository per edge cluster and writes generated manifests into it, which install the `edge-cluster` chart and link Flux to the repository itself. Sealed secrets for the cluster are committed here too. Manifests that an administrator adds by hand go in the repository's `by-hand` directory, and the generated manifests must not be edited.
- **The shared chart repository, `shared/helm`.** Every install or upgrade of the central cluster commits that release's edge Helm charts to the `acs` branch of this repository. Edge clusters deploy from the `main` branch. The upgrade moves `main` to the new charts only if nobody has committed to `main`, so a site that keeps its own changes on `main` must merge `acs` into `main` after each upgrade, and until it does, its edge clusters keep running the older release (`edge-helm-charts/bin/update.js`). When it leaves `main` alone, the `edge-helm-charts` container of the service-setup Job logs a warning that contains `WARNING: branch main of shared/helm has commits of its own`.

Flux on each edge cluster checks both repositories every 3 minutes (`acs-service-setup/dumps/clusters.yaml`). Unless the cluster was created as a bare deployment, Flux also manages its own installation from the `flux-system` directory of the shared chart repository, so an ACS upgrade can move edge clusters to a new Flux version with no new bootstrap. The Cluster Manager records which Flux version each cluster was set up for, and sets the cluster's repository up again when ACS moves to a new one.

## What bootstrap does

Bootstrap joins an existing Kubernetes cluster to ACS. ACS does not install Linux or Kubernetes, configure firewalls, or join machines into a cluster, so the edge machines must already form a working Kubernetes cluster before bootstrap starts. The [Gateway Depot](../services/gateway-depot.md) is the exception, because it installs Ubuntu and K3s on a new gateway and then bootstraps it without anyone at the console.

Bootstrap happens in three stages.

1. **An administrator creates the cluster in the Admin.** This creates a ConfigDB object for the cluster with an Edge cluster configuration entry that holds its name and the Kubernetes namespace for the edge components, `fplus-edge`. The **Bare Deployment** option is for a cluster that already runs Flux and Sealed Secrets, and stops ACS installing them.
2. **The Cluster Manager sets the cluster up on the central side.** It records the Sparkplug group, creates two accounts for the cluster (`op1flux`, which may pull from the cluster's Git repository, and `op1krbkeys`, for the edge Kerberos keys operator), creates the cluster repository and writes the generated manifests into it. When it has finished it marks the cluster ready, and only then does it hand out the bootstrap command (`acs-cluster-manager/lib/actions.js`, `acs-cluster-manager/lib/edge-deploy.js`).
3. **Someone runs the bootstrap command on the edge.** The Admin copies a `curl <url> | sh -` command that is run on the Linux host of the first node in the cluster, as a user whose `kubectl` can reach that cluster. The script creates Kerberos keys for the cluster's two accounts in the central KDC, installs Flux unless Flux is already there, and points Flux at the cluster repository. Flux then installs the `edge-cluster` chart, and the cluster starts reporting its hosts to the Admin.

Creating Kerberos keys in the KDC needs rights that an ordinary edge cluster does not have, so the script gets them in one of two ways.

- **An administrator's credentials.** With no token set, the script asks a person at the console for the credentials of an ACS administrator.
- **An enrolment token.** With `ACS_ENROL_TOKEN` set, the script asks no questions. A token is the password of a short-lived Kerberos principal, `op1enrol/<cluster>`, that the Cluster Manager creates on request. It expires after 30 minutes, can only create the keys of that one cluster's two accounts, carries no Factory+ permissions, and stops working when a new token is issued for the same cluster (`acs-cluster-manager/lib/enrol.js`). The Gateway Depot uses enrolment tokens for unattended installs.

The edge Kerberos keys operator can only create or change Kerberos principals whose second component is the cluster's name, such as `nd1/<cluster>/<node>` for an Edge Agent (`deploy/templates/identity/kdc.yaml`). A compromised edge cluster therefore cannot create or change accounts for another cluster or for the central services.

## Deployments, nodes and hosts

Everything that runs on an edge cluster, apart from the edge components themselves, is an **edge deployment**. An edge deployment is an entry in ConfigDB, against the UUID of the thing being deployed, which names the cluster, a Helm chart template, a name, and optionally a host and extra Helm values. For an Edge Agent, the name becomes its Sparkplug node ID.

A **Helm chart template** is a ConfigDB entry that names a chart in a Git repository and gives a template for its Helm values, so the same chart can be offered in more than one configuration. Service-setup provides templates for the charts in `edge-helm-charts/charts/`: `edge-agent`, `mqtt-broker`, `uns-bridge`, `opcua-server`, `ntp-server` and `modbus-rest`, as well as `edge-cluster` for the cluster itself (`acs-service-setup/dumps/helm.yaml`). A template can name a different Git repository as its source, which is how a site deploys charts of its own (see [Manage edge deployments](../guides/edge/manage-edge-deployments.md)).

Edge Sync on each cluster watches ConfigDB for the deployments that target its cluster. For each one it fills in the chart template with the deployment's UUID, name and host, merges in the deployment's own values, and writes a Flux HelmRelease (plus a Flux GitRepository when the chart comes from another repository) into the edge cluster. Flux then pulls the chart and installs it (`acs-edge-sync/lib/deployments.js`).

The words "node" and "host" have specific meanings in ACS.

- A **node** is a Sparkplug node, which in practice is an Edge Agent. The Admin lists the nodes of each cluster.
- A **host** is one machine in the edge cluster, which Kubernetes itself calls a node. Edge Sync reports each host's name, CPU architecture, Kubernetes version, operating system and readiness to ConfigDB, and the Admin shows them on the cluster's Hosts tab (`acs-edge-sync/lib/nodes.js`).

A deployment is either pinned to one host or **floating**. A pinned deployment always runs on its host. A floating deployment can run on any host that Kubernetes chooses, and if that host goes offline Kubernetes restarts it on another one. Floating suits an Edge Agent that reads a network service rather than hardware wired to one machine.

Some hosts should only run the deployments pinned to them, for example a small single-board computer, or a machine that is switched off without warning. An administrator marks such a host with a Kubernetes taint whose key is `factoryplus.app.amrc.co.uk/specialised`, usually with the effect `NoExecute`. Deployments pinned to the host tolerate the taint, but floating deployments and the edge cluster components do not, so they run elsewhere (`edge-helm-charts/charts/edge-agent/values.yaml`). The taint's value is free text that records why the host is specialised, which the charts ignore and the Admin shows in the cluster's host list.

### When a deployment moves to another host

A pinned deployment can be moved to another host, or made floating, from the Admin, for example when the machine it ran on is replaced. The node keeps its UUID, its Sparkplug node ID, its connections and its devices. An Edge Agent's connections carry a copy of the hostname, which the move updates, and any host paths they pass through to a driver (such as a serial port) are copied across unchanged unless they are edited in the move dialog, because ACS cannot check that the same path exists on the new machine. The Edge Agent goes offline while Kubernetes starts it on the new host, and then publishes its births again. The steps are in [Manage edge deployments](../guides/edge/manage-edge-deployments.md).

## How configuration and secrets reach an Edge Agent

An Edge Agent reads its configuration from ConfigDB when it starts, and publishes the revision it is running as a Sparkplug metric. The Edge Monitor compares that revision with the latest one in ConfigDB, and when they differ it asks the Edge Agent, through the Command Escalation service, to reload its configuration (`acs-monitor/lib/monitor/agent.js`). A configuration change made in the Admin therefore reaches the Edge Agent without a restart of its pod.

Secrets, such as the password a driver uses to reach a device, take a different path so that they never sit in readable form on the central cluster.

1. Edge Sync uploads the public certificate of the cluster's Sealed Secrets controller to ConfigDB.
2. When a secret is typed into the Admin, the Cluster Manager encrypts it with that certificate and commits the result to the cluster repository as a SealedSecret.
3. Flux applies the SealedSecret on the edge, where the Sealed Secrets controller, which holds the only private key, decrypts it into an ordinary Kubernetes Secret.
4. The Edge Agent configuration refers to the Secret in place of the value.

Secret fields in the Admin are write-only, and nobody can read a secret back from the central cluster. A change to a sealed secret that an Edge Agent uses also makes the Edge Monitor ask the agent to reload.

## How ACS notices a quiet Edge Agent

The Edge Monitor treats an Edge Agent as up from its first packet (normally its birth) until its death certificate, which the MQTT broker publishes when the agent's session drops. If the monitor has not seen a birth for one interval (3 minutes by default), it asks the agent to publish its births again, and it repeats the request with a growing delay of up to 8 intervals. If it sees nothing at all from the agent for 3 intervals, it raises an Offline alert over Sparkplug, which clears as soon as the agent publishes again (`acs-monitor/lib/nodespec.js`, `acs-monitor/lib/monitor/node.js`).

## Network access the edge needs

All traffic between the clusters starts at the edge and uses the central cluster's public endpoints, so the edge needs outbound access to these ports on the central cluster and nothing needs to reach the edge from outside.

| Port (TCP) | Service | Used for |
|---|---|---|
| 8883, or 1883 on an install without TLS | MQTT broker | Sparkplug data, and notifications from the central services. Port 1883 is only open when `traefik.ports.mqtt.expose` is set. |
| 443, or 80 on an install without TLS | HTTP services, including the Git server | ConfigDB, the Directory, Auth and the other services, and Flux pulling from Git. |
| 88 | Kerberos KDC | Tickets for every edge component. The KDC is only exposed over TCP. |
| 749 | Kerberos admin (kadmin) | The edge Kerberos keys operator creating keys for Edge Agents, and the bootstrap script. |

These ports are set in the `traefik.ports` section of `deploy/values.yaml`. [Hostnames and ports](../reference/hostnames-and-ports.md) lists every endpoint. Although the design needs no access into the edge after bootstrap, administrator access to the edge cluster's Kubernetes API is useful for debugging.

## Edge Agents that read other systems

Some Edge Agents do not read a machine on the shop floor but another system, such as a database, a building management system or a service outside the organisation. These still run on an edge cluster, because no Edge Agent runs on the central cluster. There are two ways to place them.

- Deploy them floating on an existing edge cluster, when the system they read is near that cluster.
- Create an edge cluster of virtual machines next to the central cluster, and deploy them there, when the system is central or outside the organisation.

## Removing nodes and clusters

The Cluster Manager deletes an Edge Agent with everything that belongs to it, including its deployment, Kerberos account, connections, devices, sealed secret and grants. It deletes a whole edge cluster only while every part of that cluster is offline, because a running cluster would keep using the accounts being removed. Deleting a cluster needs a separate **Delete clusters** permission, which administrators have and the Gateway Depot does not. The disabled Kerberos principals of the deleted Edge Agents, and their Directory history, are left behind. [Manage edge deployments](../guides/edge/manage-edge-deployments.md) has the steps, and [Edge management reference](../reference/edge-management.md) describes the HTTP routes.

## Where to go next

- [Edge Agent and drivers](edge-agent-and-drivers.md) explains what runs inside an Edge Agent pod and how it talks to devices.
- [Add an edge cluster](../guides/edge/add-an-edge-cluster.md) walks through creating and bootstrapping a cluster.
- [Edge management reference](../reference/edge-management.md) lists the ConfigDB applications, custom resources and Cluster Manager routes.

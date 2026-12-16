# Gateway Depot

The Gateway Depot turns a blank PC into a Factory+ cell gateway without anyone typing on the gateway. The depot covers the steps that the [edge cluster bootstrap](../guides/edge/add-an-edge-cluster.md) leaves to the site: installing an operating system, setting up the network and firewall, installing Kubernetes, and running the bootstrap. To provision a gateway step by step, follow [Provision a cell gateway](../guides/edge/provision-a-cell-gateway.md).

The chart runs the Gateway Depot by default (`gatewayDepot.enabled: true`). The depot's page in the Admin is **Gateway Depot** under **Edge**.

## Objectives

* A person with a browser and the right permission can provision a gateway, with no terminal on the gateway, no Kerberos administrator's password and no knowledge of Kubernetes.
* Nothing is written to a machine until someone has approved it.
* The install media carries no settings and no secrets, so one USB stick serves every gateway.
* Every gateway is on record in the ConfigDB.

## How provisioning works

A cell gateway is a small PC with two wired network ports. The *northbound* port connects to the site network, and the *southbound* port connects to the machine's own network. The gateway never routes between the two.

A gateway goes through these stages.

1. **Scout.** The blank PC boots from the depot stick with a network cable in. The stick is a stock Ubuntu Server installer with one addition: before the installer does anything, a *scout* reports the machine's serial number, network ports and disks to the Gateway Depot service, and waits.
2. **Approve.** The gateway appears on the Admin's Gateway Depot page. Someone checks the serial number against the label, chooses the northbound and southbound ports, the southbound address and the disk, and approves the gateway.
3. **Install.** The scout collects the installer settings and the install runs unattended. The gateway downloads the setup scripts and K3s from the service, so the stick does not go out of date. The gateway installs Ubuntu's packages from the service too, which keeps the stick small. When the install is done, the gateway powers off.
4. **First boot.** Someone installs the gateway at the edge and powers it on. On first boot the gateway sets its hostname, network and firewall, and an *agent* starts calling the service. K3s is not set up yet, because a cluster records the address it was created on.
5. **Onboard.** Someone onboards the gateway from the Admin. The service creates an edge cluster, asks the Cluster Manager for an [enrolment token](../guides/edge/add-an-edge-cluster.md#enrolment-tokens), and hands the gateway a job. The gateway installs K3s and runs the bootstrap script with the token.

A further gateway can *join* the cluster of a gateway that is already onboarded. It joins as a worker, or as one more *control plane* (a K3s server). Every cluster the depot creates keeps its datastore in embedded etcd (`cluster-init: true`) and can take more control planes. Etcd keeps working while more than half of the control planes run, so 3 survive one failure, 5 survive two and 7 survive three. The Admin UI warns on an even number, which survives no more failures than the odd number below it. A cluster the depot did not create takes only workers, because the depot cannot tell whether it uses etcd.

When the service asks, a control plane gateway of the cluster gives a K3s join token. A worker gets a bootstrap token that lasts an hour. A new control plane gets the cluster's server token, because K3s refuses bootstrap tokens to servers. The token travels in the join job and is not saved on any record. The service asks the control plane that created the cluster if it is in contact, and another control plane if not.

A new gateway can *replace* a control plane gateway whose hardware has died. The new gateway takes over the old gateway's edge cluster, and by default its hostname, so the deployments pinned to that hostname start on the new machine.

If another control plane of the cluster is in contact, the cluster is still running and the new gateway *rejoins* it. First the surviving control plane removes the old node. That takes the node out of etcd and deletes its K3s node password, which frees the hostname. Then the new gateway joins through the survivor as a control plane. With no control plane in contact, the new gateway creates the cluster again from the sealing keys a person uploads.

A new gateway can also *take the place of a host* in an edge cluster that the depot did not build, which is how a cluster set up by hand moves onto depot gateways. A gateway that takes the place of the control plane takes over the cluster, and one that takes the place of a worker joins the cluster's control plane gateway. Both keep the host's hostname by default.

A gateway that takes over a cluster starts its Kubernetes cluster again, so it needs the cluster's *sealing keys* to open the secrets sealed for the cluster. A person uploads them when onboarding the gateway. The depot holds them in memory with the onboarding job, and the gateway loads them once Sealed Secrets is running and restarts its controller. The cluster's Git repository already holds its sealed secrets, so the bootstrap script installs the edge cluster chart before the rest of the repository, which gives Kubernetes the `SealedSecret` kind first. A person takes the keys from a control plane host with `kubectl` over SSH. The service has no way to fetch them from a gateway.

The gateway's hostname is `fpcgw-` followed by its serial number in lower case, with anything other than letters and digits removed. Some boards report a placeholder instead of a serial number, and on those boards the gateway uses its northbound MAC address instead (`acs-gateway-depot/gateway/sh/network.sh`).

## Architecture

The Gateway Depot service is a normal central ACS service. The service authenticates callers with the shared HTTP authentication, keeps its records in the ConfigDB, and checks permissions with the Auth service.

The gateway side is a set of shell scripts and one Python script in `acs-gateway-depot/gateway`. The scripts are built into the service's image, which serves them to a gateway while the gateway installs.

| Part | Runs | Does |
| --- | --- | --- |
| Scout (`agent/agent.py scout`) | In the Ubuntu installer, before the install | Reports hardware, waits for approval, writes the installer settings |
| Setup scripts (`sh/`) | On first boot, and again at onboarding and when a job changes a setting | Hostname, network, firewall, package updates, K3s |
| Agent (`agent/agent.py agent`) | On the installed gateway | Calls the service, runs the jobs it is given |

The agent only ever calls out, and nothing connects in to the gateway.

`acs-gateway-depot/gateway/versions.env` sets the K3s and Ubuntu versions: K3s `v1.34.13+k3s1` and Ubuntu Server `24.04.5`.

### Network, time and K3s settings

The southbound port never carries a default route, whether it has a fixed address or takes one from DHCP. A DHCP southbound port also gives no DNS and no time servers by default, so the gateway resolves names and keeps time through the northbound port alone. When the machine network has names of its own, tick **Also use DNS from the southbound DHCP** at approval. The gateway then uses the DNS servers and search domains from both ports, and still takes no route from the southbound DHCP (`gateway/sh/render.sh`, `render_netplan`).

The agent reports how many IPv4 default routes the gateway has, and the Admin shows a warning on the gateway's page when the count is not 1. Two default routes mean traffic for the site network can leave by the southbound port.

The gateways keep time with systemd-timesyncd. `gateway.ntpServers` sets the time servers for every gateway, and the person approving a gateway can give that gateway its own. With neither, the gateway keeps Ubuntu's default, which is `ntp.ubuntu.com` plus any server the northbound DHCP hands out. The setting goes in `/etc/systemd/timesyncd.conf.d/fplus-gw.conf`.

The gateway writes its K3s settings once, when it installs K3s at onboarding, so running the setup scripts again never changes a node that is already in a cluster.

* Every gateway's kubelet waits for pods to stop when the gateway shuts down: 5 minutes for all pods, of which the last 2 minutes are kept for critical pods (`/etc/rancher/k3s/kubelet.yaml`). The kubelet can only hold up a shutdown for as long as logind allows, and Ubuntu's unattended-upgrades package limits that to 30 seconds, so the gateway raises the limit to 5 minutes. A reboot during a package update therefore waits up to 5 minutes for the update to finish, where it used to give up after 30 seconds.
* Every gateway registers its northbound address as its K3s node IP, unless the person approving it chose **Southbound port** under **K3s node address**. The address can come from DHCP and change, so a systemd drop-in on the K3s service runs `sh/node-ip.sh` each time K3s starts, which looks up the chosen port's address and writes it to `/etc/rancher/k3s/config.yaml.d/50-fplus-gw-node-ip.yaml`. A K3s server whose address changes still needs care, because etcd records the address, so give the northbound port a DHCP reservation.
* A new cluster encrypts Kubernetes Secrets at rest (`secrets-encryption: true`).
* A gateway that joins as a control plane gets the settings the cluster was created with: `flannel-backend`, the disabled Traefik, `secrets-encryption` and the controller manager settings. It does not get `cluster-init`. K3s refuses a server whose critical settings differ from the cluster's. The service keeps the creation settings on each control plane's record and sends them with the join job. `K3S_ROLE=server` in `gateway.conf` selects this, and `render_k3s_config` in `gateway/sh/render.sh` writes the file.
* A new cluster can take optional K3s settings at onboarding, under **K3s settings**. **Finished pods to keep** sets `terminated-pod-gc-threshold` for the controller manager. Empty keeps the K3s default of 12500.

### Northbound firewall rules

The firewall lets only SSH and the Kubernetes API in on the northbound port, plus the ports cluster nodes use between themselves in a multi-node cluster (`gateway/sh/firewall.sh`). Every node opens the kubelet port (TCP 10250) and flannel's WireGuard ports (UDP 51820 and 51821). A control plane in a cluster with more than one node also opens etcd's client and peer ports, TCP 2379 and 2380 (`render_node_ports` in `gateway/sh/render.sh`). Some sites need more, for example a time server in the cluster on the host network that other machines poll on UDP 123. The person approving a gateway can list extra rules under **Northbound firewall**, one per line, as `udp 123`, `tcp 8000-8010`, or either followed by `from 192.0.2.0/24` to accept only that source. The gateway adds each rule to the `fplus_gw` input chain, before the final drop. The southbound port lets everything in already, so it needs no rules.

### Package updates

Each gateway installs Ubuntu updates by itself every night. At its *update time* the gateway installs the updates it downloaded 30 minutes earlier, and reboots straight away if an update needs a reboot. Gateways take both security fixes and bug fixes, which Ubuntu publishes as the `-security` and `-updates` suites.

The update time is a time of day, as `HH:MM` in the gateway's own time zone, and each gateway has its own. A cluster loses etcd's quorum while more than half of its control planes are down, so control planes that rebooted together would stop the cluster for a few minutes. The service therefore keeps the control planes of a cluster at least 30 minutes apart.

* A gateway that creates a cluster, and a worker, install updates at 04:00.
* A control plane that joins a cluster takes the first of 04:00, 04:30, 05:00 and so on, round the clock, that is at least 30 minutes from the update time of every other control plane gateway of that cluster, counting those onboarding at the same moment.
* A replacement takes the update time of the gateway it replaces. When it rejoins its cluster, it keeps that time unless another control plane is now within 30 minutes of it.
* The person onboarding a gateway can type a time under **Update time**. A time they type is used as it is, even if it is close to another control plane's. The field shows the time the service would choose.

The service only knows the update times of its own gateways. Hosts that the depot did not install keep their own update settings, and the service does not count them.

A gateway in service shows its update time on its page, with **Change** to move it. The service sends the new time to the gateway as a job, and the gateway runs its setup scripts again to move its timers. The page shows the old time with the new one beside it until the gateway says it has moved, and shows the gateway's message if it could not. The agent reports the gateway's update time with each check-in. An agent installed before update times existed reports none and ignores a time sent to it, so the service counts that gateway as 04:00 when it chooses times for the other control planes, refuses a time typed for it at onboarding, and the Admin offers no **Change**. Reinstalling the gateway is the way to give it another time.

On the gateway, `UPDATE_TIME` in `/etc/fplus-gw/gateway.conf` holds the time, and empty means 04:00. `gateway/sh/apt.sh` writes the times into systemd drop-ins for `apt-daily.timer` (the download) and `apt-daily-upgrade.timer` (the install), each with up to 2 minutes of random delay. A systemd timer works out its next run from its last one, so a timer moved later in the day would otherwise run at once. When a time changes, the script stops the timer, marks it as last run now, and starts it again, so the first run at the new time is the next one.

With an apt mirror set, the gateway uses the release suite and whichever of the `-updates` and `-security` suites the mirror carries. A mirror that carries only the release still works, but its gateways get no updates, and setup prints a warning for each missing suite.

The gateway needs the mirror's signing key. If the mirror publishes it as `keyring.gpg`, set `aptMirrorKeySha256` and the gateway fetches and checks it. If the mirror does not publish its key, put the key itself in `aptMirrorKey`, so it reaches the gateway with its settings.

Automatic updates only install packages from sources they are told to trust. With `aptMirrorOrigin` set they trust that origin. Without it they trust the mirror's host name, which works for a mirror whose Release files have no Origin line, as some private mirrors do.

### Trust

A gateway proves who it is with a secret that the gateway makes up when its scout first calls, and the service keeps a hash of the secret. Until a person approves the gateway, the service holds the gateway's record in memory only, so an unknown machine on the network cannot create ConfigDB objects by calling in.

The installer settings contain the hash of the gateway's admin password, and the service only gives the settings to the gateway that was approved. The approve call returns the password itself once, to the person who approved the gateway, and the service does not store it.

An onboarding job carries an enrolment token, and for a gateway that takes over a cluster it may carry the cluster's sealing keys. The service holds jobs in memory and hands each one over once, and never writes the keys to the ConfigDB or to a log. The keys open every secret sealed for their cluster. The service never asks a gateway for them, and has no endpoint that returns them. A person who approves a gateway sets its admin account, so that person can still read the keys on the gateway over SSH.

## HTTP API

Clients find the service's URL through the Directory, and the external address is `gateway-depot.<acs.baseUrl>`. All paths below are under `/v1`. Errors have a JSON body `{ "error": "..." }` with a message written for the person using the Admin.

### For people

The routes for people need the **Provision gateways** permission with a wildcard target.

| Method | Path | Does |
| --- | --- | --- |
| `GET` | `gateway` | Lists the gateways, newest first |
| `GET` | `settings` | Returns `{ defaults: { admin_user, ntp_servers }, k3s_version }` |
| `GET` | `stick` | Says whether the depot stick is built: `{ state }`, where `state` is `ready`, `building` or `none`. A ready stick also has `{ url, name, arch, size, ubuntu, built_at, building, current }`, and `{ boot_url, boot_name, boot_size }` for the small stick when the service builds boot files. `current` is false when the stick was built from another service address, scout, build script, CA certificate or Ubuntu version than the service has now |
| `GET` | `cluster` | Lists edge clusters: `{ uuid, name, reported, hosts, gateway, control_planes, etcd, update_time }`. `gateway` is the id of the control plane gateway a new gateway joins through, for a cluster the depot built. It is the gateway that created the cluster if that one is in contact, or another control plane that is. `control_planes` is the number of control plane gateways. `etcd` is true when the cluster can take another. `update_time` is the update time the service would give a new control plane of the cluster |
| `GET` | `cluster/:uuid/host` | Lists a cluster's hosts: `{ uuid, name, hosts }`. Each host is `{ hostname, reported, ready, control_plane, deployments, gateway, taken_by }`. A host is one the cluster reports or one a deployment is pinned to. `control_plane` is true when the cluster reports the host as a control plane, or when the host is a depot control plane gateway. `gateway` is the depot gateway that is this host, and `taken_by` is the gateway approved to take its place |
| `POST` | `gateway/:id/approve` | Approves a gateway that is waiting. Returns `{ gateway, admin_user, password }`. This is the only time the password is available |
| `POST` | `gateway/:id/onboard` | Starts onboarding. Returns `{ gateway }` at once, and progress follows in the gateway's state |
| `POST` | `gateway/:id/update-time` | Moves a gateway's update time. Takes `{ "update_time": "02:30" }`. A gateway that is approved but has not collected its settings takes the new time with them. A gateway that is ready or onboarded, and in contact, is sent a job. Returns `{ gateway }` at once, and `update_change` on the record follows the job |
| `DELETE` | `gateway/:id` | Removes the record. Does not change the gateway |

`approve` takes a body like this.

```json
{
  "north_mac": "02:00:00:00:00:01",
  "south_mac": "02:00:00:00:00:02",
  "south_addr": "192.168.1.200/24",
  "south_dns": false,
  "ntp_servers": "ntp1.example.org 192.0.2.10",
  "node_ip_port": "north",
  "firewall_rules": [ { "proto": "udp", "port": "123", "source": "192.0.2.0/24" } ],
  "disk": "/dev/nvme0n1",
  "admin_user": "fplusadmin",
  "label": "line-1",
  "ssh_keys": "ssh-ed25519 AAAA... one per line",
  "replaces": "id of the gateway this one replaces",
  "takes_over": { "cluster": "edge cluster UUID", "host": "hostname" },
  "keep_hostname": true
}
```

`south_mac` may be empty for a gateway with one network. `south_addr` is an address with a prefix length, or `dhcp`. `south_dns` takes the DNS servers and search domains from the southbound DHCP as well, and the service ignores it unless `south_addr` is `dhcp`. `ntp_servers` is up to 8 host names or addresses, separated by spaces, commas or new lines, and empty means the depot's `gateway.ntpServers`. `node_ip_port` is `north` (the default) or `south`, and `south` needs a southbound port. `firewall_rules` is a list of up to 32 rules, each with `proto` (`tcp` or `udp`), `port` (a port from 1 to 65535, or a range such as `8000-8010`) and an optional `source` (an IPv4 address with a prefix length). `south_dns`, `ntp_servers`, `node_ip_port`, `firewall_rules`, `replaces`, `takes_over` and `keep_hostname` are optional, and a gateway has `replaces` or `takes_over`, not both.

`onboard` takes one of these bodies.

```json
{ "mode": "create", "cluster_name": "Line 1", "terminated_pod_gc_threshold": 500, "update_time": "04:00" }
{ "mode": "join", "server": "id of a control plane gateway of the cluster", "role": "worker" }
{ "mode": "join", "k3s_url": "https://host:6443", "k3s_token": "..." }
```

`role` is `worker` (the default) or `control-plane`. Only a join through a depot gateway can be `control-plane`. A replacement gateway, or one that takes the place of a cluster's control plane, takes `{ "mode": "create" }` with no cluster name, because it takes over an existing cluster. Such a gateway may add `"sealing_key"`, the text of the cluster's sealing keys as `kubectl ... -o json` prints them. A gateway that takes the place of a worker must join a gateway of that cluster. A replacement that rejoins through another control plane (named in `rejoin_via` on its record) sends the same `{ "mode": "create" }`. The service joins it to the cluster, and refuses sealing keys, which the cluster still has. `terminated_pod_gc_threshold` is optional, a whole number from 1 to 9999999, and only applies to a gateway that creates a cluster. `update_time` is optional in every body, a time of day from `00:00` to `23:59`, and without it the service chooses the time as [Package updates](#package-updates) describes.

A gateway record looks like this, with fields appearing as the gateway progresses. All the values are examples.

```json
{
  "id": "5b13e886-8fe5-49e5-b12f-0468cb642e46",
  "uuid": "36a4fe61-2ebb-4c76-86c0-edb04b1b9703",
  "state": "pending",
  "online": true,
  "first_seen": 1795082353418,
  "last_seen": 1795082356436,
  "remote_ip": "192.0.2.10",
  "approved_by": "alice@ACS.EXAMPLE.COM",
  "approved_at": 1795082400000,
  "install_started_at": 1795082410000,
  "install_step": "the latest step the installer reported",
  "installed_at": 1795083300000,
  "ready_at": 1795086000000,
  "onboarded_at": 1795086400000,
  "install_failed": false,
  "install_journal": "the end of the installer's journal, only after a failed install",
  "replaces": "id",
  "replaced_by": "id",
  "takes_over": { "cluster": { "uuid": "...", "name": "Line 1" }, "host": "fpcgw-old", "control_plane": true },
  "inventory": {
    "serial": "ABC12345", "vendor": "Example", "model": "Edge PC",
    "arch": "amd64", "memory": 8589934592, "cpus": 4,
    "nics": [ { "name": "enp1s0", "mac": "02:00:00:00:00:01", "link": true, "speed": "1000", "driver": "igc", "ipv4": "192.0.2.10/24" } ],
    "disks": [ { "path": "/dev/nvme0n1", "size": 256060514304, "model": "Example NVMe", "serial": "S0000", "transport": "nvme" } ]
  },
  "settings": { "north_mac": "...", "south_mac": "...", "south_addr": "...", "south_dns": false, "ntp_servers": ["ntp1.example.org"], "node_ip_port": "north", "firewall_rules": [], "disk": "...", "admin_user": "fplusadmin", "label": "line-1", "hostname": "only for a replacement that keeps a hostname", "update_time": "04:30" },
  "update_change": { "to": "02:30", "by": "alice@ACS.EXAMPLE.COM", "started": 1795090000000, "error": "only when the move failed" },
  "report": { "hostname": "fpcgw-abc12345", "north": "enp1s0", "south": "enp2s0", "default_routes": 1, "k3s": "v1.34.13+k3s1", "update_time": "04:30", "nics": [] },
  "onboard": {
    "mode": "create", "role": "control-plane", "by": "alice@ACS.EXAMPLE.COM", "started": 1795084865618,
    "k3s": { "terminated_pod_gc_threshold": 500 },
    "step": "The gateway is creating its cluster and joining Factory+",
    "error": "only when state is failed",
    "server": "id, when it joined another gateway's cluster",
    "cluster": { "uuid": "...", "name": "Line 1", "name_given": "Line 1" },
    "sealing_keys": 0,
    "reported": true
  },
  "log": "the last 16000 characters of the gateway's setup log"
}
```

Each line of `log` starts with the UTC time it was written, to the second, and a space, as in `2026-12-16T08:16:54Z ==> Installing packages`. An installer line takes the time in the installer's event. A gateway's line takes the time the agent or a setup script wrote it, and a line from a gateway agent that does not stamp its lines takes the time the service received it. Lines from before the service stamped them have no time, and `install_journal` keeps the installer's own text, so the Admin UI shows a line with no time with an empty time column.

`onboard.role` is `control-plane` for a gateway that created its cluster or joined it as a control plane, and `worker` otherwise. Records from before roles existed have no `role`. A record with `mode` `create` is a control plane. `rejoin_via` is on a replacement that is ready to onboard, and holds the hostname of the control plane it joins through.

`settings.update_time` is the gateway's update time once the gateway is onboarded, or once a person sets it, and a record without it means 04:00. `update_change` is on a gateway whose update time is moving, and holds `error` if the move failed. A failed move can be tried again.

`id` is the gateway's own identifier and is what the API paths use. `uuid` is its ConfigDB object and is absent until the gateway is approved. `online` means the gateway called in within the last 90 seconds.

| State | Meaning |
| --- | --- |
| `pending` | The scout is running and waiting for approval |
| `approved` | Approved, but the scout has not collected its settings yet |
| `installing` | Ubuntu is installing. The gateway is not in contact |
| `installed` | Installed and powered off |
| `ready` | Booted at the edge and configured, with no cluster yet |
| `onboarding` | Creating or joining a cluster |
| `onboarded` | In service |
| `failed` | The install or the onboarding failed. `install_failed` says which |
| `replaced` | Another gateway has taken its place |

### For gateways

The routes for gateways need no Factory+ credentials, because the scout and the agent send the gateway's secret in the request body.

| Method | Path | Does |
| --- | --- | --- |
| `POST` | `box/scout` | Registers a waiting machine, or collects its installer settings once it is approved |
| `POST` | `box/:id/checkin` | Reports what an installed gateway is doing, and collects a job |
| `POST` | `box/:id/progress/:token` | The Ubuntu installer's webhook. Each event goes into the gateway's log, and the latest step becomes `install_step`. The token comes with the installer settings, lives only in memory and only works while the gateway installs |
| `POST` | `box/:id/install-journal/:token` | When the install fails, the installer's first error command sends the last 400 lines of its journal here as plain text, with the same token as the progress webhook, before it reports the failure. The depot keeps the end of it in memory as `install_journal`, with password hashes and the token removed, and the Admin shows it under the failed install. Taken only while the gateway installs or after it reports a failed install |
| `GET` | `payload/gateway-:sha.tar.gz` | The setup scripts |
| `GET` | `payload/k3s-:arch` | The K3s binary |
| `GET` | `payload/depot-stick-amd64.iso` | The depot stick, for a browser to download. It holds no settings and no secrets |
| `GET` | `boot/depot-boot-amd64.iso` | The small depot stick, about 120 MB. It boots the installer's kernel and an initrd that downloads `boot/depot-stick-amd64.iso`, checks it against the SHA-512 on its kernel command line and starts it |
| `GET` | `boot/depot-stick-amd64.iso` | The depot stick, for the small stick and `stick/boot-from-disk.sh` to download at boot |
| `GET` | `boot/vmlinuz-amd64`, `boot/initrd-amd64`, `boot/cmdline-amd64` | The small stick's kernel, initrd and kernel options, which `stick/boot-from-disk.sh` puts in a boot menu entry |
| `GET` | `payload/ubuntu/:arch/...` | The package lists and pool of the Ubuntu Server image the stick is built from, laid out as a package mirror. The installer uses it to install Ubuntu's packages, which the stick leaves out. apt checks every file against the image's package lists, which Ubuntu signs |

## ConfigDB

Each approved gateway is an object of class *Cell gateway* (`e763cbcd-157c-40d5-8e54-87c0647d9e07`).

| Application | UUID | Holds |
| --- | --- | --- |
| Cell gateway provisioning | `a67ed556-80e0-43d2-bd6e-3d25122b9a80` | The gateway's record: hardware, settings, state and history |
| Cell gateway provisioning private state | `90b6d8ce-d5e3-4c9e-afde-624f93d893b4` | Hashes of the gateway's secret and of its admin password |

The service does not write what changes every few seconds to the ConfigDB: when the gateway last called, whether a cable is in, and the gateway's log.

## Auth

| Permission | UUID | Allows |
| --- | --- | --- |
| Provision gateways | `f8a2ad0a-6a2f-4b1a-b8fe-958e7b01fd94` | Using the Gateway Depot, which gives root on gateways and the edge clusters they join. Grant it with a wildcard target |

Administrators hold Provision gateways by default. Grant it only to people you would trust with root on every edge cluster:

* The person who approves a gateway sets its admin account's SSH keys and password. That account can use `sudo`, so the person has root on the gateway.
* Root on a control plane reads every Secret in the cluster, which Sealed Secrets has already decrypted, and the sealing keys. Root on a worker reads the Secrets of the pods that run on it.
* A holder can approve a machine of their own and join it to any cluster the depot built, or have it take the place of a host in a cluster the depot did not build. That gives them root on a node of that cluster, as a control plane if they choose.

The service's own account, `sv1gatewaydepot`, may keep its records, create and name edge clusters, read which hosts edge deployments are pinned to, ask the Cluster Manager for enrolment tokens, and read who holds Provision gateways.

## Helm values

Set these under `gatewayDepot` in the ACS Helm values.

| Value | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Deploy the service. It adds the host `gateway-depot.<acs.baseUrl>`, which must resolve. With Let's Encrypt, a host with no DNS record stops the whole certificate from renewing |
| `gateway.registryMirror` | empty | A container mirror for K3s on the gateways. Empty means none |
| `gateway.aptMirror` | empty | An apt mirror for the gateways. Empty means the Ubuntu archive |
| `gateway.aptMirrorKey` | empty | The mirror's OpenPGP signing key, armored or binary. Empty means fetch `<aptMirror>/keyring.gpg` |
| `gateway.aptMirrorKeySha256` | empty | The SHA-256 of the key file. Required when the key is fetched, checked when given |
| `gateway.aptMirrorOrigin` | empty | The origin the mirror publishes with. Empty means trust the mirror's host |
| `gateway.adminUser` | `fplusadmin` | The default name of the admin user on a gateway |
| `gateway.locale` | `en_GB.UTF-8` | The gateway's locale |
| `gateway.keyboard` | `gb` | The gateway's keyboard layout |
| `gateway.timezone` | `Europe/London` | The gateway's timezone |
| `gateway.ntpServers` | `[]` | The time servers for the gateways, as a list of host names or addresses. A gateway can be given its own at approval. Empty means Ubuntu's default |
| `gateway.privateCA` | `false` | Set `true` if you built the depot stick by hand with a CA certificate (`stick/build-stick.sh -C`) because ACS uses a private CA |
| `gateway.privateCASecret` | empty | A Secret in the release namespace whose `ca.crt` is the CA certificate, if ACS uses a private CA. The depot stick the chart builds then carries it, and `privateCA` is taken as `true` |
| `stick.enabled` | `true` | Build the depot stick in the cluster, for download from the Admin |
| `stick.storage` | `10Gi` | Space for the Ubuntu image and the stick. The service also serves Ubuntu's packages from the image, so it stays on the volume |
| `stick.storageClass` | empty | The storage class for that volume. Empty means the default |
| `stick.ubuntuIsoUrl` | empty | Where to download the Ubuntu Server image from, if not `releases.ubuntu.com` |
| `stick.bootOverHttp` | `true` | Also build the small stick and the boot files, and serve `/v1/boot/` over plain HTTP on port 80, even when `acs.secure` is `true`. The installer's initramfs has no HTTPS client, so the small stick downloads the full stick over HTTP and checks it against a checksum it got over HTTPS. Turn this off if port 80 is closed or redirects to HTTPS |

The locale, keyboard and timezone defaults suit the United Kingdom. Change them for sites elsewhere.

## The depot stick

People download the depot stick from the Gateway Depot page of the Admin and write the image to a USB stick. [Provision a cell gateway](../guides/edge/provision-a-cell-gateway.md) shows where the download is. A machine booted from the stick does not touch its disk until someone approves it.

The chart builds the stick with a Job that runs `stick/bake.sh` on every install and upgrade. The Job downloads the Ubuntu Server image and checks the image against a pinned checksum. The Job then adds the scout and the service's address, and writes the result to a volume the service serves the stick from. The Job does nothing when the stick on the volume was already built from the same address, scout, build script and Ubuntu version, so most upgrades leave it alone.

The depot stick image fits on a 2 GB USB stick. Most of the Ubuntu image is a pool of packages for installing without a network, plus a second kernel, and the depot stick leaves out both. A gateway installs Ubuntu's packages from the service instead, and the service reads them out of the Ubuntu image on the volume. The gateway therefore gets exactly the packages a stock install from the image would give it. After the install, the gateway's package sources are Ubuntu's own, or the site's apt mirror if `gateway.aptMirror` is set.

The Job needs to reach `releases.ubuntu.com`, or the address in `stick.ubuntuIsoUrl`. The volume attaches to one node, so the Job runs on the node the service runs on.

To build a stick by hand, for example with `stick.enabled` off, run these from a checkout of this repository.

```sh
cd acs-gateway-depot
stick/fetch.sh
stick/build-stick.sh -u https://gateway-depot.<acs.baseUrl>
```

Add `-C ca.pem` if the service's certificate comes from a private CA, and set `gateway.privateCA: true`. A stick built this way keeps Ubuntu's package pool, because a service with `stick.enabled` off has no Ubuntu image to serve packages from. A stick with the pool needs a USB stick larger than 2 GB. Add `-l` to leave the pool out when the service does build its own stick, as `stick/bake.sh` does.

## Testing

`acs-gateway-depot/test/vm.sh` runs a depot stick in a QEMU virtual machine with a northbound and a southbound port. With `VM_NET=shared`, any number of named VMs share one northbound network and can form a cluster. `acs-gateway-depot/test/local-depot.js` runs the depot service on the same machine with Factory+ faked. VMs can then be approved and onboarded with no ACS install. The comment at the top of each script says how to use it.

## Related

* [Edge clusters](../concepts/edge-clusters.md), how central ACS manages edge clusters.

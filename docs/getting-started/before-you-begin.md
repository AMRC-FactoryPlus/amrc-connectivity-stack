# Before you begin

Before you install ACS on a test cluster, check that you have everything in the list below, with the command given for each item. At the end you choose three values that you keep for the rest of the [getting-started path](README.md).

Work through the list in order and tick each item. The names in this guide are examples (`acs.example.com`, `ACS.EXAMPLE.COM`, `my-org`), so replace them with your own wherever they appear.

## Checklist

- [ ] [A computer to work from](#a-computer-to-work-from)
- [ ] [A central cluster you can install into](#a-central-cluster-you-can-install-into)
- [ ] [A default StorageClass](#a-default-storageclass)
- [ ] [A load balancer for the ACS ports](#a-load-balancer-for-the-acs-ports)
- [ ] [DNS records you can create](#dns-records-you-can-create)
- [ ] [A second machine for the edge cluster](#a-second-machine-for-the-edge-cluster)
- [ ] [The three values that name your install](#the-three-values-that-name-your-install)

## A computer to work from

You run Helm and kubectl from your own computer, and you use its browser to open the Admin.

- Helm 3.14 or later, or Helm 4. The repository's CI renders the ACS chart with Helm 3.17.3, 4.0.0 and 4.2.3.
- kubectl, with a kubeconfig for the central cluster.

Check:

```sh
helm version
kubectl version
```

`helm version` shows `v3.14` or later, or a `v4` version. `kubectl version` shows a server version, which means kubectl can reach the cluster.

## A central cluster you can install into

The central cluster runs the ACS services. You need cluster-admin rights on it, because the chart creates cluster-wide objects such as custom resource definitions, cluster roles and a `kubegres-system` namespace.

Check:

```sh
kubectl auth can-i '*' '*' --all-namespaces
```

The answer is `yes`.

The central nodes must be amd64 (x86_64), because the central ACS images are built for amd64 only. Check:

```sh
kubectl get nodes -L kubernetes.io/arch
```

The `ARCH` column shows `amd64` for every node.

Keep these limits in mind:

- One ACS per cluster: the chart creates cluster-wide objects with fixed names, so a second ACS install on the same cluster clashes with the first.
- Release name: the Helm release must be called `acs`, because some templates use the service names that Helm gives under that name. [Install ACS](install-acs.md) uses that name.
- Kubernetes version: the chart does not declare a minimum Kubernetes version, and the maintainers do not publish a list of tested versions.
- Size: no minimum node size is published. Apart from small requests on the Kubegres operator, the chart sets a resource request only on InfluxDB (250m CPU and 1 GiB memory). The requests in `deploy/values.yaml` are therefore a lower bound and do not tell you how big a node you need.
- Internet access: the cluster pulls images from public registries, including `ghcr.io`, `docker.io` and `registry.k8s.io`. The Gateway Depot also downloads an Ubuntu Server image from `releases.ubuntu.com` when it builds its USB install stick.

## A default StorageClass

ACS stores its databases, Git repositories, files and history on persistent volumes, and it requests them from the cluster's default StorageClass. Without a default StorageClass, the volumes stay `Pending` and the install never finishes.

Check:

```sh
kubectl get storageclass
```

One StorageClass is marked `(default)`.

With the chart's default values, ACS asks for at least 56 GiB of volumes, plus the Grafana and InfluxDB volumes, whose sizes come from those charts' own defaults.

## A load balancer for the ACS ports

ACS brings its own Traefik, which receives all traffic from outside the cluster through one Service of type `LoadBalancer`. Your cluster needs something that gives that Service an external address, such as K3s ServiceLB, MetalLB or a cloud load balancer.

The test install uses these TCP ports on that address:

| Port | What uses it |
|---|---|
| 80 | Every web page and API (plain HTTP on the test install) |
| 1883 | MQTT, which Edge Agents use to publish data |
| 88 | Kerberos (KDC) |
| 464 | Kerberos password changes |
| 749 | Kerberos administration, which the edge bootstrap uses |

Traefik also opens ports 443 and 8883, which the test install does not use.

> [!NOTE]
> K3s installs its own Traefik by default, and that Traefik also wants ports 80 and 443 from ServiceLB. If your central cluster is K3s, install K3s with `--disable traefik` to leave those ports free for the ACS Traefik. [Install ACS](install-acs.md) shows how to check that the ACS Traefik got its address.

You see the load balancer's address after the install, in [Install ACS](install-acs.md).

## DNS records you can create

Every ACS service has its own host name under one base name, such as `admin.acs.example.com` and `grafana.acs.example.com`. You need a DNS zone where you can add two records, both pointing at the load balancer address:

- a wildcard record, `*.acs.example.com`
- a record for the base name itself, `acs.example.com`

You create the records after the install, when you know the address.

Both your computer and the edge machine must resolve these names through a DNS server. An entry in `/etc/hosts` is not enough for the edge machine, because pods on the edge cluster do not read the host's `/etc/hosts`.

Services inside the central cluster must also resolve these names, for example `openid.acs.example.com` for sign-in. The test install turns on the chart's CoreDNS redirect, which answers these names inside the cluster with the address of the ACS Traefik. The redirect writes a `coredns-custom` ConfigMap in `kube-system`, which K3s's CoreDNS reads. If your distribution's CoreDNS does not read that ConfigMap, the cluster's own DNS must resolve the names to an address that pods can reach.

## A second machine for the edge cluster

The edge cluster runs the Edge Agent and its drivers, close to the devices. In the getting-started path the edge cluster is a separate Linux machine, which can be a virtual machine. You install K3s on the edge machine in [Connect an edge cluster](connect-an-edge-cluster.md).

The edge machine needs:

- Linux on amd64 (x86_64) or arm64, with `sudo` rights
- outbound internet access, to install K3s and pull the edge images
- network access to the central load balancer on ports 80, 1883, 88 and 749
- DNS that resolves the ACS names, as above

Check, on the edge machine:

```sh
uname -m
```

The answer is `x86_64` or `aarch64`.

## The three values that name your install

Choose these three values now and write them down. You put the values in the values file in [Install ACS](install-acs.md).

| Value | Example | What it does |
|---|---|---|
| Organisation | `my-org` | Names your site in ACS. It is the start of the Sparkplug group name that each edge cluster publishes its MQTT data under, and the setup Job places any device that has no ISA-95 placement under an Enterprise with this name. |
| Base URL | `acs.example.com` | The DNS name every service is served under, as `<service>.<base URL>`. |
| Kerberos realm | `ACS.EXAMPLE.COM` | The realm of every user and service account. By convention it is the base URL in capitals. Choose it with care, because every account is made in this realm. |

> [!IMPORTANT]
> The chart's default organisation is `AMRC`. Set your own, because the organisation appears in the names of your edge clusters' Sparkplug groups.

Next: [Install ACS](install-acs.md).

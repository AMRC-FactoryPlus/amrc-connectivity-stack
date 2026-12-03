# Getting started with ACS

Try the AMRC Connectivity Stack (ACS) on a test cluster before you install ACS for real use. The steps take an operator who knows basic Kubernetes and Helm from an empty cluster to live data from a device on screen.

You install ACS on a Kubernetes cluster, the central cluster, and join a second Linux machine to it as an edge cluster. On that edge cluster you create a device that sends a sine wave made up by the Test driver, so you need no industrial hardware. At the end you see the wave change in the ACS Admin web console and in Grafana.

> [!WARNING]
> This path installs ACS over plain HTTP, with no TLS, so passwords and data cross the network unencrypted. Use it only on a test network. To install ACS for real use, follow [Install ACS for production](../guides/operate/install-for-production.md).

## What you need

- A Kubernetes cluster you can install into as cluster administrator, with amd64 (x86_64) nodes, a default StorageClass and a load balancer.
- A second Linux machine for the edge cluster, which can be a virtual machine.
- A DNS zone where you can add a wildcard record.
- Helm 3.14 or later, or Helm 4, and kubectl, on the computer you work from.

[Before you begin](before-you-begin.md) lists each requirement with a command that checks it.

## Which install to follow

| | This path (test install) | Production install |
|---|---|---|
| Traffic | Plain HTTP, and plain MQTT on port 1883 | HTTPS with your own certificate or Let's Encrypt, and MQTT over TLS on port 8883 |
| Use it for | Trying ACS and learning how the parts fit | Real devices and real data |
| Guide | The four pages below | [Install ACS for production](../guides/operate/install-for-production.md) |

## The steps

1. [Before you begin](before-you-begin.md). Check the cluster, the edge machine and DNS, and choose the three values that name your install.
2. [Install ACS](install-acs.md). Install the Helm chart, wait for setup to finish, and sign in to the Admin as `admin`.
3. [Connect an edge cluster](connect-an-edge-cluster.md). Create an ISA-95 Enterprise, the top of the site hierarchy that every device is placed in. Then install K3s on the edge machine and join the machine to ACS.
4. [See your first live data](first-live-data.md). Add an Edge Agent, a Test connection and a device, then watch the device's data in the Admin and Grafana.

```mermaid
flowchart LR
    you["Your browser"] --> admin
    subgraph central["Central cluster"]
        admin["Admin, Grafana,<br/>MQTT broker and services"]
    end
    subgraph edge["Edge cluster (K3s)"]
        agent["Edge Agent"] --- test["Test driver"]
    end
    agent -- "Sparkplug B over MQTT" --> admin
```

To learn how the parts fit together before you start, read [How ACS works](../concepts/how-acs-works.md).

Next: [Before you begin](before-you-begin.md).

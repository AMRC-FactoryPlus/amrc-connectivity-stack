# AMRC Connectivity Stack (ACS)

Collect, model and share industrial data with an open Factory+ stack on Kubernetes.

[Factory+](https://factoryplus.app.amrc.co.uk) is an open framework, published by the AMRC, for how factory machines and applications find each other, exchange data and keep it secure. ACS is its reference implementation, delivered as a Helm chart for a central Kubernetes cluster plus the charts and images that run on edge clusters beside your machines.

[![Latest release](https://img.shields.io/github/v/release/AMRC-FactoryPlus/amrc-connectivity-stack)](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases/latest)
[![Licence](https://img.shields.io/github/license/AMRC-FactoryPlus/amrc-connectivity-stack)](LICENSE)

[Get started](docs/getting-started/README.md) · [Documentation](docs/README.md) · [Release notes](docs/reference/release-notes.md) · [Contributing](CONTRIBUTING.md) · [Factory+ framework](https://factoryplus.app.amrc.co.uk)

## What ACS does

- **Connects devices.** An Edge Agent reads your devices through drivers for Modbus TCP, OPC UA, MQTT, REST, UDP, FTP, Beckhoff ADS and more. Edge Agents and their drivers run on Kubernetes edge clusters near your machines, and you set up and manage those edge clusters from the central cluster.
- **Models them.** Each device has a schema that describes its metrics, and a place in your site's ISA-95 hierarchy (enterprise, site, area, work center and work unit).
- **Publishes live data.** Edge Agents publish to the central MQTT broker in Sparkplug B, a standard MQTT payload format for industrial data, and ACS republishes every value as JSON on a Unified Namespace (UNS) topic named from the ISA-95 hierarchy.
- **Keeps history.** InfluxDB stores every value, and you can see it in Grafana and in the ACS Admin web console.
- **Shares data.** Datasets collect the history of chosen devices for people and applications to download, and the i3X API serves the hierarchy, live values and history to other systems.
- **Controls access.** One permission model decides who may read and change what, across every service and the MQTT broker, with sign-in through Kerberos or Keycloak.

## How it fits together

```mermaid
flowchart LR
    DEV["Devices"]
    subgraph edge["Edge cluster"]
        DRV["Drivers"] --> EA["Edge Agent"]
    end
    subgraph central["Central cluster"]
        MQTT["MQTT broker"]
        DIR["Directory"]
        CDB["ConfigDB"]
        AUTH["Auth"]
        INFLUX[("Historians and InfluxDB")]
        ADMIN["Admin"]
        GRAF["Grafana"]
        I3X["i3X API"]
    end
    USERS["Users"]
    APPS["Applications"]

    DEV -->|"device protocol"| DRV
    EA -->|"Sparkplug B"| MQTT
    EA -.->|"finds services"| DIR
    EA -.->|"reads its config"| CDB
    MQTT -.->|"permissions"| AUTH
    MQTT --> INFLUX
    MQTT -->|"live values"| I3X
    INFLUX --> I3X
    INFLUX --> GRAF
    ADMIN --> CDB
    ADMIN --> I3X
    USERS --> ADMIN
    USERS --> GRAF
    APPS --> I3X
```

[How ACS works](docs/concepts/how-acs-works.md) has the full picture, with every service.

## Where do you want to start

| I want to | Read this |
|---|---|
| Try ACS on a test cluster | [Getting started](docs/getting-started/README.md) |
| Install ACS for production | [Install ACS for production](docs/guides/operate/install-for-production.md) |
| Connect a device | [Connect a device](docs/guides/edge/connect-a-device.md) |
| Understand how ACS works | [How ACS works](docs/concepts/how-acs-works.md) |
| Upgrade an existing install | [Upgrade ACS](docs/guides/operate/upgrade.md) and the [release notes](docs/reference/release-notes.md) |
| Write a driver or contribute | [Contributing to ACS](CONTRIBUTING.md) |

## Quickstart in brief

You need a Kubernetes cluster with amd64 nodes, a default StorageClass and a load balancer, a DNS zone where you can add a wildcard record, and Helm 3.14 or later (or Helm 4) with kubectl. [Before you begin](docs/getting-started/before-you-begin.md) has a command that checks each one.

You write a `values.yaml` that sets your organisation, base URL and Kerberos realm, and says how ACS serves TLS. [Install ACS](docs/getting-started/install-acs.md) gives a complete one for a test install. With that file, the install is three commands:

```sh
helm repo add acs https://amrc-factoryplus.github.io/amrc-connectivity-stack/build
helm repo update
helm install acs acs/amrc-connectivity-stack --version 7.12.0 \
  --namespace factory-plus --create-namespace \
  -f values.yaml --wait --timeout 30m
```

The release name must be `acs`. [Install ACS](docs/getting-started/install-acs.md) also gives the DNS records to create, how to tell when setup has finished and how to sign in as `admin`.

## What you get

Every service is served at `<name>.<baseUrl>`, where `<baseUrl>` is the base URL from your values file. These are the ones people open first.

| Hostname | What it is |
|---|---|
| `admin.<baseUrl>` | The ACS Admin, the web console where you set up edge clusters, devices, schemas and users, and browse live data and history |
| `grafana.<baseUrl>` | Grafana, with data sources for the stored history |
| `mqtt.<baseUrl>` | The MQTT broker, on port 8883 over TLS, or port 1883 on a test install without TLS |
| `i3x.<baseUrl>` | The i3X API, which other systems use to read the hierarchy, live values and history |
| `openid.<baseUrl>` | Keycloak, which runs sign-in for the Admin, Grafana and the APIs |

[Hostnames and ports](docs/reference/hostnames-and-ports.md) lists every hostname and port.

## Repository layout

- `acs-*` are the ACS services. Most run on the central cluster, and `acs-edge` is the Edge Agent.
- `edge-*` are the edge drivers, one per protocol, and `edge-helm-charts` holds the charts ACS deploys to edge clusters.
- `lib/` holds the client and driver libraries that the services and drivers share.
- `deploy/` is the Helm chart for the central cluster.
- `docs/` is the documentation.

[Components](docs/reference/components.md) lists every directory with what it is and its status.

## Get help and contribute

- [Getting help](SUPPORT.md) says where to ask a question, report a bug or suggest a feature.
- [Contributing](CONTRIBUTING.md) covers the branch model, commits and pull requests.
- [Security policy](SECURITY.md) says how to report a vulnerability privately.

## Maintainers

| Name | Email |
|---|---|
| Alex Godbehere | <alex.godbehere@amrc.co.uk> |

## Licence

ACS is released under the [MIT licence](LICENSE).

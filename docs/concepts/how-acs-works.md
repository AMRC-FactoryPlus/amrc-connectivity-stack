# How ACS works

This page explains what the AMRC Connectivity Stack (ACS) is made of and how a value travels from a machine on the shop floor to a dashboard. It is for operators and evaluators who want a picture of the whole system before they install it or change it.

## Factory+ and ACS

[Factory+](https://factoryplus.app.amrc.co.uk) is an open framework, published by the AMRC, that describes how factory machines and applications find each other, exchange data and keep that data secure. It defines roles (a Directory, a Configuration Store, an Auth service, an MQTT broker, historians and others) and conventions (how Sparkplug B is used, schemas, and a Unified Namespace), but it is a specification and not software. Sparkplug B is an open specification for industrial data over MQTT, the publish and subscribe messaging protocol that all ACS device data travels on.

ACS is an open-source implementation of the whole framework. It ships as one Helm chart that installs every shared service onto a Kubernetes cluster, plus Helm charts and container images for the smaller clusters that run next to the machines. The ACS code still uses some names that the framework has since retired, so this documentation says "ConfigDB" for the framework's Configuration Store, because that is the name you see in the Admin and in the code.

## Central and edge clusters

An ACS installation has two kinds of Kubernetes cluster:

- **The central cluster** runs the ACS Helm chart. It holds the shared services: the MQTT broker, the Kerberos KDC (the server that holds accounts and checks passwords), Keycloak (browser sign-in), Auth, ConfigDB, the Directory, the historians and their InfluxDB database, the data services, Grafana and the Admin (the web console). There is one central cluster per installation.
- **Edge clusters** run close to the machines, often on a small industrial PC (a cell gateway). Each one runs Edge Agents and the drivers that talk to devices. An edge cluster has no copy of the central services. It reaches them over the network, and after a one-off bootstrap the central cluster manages what runs on it through Git and Flux, so nobody has to log in to the edge machine to change it.

The central chart does not install Edge Agents, so to collect data from a device you need at least one edge cluster, which [Edge clusters](edge-clusters.md) explains.

## Architecture

The graph shows the components the chart enables by default, one edge cluster and the main connections between them. Arrows show the direction a request or a message travels. Dotted arrows are lookups and checks rather than data.

```mermaid
flowchart TB
    DEV["Industrial device"]

    subgraph edgecluster["Edge cluster"]
        direction TB
        subgraph pod["Edge Agent pod"]
            DRV["Driver<br/>edge-*"]
            EA["Edge Agent<br/>acs-edge"]
        end
        FLUX["Flux"]
        ESYNC["Edge Sync<br/>acs-edge-sync"]
        EKRB["KerberosKey operator<br/>acs-krb-keys-operator"]
        EMON["Edge monitor<br/>acs-monitor"]
    end

    subgraph central["Central cluster"]
        direction TB
        subgraph data["Messaging and history"]
            MQTT["MQTT broker<br/>acs-mqtt"]
            ING["acs-ingest<br/>historians and UNS ingester"]
            INFLUX[("InfluxDB<br/>buckets default and uns")]
        end
        subgraph control["Configuration, discovery and permissions"]
            DIR["Directory<br/>acs-directory"]
            CDB["ConfigDB<br/>acs-configdb"]
            AUTH["Auth<br/>acs-auth"]
            CMD["Command Escalation<br/>acs-cmdesc"]
            PW["Placement watcher<br/>acs-placement-watcher"]
            SS["Service setup Job<br/>acs-service-setup"]
            PG[("PostgreSQL")]
        end
        subgraph ident["Identity"]
            KDC["Kerberos KDC<br/>acs-identity"]
            KRBOP["KerberosKey operator<br/>acs-krb-keys-operator"]
            KC["Keycloak<br/>acs-keycloak"]
            UADM["User Admin<br/>acs-user-admin"]
        end
        subgraph products["Data services"]
            I3X["i3X API<br/>acs-i3x"]
            DA["Data Access<br/>acs-data-access"]
            FILES["Files<br/>acs-files"]
        end
        subgraph edgemgmt["Edge management"]
            CM["Cluster Manager<br/>acs-cluster-manager"]
            GIT["Git server<br/>acs-git"]
            GD["Gateway Depot<br/>acs-gateway-depot"]
            CMON["Central monitor<br/>acs-monitor"]
        end
        subgraph ui["User interfaces"]
            ADMIN["Admin<br/>acs-admin"]
            GRAF["Grafana"]
            VIS["Visualiser<br/>acs-visualiser"]
        end
    end

    DEV -->|"device protocol"| DRV
    DRV -->|"local driver broker"| EA
    EA -->|"Sparkplug B"| MQTT
    EA -.->|"reads its config"| CDB
    EA -.->|"finds services"| DIR

    MQTT -->|"Sparkplug"| ING
    ING -->|"UNS/v1 JSON"| MQTT
    ING -->|"writes"| INFLUX
    MQTT -->|"births and deaths"| DIR
    MQTT -.->|"MQTT permissions"| AUTH
    MQTT -.->|"Kerberos"| KDC

    MQTT -->|"UNS live values"| I3X
    INFLUX -->|"uns bucket"| I3X
    CDB -->|"devices and placements"| I3X
    INFLUX --> DA
    CDB -->|"dataset definitions"| DA
    INFLUX --> GRAF

    PW -->|"ISA-95 tags in Edge Agent config"| CDB
    CMD -->|"Sparkplug commands"| MQTT
    SS -->|"loads configuration"| CDB
    SS --> AUTH
    SS -->|"service addresses"| DIR
    SS -->|"edge Helm charts"| GIT
    CDB --> PG
    AUTH --> PG
    DIR --> PG
    KC --> PG

    KC -.->|"users and groups"| AUTH
    KC -->|"sign-in"| ADMIN
    KC -->|"sign-in"| GRAF
    KC -->|"sign-in"| VIS
    KRBOP --> KDC
    UADM --> KDC

    ADMIN --> CDB
    ADMIN --> AUTH
    ADMIN --> CMD
    ADMIN --> I3X
    ADMIN --> DA
    ADMIN --> FILES
    ADMIN --> CM
    ADMIN --> GD
    ADMIN --> UADM
    VIS -->|"MQTT over WebSocket"| MQTT

    GD --> CM
    CM -->|"cluster repositories"| GIT
    FLUX -->|"pulls manifests and charts"| GIT
    ESYNC -->|"reads deployments"| CDB
    ESYNC --> FLUX
    FLUX -->|"installs"| pod
    EKRB --> KDC
    EMON -->|"health as Sparkplug"| MQTT
    EMON -.->|"config reload requests"| CMD
    CMON -->|"watches edge monitors"| MQTT
```

The component names under each box are the directories in this repository. [Components](../reference/components.md) lists every component, including the optional ones that the chart leaves off by default.

## The services every other service depends on

Four central services hold the system together. Almost every other component calls the Directory, ConfigDB and Auth, and ACS clients send their commands to devices through Command Escalation.

### The Directory finds services and devices

An ACS client is normally given one address, the Directory's, and asks the Directory where the other services are. The Admin in your browser starts from `directory.<baseUrl>` and an Edge Agent is given the Directory's URL when it is deployed. The service-setup Job registers each service's address with the Directory on every install and upgrade.

The Directory also watches every Sparkplug birth and death on the MQTT broker, so it knows which nodes and devices are online, what schemas they publish and when they last changed state.

### ConfigDB holds the configuration

ConfigDB is the central store of what exists and how it is configured. Everything ACS knows about (a device, an edge cluster, a schema, a person) is an object with a UUID, and each kind of configuration is an **application** with at most one JSON entry per object. An Edge Agent's whole configuration, for example, is one entry in the Edge Agent config application. Services read their configuration from ConfigDB, and many of them watch it through ConfigDB's change notifications, so a change you make in the Admin reaches them while they run. [The ConfigDB object model](configdb-object-model.md) explains objects, classes and ranks in depth.

### Auth decides who may do what

Auth holds the permissions. A **grant** says that a principal (a person, a service or an Edge Agent) may use a permission on a target, and each service asks Auth whether a caller holds the grant it needs. Auth does not check passwords. The Kerberos KDC checks passwords and keytabs, and Keycloak signs people in to the web interfaces and issues the tokens that services accept. [Access control](access-control.md) explains principals, groups and grants.

### Command Escalation sends commands

In Sparkplug only a trusted host should send commands to a node or device, so ACS clients send commands through Command Escalation, which checks the caller's permission in Auth before it publishes the Sparkplug command. The most common commands are a rebirth (asking a device to publish its birth again) and a reload of an Edge Agent's configuration.

## How configuration reaches the edge

When you configure a device in the Admin, the Admin writes the device's settings and its node's Edge Agent config to ConfigDB. If the device has an ISA-95 placement, the placement watcher adds the ISA-95 hierarchy tags to the same Edge Agent config.

On the edge cluster, the edge monitor watches the Edge Agent config entry in ConfigDB. When the entry changes, the edge monitor asks Command Escalation to send the Edge Agent the `Node Control/Reload Edge Agent Config` command, and the Edge Agent reads its configuration again.

Deployments work through Git rather than through calls into the edge cluster. An Edge deployment entry in ConfigDB says which chart runs on which cluster. Edge Sync, running on the edge cluster, reads those entries and creates the Flux objects for them, and Flux installs the charts from the central Git server. [Edge clusters](edge-clusters.md) covers this path in full.

## One value from device to Grafana

This section follows one reading, a coolant temperature, from a machine to a Grafana chart. The example uses an edge cluster named `cell-01`, an Edge Agent named `agent-01`, a device named `press-01`, an installation whose `acs.organisation` value is `my-org`, and an ISA-95 placement (the device's position in the plant hierarchy) of `My Org / Site A / Machining / Cell 1`.

```mermaid
sequenceDiagram
    participant Dev as Device
    participant Drv as Driver
    participant EA as Edge Agent
    participant MQTT as MQTT broker
    participant Ing as acs-ingest
    participant Inf as InfluxDB
    participant Out as Grafana and i3X

    EA->>Drv: poll (fpEdge1/...)
    Drv->>Dev: read register
    Dev-->>Drv: raw value
    Drv->>EA: data packet (fpEdge1/...)
    EA->>MQTT: DDATA on spBv1.0/my-org-cell-01/...
    MQTT->>Ing: Sparkplug message
    Ing->>Inf: point in bucket default
    Ing->>MQTT: JSON on UNS/v1/My Org/Site A/...
    MQTT->>Ing: UNS message
    Ing->>Inf: point in bucket uns
    Inf-->>Out: history
    MQTT-->>Out: live value (i3X)
```

### 1. The driver reads the device

A driver is a container that speaks one device protocol, such as Modbus TCP or OPC UA. It runs as a sidecar in the Edge Agent's pod and talks to the Edge Agent over a small MQTT broker inside the Edge Agent, on topics under `fpEdge1/<connection>/`. The Edge Agent tells the driver which addresses to read and asks it to poll them, and the driver reads the register and publishes the raw bytes on `fpEdge1/<connection>/data/<data topic>`. The driver knows nothing about Sparkplug, ConfigDB or the central cluster. [The Edge Agent and drivers](edge-agent-and-drivers.md) explains the split.

### 2. The Edge Agent publishes Sparkplug

The Edge Agent decodes the packet using the connection's payload format and the type its configuration gives for the metric (for example a 32-bit float), and applies the metric's deadband (the smallest change from the last reported value that is worth sending). It then publishes the value in a Sparkplug B DDATA message, the message that carries new values for one device, to the central MQTT broker on the topic `spBv1.0/my-org-cell-01/DDATA/agent-01/press-01`. The Sparkplug group `my-org-cell-01` is the organisation name and the cluster name, the node `agent-01` is the Edge Agent and the device `press-01` is the device's name in ConfigDB.

Before the first DDATA the Edge Agent published a DBIRTH for `press-01`, which lists every metric with its full name (here `Coolant/Temperature`), type, unit and the device's `Schema_UUID` and `Instance_UUID`. DDATA messages refer to metrics by a short alias from the birth, so a consumer has to have seen the birth to read them. ACS timestamps are in nanoseconds since 1970, not the milliseconds the Sparkplug specification uses.

The Edge Agent signs in to the broker as the Kerberos principal `nd1/cell-01/agent-01`, and the broker checks its MQTT permissions in Auth. Those permissions let an Edge Agent publish only under its own group and node.

### 3. The broker passes the message on

The broker delivers the DDATA to every client subscribed to it. The Directory has already recorded `press-01` as online from its DBIRTH. The service that turns the value into history is `acs-ingest`, one pod with three parts.

### 4. acs-ingest stores the value and republishes it

- The **Sparkplug historian** writes the value to the InfluxDB bucket `default`. The measurement is the last part of the metric name and a suffix for its type (`Temperature:d` for a float), and the point is tagged with the Sparkplug `group`, `node` and `device`, the metric's `path`, its `unit` and the schema and instance UUIDs from the birth.
- The **UNS ingester** republishes the value on the Unified Namespace (UNS), a second MQTT topic tree named by the device's ISA-95 position. Because `press-01` has a placement, the value goes out as `{"timestamp":"2026-12-03T10:15:00.000000000Z","value":21.5}` on `UNS/v1/My Org/Site A/Machining/Cell 1/Edge/press-01/Coolant/Temperature`.
- The **UNS historian** subscribes to `UNS/v1/#` and writes the same value to the InfluxDB bucket `uns`, tagged with the ISA-95 levels.

A metric whose **Record** switch is off in the device's origin map (the mapping from the device's schema to driver addresses, which you edit in the Admin) is published on Sparkplug and on the UNS but neither historian stores it. A device with no ISA-95 placement still reaches the `default` bucket, but it is not on the UNS, so it has nothing in the `uns` bucket. [Data and the UNS](data-and-the-uns.md) explains the topic trees and both buckets.

### 5. People read the value

- **Grafana** at `grafana.<baseUrl>` has a **Factory+** folder of dashboards that read the `default` bucket. The **By Device** dashboard lists every value of the `device` tag, so choosing `press-01` shows a chart for each of its measurements, including `Temperature:d`.
- **i3X** at `i3x.<baseUrl>` builds its tree of objects from the devices and placements in ConfigDB, takes live values from the UNS and reads history from the `uns` bucket. The Admin's Explorer page is an i3X client, so the same value appears there under the device's place in the ISA-95 hierarchy.
- **Data Access** keeps a default dataset for every placed device, which lets a person with the right grant download the history of `press-01` from the `uns` bucket as a file.
- The **Visualiser**, and the Visualiser page in the Admin, show Sparkplug traffic live as it crosses the broker.

## Components by role

The table lists the central components the chart enables by default. The values key is the top-level key in `deploy/values.yaml` that switches the component on or off and configures it.

| Role | Component | Values key | What it does |
|---|---|---|---|
| Messaging | MQTT broker (`acs-mqtt`) | `mqtt` | HiveMQ Community Edition with a Factory+ extension that accepts Kerberos and Keycloak tokens and enforces permissions from Auth |
| Messaging | `acs-ingest` | `historians`, `unsIngesters`, `ingest` | Sparkplug historian, UNS ingester and UNS historian in one pod |
| Storage | InfluxDB 2 | `influxdb2` | Time-series database with the buckets `default` and `uns` |
| Storage | PostgreSQL | `postgres` | Shared database for Auth, ConfigDB, the Directory and Keycloak |
| Configuration | ConfigDB (`acs-configdb`) | `configdb` | Objects, classes and JSON configuration entries |
| Discovery | Directory (`acs-directory`) | `directory` | Service addresses and device presence |
| Permissions | Auth (`acs-auth`) | `auth` | Principals, groups, grants and permission checks |
| Commands | Command Escalation (`acs-cmdesc`) | `cmdesc` | Checks permission and sends Sparkplug commands |
| Identity | Kerberos KDC (`acs-identity`) and the KerberosKey operator | `identity` | Accounts and keytabs for people, services and Edge Agents |
| Identity | Keycloak (`acs-keycloak`) | `openid` | Browser sign-in and tokens, with users taken from Auth |
| Identity | User Admin (`acs-user-admin`) | `userAdmin` | Creates a person's account in one step for the Admin |
| ISA-95 | Placement watcher (`acs-placement-watcher`) | `placementWatcher` | Writes each device's ISA-95 placement into its Edge Agent config |
| Data services | i3X (`acs-i3x`) | `i3x` | Read-only i3X 1.0 API for browsing objects, live values and history |
| Data services | Data Access (`acs-data-access`) | `dataAccess` | Datasets: named selections of device history to find and download |
| Data services | Files (`acs-files`) | `files` | File storage attached to ConfigDB objects |
| Edge management | Cluster Manager (`acs-cluster-manager`) | `clusterManager` | Sets up edge clusters, their Git repositories and bootstrap scripts |
| Edge management | Git server (`acs-git`) | `git` | Git repositories that Flux on each edge cluster pulls from, with mirroring of external repositories |
| Edge management | Gateway Depot (`acs-gateway-depot`) | `gatewayDepot` | Provisions a new cell gateway from the browser |
| Edge management | Central monitor (`acs-monitor`) | `monitor` | Watches the edge monitors |
| Setup | Service setup (`acs-service-setup`) | `serviceSetup` | Job that loads configuration into the services on every install and upgrade |
| Interfaces | Admin (`acs-admin`) | `admin` | The web console at `admin.<baseUrl>` |
| Interfaces | Grafana | `grafana` | Dashboards on the InfluxDB buckets |
| Interfaces | Visualiser (`acs-visualiser`) | `visualiser` | Live picture of MQTT traffic |
| Ingress | Traefik | `traefik` | Serves every hostname, and the MQTT and Kerberos ports |

Each component with a web interface or an HTTP API is served at `<name>.<baseUrl>`, and [Hostnames and ports](../reference/hostnames-and-ports.md) lists them. [Components](../reference/components.md) lists every component in the repository, with its status and a link to its README. The edge side (Edge Agent, drivers, Edge Sync, the edge monitor and the edge KerberosKey operator) is installed by Flux from the edge Helm charts, not by the central chart.

## Next steps

- [Edge clusters](edge-clusters.md) explains how the central cluster manages edge clusters.
- [Data and the UNS](data-and-the-uns.md) explains Sparkplug, the UNS, schemas and where history is stored.
- [Install ACS](../getting-started/install-acs.md) takes you through a first installation.

# Components

This page lists every component directory in the ACS repository, grouped by type, with what each one is, its language and its status. It is for operators who want to know what a pod or image is, and for contributors looking for the code behind a feature. Each directory name links to that component's README, which has its configuration, interfaces and build steps.

For how the components work together, read [How ACS works](../concepts/how-acs-works.md). For the edge drivers in more detail (protocols, Edge Scout support and first release), read [Drivers](drivers.md).

## Status values

| Status | Meaning |
|---|---|
| Stable | In use and maintained. Changes go through the normal review and release process. |
| Beta | Used for edge drivers only. Released and offered in the Admin, but with no automated tests in this repository. |
| Experimental | In the repository and may be built, but not ready to rely on. It may change or be removed without notice. |
| Unmaintained | Still in the repository, but nobody develops it, and the ACS release workflow does not build it. |

The "Turned on by" column names the key in [`deploy/values.yaml`](../../deploy/values.yaml) that controls a central component, with its default. The [Helm values reference](helm-values.md) explains these keys.

## Central services

These run on the central cluster and are installed by the ACS Helm chart in [`deploy/`](../../deploy/).

| Directory | What it is | Language | Status | Turned on by |
|---|---|---|---|---|
| [`acs-admin`](../../acs-admin/README.md) | ACS Admin, the web console for devices, edge clusters, access control, schemas, ISA-95 placement, datasets and live data. | JavaScript (Vue) | Stable | `admin.enabled` (on) |
| [`acs-auth`](../../acs-auth/README.md) | The Auth service. It holds principals, groups and grants, and answers permission checks for every other service. | JavaScript | Stable | `auth.enabled` (on) |
| [`acs-briefcase`](../../acs-briefcase/README.md) | Builds a briefcase (a zip of a dataset's data and description) for each Published dataset, so it can be shared outside Factory+. It can also deliver each briefcase to Azure Blob Storage. | JavaScript | Stable | `briefcase.enabled` (off) |
| [`acs-cluster-manager`](../../acs-cluster-manager/README.md) | The Cluster Manager, the central side of edge management. It creates each edge cluster's Git repository, bootstrap script, enrolment token and sealed secrets. | JavaScript | Stable | `clusterManager.enabled` (on) |
| [`acs-cmdesc`](../../acs-cmdesc/README.md) | Command Escalation. It checks that a client may command a device, then sends the Sparkplug command (for example a rebirth) for it. | JavaScript | Stable | `cmdesc.enabled` (on) |
| [`acs-configdb`](../../acs-configdb/README.md) | ConfigDB (the Configuration Store). It holds objects, classes and the JSON configuration entries for each application, which is where almost all ACS configuration lives. | JavaScript | Stable | `configdb.enabled` (on) |
| [`acs-data-access`](../../acs-data-access/README.md) | Data Access. It lets people define, find and download datasets of device history from InfluxDB, and makes a default dataset for each placed device. | JavaScript | Stable | `dataAccess.enabled` (on) |
| [`acs-directory`](../../acs-directory/README.md) | The Directory. It tells clients where each service is, and records which Sparkplug devices are online from their births and deaths. | JavaScript | Stable | `directory.enabled` (on) |
| [`acs-files`](../../acs-files/README.md) | The Files service. It stores uploaded files on a volume and records them against ConfigDB objects. | JavaScript | Stable | `files.enabled` (on) |
| [`acs-gateway-depot`](../../acs-gateway-depot/README.md) | Gateway Depot. It turns a blank PC into a cell gateway: it builds a USB depot stick, lets a person approve the PC, installs Ubuntu and K3s, and enrols the gateway as an edge cluster. | JavaScript and shell | Stable | `gatewayDepot.enabled` (on) |
| [`acs-git`](../../acs-git/README.md) | The Git server, with Factory+ authentication. It holds each edge cluster's repository and the edge Helm charts that Flux pulls. | JavaScript | Stable | `git.enabled` (on) |
| [`acs-i3x`](../../acs-i3x/README.md) | The i3X API, a REST and server-sent events interface over the ISA-95 object tree, with live values from the UNS and history from InfluxDB. | TypeScript | Stable | `i3x.enabled` (on) |
| [`acs-identity`](../../acs-identity/README.md) | The Kerberos KDC (MIT krb5) for the Factory+ realm. | Dockerfile and shell | Stable | `identity.enabled` (on) |
| [`acs-ingest`](../../acs-ingest/README.md) | One pod with up to three parts: the Sparkplug historian, the UNS ingester and the UNS historian. | Elixir | Stable | `historians.sparkplug.enabled`, `unsIngesters.sparkplug.enabled` and `historians.uns.enabled` (all on). The pod runs if any of the three is on. |
| [`acs-keycloak`](../../acs-keycloak/README.md) | The Keycloak image used for browser sign-in (OpenID Connect), with the Factory+ user storage provider and the ACS login theme built in. | Dockerfile | Stable | `openid.enabled` (on) |
| [`acs-keycloak-spi`](../../acs-keycloak-spi/README.md) | The Keycloak user storage provider. It looks people up in the Auth service, checks their passwords against the KDC, and adds two claims to every token: `fp_principal_uuid`, the person's Factory+ principal UUID, and `fp_permissions`, the UUIDs of the permissions granted to them on Wildcard. It does no group lookups. | Java | Stable | Built into the `acs-keycloak` image |
| [`acs-krb-keys-operator`](../../acs-krb-keys-operator/README.md) | A Kubernetes operator that turns `KerberosKey` resources into Kerberos principals, with their keytabs or passwords in Secrets. It runs on the central cluster and on every edge cluster. | Python | Stable | `identity.enabled` (on), and the `edge-cluster` chart |
| [`acs-krb-utils`](../../acs-krb-utils/README.md) | A small image with the Kerberos command line tools, used for the chart's init and wait containers. | Dockerfile | Stable | Always used, through `shell.image` |
| [`acs-metadb`](../../acs-metadb/README.md) | MetaDB, an RDF-based alternative to ConfigDB. It can stand in as the ConfigDB service. | Java | Experimental | `metadb.enabled` (off) |
| [`acs-monitor`](../../acs-monitor/README.md) | The Edge Monitor, which runs on each edge cluster and reports its health as a Sparkplug node, and the central monitor, which watches the Edge Monitors. | JavaScript | Stable | `monitor.enabled` (on), and the `edge-cluster` chart |
| [`acs-mqtt`](../../acs-mqtt/README.md) | The MQTT broker, HiveMQ Community Edition with the Factory+ authentication extension. It carries all Sparkplug and UNS traffic. | Java | Stable | `mqtt.enabled` (on) |
| [`acs-placement-watcher`](../../acs-placement-watcher/README.md) | Writes each device's ISA-95 placement into its Edge Agent's configuration, which is how devices reach the UNS. | JavaScript | Stable | `placementWatcher.enabled` (on) |
| [`acs-service-setup`](../../acs-service-setup/README.md) | The service-setup Job. It runs on every install and upgrade, loads configuration into ConfigDB, Auth and the Directory, and runs migrations. | JavaScript | Stable | Always runs |
| [`acs-user-admin`](../../acs-user-admin/README.md) | User Admin. It creates a person's Kerberos principal and their ConfigDB and Auth records in one call, for the Admin's create user page. | Python | Stable | `userAdmin.enabled` (on) |
| [`acs-visualiser`](../../acs-visualiser/README.md) | The standalone Visualiser, a live picture of MQTT traffic by device. The Admin includes the same view. | JavaScript | Stable | `visualiser.enabled` (on) |

## Edge components

These run on edge clusters. The central chart does not install them. Flux on each edge cluster installs them from the edge Helm charts held in the central Git server. [Edge clusters](../concepts/edge-clusters.md) explains how.

| Directory | What it is | Language | Status | Installed by |
|---|---|---|---|---|
| [`acs-edge`](../../acs-edge/README.md) | The Edge Agent, a Sparkplug node that reads its configuration from ConfigDB, collects data from its drivers and publishes it to the central MQTT broker. | TypeScript | Stable | `edge-agent` chart |
| [`acs-edge-sync`](../../acs-edge-sync/README.md) | Edge Sync. It reads the cluster's edge deployments from ConfigDB, turns them into Flux resources, and reports the cluster's nodes back. | JavaScript | Stable | `edge-cluster` chart |
| [`acs-opcua-server-edge`](../../acs-opcua-server-edge/README.md) | An OPC UA server that exposes UNS topics as OPC UA tags on an edge cluster. | JavaScript | Stable | `opcua-server` chart |
| [`edge-helm-charts`](../../edge-helm-charts/README.md) | The edge Helm charts (`edge-cluster`, `edge-agent`, `mqtt-broker`, `uns-bridge`, `opcua-server`, `ntp-server`, `modbus-rest` and `node-red`) and the Flux install manifests (`flux-system`), and the image that service-setup runs to load them into the Git server. | Helm and JavaScript | Stable | Loaded into the Git server by service-setup |

## Edge drivers

Each driver is a container that runs beside the Edge Agent in its pod and talks one device protocol. [Drivers](drivers.md) has the full table, with the reason for each Beta and Experimental status, and [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md) explains how they work.

| Directory | Protocol or device | Language | Status |
|---|---|---|---|
| [`edge-ads`](../../edge-ads/README.md) | Beckhoff ADS (TwinCAT PLCs) | JavaScript | Beta |
| [`edge-bacnet`](../../edge-bacnet/README.md) | BACnet building devices | JavaScript | Experimental |
| [`edge-focas`](../../edge-focas/README.md) | FANUC CNC controls over FOCAS Ethernet (read-only) | Rust | Experimental |
| [`edge-ftp`](../../edge-ftp/README.md) | Files on FTP, FTPS and SFTP servers | JavaScript | Stable |
| [`edge-modbus`](../../edge-modbus/README.md) | Modbus TCP | JavaScript | Beta |
| [`edge-mqtt`](../../edge-mqtt/README.md) | Devices that publish to their own MQTT broker | Rust | Stable |
| [`edge-opcua`](../../edge-opcua/README.md) | OPC UA servers | Rust | Stable |
| [`edge-openprotocol`](../../edge-openprotocol/README.md) | Atlas Copco Open Protocol tightening controllers. It is built, but the Admin's driver list does not offer it. | JavaScript | Experimental |
| [`edge-pathfindr`](../../edge-pathfindr/README.md) | The Pathfindr asset-tracking cloud API | JavaScript | Stable |
| [`edge-rest`](../../edge-rest/README.md) | HTTP and REST devices | Rust | Stable |
| [`edge-rtde`](../../edge-rtde/README.md) | Universal Robots RTDE | JavaScript | Experimental |
| [`edge-sim`](../../edge-sim/README.md) | Replays recorded device behaviour (cassettes) as if the device were live, for demonstrations and tests | JavaScript | Stable |
| [`edge-test`](../../edge-test/README.md) | Generates test waveforms | JavaScript | Stable, for testing |
| [`edge-test-rs`](../../edge-test-rs/README.md) | Generates test waveforms, and is the reference layout for a Rust driver. Its driver definition, **Test (Rust)**, is hidden, so the Admin does not offer it for new connections. | Rust | Stable, for testing |
| [`edge-tplink-smartplug`](../../edge-tplink-smartplug/README.md) | TP-Link smart plugs | JavaScript | Beta |
| [`edge-udp`](../../edge-udp/README.md) | Devices that send UDP datagrams | Rust | Stable |

## Images and build support

These directories build images that other parts of ACS use. None of them is a service of its own.

| Directory | What it is | Language | Status |
|---|---|---|---|
| [`acs-base-images`](../../acs-base-images/README.md) | The base images that the JavaScript and Elixir service images build from, including variants with the Postgres client libraries. | Dockerfile | Stable |
| [`acs-openmetadata`](../../acs-openmetadata/README.md) | A patched OpenMetadata ingestion image, and the notes for the optional OpenMetadata deployment (`openmetadata.enabled`, off by default). | Dockerfile | Stable |
| [`acs-opensearch`](../../acs-opensearch/README.md) | A patched OpenSearch image for the optional OpenMetadata deployment. | Dockerfile | Stable |

## Libraries

These are shared code that services and drivers depend on, mostly through local `file:` dependencies. [Libraries](../development/libraries.md) explains how to use and build them.

| Directory | What it is | Language | Status |
|---|---|---|---|
| [`lib/edge-scout-schemas`](../../lib/edge-scout-schemas/README.md) | JSON Schemas for every Edge Scout message, and the test fixtures every implementation checks against. | JSON and JavaScript | Stable |
| [`lib/erl-kerlberos`](../../lib/erl-kerlberos/README.md) | A fork of the `kerlberos` Erlang Kerberos library. | Erlang | Stable |
| [`lib/ex-service-client`](../../lib/ex-service-client/README.md) | The Factory+ service client for Elixir services. | Elixir | Stable |
| [`lib/ex-sparkplug`](../../lib/ex-sparkplug/README.md) | A Sparkplug B library for Elixir services: it decodes topics and payloads into Elixir data. | Elixir | Stable |
| [`lib/java-base-pom`](../../lib/java-base-pom/) | The shared Maven parent POM for the Java components. | Java (Maven) | Stable |
| [`lib/java-service-client`](../../lib/java-service-client/README.md) | The Factory+ service client for Java. | Java | Stable |
| [`lib/js-edge-driver`](../../lib/js-edge-driver/README.md) | The base class for edge drivers written in JavaScript. | JavaScript | Stable |
| [`lib/js-gssapi`](../../lib/js-gssapi/README.md) | A fork of `gssapi.js`, the Kerberos GSSAPI bindings for Node.js. | JavaScript (native) | Stable |
| [`lib/js-json-schema-ref-parser`](../../lib/js-json-schema-ref-parser/README.md) | A vendored ES module build of `json-schema-ref-parser`. | JavaScript | Stable |
| [`lib/js-pg-client`](../../lib/js-pg-client/README.md) | Logging and transactions on top of `node-postgres`. | JavaScript | Stable |
| [`lib/js-rx-client`](../../lib/js-rx-client/README.md) | RxJS extensions to the JavaScript service client, for watching changes. | JavaScript | Stable |
| [`lib/js-rx-util`](../../lib/js-rx-util/README.md) | Shared RxJS operators. | JavaScript | Stable |
| [`lib/js-service-api`](../../lib/js-service-api/README.md) | Base classes for a Factory+ HTTP service (`WebAPI`, `APIError`). | JavaScript | Stable |
| [`lib/js-service-client`](../../lib/js-service-client/README.md) | The main Factory+ service client for JavaScript (`ServiceClient`), with service discovery, Kerberos and token authentication, and the well-known UUIDs. | JavaScript | Stable |
| [`lib/js-sparkplug-app`](../../lib/js-sparkplug-app/README.md) | Sparkplug application helpers for JavaScript. | JavaScript | Stable |
| [`lib/py-edge-driver`](../../lib/py-edge-driver/README.md) | A Python port of the JavaScript edge driver library. No driver in this repository uses it yet. | Python | Experimental |
| [`lib/py-python-kadmv`](../../lib/py-python-kadmv/README.md) | A patched `python-kadmin`, the Python bindings for Kerberos administration. | Python and C | Stable |
| [`lib/py-service-client`](../../lib/py-service-client/README.md) | The Factory+ service client for Python. | Python | Stable |
| [`lib/rs-edge-driver`](../../lib/rs-edge-driver/README.md) | The library for edge drivers written in Rust. | Rust | Stable |

## Tools

| Directory | What it is | Language | Status |
|---|---|---|---|
| [`acs-mcp`](../../acs-mcp/README.md) | An MCP (Model Context Protocol) server that lets AI agents call ConfigDB, Auth and the Directory. The maintainers call the HTTP APIs directly instead. | TypeScript | Unmaintained |
| [`tools/log-verbosity`](../../tools/log-verbosity/) | A benchmark that measures what debug logging costs on ConfigDB writes, and a script that shows how a chart change alters the rendered manifests. For contributors. | JavaScript and shell | Experimental |

## Third-party software the chart installs

The chart also installs these upstream components. They have no directory of their own in the repository.

| Component | What ACS uses it for | Turned on by |
|---|---|---|
| Traefik | Ingress for every web host, and the TCP entry points for MQTT and Kerberos | `traefik.enabled` (on) |
| Postgres, through the Kubegres operator | The database for Auth, ConfigDB, the Directory and Keycloak | `postgres.enabled` (on) |
| InfluxDB 2 | Storage for device history, in the buckets `default` (Sparkplug) and `uns` (UNS) | `influxdb2.enabled` (on) |
| Grafana | Dashboards over InfluxDB, with sign-in through Keycloak | `grafana.enabled` (on) |
| cert-manager | Let's Encrypt certificates | `acs.letsEncrypt.enabled` (off) |
| OpenMetadata and its dependencies | An optional data catalogue | `openmetadata.enabled` and `openmetadata-dependencies.enabled` (both off) |
| csi-driver-smb | Mounting SMB shares for OpenMetadata to catalogue | `openmetadataSmb.enabled` (off) |

## Related

- [How ACS works](../concepts/how-acs-works.md)
- [Hostnames and ports](hostnames-and-ports.md)
- [Helm values](helm-values.md)
- [Drivers](drivers.md)
- [Libraries](../development/libraries.md)

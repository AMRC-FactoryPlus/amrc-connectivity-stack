# ACS documentation

Start here to try the AMRC Connectivity Stack (ACS), run it, connect devices to it, read data from it or change its code.

> [!NOTE]
> The pages on the `dev` branch follow `dev`, so they can describe changes that are not in a release yet. If you run a released version of ACS, switch the GitHub branch selector to that version's tag, because the pages on the tag match your install. Tags up to `v7.13.0` have the older documentation.

## Where do you want to start

| I want to | Read this |
|---|---|
| Try ACS on a test cluster | [Getting started](getting-started/README.md) |
| Install ACS for production | [Install ACS for production](guides/operate/install-for-production.md) |
| Connect a device | [Connect a device](guides/edge/connect-a-device.md) |
| Understand how ACS works | [How ACS works](concepts/how-acs-works.md) |
| Upgrade an existing install | [Upgrade ACS](guides/operate/upgrade.md) and the [release notes](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases) |
| Write a driver or contribute | [Contributing to ACS](../CONTRIBUTING.md) |

## Getting started

The getting-started tutorial takes you from an empty test cluster to live data from a test device on screen.

- [Getting started with ACS](getting-started/README.md) explains the path and how it differs from a production install.
- [Before you begin](getting-started/before-you-begin.md) checks the cluster, the edge machine and DNS, and has you choose the values that name your install.
- [Install ACS](getting-started/install-acs.md) installs the Helm chart on a test cluster and signs you in to the Admin.
- [Connect an edge cluster](getting-started/connect-an-edge-cluster.md) joins a Linux machine to ACS as an edge cluster.
- [See your first live data](getting-started/first-live-data.md) makes a device that sends test data and shows it in the Admin and Grafana.

## Guides

Guides give the steps for a task on an install you already have. The [Guides](guides/README.md) index lists every guide with one line each.

### Operate

- [Install ACS for production](guides/operate/install-for-production.md) covers DNS, TLS, storage, what the cluster exposes and how to check and remove the install.
- [Upgrade ACS](guides/operate/upgrade.md) moves an install to a newer release.
- [Upgrade to ACS 7](guides/operate/upgrade-to-v7.md) covers the one-way change to split drivers when you upgrade from version 6.
- [Back up and restore ACS](guides/operate/back-up-and-restore.md) says where ACS keeps its state and how to back it up.
- [Troubleshoot ACS](guides/operate/troubleshooting.md) goes from a symptom to its check and fix.

### Edge

- [Add an edge cluster](guides/edge/add-an-edge-cluster.md) connects a Kubernetes cluster near your machines to ACS.
- [Connect a device](guides/edge/connect-a-device.md) reads data from a real machine through an Edge Agent.
- [Manage edge deployments](guides/edge/manage-edge-deployments.md) covers moving deployments, deleting nodes and clusters, and deploying your own Helm chart.
- [Scan a device for addresses](guides/edge/scan-device-addresses.md) uses Edge Scout to find the addresses to map to metrics.
- [Edge Scout driver notes](guides/edge/scan-device-addresses-driver-notes.md) says what each driver finds when you scan its device, and which options it takes.
- [Connect a UDP device](guides/edge/connect-udp-devices.md) reads a device that sends UDP datagrams.
- [Provision a cell gateway](guides/edge/provision-a-cell-gateway.md) turns a blank PC into an edge cluster with the Gateway Depot.
- [Serve UNS data over OPC UA](guides/edge/serve-uns-over-opc-ua.md) deploys an OPC UA server at the edge for SCADA and HMI clients.

### Access

- [Manage users and permissions](guides/access/manage-users-and-permissions.md) creates users and gives them access.
- [Call the ACS APIs](guides/access/call-the-apis.md) signs you in to the HTTP APIs from Postman, `curl` or a script.
- [Connect a web application to ACS sign-in](guides/access/connect-a-web-app.md) lets your own application use ACS accounts and permissions.
- [Connect JupyterHub to ACS sign-in](guides/access/connect-jupyterhub.md) runs JupyterHub beside ACS with ACS accounts.
- [Let users from another Kerberos realm sign in](guides/access/cross-realm-sign-in.md) lets people with an account in another Kerberos realm sign in.
- [Factory+ Postman collection](../postman/README.md) holds ready-made requests for the ACS HTTP APIs.

### Data

- [Use datasets](guides/data/use-datasets.md) collects device history into a dataset, shares it and downloads it.
- [Add a visualiser icon for a schema](guides/data/add-visualiser-icons.md) gives devices of one kind their own icon in the Visualiser.

## Concepts

The concept pages explain how ACS works and why ACS is built the way it is. [Concepts](concepts/README.md) says where to start.

- [How ACS works](concepts/how-acs-works.md) shows every part of ACS and follows one value from a machine to a dashboard.
- [Edge clusters](concepts/edge-clusters.md) explains how the central cluster sets up and controls an edge cluster.
- [Edge Agent and drivers](concepts/edge-agent-and-drivers.md) shows how nodes, connections, devices and drivers fit together.
- [Data and the UNS](concepts/data-and-the-uns.md) covers topics, schemas, ISA-95 placement, storage, datasets and i3X.
- [Access control](concepts/access-control.md) explains principals, groups, permissions and grants, and how sign-in works.
- [The ConfigDB object model](concepts/configdb-object-model.md) covers classes, rank, membership and ownership in ConfigDB.

## Services

The service pages cover the services that sit on top of the core Factory+ services, with how each service is configured and how it behaves. [Services](services/README.md) has a table of the services.

- [Briefcase exporter](services/briefcase.md) shares datasets with people outside Factory+.
- [Data Access](services/data-access.md) is the reference for datasets and their API.
- [Engineering units](services/engineering-units.md) covers the unit vocabulary and how i3X reports units.
- [Files](services/file-service.md) stores whole files against ConfigDB objects.
- [Gateway Depot](services/gateway-depot.md) is the reference for the service that provisions cell gateways.
- [Git server](services/git-server.md) holds the repositories that drive edge clusters.
- [i3X](services/i3x.md) serves ACS data to i3X clients.
- [ISA-95 placement](services/isa95-placement.md) covers how a device's place in the hierarchy reaches the UNS.
- [OpenMetadata](services/openmetadata.md) is the optional data catalogue add-on.
- [Catalogue SMB shares in OpenMetadata](services/openmetadata-smb.md) connects OpenMetadata to Windows file shares.
- [Schema editor](services/schema-editor.md) covers writing metric schemas in the Admin.

## Reference

Reference pages hold facts to look up, without the steps for a task. [Reference](reference/README.md) groups the pages by subject.

- [Helm values](reference/helm-values.md) lists the chart values an operator usually sets.
- [Helm chart README](../deploy/README.md) covers the chart itself.
- [Hostnames and ports](reference/hostnames-and-ports.md) lists every hostname and port the chart serves.
- The [GitHub releases page](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases) has the notes for each release. The [release notes page](reference/release-notes.md) has the notes for v7.20.0 and earlier.
- [Components](reference/components.md) lists every component directory, with its status.
- [Drivers](reference/drivers.md) lists every edge driver, with its protocol and status.
- [Authentication reference](reference/authentication.md) lists the sign-in schemes, Keycloak clients and token claims.
- [Edge management reference](reference/edge-management.md) lists the Cluster Manager API, ConfigDB applications and custom resources for edge clusters.
- [Edge Agent driver protocol](reference/edge-driver-protocol.md) specifies the protocol between the Edge Agent and its drivers.
- [Edge Scout reference](reference/edge-scout.md) lists the formats, names and permissions Edge Scout uses.
- [Derived metrics rule reference](reference/derived-metrics.md) lists what a rule for a derived metric can say: its kinds, triggers, groups, formulas and limits.
- [Preferred source reference](reference/preferred-sources.md) lists the keys, metrics, checks and settings of a metric's preferred source.
- [Change-notify API (notify v2)](reference/notify-v2.md) specifies the change-notify API.
- [Glossary](reference/glossary.md) defines the terms used across ACS.

## Development

The development pages show how to build, test and change ACS. Start with [Contributing to ACS](../CONTRIBUTING.md) for the branch, commit and review rules.

- [Develop ACS](development/README.md) takes you from a fresh clone to a passing test run and an image of your change.
- [Code style](development/code-style.md) sets out how ACS code is written.
- [Writing docs](development/writing-docs.md) sets out how ACS docs are written.
- [Testing ACS](development/testing.md) says how to run the tests for each kind of component.
- [Shared libraries](development/libraries.md) lists the libraries in `lib/`.
- [Writing a driver](development/writing-a-driver.md) adds support for a new device protocol.
- [Writing a Rust driver](development/rust-drivers.md) takes a Rust driver from an empty directory to an image.
- [Driver-supplied configuration UIs](development/driver-custom-ui.md) lets a driver ship its own panel for configuring a metric in the Admin.
- [Edge Scout for driver authors](development/edge-scout-for-drivers.md) adds address scanning to a driver.
- [Writing a central service](development/writing-a-service.md) adds a new service to the central cluster.
- [Making a release](development/releasing.md) describes how changes reach a release.
- [Dev container](../.devcontainer/README.md) gives you the build tools in a container.
- [ACS Makefiles](../mk/README.md) is the reference for the shared Makefile targets.

## For contributors

[Design records](design/README.md) describe decisions as they stood when each record was written. The records are not kept up to date, so where a record disagrees with the code or the pages above, the code and the pages win.

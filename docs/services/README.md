# Services

These pages describe the ACS services and features that sit on top of the core Factory+ services, for operators who decide whether to turn them on and run them, and for developers who call their APIs. Each page covers what the service is for, how it is configured and how it behaves, without the step-by-step instructions for a task, which are in the [guides](../guides/README.md).

The core services that every install runs (the MQTT broker, Directory, Auth, ConfigDB, the historians and the Admin) are described in [How ACS works](../concepts/how-acs-works.md) and listed in [Components](../reference/components.md).

## Data services

| Page | What it covers | On by default |
|---|---|---|
| [Data Access](data-access.md) | Datasets, which are named selections of device history that people can share, chart and download as CSV, and the API that serves them. | Yes (`dataAccess.enabled`) |
| [i3X](i3x.md) | The read-only i3X 1.0 REST API, which lets i3X clients browse devices and read their current values and history. | Yes (`i3x.enabled`) |
| [Files](file-service.md) | The Files service, which stores whole files such as PDFs and zip archives and links each one to a ConfigDB object. | Yes (`files.enabled`) |
| [Briefcase exporter](briefcase.md) | Packaging released datasets into zip files that can be shared outside Factory+. | No (`briefcase.enabled`) |

## Device information

| Page | What it covers | On by default |
|---|---|---|
| [ISA-95 placement](isa95-placement.md) | A device's place in the ISA-95 hierarchy, how you set it in the Admin, and how the placement watcher carries it to the UNS. | Yes (`placementWatcher.enabled`) |
| [Engineering units](engineering-units.md) | The vocabulary of engineering units that metrics are measured in, and how i3X reports them. | Always on |
| [Schema editor](schema-editor.md) | Writing and publishing metric schemas in the Admin, and how the editor decides whether a change is safe. | Always on, in the Admin |

## Edge and infrastructure

| Page | What it covers | On by default |
|---|---|---|
| [Gateway Depot](gateway-depot.md) | Turning a blank PC into a cell gateway that joins ACS, and the depot's API and trust model. | Yes (`gatewayDepot.enabled`) |
| [Git server](git-server.md) | The Git server that holds the repositories edge clusters deploy from, with Factory+ sign-in and permissions. | Yes (`git.enabled`) |

## Add-ons

| Page | What it covers | On by default |
|---|---|---|
| [OpenMetadata](openmetadata.md) | The optional OpenMetadata data catalogue, what the chart deploys and how to run it. | No (`openmetadata.enabled`) |
| [Catalogue SMB shares in OpenMetadata](openmetadata-smb.md) | Making files on Windows or SMB shares visible in OpenMetadata. | No (`openmetadataSmb.enabled`) |

The values in brackets are keys in `deploy/values.yaml`. [Helm values](../reference/helm-values.md) explains how to set them.

## Where to go next

- [Use datasets](../guides/data/use-datasets.md), to make and download your first dataset.
- [Change-notify API (notify v2)](../reference/notify-v2.md), for the WebSocket interface that Data Access and the Git server offer.
- [Documentation home](../README.md), for the full list of guides and concepts.

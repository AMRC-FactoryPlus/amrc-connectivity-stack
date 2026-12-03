# Guides

Each guide gives the steps for one task on an ACS install you already have. They are for operators and administrators who run ACS, connect devices to ACS or give people access. If you do not have an install yet, start with [Getting started](../getting-started/README.md). To learn why ACS works the way it does, read the [concepts](../concepts/README.md).

## Operate the central cluster

| Guide | What the guide covers |
|---|---|
| [Install ACS for production](operate/install-for-production.md) | Installing ACS for a site that people will rely on, with DNS, TLS, storage and a check of the finished install. |
| [Upgrade ACS](operate/upgrade.md) | Moving an install to a newer release, checking that the upgrade has finished, and what you can undo. |
| [Upgrade to ACS 7](operate/upgrade-to-v7.md) | Upgrading from version 6, which moves every device to split drivers and cannot be reversed. |
| [Back up and restore ACS](operate/back-up-and-restore.md) | Knowing where ACS keeps its state, what it backs up by itself, and backing up and restoring the PostgreSQL databases. |
| [Troubleshoot ACS](operate/troubleshooting.md) | Finding the cause of a problem with an install, an upgrade, an edge cluster or a device, from the symptom you see. |

## Edge clusters and devices

| Guide | What the guide covers |
|---|---|
| [Add an edge cluster](edge/add-an-edge-cluster.md) | Connecting a Kubernetes cluster near your machines to ACS, so that you can run Edge Agents on it. |
| [Connect a device](edge/connect-a-device.md) | Reading data from a real machine into ACS through an Edge Agent and a driver. |
| [Manage edge deployments](edge/manage-edge-deployments.md) | Adding and moving deployments, deleting nodes and clusters, deploying your own Helm chart and checking Flux. |
| [Scan a device for addresses](edge/scan-device-addresses.md) | Using Edge Scout to list a device's addresses and map them to metrics. |
| [Edge Scout driver notes](edge/scan-device-addresses-driver-notes.md) | What each driver finds when you scan its device, and the options it takes. |
| [Connect a UDP device](edge/connect-udp-devices.md) | Setting up the network and edge host for a device that sends UDP datagrams to an Edge Agent. |
| [Provision a cell gateway](edge/provision-a-cell-gateway.md) | Turning a blank PC into an edge cluster with the Gateway Depot in the Admin. |
| [Serve UNS data over OPC UA](edge/serve-uns-over-opc-ua.md) | Deploying an OPC UA server on an edge cluster so that SCADA and HMI clients can read UNS values. |

## Users and access

| Guide | What the guide covers |
|---|---|
| [Manage users and permissions](access/manage-users-and-permissions.md) | Creating users in the Admin, giving them access, checking what they can do and changing their password. |
| [Call the ACS APIs](access/call-the-apis.md) | Calling the HTTP APIs as yourself from Postman, `curl` or a script, and checking that API sign-in works. |
| [Connect a web application to ACS sign-in](access/connect-a-web-app.md) | Letting people sign in to your own web application with their ACS account, and using ACS permissions in it. |
| [Connect JupyterHub to ACS sign-in](access/connect-jupyterhub.md) | Running JupyterHub beside ACS, with ACS accounts and ACS permissions deciding who may use it. |
| [Let users from another Kerberos realm sign in](access/cross-realm-sign-in.md) | Letting people who have an account in another Kerberos realm sign in without a local account. |

## Data

| Guide | What the guide covers |
|---|---|
| [Use datasets](data/use-datasets.md) | Collecting device history into a dataset, sharing it and downloading it, from the Admin or through the API. |
| [Add a visualiser icon for a schema](data/add-visualiser-icons.md) | Giving devices of one kind a recognisable icon in the Visualiser. |

## Where to go next

- [Reference](../reference/README.md) for Helm values, hostnames, drivers and other facts the guides refer to.
- [Services](../services/README.md) for how the services beyond the core ones are configured and behave.
- [Documentation home](../README.md) for every page.

# Concepts

The concept pages describe how the AMRC Connectivity Stack (ACS) works and why it is built the way it is, for operators and evaluators who want to understand the system before they install, configure or extend it. The pages describe ideas rather than steps, so read them alongside the [getting started](../getting-started/README.md) tutorial and the [guides](../guides/README.md).

If you are new to ACS, start with [How ACS works](how-acs-works.md) and read the other pages when you need them.

| Page | What the page explains |
|---|---|
| [How ACS works](how-acs-works.md) | Factory+ and ACS, the central and edge clusters, the architecture graph, and one value's path from a device to Grafana |
| [Edge clusters](edge-clusters.md) | What an edge cluster is, and how the central cluster deploys to it through Git and Flux |
| [Edge Agent and drivers](edge-agent-and-drivers.md) | The Edge Agent, connections, devices and origin maps, and the drivers that talk to devices |
| [Access control](access-control.md) | Principals, groups and grants, and how Kerberos, Keycloak and Auth fit together |
| [Data and the UNS](data-and-the-uns.md) | Sparkplug and the Unified Namespace, schemas, ISA-95 placement, the InfluxDB buckets, datasets and i3X |
| [The ConfigDB object model](configdb-object-model.md) | Objects, classes, ranks and ownership in ConfigDB |

The [glossary](../reference/glossary.md) defines the terms the concept pages use.

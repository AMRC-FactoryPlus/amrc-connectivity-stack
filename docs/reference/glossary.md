# Glossary

This page defines the terms used across the ACS documentation and the Admin, in alphabetical order. It is for anyone who meets a word in ACS and wants to know what it means here. Each entry links to the page that explains the idea in full.

ACS implements the [Factory+ framework](https://factoryplus.app.amrc.co.uk), which has its own glossary. Where the framework and ACS use different names for the same thing, this page uses the name ACS uses in its code and the Admin.

| Term | Meaning in ACS | Read more |
|---|---|---|
| ACS | The AMRC Connectivity Stack, the open-source implementation of Factory+. It is one Helm chart for the central cluster, plus the edge charts and images. | [How ACS works](../concepts/how-acs-works.md) |
| Address (driver) | A string, in a format each driver defines, that names one data source on a device, such as a register or an OPC UA node. | [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md) |
| Admin (ACS Admin) | The ACS web console at `admin.<baseUrl>`. | [Components](components.md) |
| Alert | An object that follows the Alert schema, published in a device's birth. The Directory keeps a list of them. | [How ACS works](../concepts/how-acs-works.md) |
| Allow historian writes | A switch for each device on its page in the Admin, on unless you turn it off. When it is off, the Edge Agent marks every metric of the device as transient, so the device still publishes live data but neither historian stores any of it. Each metric keeps its own **Record** setting, which applies again when you turn the switch back on. | [Data and the UNS](../concepts/data-and-the-uns.md#two-influxdb-buckets-hold-the-history) |
| Application (ConfigDB) | A ConfigDB object that stands for one kind of configuration, such as Edge Agent config. ConfigDB holds at most one JSON entry for each pair of application and object. | [ConfigDB object model](../concepts/configdb-object-model.md) |
| Auth | The authorisation service. It holds principals, identities, groups and grants, and tells other services what a principal may do. | [Access control](../concepts/access-control.md) |
| Birth (NBIRTH, DBIRTH) | The Sparkplug message a node (NBIRTH) or device (DBIRTH) publishes when it comes online, listing all its metrics. | [Data and the UNS](../concepts/data-and-the-uns.md) |
| Bootstrap | The one-off script that joins a new edge cluster to the central cluster. The Cluster Manager serves it. | [Edge clusters](../concepts/edge-clusters.md) |
| Bridge (UNS bridge) | An edge chart that copies UNS topics from ACS to another MQTT broker. | [Edge clusters](../concepts/edge-clusters.md) |
| Briefcase | A zip of a Published dataset, with its data and description, for sharing outside Factory+. | [Briefcase exporter](../services/briefcase.md) |
| Cassette | A recording of a device's behaviour that the `edge-sim` driver replays as if the device were live. | [Drivers](drivers.md) |
| Cell gateway | A computer on the shop floor that runs an edge cluster. Gateway Depot can set one up from a blank PC. | [Gateway Depot](../services/gateway-depot.md) |
| Central cluster | The Kubernetes cluster that runs the ACS Helm chart: the MQTT broker, the Factory+ services, the databases and the Admin. | [How ACS works](../concepts/how-acs-works.md) |
| Class | A ConfigDB object that groups other objects. Every object has a primary class, and can be a member of others. | [ConfigDB object model](../concepts/configdb-object-model.md) |
| Cluster Manager | The central service that sets up edge clusters: their Git repositories, bootstrap scripts, enrolment tokens and sealed secrets. | [Edge clusters](../concepts/edge-clusters.md) |
| Command Escalation (cmdesc) | The service that checks a client may send a command to a device, then sends the Sparkplug command for it. | [How ACS works](../concepts/how-acs-works.md) |
| Composite permission | A group of permissions. Granting it grants every permission in it. | [Access control](../concepts/access-control.md) |
| ConfigDB (Configuration Store) | The central store of objects, classes and JSON configuration entries. Almost all ACS configuration lives here. | [ConfigDB object model](../concepts/configdb-object-model.md) |
| Connection | One instance of a driver talking to one endpoint, such as a PLC or an OPC UA server. One connection can serve several devices. | [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md) |
| Data Access | The service for defining datasets and downloading their data. | [Data Access](../services/data-access.md) |
| Dataset | A named selection of device or UNS history that Data Access serves. | [Use datasets](../guides/data/use-datasets.md) |
| Deadband | The smallest change from the last reported value that the Edge Agent publishes for a numeric metric, set for each metric in the origin map. It is a number in the metric's own units, or a percentage of the range from the metric's **Eng_Low** to **Eng_High**. A metric with no deadband is published on every change. | [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md) |
| Death (NDEATH, DDEATH) | The Sparkplug message that marks a node (NDEATH) or device (DDEATH) offline. | [Data and the UNS](../concepts/data-and-the-uns.md) |
| Device | A ConfigDB object of class Device, which is also a Sparkplug device under an Edge Agent's node. | [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md) |
| Default dataset | The dataset that Data Access makes for every placed device, named after the device, which serves the device's history from the UNS bucket. Data Access keeps it, so nobody edits it, and it is the only whole-device dataset Data Access allows for that device. | [Data and the UNS](../concepts/data-and-the-uns.md#datasets) |
| Device data | A composite permission that lets a principal read a device through i3X and build datasets from it. | [Access control](../concepts/access-control.md) |
| Directory | The service that tells clients where each service is, and records which Sparkplug devices are online. | [How ACS works](../concepts/how-acs-works.md) |
| Driver | A container that talks one device protocol and passes the data to the Edge Agent. It runs beside the Edge Agent in its pod and talks to it over a small MQTT broker inside the Edge Agent, on topics under `fpEdge1/`. Also called a split driver. | [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md) |
| Driver definition | A ConfigDB entry that describes a driver: its image, its connection form and how the Admin shows it. | [Drivers](drivers.md) |
| Dump | A YAML file of ConfigDB objects, grants or service records that service-setup loads on every install and upgrade. | [Components](components.md) |
| Edge Agent | The Sparkplug node on an edge cluster. It reads its configuration from ConfigDB, collects data from its drivers and publishes it to the central MQTT broker. | [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md) |
| Edge cluster | A Kubernetes cluster on the shop floor that the central cluster manages through Flux. Each edge cluster is one Sparkplug group. | [Edge clusters](../concepts/edge-clusters.md) |
| Edge deployment | A ConfigDB entry that says which chart to run on which edge cluster, and with what values. | [Manage edge deployments](../guides/edge/manage-edge-deployments.md) |
| Edge Monitor | The service on each edge cluster that reports the cluster's health as a Sparkplug node and asks Edge Agents to reload when their configuration changes. | [Edge clusters](../concepts/edge-clusters.md) |
| Edge Scout | A driver feature that lists the addresses a device offers, so you can pick them in the Admin instead of typing them. | [Scan device addresses](../guides/edge/scan-device-addresses.md) |
| Edge Sync | The service on each edge cluster that turns its edge deployments into Flux resources and reports the cluster's nodes back. | [Edge clusters](../concepts/edge-clusters.md) |
| Engineering unit | The unit of a metric, such as degrees Celsius, resolved to a UNECE code. | [Engineering units](../services/engineering-units.md) |
| ETag | The revision UUID of a ConfigDB entry. A client sends it in `If-Match` so its update fails if someone else changed the entry first. | [ConfigDB object model](../concepts/configdb-object-model.md) |
| Factory+ | The open framework for industrial data that ACS implements. | [factoryplus.app.amrc.co.uk](https://factoryplus.app.amrc.co.uk) |
| Floating deployment | An edge deployment that is not pinned to one host, so Kubernetes can run it on any host in the edge cluster and move it if that host goes offline. | [Edge clusters](../concepts/edge-clusters.md) |
| Flux | The GitOps tool on each edge cluster. It pulls manifests and charts from the central Git server and applies them. | [Edge clusters](../concepts/edge-clusters.md) |
| Gateway Depot | The service that provisions cell gateways: a person boots a blank PC from the depot stick, approves it in the Admin, and Gateway Depot installs it and enrols it as an edge cluster. | [Gateway Depot](../services/gateway-depot.md) |
| Grant | A rule that a principal may use a permission on a target. Grants only allow, there is no deny. | [Access control](../concepts/access-control.md) |
| Group (Auth) | A class of principals. A grant to the group applies to every principal in it. | [Access control](../concepts/access-control.md) |
| Group (Sparkplug) | The first level of a Sparkplug address. In ACS each edge cluster is one group, named `<organisation>-<cluster name>`. | [Data and the UNS](../concepts/data-and-the-uns.md) |
| Helm chart template | A ConfigDB entry for a chart that can be deployed to edge clusters, such as the Edge Agent chart. | [Manage edge deployments](../guides/edge/manage-edge-deployments.md) |
| Historian | A service that stores data. ACS runs a Sparkplug historian and a UNS historian inside `acs-ingest`, and both write to InfluxDB. | [Data and the UNS](../concepts/data-and-the-uns.md) |
| Host | One machine in an edge cluster. Kubernetes calls it a node, but ACS says host, because node means a Sparkplug node. | [Edge clusters](../concepts/edge-clusters.md) |
| i3X | An open REST and server-sent events API specification for industrial data. `acs-i3x` implements it over the ACS object tree, read-only. | [i3X](../services/i3x.md) |
| Identity (Auth) | A login name mapped to a principal: a Kerberos name such as `alice@ACS.EXAMPLE.COM`, or a Sparkplug address. | [Access control](../concepts/access-control.md) |
| Instance_UUID | A metric that names one object instance, so its history can be found even if it moves to a different Sparkplug address. | [Data and the UNS](../concepts/data-and-the-uns.md) |
| ISA-95 placement | Where a device sits in the site's ISA-95 hierarchy. It decides the device's UNS topic. | [ISA-95 placement](../services/isa95-placement.md) |
| ISA-95 vocabulary | A site's tree of Enterprise, Site, Area, Work Center and Work Unit nodes, which devices are placed in. | [ISA-95 placement](../services/isa95-placement.md) |
| KDC | The Kerberos Key Distribution Centre, which `acs-identity` runs (MIT Kerberos). | [Authentication reference](authentication.md) |
| KerberosKey | A Kubernetes custom resource. The KerberosKey operator turns each one into a Kerberos principal, with its keytab or password in a Secret. | [Access control](../concepts/access-control.md) |
| Keycloak | The OpenID Connect server for browser sign-in and tokens. ACS creates the realm `factory_plus` in it. | [Authentication reference](authentication.md) |
| Metric | One named value in a Sparkplug birth and in later data messages. | [Data and the UNS](../concepts/data-and-the-uns.md) |
| Mine | A special grant target meaning the objects the principal owns, as recorded in each object's `owner` in ConfigDB. A grant on Mine lets a principal act on what it created, such as its own datasets. | [Access control](../concepts/access-control.md) |
| Node | The second level of a Sparkplug address. Each Edge Agent is one node. | [Data and the UNS](../concepts/data-and-the-uns.md) |
| Notify | The change-notification WebSocket at `/notify/v2` that Factory+ services offer, so clients learn about changes as they happen. | [Notify v2](notify-v2.md) |
| Object | Anything with a UUID registered in ConfigDB. | [ConfigDB object model](../concepts/configdb-object-model.md) |
| Origin map | The part of a device's configuration that maps each metric in its schema to a driver address. | [Connect a device](../guides/edge/connect-a-device.md) |
| Owner | The principal that owns a ConfigDB object. | [ConfigDB object model](../concepts/configdb-object-model.md) |
| Permission | A UUID-named action that a service defines and checks, such as reading a ConfigDB entry. | [Access control](../concepts/access-control.md) |
| Placement | See ISA-95 placement. | [ISA-95 placement](../services/isa95-placement.md) |
| Placement watcher | The service that writes each device's ISA-95 placement into its Edge Agent's configuration. | [ISA-95 placement](../services/isa95-placement.md) |
| Plural grant | A grant whose target is a class, which covers every current and future member of that class. | [Access control](../concepts/access-control.md) |
| Primary class | The one class named in an object's registration, which tells people what kind of thing the object is. An object can be a member of other classes too, and software should go by its full set of classes rather than its primary class. | [ConfigDB object model](../concepts/configdb-object-model.md) |
| Principal | Anything that can sign in and hold grants: a person, a service, an Edge Agent or an application account. | [Access control](../concepts/access-control.md) |
| Rank | How deeply an object is nested in classes. Individual objects are rank 0 and classes of them are rank 1. | [ConfigDB object model](../concepts/configdb-object-model.md) |
| Realm | The Kerberos realm of an ACS install, set by `identity.realm`, such as `ACS.EXAMPLE.COM`. | [Authentication reference](authentication.md) |
| Rebirth | A command that asks a node or device to publish its birth again. Clients send it through Command Escalation. | [How ACS works](../concepts/how-acs-works.md) |
| Record (metric switch) | A switch for each metric in a device's origin map. When it is off, the Edge Agent marks the metric as transient, so it is published live but neither historian stores it. | [Data and the UNS](../concepts/data-and-the-uns.md#two-influxdb-buckets-hold-the-history) |
| Schema | A JSON Schema, identified by a UUID, that describes the metrics a device or part of a device has. | [Schema editor](../services/schema-editor.md) |
| Schema library | The shared set of schemas, published as the `acs-schemas` image, that service-setup loads into ConfigDB. `acs.schemas.image.tag` pins the version. | [Helm values](helm-values.md#acs) |
| Schema_UUID | A metric that names the schema a device, or part of a device, follows. | [Data and the UNS](../concepts/data-and-the-uns.md) |
| Self | A special grant target meaning the principal that makes the request. | [Access control](../concepts/access-control.md) |
| Service-setup | The Job that runs on every install and upgrade. It loads dumps and configuration into the services and runs migrations. | [Components](components.md) |
| Soft gateway | A name for an Edge Agent that reads another system, such as a database or a building management system, rather than a machine on the shop floor. | [Edge clusters](../concepts/edge-clusters.md#edge-agents-that-read-other-systems) |
| Sparkplug address | The group, node and device names that place a participant in the Sparkplug topic tree. | [Data and the UNS](../concepts/data-and-the-uns.md) |
| Sparkplug B | The specification for MQTT topics, payloads and sessions that all ACS device data uses. ACS timestamps are in nanoseconds, where standard Sparkplug uses milliseconds. | [Data and the UNS](../concepts/data-and-the-uns.md) |
| Specialised host | An edge cluster host with the taint `factoryplus.app.amrc.co.uk/specialised`, which keeps floating deployments and the edge cluster's own services off it, so it only runs the deployments pinned to it. | [Edge clusters](../concepts/edge-clusters.md) |
| Split driver | See Driver. | [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md) |
| Transient metric | A metric that is published live but not stored by the historians. The Edge Agent marks a metric transient in its birth when the metric's **Record** switch is off, or when its device's **Allow historian writes** switch is off. | [Data and the UNS](../concepts/data-and-the-uns.md) |
| Unowned | A special ConfigDB object that stands in as the owner of objects nobody owns. Objects that the root principal (`admin`) creates are owned by Unowned, and any client may give ownership of its own objects to it. | [ConfigDB object model](../concepts/configdb-object-model.md) |
| UNS (Unified Namespace) | The MQTT topic tree under `UNS/v1/` that carries device data as JSON, organised by ISA-95 placement. | [Data and the UNS](../concepts/data-and-the-uns.md) |
| UNS ingester | The part of `acs-ingest` that republishes Sparkplug device data on the UNS. | [Data and the UNS](../concepts/data-and-the-uns.md) |
| Visualiser | A live picture of MQTT traffic by device, in the Admin and as a standalone service. | [Components](components.md) |
| Wildcard | A special grant target meaning any target. | [Access control](../concepts/access-control.md) |

## Related

- [How ACS works](../concepts/how-acs-works.md)
- [Components](components.md)
- [Factory+ framework glossary](https://factoryplus.app.amrc.co.uk/docs/glossary)

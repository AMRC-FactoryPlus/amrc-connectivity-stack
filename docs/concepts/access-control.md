# Access control

ACS finds out who a caller is with Kerberos and Keycloak, and the Auth service decides what that caller may do. Auth bases each decision on principals, identities, groups, permissions and grants. A caller proves who they are with a Kerberos password or ticket, or with a JSON Web Token (JWT) from Keycloak. To add users and grant them access, follow [Manage users and permissions](../guides/access/manage-users-and-permissions.md).

## Two separate questions

ACS answers two questions about every request, and different services answer each one.

- **Who is calling?** This is authentication. The Kerberos KDC holds every password and key, and Keycloak signs people in through a web page and issues tokens. [How people and programs sign in](#how-people-and-programs-sign-in) describes both.
- **What may the caller do?** This is authorisation, and only the Auth service (`acs-auth`) answers it. Auth checks no passwords. Auth holds the rules that say which principal may use which permission on which target, and every other service asks Auth before it acts.

Because services ask Auth for a caller's permissions, rather than reading them from anything the caller sends, a person has the same rights whichever way they signed in. A change to their grants applies without them signing in again, and [Tokens and changes to grants](#tokens-and-changes-to-grants) says how long the change takes to arrive.

## Principals and identities

A **principal** is anything that can sign in and be given permissions. Each principal is a ConfigDB object with a UUID, and its class says what kind of principal it is.

| Principal class | Examples |
|---|---|
| Human user | A person, including the `admin` user the chart creates. |
| Central service | ConfigDB, the Directory and the other services on the central cluster. |
| Edge service | The Edge Sync and Edge Monitor accounts of each edge cluster, and other services deployed to the edge. |
| Edge Agent | Each Edge Agent. |
| Application account | A program outside ACS that calls its APIs with its own account. |
| Special account | Accounts for particular jobs inside ACS. |

An **identity** is a name a principal signs in with. Auth links each principal to its identities, which are of two kinds.

- A **Kerberos identity** is a user principal name (UPN) such as `alice@ACS.EXAMPLE.COM`. Each ACS install has one Kerberos realm, set by `identity.realm` in the Helm chart. The Kerberos accounts that the chart and the edge clusters create follow a naming pattern:
  - `admin` for the administrator
  - `sv1<name>` for central services acting as clients
  - `op1<name>` for operator accounts
  - `HTTP/<host>` for the services' own server keys
  - `nd1/<cluster>/<node>` for Edge Agents
- A **Sparkplug identity** is the Sparkplug group and node address that an Edge Agent publishes under.

## Permissions, groups and grants

A **permission** is a named action, identified by a UUID, that one service defines and checks. ConfigDB defines permissions such as reading a configuration entry. Other services define their own, such as **Manage clusters** in the Cluster Manager and **Read i3X objects** in i3X. The **Permissions** tab of the Admin's **Access Control** page lists them.

A **grant** says that a principal may use a permission on a target. The target is usually the UUID of an object, such as a device, an edge cluster or a ConfigDB application. Grants can be written in general terms in three ways.

- The principal can be a group. A group is a ConfigDB class of principals, so adding a person to the class gives them every grant made to the group. ACS defines groups (also called roles) such as **Administrator**, **Sparkplug global reader** and **UNS global reader**.
- The permission can be a group of permissions. A grant of a permission group, or of a composite permission such as **Device data**, covers every permission in it.
- The target can be a class. A grant marked plural covers every current and future member of the target class, for example every device in a class of devices.

Three special targets have fixed meanings.

| Target | Meaning |
|---|---|
| **Wildcard** | Every target (the all-zero UUID) |
| **Self** | The principal using the grant |
| **Mine** | The objects that principal owns, such as the datasets they created |

Grants only allow. Because there is no way to deny a permission, a principal may do exactly what the sum of its grants allows, and a principal with no grants may do nothing. To work out each principal's access, Auth takes every grant made to the principal or to a group it belongs to. Auth then expands permission groups, plural targets and Mine, and replaces Self with the principal (`acs-auth/lib/dataflow.js`).

The MQTT broker uses the same grants. Each MQTT permission carries a template of topic patterns. When a client connects, the broker fills in the Sparkplug address of the target, so an Edge Agent can publish under its own Sparkplug address and nowhere else.

## How people and programs sign in

```mermaid
flowchart LR
    person["Person in a browser"] --> kc["Keycloak<br/>(openid)"]
    script["Script or Postman"] --> kc
    kc -- "checks password" --> kdc["Kerberos KDC<br/>(identity)"]
    kc -- "looks up principal" --> auth["Auth service"]
    kc -- "JWT" --> svc["ACS HTTP services<br/>and MQTT broker"]
    service["Central service,<br/>Edge Agent"] -- "Kerberos" --> svc
    svc -- "what may this principal do?" --> auth
```

### The Kerberos KDC

The Kerberos KDC (`acs-identity`, MIT Kerberos) holds the password or key of every account. Central services and Edge Agents sign in with Kerberos, using keys that the Kerberos keys operator (`acs-krb-keys-operator`) creates from `KerberosKey` resources in Kubernetes. The operator creates each account in the KDC and stores its key or password in a Kubernetes Secret. The operator also registers the principal and its groups with ConfigDB and Auth.

### Keycloak

Keycloak (deployed as `openid`, realm `factory_plus`) is the sign-in page for people and keeps no users of its own. A plug-in (`acs-keycloak-spi`) looks each user up in the Auth service and checks their password against the KDC, so signing in through Keycloak is a Kerberos sign-in with the same username and password.

The plug-in puts two claims into the tokens Keycloak issues:

- `fp_principal_uuid`, the user's principal
- `fp_permissions`, the permissions the user holds on the Wildcard target

The Admin, Grafana and the Visualiser sign people in through Keycloak, and the chart also creates a client called `acs-cli` for scripts and tools such as Postman.

### HTTP services

The ACS HTTP services built on the shared service library accept four kinds of credential on the `Authorization` header (`lib/js-service-api/lib/auth.js`).

| Header | Credential |
|---|---|
| `Basic` | A Kerberos username and password, which the service checks with the KDC |
| `Negotiate` | A Kerberos ticket, for example from `kinit` on a workstation |
| `Bearer` with a JWT | A token from this install's Keycloak, with the principal read from `fp_principal_uuid` |
| `Bearer` with any other token | A short-lived token that the same service issued from its `/token` endpoint |

If a `Basic` username has no realm, the service adds the install's realm.

When a request comes with a JWT and the service calls another service to answer it, the service passes the same JWT on by default, so the next service checks the original caller's permissions. Data Access and the Gateway Depot are the exceptions, because they check the caller's permissions themselves and then call other services with their own account.

### The MQTT broker

The MQTT broker accepts a Kerberos username and password, a Kerberos ticket through MQTT 5 enhanced authentication (`GSSAPI`), or a Keycloak JWT sent as the password.

[Authentication reference](../reference/authentication.md) lists the clients, claims, endpoints and token lifetimes.

## The admin user

The chart creates one human user, `admin@<realm>`, and stores its generated password in the Kubernetes Secret `admin-password`.

The `admin` user is a member of the **Administrator** group. That group is granted the full permission groups of the main ACS services (Auth, the Cluster Manager, Command Escalation, ConfigDB, the Directory, the Git server, Files, Data Access, i3X and the Gateway Depot), plus the permissions to manage users and to be a Grafana admin. Members of the Administrator group also belong to the **Sparkplug global reader** and **UNS global reader** groups (`acs-service-setup/dumps/admin.yaml`).

The chart also names `admin@<realm>` as the root principal of several services (Auth, ConfigDB, the Directory, Command Escalation, Files, Data Access, i3X, MetaDB and the Gateway Depot), so the account passes their permission checks without any grant. The chart describes `admin@<realm>` as a disaster recovery account.

The root-principal bypass only applies when the caller signs in with Kerberos as `admin`, through `Basic` (for example `curl -u admin`) or `Negotiate`. When `admin` signs in through Keycloak, as it does in the Admin, Grafana or Postman, services identify the account by its principal UUID, so it gets the Administrator group's grants and no bypass. Named users with the grants they need are a better choice for daily work than the `admin` account.

## What a new user can see

A user made with **Create User** in the Admin's **Access Control** page has a Kerberos account and a principal, but the user has no groups or grants of their own.

Every principal gets a small set of grants that let it read reference information, such as the ISA-95 hierarchy, engineering units and object names, and use the datasets it creates (`acs-service-setup/dumps/everyone.yaml`). Those grants are not enough to see any device or data, so a new user who signs in to the Admin sees only the Home and Units pages until an administrator grants them more.

An administrator gives a user more access with grants or group memberships such as these.

| To see | Grant |
|---|---|
| Devices and their values in the Admin's Data Explorer and Live Activity pages, and in i3X | **Read i3X objects** on the devices, on a class of devices, on an ISA-95 node above them, or on Wildcard |
| Device values in i3X, and the right to build datasets from those devices | The composite permission **Device data** |
| The Visualiser, and raw Sparkplug traffic over MQTT | Membership of **Sparkplug global reader** |
| The whole UNS over MQTT | Membership of **UNS global reader** |
| Everything | Membership of **Administrator** |

Grafana works differently. Anyone who can sign in to Keycloak can open Grafana as a Viewer with no ACS grant. The Grafana data source reads InfluxDB with one shared token, so every Grafana user can query all historian data. The Grafana Editor and Admin roles come from the **Grafana editor** and **Grafana admin** permissions on Wildcard.

A user can check their own access at `https://auth.<baseUrl>/v2/whoami/acl`. The endpoint lists the user's principal and every permission they hold, and calling the endpoint needs no permission.

### Tokens and changes to grants

Auth lets services cache its answers for 300 seconds by default (`acs.cacheMaxAge` in the Helm chart), so a change to a person's groups or grants can take a few minutes to reach every service.

The `fp_permissions` claim inside a Keycloak token is fixed when the token is issued, and the Keycloak plug-in caches what it reads from Auth for 60 seconds. An application that reads the claim, such as Grafana for its roles, therefore sees a change only after the user signs in again (`acs-service-setup/lib/openid.js`).

## Where to go next

- [Manage users and permissions](../guides/access/manage-users-and-permissions.md) creates users, adds them to groups and grants access.
- [Call the APIs](../guides/access/call-the-apis.md) gets a token or a Kerberos ticket and calls an ACS service from a script.
- [Connect a web app](../guides/access/connect-a-web-app.md) and [Connect JupyterHub](../guides/access/connect-jupyterhub.md) sign users in to another application through Keycloak.
- [Cross-realm sign-in](../guides/access/cross-realm-sign-in.md) lets users from another Kerberos realm sign in.
- [Authentication reference](../reference/authentication.md) lists clients, claims and endpoints.

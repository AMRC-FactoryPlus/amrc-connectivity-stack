# Hostnames and ports

The ACS Helm chart serves each web service at its own hostname and opens its ports on the Traefik load balancer. You need these names and ports to set up DNS, a TLS certificate or a firewall for the central cluster, and to work out what an edge cluster needs to reach.

## How hostnames are formed

Every web service is served at `<name>.<acs.baseUrl>`, where `acs.baseUrl` is the base domain you set in your values file (for example `acs.example.com`). The scheme is `https://` when `acs.secure` is `true` (the default) and `http://` when it is `false`.

Every one of these names must resolve to the address of the Traefik load balancer that the chart installs. In practice, two DNS records pointing at the load balancer do this:

- a wildcard record, `*.acs.example.com`
- a record for the base domain itself, `acs.example.com`

The names must also resolve from inside the cluster, because ACS services call some of them by their external name:

- The service APIs and the MQTT broker fetch Keycloak's OpenID Connect discovery document from `openid.<acs.baseUrl>`.
- Grafana calls the Keycloak token URL on the same host.
- The Directory gives out the external URLs of the Git server and User Admin, as [In-cluster addresses](#in-cluster-addresses) shows.

If your cluster cannot resolve its own external names, set `coredns.traefikRedirect.enabled: true`. The chart then writes a `coredns-custom` ConfigMap in `kube-system` that rewrites every `*.<acs.baseUrl>` lookup to the `acs-traefik` Service. The ConfigMap only takes effect on clusters whose CoreDNS reads `coredns-custom`, and the rewrite assumes the Helm release is named `acs`.

## Hostnames

The "Present when" column gives the values key that creates the route, and whether that key is on by default. The "Let's Encrypt" column says whether the name is on the certificate the chart requests when `acs.letsEncrypt.enabled` is `true`.

| Hostname | What it serves | Present when | Let's Encrypt |
|---|---|---|---|
| `<baseUrl>` | A temporary redirect to `admin.<baseUrl>`, keeping the path | `admin.enabled` (on) | Yes |
| `admin.<baseUrl>` | ACS Admin, the web console | `admin.enabled` (on) | Yes |
| `auth.<baseUrl>` | The Auth service API, and a web ACL editor at `/editor` | `auth.enabled` (on) | Yes |
| `clusters.<baseUrl>` | The Cluster Manager API, which edge clusters use to bootstrap and enrol | `clusterManager.enabled` (on) | Yes |
| `cmdesc.<baseUrl>` | The Command Escalation API | `cmdesc.enabled` (on) | Yes |
| `configdb.<baseUrl>` | The ConfigDB API | `configdb.enabled` (on) | Yes |
| `data-access.<baseUrl>` | The Data Access (datasets) API | `dataAccess.enabled` (on) | Yes |
| `directory.<baseUrl>` | The Directory API, where every client starts | `directory.enabled` (on) | Yes |
| `files.<baseUrl>` | The Files API | `files.enabled` (on) | Yes |
| `gateway-depot.<baseUrl>` | The Gateway Depot API and depot stick download | `gatewayDepot.enabled` (on) | Yes |
| `git.<baseUrl>` | The Git server, which Flux on each edge cluster pulls from | `git.enabled` (on) | Yes |
| `grafana.<baseUrl>` | Grafana | `grafana.enabled` (on) | Yes |
| `i3x.<baseUrl>` | The i3X API | `i3x.enabled` (on) | Yes |
| `influxdb.<baseUrl>` | The InfluxDB 2 web interface and API | `influxdb2.enabled` (on) | Yes |
| `mqtt.<baseUrl>` | MQTT over WebSocket on the web port, and MQTT over TLS on port 8883 (see [Ports](#ports)) | `mqtt.enabled` (on) | Yes |
| `openid.<baseUrl>` | Keycloak, for browser sign-in and tokens | `openid.enabled` (on) | Yes |
| `user-admin.<baseUrl>` | The User Admin API, which the Admin calls from the browser to create users | `userAdmin.enabled` (on) | **No** |
| `visualiser.<baseUrl>` | The standalone Visualiser | `visualiser.enabled` (on) | Yes |
| `metadb.<baseUrl>` | The MetaDB API | `metadb.enabled` (off) | No |
| `openmetadata.<baseUrl>` | OpenMetadata | `openmetadata.enabled` (off) | Yes |

These names also need DNS records pointing at the load balancer, although no web route serves them:

| Hostname | Why it is needed |
|---|---|
| `kdc.<baseUrl>` and `kadmin.<baseUrl>` | The `krb5.conf` on every edge cluster names `kdc.<baseUrl>` as the Kerberos KDC and `kadmin.<baseUrl>` as the admin server. Another ACS install that lists this realm in `identity.crossRealm`, with `domain` set to this install's base domain, also looks for the KDC and admin server at these names. The wildcard record covers both. |
| `data.<baseUrl>` | Only with Let's Encrypt. The certificate request lists this name, and every name on the certificate must pass the HTTP-01 challenge. The name therefore needs a DNS record even though nothing is served there. |

> [!NOTE]
> With Let's Encrypt, `user-admin.<baseUrl>` is not on the certificate the chart requests, although the route is on by default. You can add it to the certificate with `acs.letsEncrypt.additionalDnsNames`.

If you bring your own certificate instead (the default, `acs.tlsSecretName: factoryplus-tls`), the certificate must cover every hostname you have turned on. In practice you need a wildcard certificate for `*.<baseUrl>` that also lists `<baseUrl>`. The [Helm values reference](helm-values.md#tls-and-certificates) covers the TLS settings.

## Ports

Traefik is the only thing the chart exposes outside the cluster. The Traefik load balancer Service opens the ports below, all of them TCP. Because there is no UDP port, Kerberos clients must use TCP (`udp_preference_limit = 1` in `krb5.conf`).

| Port | Traefik entry point | What it carries | Open by default | Values key |
|---|---|---|---|---|
| 443 | `websecure` | Every web host above, over HTTPS, when `acs.secure` is `true`, including MQTT over WebSocket on `mqtt.<baseUrl>`. | Yes | Traefik chart default |
| 80 | `web` | Every web host above, over plain HTTP, when `acs.secure` is `false`. With Let's Encrypt, the HTTP-01 challenge also arrives on this port. | Yes | Traefik chart default |
| 8883 | `mqttsecure` | MQTT over TLS, terminated by Traefik with the `mqtt.<baseUrl>` certificate, when `acs.secure` is `true` | Yes | `traefik.ports.mqttsecure` |
| 1883 | `mqtt` | Plain MQTT, when `acs.secure` is `false` | **No** | `traefik.ports.mqtt` |
| 88 | `kdc` | The Kerberos KDC | Yes | `traefik.ports.kdc` |
| 464 | `kpasswd` | Kerberos password changes | Yes | `traefik.ports.kpasswd` |
| 749 | `kadmin` | Kerberos administration (kadmin) | Yes | `traefik.ports.kadmin` |

When `mqtt.enabled` is `true` (the default), the chart serves MQTT on the routes below, and Traefik sends all of them to the `mqtt` Service in the release namespace:

| Route | When | Traefik entry point | Backend port |
|---|---|---|---|
| MQTT over TLS on port 8883 | `acs.secure: true` | `mqttsecure` | 1883 |
| Plain MQTT on port 1883 | `acs.secure: false`. The entry point is defined, but `traefik.ports.mqtt.expose` is `false` by default, so the port is closed until you set it to `true`. | `mqtt` | 1883 |
| MQTT over WebSocket at `mqtt.<baseUrl>` | On port 443 when `acs.secure` is `true`, and on port 80 when it is `false` | `websecure` or `web` | 9001 |

The TCP route follows `acs.secure`. A site with `acs.secure: false` serves plain MQTT only on port 1883, and a site with `acs.secure: true` serves MQTT only over TLS on port 8883. The routes are defined in `deploy/templates/mqtt/ingress-mqtt.yaml` and `deploy/templates/mqtt/ingress-ws.yaml`.

Traefik routes ports 88, 464 and 749 to the KDC and its admin server for any client that can reach the load balancer. If the load balancer faces the internet, the KDC and its admin server face the internet too.

The chart's URLs never carry a port number, so the web hosts must be on the standard ports 443 and 80.

## What connects to what

| Client | Needs to reach |
|---|---|
| A person's browser | `admin`, `openid`, `grafana` and `visualiser` on 443 (or 80). The Admin runs in the browser and calls the service APIs directly, starting from `directory`, so the browser also needs to reach the API hosts the Admin uses, including `user-admin`. |
| An edge cluster | 443 (or 80) for the web APIs, including `directory`, `configdb`, `git` and `clusters`. 8883 (or 1883) for MQTT. 88 for Kerberos and 749 for kadmin, which the edge KerberosKey operator uses. |
| A script or tool outside the cluster | `directory` on 443 to find the other services, then whichever APIs it calls. 88 if it signs in with a Kerberos ticket, or `openid` on 443 if it uses a Keycloak token. |

## In-cluster addresses

Inside the cluster, services find each other through the Directory. On every install and upgrade, service-setup registers these addresses with the Directory. `<namespace>` is the release namespace.

| Service | Address registered in the Directory |
|---|---|
| Directory, Auth, Cluster Manager, Command Escalation, ConfigDB, Files, Gateway Depot, Data Access, i3X, MetaDB | `http://<name>.<namespace>.svc.cluster.local`, where `<name>` is `directory`, `auth`, `clusters`, `cmdesc`, `configdb`, `files`, `gateway-depot`, `data-access`, `i3x` or `metadb` |
| MQTT | `mqtt://mqtt.<namespace>.svc.cluster.local` |
| Git, User Admin, OpenMetadata | The external URL, `https://git.<baseUrl>`, `https://user-admin.<baseUrl>` and `https://openmetadata.<baseUrl>` (`http://` when `acs.secure` is `false`) |

When a client outside the cluster asks the Directory for a service through `directory.<baseUrl>`, the Directory rewrites each in-cluster address to the external name, `<name>.<baseUrl>`, and changes `http` to `https` and `mqtt` to `mqtts` if the request came in over TLS. The rewrite is the reason each external hostname matches the in-cluster Service name.

## Related

- [Install ACS](../getting-started/install-acs.md)
- [Install ACS for production](../guides/operate/install-for-production.md)
- [Authentication reference](authentication.md)
- [Add an edge cluster](../guides/edge/add-an-edge-cluster.md)

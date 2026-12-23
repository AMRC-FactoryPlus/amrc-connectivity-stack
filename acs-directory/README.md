# ACS Directory

The Directory is the Factory+ service that tells clients where every other service is and which Sparkplug devices are online. Every ACS service, the Admin and the Edge Agents start from the Directory's URL and ask it for the rest.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-directory` |
| Helm values key | `directory` in `deploy/values.yaml` |
| Factory+ service | `Directory` (`af4a1d66-e6f7-43c4-8a67-0fa3be2b1cf9`) |

## What the Directory does

The Directory runs as two processes from one image, each in its own Deployment, and both use the Directory's own PostgreSQL database (`directory`, on the chart's shared PostgreSQL server).

- `directory-mqtt` (`bin/directory-mqtt.js`) watches the Sparkplug traffic on the MQTT broker. The process records every node and device birth and death, so the Directory knows which devices are online and keeps their online history. The process also records the schemas each device publishes. From births, `directory-mqtt` picks out alert and link metrics, and service advertisements from nodes that publish the Service schema. `directory-mqtt` publishes its own Sparkplug node (`<acs.organisation>-Service-Core/Directory`), whose birth carries the Directory's external URL. When `directory-mqtt` starts, it marks every node offline until the node is born again, because it can have missed a death. Each time it connects to the broker, it asks the nodes it has marked offline to publish their births again, after 15 seconds and twice more in the next 12 minutes, so a node with no data to send does not stay offline.
- `directory-webapi` (`bin/directory-webapi.js`) serves the HTTP API that answers questions from that database: where a service is, which devices exist and where, what a device's history is, and which alerts and links are recorded.

### Service discovery

A client asks `GET /v1/service/<service UUID>` and gets the URL of each provider of that service. Service setup registers the URLs of the central services by loading a dump on every install and upgrade (`deploy/templates/service-setup.yaml`), and other services can advertise themselves in their Sparkplug birth. Most of the URLs registered are in-cluster ones (Git, User Admin and OpenMetadata are registered with their external URLs). When a request comes through the ingress, the Directory rewrites each in-cluster URL to the matching external hostname and scheme, so a client outside the cluster gets URLs it can reach. The Directory takes the hostname and scheme from the `X-Forwarded-Host` and `X-Forwarded-Proto` headers.

### Permissions

Any authenticated client can read devices, addresses, schemas and services. Alerts and links are filtered by the caller's grants: `Read_Alert_Type` and `Read_Device_Alerts` for alerts, and `Read_Link_Relation` and `Read_Device_Links` for links. An alert or link the caller cannot read answers 404, as if it did not exist. Only the root principal can load a dump.

## Configuration

| Helm value | Default | Meaning |
|---|---|---|
| `directory.enabled` | `true` | Deploy the Directory. Every other service needs it |
| `directory.verbosity` | `"ALL,!query,!acl,!notify-msg"` | Debug log tags for both processes, passed as `VERBOSE` |
| `directory.mqttWatchdogTimeout` | `300` | Exit `directory-mqtt`, so Kubernetes restarts it, after this many seconds with no MQTT connection and no attempt to connect. `0` turns the check off |

The chart sets the environment of both processes in `deploy/templates/directory/`. Besides the standard settings every ACS service reads (`REALM`, `HOSTNAME`, `SERVER_KEYTAB`, `PORT`, `ROOT_PRINCIPAL`, `AUTHN_URL`, `PGHOST`, `PGUSER`, `PGDATABASE`, `VERBOSE`), `directory-mqtt` reads these:

| Variable | Meaning |
|---|---|
| `SPARKPLUG_ADDRESS` | The Sparkplug address the Directory publishes as, in the form `GROUP/NODE` |
| `DEVICE_UUID` | The UUID of the Directory's own Sparkplug node |
| `HTTP_API_URL` | The URL published in the Directory's birth. The chart sets the external `directory.<baseUrl>` URL |
| `MQTT_MONITOR_ONLY` | Set to any value to record births and deaths without publishing a node of its own. The chart does not set it |

An init container, `db-init`, creates or migrates the database with `sql/migrate.sql` before either process starts. The versioned migrations are the `sql/v*.sql` files.

## Interfaces

- HTTP, `/v1`: devices and Sparkplug addresses (`/search`, `/device`, `/address`), schemas (`/schema`), service discovery (`/service`), alerts (`/alert`) and links (`/link`). The routes are in `lib/api_v1.js`, and `api/openapi.yaml` describes them. Advertising a service over HTTP (`/service/<uuid>/advertisment`) is not supported, and those routes answer `403`, so services are registered by dump or by Sparkplug birth.
- HTTP, `/load`: loads a dump of service advertisements. Only the root principal may call it.
- MQTT: `directory-mqtt` subscribes to the Sparkplug namespace. When a device, the use of a schema, a service, an alert type or a link relation changes, `directory-mqtt` publishes a `Last_Changed` notice in its own node's data, so clients know when to ask the HTTP API again.
- Grants: the Directory checks the permissions in `lib/uuids.js` (`Perm`), which service setup defines in `acs-service-setup/dumps/`.

## Develop

[Develop ACS](../docs/development/README.md) covers the shared setup: Node.js, npm 11.6.0 and installing a service with `npm install --install-links`. The image builds from `Dockerfile` on the ACS PostgreSQL base images, and `make` targets come from `mk/acs.js.mk`. `make deploy` restarts the `directory-webapi` Deployment by default.

## Test

```sh
cd acs-directory
npm test
```

`npm test` runs `node --test test/`. The tests cover dump loading, the online-device tracking and the `Last_Changed` notices, and need no database. No CI workflow runs them, so run them yourself before you open a pull request.

## Related

- [How ACS works](../docs/concepts/how-acs-works.md)
- [Hostnames and ports](../docs/reference/hostnames-and-ports.md)
- [Call the ACS APIs](../docs/guides/access/call-the-apis.md)

# ACS Command Escalation

Command Escalation (cmdesc) is the Factory+ service that sends Sparkplug commands to devices on behalf of clients, after checking that the client may send that command to that device. This README is for contributors and for operators who need to know how the service runs.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-cmdesc` |
| Helm values key | `cmdesc` in `deploy/values.yaml` |
| Factory+ service | `Command_Escalation` (`78ea7071-24ac-4916-8351-aa3e549d8ccd`) |

## What Command Escalation does

In Factory+, clients do not publish Sparkplug commands (`NCMD` and `DCMD`) to devices themselves. They ask Command Escalation, which checks the request against the caller's grants and, if it is allowed, publishes the command from its own Sparkplug node. Devices only need to accept commands from that one node, and every command passes one permission check.

A request names a target Sparkplug address, a metric name, a value and optionally a Sparkplug type. The service:

1. Asks Auth for the caller's ACL.
2. Keeps the grants whose permission has an entry in the ConfigDB's `CmdDef` application (`60e99f28-67fe-4344-a6ab-b1edb8b8e810`). Each entry lists the metric names and types that permission allows. The service looks up each kept grant's target in the `SparkplugAddress` application to get its Sparkplug address, and a grant on the wildcard target covers every address.
3. Sends the command if a grant covers the address, the metric name and the type. With no type in the request it uses the type from the `CmdDef` entry, or `Boolean` if that has none.

Service setup puts the command permissions in the `CmdEsc` permission group (`9584ee09-a35a-4278-bc13-21a8be1f007c`) and gives each one a `CmdDef` entry. The two core ones are in `acs-service-setup/lib/uuids.js`: `Rebirth` (`fbb9c25d-386d-4966-a325-f16471d9f7be`), which allows the `Node Control/Rebirth` and `Device Control/Rebirth` metrics and which the Admin's **Rebirth** button needs, and `ReloadEdgeAgentConfig` (`6335f100-e68e-4e4d-b46d-85b42f85a036`), which allows `Node Control/Reload Edge Agent Config` and which the Monitor service (`acs-monitor`) uses to tell an Edge Agent to reload its configuration when the configuration changes. All three metrics are `Boolean`. Other dumps in `acs-service-setup/dumps/` add command permissions for the Edge Scout address scan (`edge.yaml`), the simulator player controls (`edge-sim.yaml`) and the FTP driver's file commands (`edge-ftp.yaml`).

The root principal (`ROOT_PRINCIPAL`) may send any command, but only when the request names a type, because the service cannot otherwise know which type to send.

## Configuration

| Helm value | Default | Meaning |
|---|---|---|
| `cmdesc.enabled` | `true` | Deploy Command Escalation |
| `cmdesc.image.repository` | `acs-cmdesc` | The image to run. The registry and tag follow the chart-wide `acs` settings unless you set `cmdesc.image.registry` or `cmdesc.image.tag` |
| `cmdesc.verbosity` | `1` | Debug log tags, passed as `VERBOSE`. `1` turns on every tag |
| `cmdesc.mqttWatchdogTimeout` | `300` | Exit, so Kubernetes restarts the pod, after this many seconds with no MQTT connection and no attempt to connect. `0` turns the check off |

The chart sets the service's environment in `deploy/templates/cmdesc/cmdesc.yaml`. Besides the standard settings every ACS service reads (`REALM`, `HOSTNAME`, `SERVER_KEYTAB`, `CLIENT_KEYTAB`, `PORT`, `DIRECTORY_URL`, `ROOT_PRINCIPAL`, `VERBOSE`), Command Escalation reads these:

| Variable | Meaning |
|---|---|
| `SPARKPLUG_ADDRESS` | The Sparkplug address the service publishes as. The chart sets `<acs.organisation>-Service-Core/Command_Escalation` |
| `DEVICE_UUID` | The UUID of the service's own Sparkplug node |
| `HTTP_API_URL` | The URL published in the service's birth |
| `MQTT_WATCHDOG_TIMEOUT` | From `cmdesc.mqttWatchdogTimeout` |

The service has no database.

## Interfaces

- **HTTP, `POST /v1/address/<group>/<node>[/<device>]`.** Sends a command to a node, or to a device when you give one. The body is JSON, `{"name": "<metric>", "type": "<Sparkplug type>", "value": <value>}`, and `type` is optional. The answer is only a status code:

  | Status | Meaning |
  |---|---|
  | `200` | The command was published |
  | `403` | No grant covers this address, metric and type |
  | `409` | The request names a type that does not match the `CmdDef` entry |
  | `415` | The body is not `application/json` |
  | `503` | The service could not read the caller's ACL or could not publish |

  The service is at `cmdesc.<baseUrl>` from outside the cluster.
- **MQTT.** The service runs a Sparkplug node and also takes requests over MQTT. A node that publishes an `Execute_Remote_Command` metric in its `NDATA` gets the same checks, with the principal registered for its Sparkplug address as the caller, and a command escalation response sent back to it as a command. The service also reads `DDATA`, but it refuses a request from a device address because a device has no principal of its own.
- **ConfigDB.** It reads the `CmdDef` and `SparkplugAddress` applications and writes nothing.
- **Grants.** It allows a command only through a grant of a permission that has a `CmdDef` entry, as above. The `CmdEsc` group keeps these permissions together for whoever manages grants, and the service itself does not check membership of it.

## Develop

[Develop ACS](../docs/development/README.md) covers the shared setup: Node.js, npm 11.6.0 and installing a service with `npm install --install-links`. The image builds from `Dockerfile` on the ACS base images, and `make` targets come from `mk/acs.js.mk`.

To let a group of users send a new kind of command, make a permission, add it to the `CmdEsc` group, give it a `CmdDef` entry listing the metrics it allows, and grant it on the targets. [Manage users and permissions](../docs/guides/access/manage-users-and-permissions.md) shows how to make a grant.

## Test

```sh
cd acs-cmdesc
npm test
```

`npm test` runs `node --test test/*.test.js`, which tests the permission checks with Auth and the MQTT client stubbed out. No CI workflow runs it, so run it yourself before you open a pull request.

## Related

- [Access control](../docs/concepts/access-control.md)
- [Manage users and permissions](../docs/guides/access/manage-users-and-permissions.md)
- [Call the ACS APIs](../docs/guides/access/call-the-apis.md)
- [How ACS works](../docs/concepts/how-acs-works.md)

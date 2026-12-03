# Upgrade to ACS 7

Upgrading an ACS install from version 6 to version 7 changes how every REST, MQTT, OPC UA and UDP device is read, and the change is one way. Read all of this guide before you upgrade a site.

[Upgrade ACS](upgrade.md) has the general upgrade steps, such as values, backups and the `service-setup` Job. [Edge Agent and drivers](../../concepts/edge-agent-and-drivers.md) describes how drivers work in ACS 7.

## What changes in version 7

An Edge Agent reads devices through drivers. A split driver is a small container (a sidecar) in the Edge Agent's pod that talks to the device. The sidecar passes what it reads to the Edge Agent over an MQTT broker inside the pod. Modbus, BACnet, ADS and the other drivers with their own image have always worked this way. Until version 7 the Edge Agent also had REST, MQTT, OPC UA and UDP connections built into it.

Version 7 removes those built-in connections. When you upgrade, the `service-setup` Job moves every connection that used one to its split driver: `edge-rest`, `edge-mqtt`, `edge-opcua` or `edge-udp`. Each connection keeps its details (addresses, credentials, TLS settings, client IDs, OPC UA security settings), its devices and its metrics. REST, MQTT and UDP devices publish the same data as before. OPC UA devices publish the same data too, with the exceptions in [What changes for an OPC UA connection](#what-changes-for-an-opc-ua-connection).

The move is one way. No setting moves a connection back, because a version 7 Edge Agent has nothing to move it back to. Going back to version 6 is not supported either. Some sites must act straight after the upgrade, or some devices have no data until they do. Step 1 below tells you whether yours is one of them.

## Before you upgrade

1. Check whether your site has its own edge chart changes. Edge clusters deploy the Edge Agent and its sidecars from the `main` branch of the `shared/helm` repository on the central Git server, and each upgrade writes the new charts to its `acs` branch. List both branches, signing in as `admin` with the admin password when asked:

   ```sh
   git ls-remote https://git.acs.example.com/git/shared/helm refs/heads/main refs/heads/acs
   ```

   If both lines show the same commit, nobody has changed `main`, and the upgrade moves `main` for you. If the commits differ, your site has committed its own changes to `main`. Your edge clusters then keep running version 6 after the central upgrade until you merge `acs` into `main`, as described in [Edge charts](#edge-charts). Choose one of these:

   - Merge straight after the upgrade. Once the `service-setup` Job has finished, merge `acs` into `main` and push the result. Until you do, the devices on moved connections have no data, because the version 6 charts cannot start their sidecars.
   - Hold the move until the edge runs version 7. Set each protocol your site uses to `hold` for this upgrade:

     ```yaml
     serviceSetup:
       config:
         splitDrivers:
           REST: hold
           MQTT: hold
           OPCUA: hold
           UDP: hold
     ```

     The `service-setup` Job then leaves those connections on their built-in drivers. The version 6 Edge Agents still run the built-in drivers, so nothing stops. When you merge `acs` into `main`, your Edge Agents start version 7, which cannot run the held connections. Their devices have no data until you remove the `hold` settings and upgrade again, which moves the connections. Do the merge and the second upgrade close together.

2. Check every edge cluster is fetching from the central Git server. An edge cluster that cannot fetch keeps its old charts, and its moved connections have no data until the cluster can fetch again.

3. Find Edge Agents that pin their own image. An Edge Agent whose deployment values set `image.default.tag`, `image.default.registry`, `image.edgeAgent.tag` or `image.edgeAgent.registry` keeps running that image after the upgrade. The move leaves the agent's connections on the built-in drivers, which that version 6 image still has. The connections keep working, but the agent is not upgraded. To upgrade the agent later, remove the setting from its Edge Agent deployment config and upgrade again. That run moves the agent's connections, and the agent restarts on the new image with its sidecars.

4. Find Edge Agents with no Edge Agent deployment config. ACS deploys an Edge Agent from its deployment config in the ConfigDB. An agent without one was deployed some other way and keeps whatever image it was given, so the move leaves its connections on the built-in drivers. On a version 6 image those connections keep working, and on a version 7 image they get no data. Do not rely on this behaviour. Before you upgrade, give each such agent a deployment config, or remove the agent if nobody uses it.

   To find these agents, compare the objects in the ConfigDB's Edge Agent config application with those in its Edge deployment application. The commands below use the ConfigDB API with the `admin` password, and need `curl` and `jq`:

   ```sh
   CDB=https://configdb.acs.example.com
   ADMIN_PASSWORD=$(kubectl -n factory-plus get secret admin-password -o jsonpath='{.data.password}' | base64 --decode)
   curl -s -u "admin:$ADMIN_PASSWORD" "$CDB/v2/app/aac6f843-cfee-4683-b121-6943bfdf9173/object" | jq -r '.[]' | sort > agents.txt
   curl -s -u "admin:$ADMIN_PASSWORD" "$CDB/v2/app/f2b9417a-ef7f-421f-b387-bb8183a48cdb/object" | jq -r '.[]' | sort > deployments.txt
   comm -23 agents.txt deployments.txt
   ```

   Each UUID printed is an Edge Agent with no deployment config. An agent in the list is affected if it has a REST, MQTT, OPC UA or UDP connection.

5. Find UDP connections that would share a port. Every built-in UDP connection listens on port 50205, the only port the version 6 form allowed. In version 7 each UDP connection opens its port on the edge host its Edge Agent runs on, and a host can open each port once.

   List your UDP connections with their Edge Agents. Note each pair whose agents are in the same cluster and could run on the same host. Two agents could share a host when both are pinned to the same host, or when one is not pinned to a host in a cluster with several hosts. For each pair, the upgrade gives the port to one connection, and the other has no data until you give it another port. Plan the new port, and how you will point the device at it, before you upgrade.

6. Take backups, as before any major upgrade, by following [Back up and restore ACS](back-up-and-restore.md).

7. Check `serviceSetup.config.splitDrivers` in your values file:

   - Unset or `true` moves a protocol.
   - `hold` holds a protocol, and is only for Edge Agents still on version 6, as in step 1.
   - `false` was version 6's way to move connections back, and version 7 refuses it.

   [The `splitDrivers` setting](#the-splitdrivers-setting) gives the details.

Then upgrade as described in [Upgrade ACS](upgrade.md), and wait for the `service-setup` Job to complete.

## What the upgrade does

For each built-in REST connection, the `service-setup` Job:

1. changes the connection's driver to the REST split driver
2. changes the connection's entry in its Edge Agent's config from `connType: REST` with `RESTConnDetails` to `connType: Driver` with `DriverDetails`, keeping every field (base URL, authentication, devices, addresses, paths and payload formats) as it was
3. adds an `edge-rest` sidecar for the connection to the Edge Agent's deployment values

MQTT, OPC UA and UDP connections move in the same way, to an `edge-mqtt`, `edge-opcua` or `edge-udp` sidecar each. Each moved connection keeps a note of the built-in driver and payload format it had, in `splitMigration` in its connection config.

For OPC UA, the driver hands the Edge Agent JSON where the built-in connection handed it decoded values, so two more things change:

- The connection and its devices change from "Defined by Protocol" to JSON.
- Every metric path on the connection is removed.

A connection whose name cannot be used as a container or MQTT name, for example one with a dot, an underscore or a space in it, is given a driver ID such as `api-example-org-1a2b3c4d`. Its sidecar is named after that ID, and the connection keeps its name everywhere else.

The Edge Agent reloads its config as soon as the Job writes the config. The agent's pod restarts with the new sidecars once the edge cluster has applied the new deployment. There is also a restart for the new Edge Agent image, so expect each Edge Agent with these connections to restart once or twice after the upgrade. Its devices have no data while the agent restarts.

The move runs in the Job's `split-drivers` init container, after the `edge-helm-charts` container has published this release's edge charts. An init container runs only once the one before it has succeeded, so connections are never moved for charts that were not published. Every log line the move writes is in the `split-drivers` container's log.

The move runs on every install and upgrade, so a site that upgrades from any version 6 release is moved. A second run finds nothing to change, and a run that stopped half way is finished by the next one. The built-in drivers' definitions stay in the ConfigDB, hidden, so the Admin does not offer them for new connections.

### Connections the move treats differently

- An Edge Agent that pins its own image keeps its built-in connections, as in step 3 of [Before you upgrade](#before-you-upgrade). A sidecar takes its image tag and registry from the same setting. No split driver image exists at a version 6 tag or in a private registry, so moving the connection would stop the pod. The log has a line for each such connection that names the setting to remove.
- An Edge Agent with no Edge Agent deployment config keeps its built-in connections, as in step 4, because nothing would run a sidecar for the agent. The log has a line for each such connection starting `ERROR: Connection` that says how to fix the problem.
- A UDP connection whose port another connection on the same host already has is moved, but without its sidecar. The connection that got the port first keeps the port and its data. The Edge Agent pod of the second connection still starts and its other connections work, but the second connection's devices have no data. The log has a line for the second connection on every run, starting `ERROR: Connection` and naming both connections and the port. To fix the clash, open the second connection in the Admin, change its port, save the connection and point the device at the new port. The Admin then adds the sidecar and the data comes back.

### The `splitDrivers` setting

`serviceSetup.config.splitDrivers` takes a value for each protocol, `REST`, `MQTT`, `OPCUA` and `UDP`. The chart default is `splitDrivers: {}`, which names no protocol.

| Value | What the `service-setup` Job does on every install or upgrade |
|---|---|
| Not set, or `true` | Moves the protocol's connections to its split driver. |
| `hold` | Leaves them on the built-in driver, and logs a line starting `ERROR: serviceSetup.config.splitDrivers.<PROTOCOL> is 'hold'` that counts them. Only for a site whose Edge Agents still run version 6, because a version 7 Edge Agent cannot run them. |
| `false` | Refused. It logs an `ERROR:` line and moves the connections as if the value were not set. |

Use the string `hold`, not `null`. Version 6 took `null` to leave a protocol alone, but Helm 4.0 drops a `null` from your values before the Job sees the value, and the connections would then move. The chart's CI runs `deploy/test/split-drivers-values.sh` to check that `hold` reaches the Job on each Helm version the chart supports. To check your own values file, render the Job and look at the configuration it receives:

```sh
helm template acs acs/amrc-connectivity-stack --version 7.12.0 -f values.yaml \
  --show-only templates/service-setup.yaml | grep -A1 'name: SS_CONFIG'
```

`dryRun: true` makes the Job log each change it would make and write nothing. Use `dryRun` only on a test cluster, because on a site a connection that a dry run leaves on its built-in driver has no data once its Edge Agent runs version 7.

### New connections

After the upgrade, the Admin's connection form offers one driver for each protocol, "REST", "MQTT", "OPC-UA" and "UDP". These are the split drivers, marked "Split". A connection that stayed on a built-in driver because its Edge Agent pins its own image still shows that driver, marked "Retired".

## Edge charts

An Edge Agent and its split driver sidecars take their image tag from the edge Helm charts, and every image in one ACS release shares that tag. Each install or upgrade of the central cluster writes that release's charts to the `acs` branch of the `shared/helm` repository on the central Git server. Edge clusters deploy from the `main` branch of the same repository, which Flux on each edge cluster checks for new commits every 3 minutes.

The upgrade moves `main` to the new charts only if nobody has committed to `main`. A site that has committed its own changes to `main`, for example a changed resource limit or an extra chart, must merge `acs` into `main` itself on every upgrade. Until the site does, its edge clusters keep running the older release's images.

With split drivers, a missed merge costs data. A split driver that is new in a release has no image at an older release's tag. On an edge cluster still running older charts, the driver's sidecar cannot start, so a connection moved to that driver gets no data. The connection's config has already moved, because the `service-setup` Job moves it on the central cluster. The central cluster does not know which charts the edge clusters run.

If an upgrade has moved connections and your edge clusters did not get the new charts, the moved connections' devices have no data. Each Edge Agent pod then has a `driver-<name>` container that cannot pull its image (`ImagePullBackOff`). To fix the problem, merge `acs` into `main` and push:

```sh
git clone https://git.acs.example.com/git/shared/helm
cd helm
git merge origin/acs
git push origin main
```

Resolve any conflicts so that your own changes are kept. Flux on each edge cluster finds the merge within 3 minutes and upgrades the Edge Agents to this release's images, after which the sidecars start and the data comes back.

The `edge-helm-charts` container of the `service-setup` Job logs a line starting `WARNING: branch main of shared/helm has commits of its own` whenever it leaves `main` alone. To check for that line after any upgrade:

```sh
kubectl -n factory-plus logs "$JOB" -c edge-helm-charts | grep WARNING
```

Here `$JOB` is the name of the newest `service-setup` Job, found as described in [Upgrade ACS](upgrade.md#wait-for-setup-to-finish).

## Check the upgrade worked

1. In the log of the Job's `split-drivers` container, find the line that starts `Split drivers:`. The lines above it name each connection. Act on every line that starts `ERROR:`.

   ```sh
   kubectl -n factory-plus logs "$JOB" -c split-drivers
   ```

   The `Split drivers:` line gives how many connections:

   - moved
   - were held back by a pinned image or a `hold`
   - were held back because their Edge Agent has no deployment config
   - moved without a sidecar because of a port clash
   - failed

2. In the Admin, open a REST, MQTT, OPC UA or UDP connection. Its driver is "REST", "MQTT", "OPC-UA" or "UDP".
3. On each edge cluster, each Edge Agent's pod has a running `driver-<name>` container for each of these connections:

   ```sh
   kubectl -n fplus-edge get pods
   ```

4. The connections' devices publish data again once their Edge Agents have restarted on the new charts.

## If a connection has no data afterwards

There is no move back, so the fix is always forward. Look for the cause in this order:

- A `driver-<name>` container cannot pull its image. The edge cluster has the old charts, so merge `acs` into `main` as in [Edge charts](#edge-charts). Setting the protocol to `hold` now does not help, because `hold` only stops connections that have not moved yet.
- The `split-drivers` log has `ERROR: serviceSetup.config.splitDrivers.<PROTOCOL> is 'hold'`, and the Edge Agent runs version 7. The held connections cannot run on a version 7 agent. Remove the setting and upgrade again.
- The connection has no `driver-<name>` container. Look in the `split-drivers` log for an `ERROR: Connection` line naming the connection. A UDP connection whose port another connection has needs another port, as in [Connections the move treats differently](#connections-the-move-treats-differently).
- The connection's Edge Agent has no deployment config and runs a version 7 image. The agent's connections were left on the built-in drivers, which that image does not have. Give the agent a deployment config, as in step 4 of [Before you upgrade](#before-you-upgrade), and upgrade again, or put the agent back on a version 6 image until you can.
- The Edge Agent's log has `ERROR: Connection '<name>' was not started`. The connection is still on a built-in driver, which this Edge Agent does not have. The agent's node also raises the alert "Edge Agent: Connection problem", so the problem shows in the Admin without reading the log. Find out from the `split-drivers` log why the Job left the connection (a dry run, a `hold`, a pinned image, a missing deployment config or a failed move). Fix that cause, and upgrade again so the Job moves the connection.
- The container is running but the devices have no data. Read the container's log with `kubectl -n fplus-edge logs <pod> -c driver-<name>`, because each driver logs why it cannot reach its device. Then read the protocol's section below.

## Going back to version 6

Going back to version 6 after upgrading to version 7 is not supported. Fix forward instead, as in [If a connection has no data afterwards](#if-a-connection-has-no-data-afterwards).

## What changes for a REST connection

`edge-rest` sends the same requests and hands the Edge Agent the same replies as the built-in connection, so the data your devices publish does not change. [`edge-rest/README.md`](../../../edge-rest/README.md) gives the driver's full behaviour. You may notice these differences:

- A failing endpoint (an error reply or no reply) is logged once until it recovers. The built-in connection logged it on every poll.
- Devices go offline only when the whole connection fails, so one failing endpoint does not take the other devices on the connection offline. The connection reports a problem, and its devices are marked offline, only when every endpoint has failed for a whole poll round. The driver then tries every failing endpoint every 5 seconds, and the connection comes back as soon as one answers.
- A request gives up after 25 seconds. The built-in connection waited for ever.
- Page counters work. An address with a page counter such as `${1:_}` is read page by page, and the pages are joined into one JSON array. The built-in connection never finished reading these addresses.
- A write to a REST metric is a POST of the value alone as JSON, and the Admin shows the value as written only once the device replies with success. The built-in connection posted a body built from every metric on the address.
- Each REST connection runs in its own `edge-rest` container in the Edge Agent's pod, so there is one more container per connection.

## What changes for an MQTT connection

`edge-mqtt` subscribes to the same topics with the same connection details as the built-in connection, and hands the Edge Agent each message's payload unchanged. The Edge Agent reads the payload with the same payload format and metric paths, so the data your devices publish does not change. The data stays the same for every payload format (JSON, JSON (Batched), XML, Delimited String and Buffer) and for wildcard topics. [`edge-mqtt/README.md`](../../../edge-mqtt/README.md) gives the driver's full behaviour. You may notice these differences:

- A lost broker takes the devices offline. While the driver cannot reach the broker, or the broker refuses its user name or password, the connection's devices are marked offline, and they come back when the driver reconnects. The driver tries again every 10 seconds. The built-in connection left its devices online while its broker was away, so their last values looked current.
- A write to an MQTT metric publishes the value alone as text (`21.5`, `true`) to the metric's topic. The built-in connection built the message from the device's payload format and the metric's path. If anything you run writes to MQTT metrics, check that it accepts the plain value.
- A message larger than about 16 MB is dropped with a warning in the driver's log.
- Shared topics stay subscribed. When a device is removed, a topic that another device on the connection still reads stays subscribed. The built-in connection unsubscribed the topic, which stopped the other device's data until the agent restarted.
- Certificates are checked as before. Over TLS the broker's certificate must be signed by a well-known certificate authority, as with the built-in connection, so a broker with a self-signed certificate is still refused.
- The driver uses a little more CPU. In a benchmark of 7 devices, 2,721 metrics and 112 topics of JSON at 123 to 1,232 messages a second, the Edge Agent used about the same CPU as with the built-in connection. The `edge-mqtt` container added 1% to 3% of a core and about 5 MB of memory, and no message was lost or reordered.
- Each MQTT connection runs in its own `edge-mqtt` container in the Edge Agent's pod, so there is one more container per connection.

## What changes for a UDP connection

`edge-udp` hands the Edge Agent each datagram as it arrived, as the built-in connection did. The Edge Agent reads each datagram with the device's payload format (JSON, Buffer or Delimited String), so the data your devices publish does not change. [`edge-udp/README.md`](../../../edge-udp/README.md) gives the driver's full behaviour. You may notice these differences:

- The port opens on the edge host, so a device outside the cluster can now send to the host's address on the connection's port. The built-in connection did not allow that. The port must be free on the host, and the host's firewall must let UDP in on the port. [Connect UDP devices](../edge/connect-udp-devices.md) covers the address to send to, the firewall and network policy rules, and pinning.
- The move does not check pinning. On a cluster with more than one host, a device outside the cluster needs the Edge Agent pinned to one host. The Admin asks for that pinning when you save a UDP connection, but the move does not, so pin the agent with **Move** on the node's page.
- The split driver's form takes any port from 1 to 65535, where the built-in form only took 50205.
- Metric addresses stay empty. Every datagram goes to the empty address, as before, so a metric with an address never gets a value. The form labels the field "Address (leave empty)".
- A write to a UDP metric is answered as failed. The built-in connection ignored writes and never answered.
- Drops are counted. The driver asks for a bigger receive buffer and logs a warning, saying where, every 10 seconds in which datagrams were lost. Raising `net.core.rmem_max` on the host lets fast devices use the bigger buffer.
- Each UDP connection runs in its own `edge-udp` container in the Edge Agent's pod, so there is one more container per connection.

## What changes for an OPC UA connection

`edge-opcua` subscribes to the same nodes with the same settings as the built-in connection. For one device, the Edge Agent publishes the same values, with the same Sparkplug types, as before. Both the driver and the built-in connection stamp each value with the time it arrived, not the server's timestamp. [`edge-opcua/README.md`](../../../edge-opcua/README.md) gives the driver's full behaviour. You may notice these differences:

- The payload format is JSON. The connection and its devices change from "Defined by Protocol" to JSON, which is what the driver sends. A connection with no format of its own gets JSON too.
- Metric paths are removed. The built-in connection never read a metric's path, so some metrics have something in that field that was never meant as a path, such as a unit (`mm`). The Edge Agent reads the driver's JSON through a metric's path, so such a metric would never update.

  The move removes every path on the connection's metrics in the Edge Agent config, and the Admin leaves the paths out when it rebuilds the config of a connection on the split driver. Each device's origin map keeps its paths, and the Admin's form still hides the path field for OPC UA. The `path` property is gone from these metrics in DBIRTH. Two metrics that read one node, one with a path and one without, now have the same key in the Edge Agent, so the Edge Agent updates every metric on an address and path, not only the last one.
- Every device gets its own values. On a connection with more than one device, the built-in connection gave every device's values to the last device's metrics, or dropped them. The driver gives each device its own values. After the move, devices that published nothing start publishing, and the last device on such a connection stops publishing values that were never its own.
- A device with nothing to read is harmless. A device with no addressed metrics made the built-in connection ask the server to monitor nothing, and the server's refusal stopped the whole Edge Agent. The driver subscribes only to addresses it has, so such a device births and the others carry on.
- DateTime metrics publish the date. The built-in connection published every DateTime value as 0.
- An unreachable server shows. The devices go offline while their server cannot be reached, and send a new DBIRTH when the server is back. The built-in connection left them online with their last values.
- A device sends a few more DDATA messages. The Edge Agent groups the values the driver sends together into one DDATA per device, but some of a notification's values reach the agent a little late and go out in a second message. As a result, a device sends up to two DDATA messages for each notification, where the built-in connection sent one. The values and timestamps are the same.
- A write shows as written only once the server accepts it, and a write the server refuses is answered as failed.
- The driver makes a self-signed client certificate when its container starts, with the same application URI, as the built-in connection did. The built-in connection kept its certificate in a folder that every new Edge Agent pod starts without. A secured server therefore already accepts a new client certificate after every upgrade, and it accepts the driver's certificate in the same way. Both the driver and the built-in connection accept any server certificate.
- Each OPC UA connection runs in its own `edge-opcua` container in the Edge Agent's pod, so there is one more container per connection.

## Listing a device's addresses

The OPC UA, MQTT and simulator drivers can list the addresses their device offers, so you can pick the addresses in the origin map editor instead of typing them. [Scan a device for addresses](../edge/scan-device-addresses.md) describes how.

## Next steps

- [Troubleshoot ACS](troubleshooting.md)

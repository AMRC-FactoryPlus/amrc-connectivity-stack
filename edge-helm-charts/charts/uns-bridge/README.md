# UNS bridge chart (`uns-bridge`)

This chart deploys an MQTT bridge that copies UNS (Unified Namespace) topics from the ACS MQTT broker to a remote MQTT broker, for example to share data with another Factory+ site or an outside system. This README is for operators who set up a bridge and for contributors who change the chart.

## How it works

The chart runs one [Eclipse Mosquitto](https://mosquitto.org) container with two bridge connections.

1. The `local-acs` connection signs in to the ACS MQTT broker at `local.host` and `local.port` with the bridge's own account, `br1/<cluster>/<name>`, and subscribes to each topic filter in `topics`.
2. The `remote-broker` connection signs in to the remote broker at `remote.host` and `remote.port` with the username and password in the Secret `remote.secretName`, and publishes the same topics there.

Both connections use MQTT 5 and QoS 1. The bridge only copies messages from ACS to the remote broker, not back.

## Create a bridge in the Admin

1. In the Admin, open the **Bridges** page and select **New Bridge**.
2. In **Bridge Name**, type a name.
3. In **Bridge Type**, choose **Outgoing**. Only an outgoing bridge deploys this chart.
4. In **Edge Cluster**, choose the edge cluster to run the bridge on.
5. In **Topic Filters**, add each UNS topic filter to copy, such as `UNS/v1/My Org/Site A/#`.
6. In **Remote Host** and **Remote Port**, enter the remote broker's host name and port.
7. Leave **Use TLS** ticked unless the remote broker does not use TLS. If its certificate is signed by a private CA, fill in **CA Certificate ConfigMap** and **CA Certificate Filename** (see [Private CA certificates](#private-ca-certificates)).
8. In **Username** and **Password**, enter the credentials for the remote broker. The Admin encrypts them as a sealed secret for the edge cluster, in a Secret named `bridge-<name>-remote-creds`.
9. Select **Create Bridge**.

The Admin writes these values into the bridge's Edge deployment entry, and sets `local.host` to `mqtt.factory-plus.svc.cluster.local` and `local.port` to `1883`. That address is the ACS MQTT broker only when ACS is installed in the `factory-plus` namespace of the same Kubernetes cluster as the edge cluster. On any other edge cluster, change `local.host` and `local.port` in the deployment's values to an address of the ACS MQTT broker that the edge cluster can reach. The Admin sets them back if you edit the bridge in the **Bridges** page again.

## Values

| Value | Default | Meaning |
|---|---|---|
| `topics` | `{}` | An object whose keys are the topic filters to copy, such as `"UNS/v1/My Org/Site A/#": {}`. The values are not used yet, so give each one `{}`. |
| `local.host` | `mqtt.namespace.svc.cluster.local` | The ACS MQTT broker's host name. |
| `local.port` | `1883` | The ACS MQTT broker's port. |
| `remote.host` | `remote-mqtt.example.com` | The remote broker's host name. |
| `remote.port` | `8883` | The remote broker's port. |
| `remote.tls` | `true` | Whether to connect to the remote broker over TLS 1.2. |
| `remote.secretName` | Empty | The Secret that holds the remote username and password. With no Secret the chart leaves out the remote connection, so a remote broker that needs no credentials is not supported. |
| `remote.usernameKey`, `remote.passwordKey` | `username`, `password` | The keys of the username and password in that Secret. |
| `remote.caConfigMapName` | Empty | A ConfigMap that holds a CA certificate for the remote broker. |
| `remote.caFile` | Empty | The key of the certificate in that ConfigMap. |
| `limits.cpu` | `50m` | The container's CPU request. The chart sets no CPU limit. |
| `limits.memory` | `64Mi` | The container's memory request and limit. |
| `tolerations.specific`, `tolerations.floating` | Tolerates the taint `factoryplus.app.amrc.co.uk/specialised` for a pinned deployment, nothing for a Floating one | The pod's tolerations. |

ACS sets `name`, `uuid` and `hostname` from the deployment, `authGroup.edgeService` and `authGroup.unsReader` (the **UNS Bridge** role, which can read the UNS) from the **UNS Bridge** Helm chart template, and `cluster`, `realm` and `directory_url` through Edge Sync.

## Private CA certificates

If the remote broker's certificate is signed by a private CA, such as a company CA or a proxy that inspects TLS, give the bridge that CA's certificate in a ConfigMap.

1. On the edge cluster, create a ConfigMap that holds the certificate. Clusters made in the Admin use the namespace `fplus-edge`.

   ```bash
   kubectl -n fplus-edge create configmap company-ca \
       --from-file=ca.crt=/path/to/company-ca.pem
   ```

2. Set **CA Certificate ConfigMap** to `company-ca` and **CA Certificate Filename** to `ca.crt` in the bridge dialog, or set them in the values:

   ```yaml
   remote:
     caConfigMapName: company-ca
     caFile: ca.crt
   ```

The chart mounts the ConfigMap at `/ca` and points Mosquitto's `bridge_cafile` at the file, which works with a bundle of several certificates. Without `caFile`, Mosquitto uses the image's CA directory, `/etc/ssl/certs`.

## Related

- [Data and the UNS](../../../docs/concepts/data-and-the-uns.md), the UNS topics a bridge copies.
- [Manage edge deployments](../../../docs/guides/edge/manage-edge-deployments.md), how to change a deployment's values.
- [Edge Helm charts](../../README.md), how edge charts reach an edge cluster.

# ACS MQTT broker

The MQTT broker (`acs-mqtt`) is the Factory+ MQTT service: a HiveMQ Community Edition broker with an ACS extension that signs clients in with Factory+ credentials and limits each client to the topics its grants allow. This README is for contributors and for operators who need to know how the broker runs.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | Java (a HiveMQ extension) |
| Image | `ghcr.io/amrc-factoryplus/acs-mqtt` |
| Helm values key | `mqtt` in `deploy/values.yaml` |
| Factory+ service | `MQTT` (`feb27ba3-bd2c-4916-9269-79a61ebc4a47`) |

## What the MQTT broker does

Every Sparkplug message in ACS passes through this broker: Edge Agents publish their devices' data to it, and the historians, the Directory and the Admin subscribe to it. The image is the `hivemq/hivemq-ce:2025.5` image with HiveMQ's allow-all extension turned off and the ACS extension added in its place, so the broker accepts no client the extension has not checked.

**Sign-in.** The extension accepts three kinds of credentials:

- A Kerberos ticket, through SASL GSSAPI in the MQTT 5 enhanced authentication exchange. Services and Edge Agents sign in this way with their keytabs.
- A Kerberos user name and password, in the MQTT `CONNECT` packet. The extension checks them against the KDC.
- A Keycloak access token as the password, when `OIDC_DISCOVERY_URL` is set. The Admin signs in this way from the browser over WebSocket.

**Topic permissions.** After sign-in the extension asks Auth for the client's ACL, keeping only the permissions in the MQTT permission group (`a637134a-d06b-41e7-ad86-4bf62fde914a`). For each permission it reads a template from the ConfigDB application `1266ddf1-156c-4266-9808-d6949418b185`. A template maps MQTT topic filters to `r` (subscribe), `w` (publish) or `rw` (both). In a topic, `%g` and `%n` are replaced by the Sparkplug group and node of the grant's target, from the target's `SparkplugAddress` entry, so one permission such as "Participate as Node" gives each Edge Agent the topics of its own address only. The broker allows nothing that a template does not.

## Configuration

| Helm value | Default | Meaning |
|---|---|---|
| `mqtt.enabled` | `true` | Deploy the broker. Nearly every other service needs it |
| `mqtt.image.repository` | `acs-mqtt` | The image to run. The registry and tag follow the chart-wide `acs` settings unless you set `mqtt.image.registry` or `mqtt.image.tag` |
| `mqtt.verbosity` | `0` | Debug log tags for the service client inside the extension, passed as `VERBOSE` |
| `mqtt.javaOpts` | `"-Xmx512m"` | Options for the broker's JVM, passed as `JAVA_OPTS`. The default caps the heap, because without a cap the JVM sizes its heap from the node's memory and seldom gives memory back. Set `""` for the JVM's default. The comment in `deploy/values.yaml` explains how to size it |
| `mqtt.resources` | `{}` | Resource requests and limits for the broker container. Allow for memory outside the heap as well as the heap itself |
| `mqtt.tlsSecretName` | Not set | The TLS Secret for `mqtt.<baseUrl>`, when it differs from `acs.tlsSecretName` |
| `traefik.ports.mqttsecure` | Port 8883, exposed | The Traefik entry point for MQTT over TLS, used when `acs.secure` is true |
| `traefik.ports.mqtt` | Port 1883, not exposed | The Traefik entry point for MQTT without TLS, used when `acs.secure` is false. Set `traefik.ports.mqtt.expose` to `true` if clients outside the cluster need it |

The chart sets the broker's environment in `deploy/templates/mqtt/mqtt.yaml`:

| Variable | Meaning |
|---|---|
| `CLIENT_KEYTAB`, `CLIENT_PRINCIPAL` | The account (`sv1mqtt`) the extension uses to call Auth and the ConfigDB |
| `SERVER_KEYTAB`, `SERVER_PRINCIPAL` | The `mqtt/` service key the extension uses to accept Kerberos tickets from clients |
| `DIRECTORY_URL` | Where the extension finds the Directory, and through it Auth and the ConfigDB |
| `MQTT_URL` | The broker's own external URL, for the service client |
| `OIDC_DISCOVERY_URL` | Where to find Keycloak, so the broker accepts Keycloak tokens. Without it, a token is checked as a password and fails |
| `VERBOSE` | From `mqtt.verbosity` |
| `JAVA_OPTS` | From `mqtt.javaOpts` |

The HiveMQ configuration, with the listeners, is the `mqtt-config` ConfigMap in the same file.

## Interfaces

- **MQTT over TCP, port 1883 in the cluster.** From outside, Traefik takes MQTT over TLS on port 8883 at `mqtt.<baseUrl>`. When `acs.secure` is false it takes MQTT without TLS on port 1883 instead, but only once you set `traefik.ports.mqtt.expose` to `true`.
- **MQTT over WebSocket, port 9001 in the cluster.** From outside, it is at `mqtt.<baseUrl>` on the normal HTTP or HTTPS port. The Admin and the Visualiser connect this way.
- **Auth and the ConfigDB.** The extension reads ACLs from Auth and topic templates and Sparkplug addresses from the ConfigDB. It writes nothing.
- **Grants.** The permissions in the MQTT permission group, and their templates, are defined by service setup in `acs-service-setup/dumps/`.

[Hostnames and ports](../docs/reference/hostnames-and-ports.md) lists every address and port an install exposes.

## Develop

The extension is in `src/main/java/uk/co/amrc/factoryplus/hivemq_auth_krb/`:

| File | What it does |
|---|---|
| `FPKrbMain.java` | The HiveMQ extension entry point |
| `FPKrbAuth.java` | The authenticator for each connection: GSSAPI, password or token |
| `FPKrbAuthProvider.java` | Calls the Factory+ services to check credentials and build a client's topic permissions |
| `FPJwtVerifier.java` | Checks Keycloak tokens against the keys from `OIDC_DISCOVERY_URL` |
| `MqttAce.java` | Turns one template entry into a HiveMQ topic permission |

The extension uses the Java service client in `lib/java-service-client`. You need a JDK and Maven. `make build` runs `mvn package`, which writes the extension zip to `target/`, and `make` then builds the image with that zip (`mk/acs.mvn.mk`, `mk/acs.docker.mk`).

## Test

There are no automated tests for the extension, and no CI workflow builds or tests it apart from the image build. Test a change by deploying it to a development install and connecting with a Kerberos client, a password and, if Keycloak is on, the Admin.

## Related

- [Access control](../docs/concepts/access-control.md)
- [Authentication reference](../docs/reference/authentication.md)
- [Hostnames and ports](../docs/reference/hostnames-and-ports.md)
- [How ACS works](../docs/concepts/how-acs-works.md)

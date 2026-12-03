# Factory+ service client (Java)

`java-service-client` is the Java client for the Factory+ services that ACS runs. It signs in with Kerberos, finds each service through the Directory, and wraps the parts of the Auth, ConfigDB and Directory APIs that the Java components of ACS need. This page is for developers working on those components or writing a new Java service.

| | |
|---|---|
| Type | Library |
| Status | Stable |
| Language | Java 17 or later, with RxJava 3 |
| Package | `io.github.amrc-factoryplus:java-service-client`, Java package `uk.co.amrc.factoryplus` |
| Published | GitHub Packages (Maven), at each ACS release, with the ACS version number |

The MQTT broker's Kerberos plugin (`acs-mqtt`), the experimental MetaDB (`acs-metadb`) and the Keycloak user storage provider (`acs-keycloak-spi`) use it. It covers less than the [JavaScript service client](../js-service-client/README.md), which is the main client library.

This directory sits beside `lib/java-base-pom`, the parent POM that every Java project in ACS inherits. The parent POM sets the Java release (17), the versions of the shared dependencies and plugins, and where Maven finds and puts the ACS packages.

## Install

A Java project in this repository inherits the parent POM by relative path and depends on the client. The parent POM sets the client's version, so the dependency names none:

```xml
<parent>
    <groupId>io.github.amrc-factoryplus</groupId>
    <artifactId>base-pom</artifactId>
    <version>0.0.0-intree</version>
    <relativePath>../lib/java-base-pom</relativePath>
</parent>

<dependencies>
    <dependency>
        <groupId>io.github.amrc-factoryplus</groupId>
        <artifactId>java-service-client</artifactId>
    </dependency>
</dependencies>
```

The parent POM has two Maven profiles, which decide where the ACS packages come from:

| Profile | When | Repository |
|---|---|---|
| `local-build` | By default | `lib/mvn`, a Maven repository inside your checkout |
| `gha` | In GitHub Actions, with `-Pgha` | The repository's GitHub Packages Maven registry |

For a local build, build the parent POM and the client into `lib/mvn` first, from the top of the repository:

```sh
make -C lib
```

This runs `mvn deploy` in `lib/java-base-pom` and then in `lib/java-service-client`. The makefiles run Maven from `/usr`, as Linux package managers install it. On other systems, set `JAVA_HOME` and `M2_HOME` (or `MVN` for the path of the `mvn` binary) in `config.mk` at the top of the repository or on the `make` command line.

## Usage

This fetches the general information entry of one ConfigDB object:

```java
import java.util.UUID;

import org.json.JSONObject;

import uk.co.amrc.factoryplus.client.FPServiceClient;
import uk.co.amrc.factoryplus.client.FPUuid;

var fplus = new FPServiceClient();
fplus.start();

UUID device = UUID.fromString("...");
JSONObject info = fplus.configdb()
    .getConfig(FPUuid.App.Info, device)
    .blockingGet();
```

Every call returns an RxJava `Single`, `Observable` or `Completable`. `blockingGet()` waits for the answer, which suits a script, and a service subscribes instead. Call `start()` once before anything else.

## Configuration

`new FPServiceClient()` reads its settings from the environment. `new FPServiceClient(Map.of(...))` takes settings by lower-case name and reads from the environment, in upper case, only what the map leaves out. Leave a variable unset rather than setting it to an empty string, because the client treats an empty value as set.

| Setting | Environment variable | Meaning |
|---|---|---|
| `directory_url` | `DIRECTORY_URL` | URL of the Directory. Required. |
| `client_principal`, `client_keytab` | `CLIENT_PRINCIPAL`, `CLIENT_KEYTAB` | Sign in as this principal from this keytab. |
| `service_username`, `service_password` | `SERVICE_USERNAME`, `SERVICE_PASSWORD` | Sign in with a user name and password, if no keytab is set. |
| `server_keytab` | `SERVER_KEYTAB` | Keytab for accepting Kerberos sign-ins, for a service that checks its own clients. |
| `server_principal` | `SERVER_PRINCIPAL` | The service's own principal, which `gss().verifyPassword` checks a user's password against. |
| `root_principal` | `ROOT_PRINCIPAL` | A principal that `auth().isRoot` treats as having every permission. |

Without a keytab or a password, the client uses the Kerberos credentials cache, so run `kinit` first. Every sign-in needs a working Kerberos configuration and a KDC it can reach.

## API

`FPServiceClient` creates each part the first time you ask for it:

| Method | What it gives you |
|---|---|
| `configdb()` | `FPConfigDB`: read a config entry (`getConfig`), and watch entries, lists and class members over [Notify v2](../../docs/reference/notify-v2.md) (`watchConfig`, `watchList`, `searchApp`, `watchMembers`, `watchDirectMembers`). |
| `auth()` | `FPAuth`: permission checks for a principal (`fetchChecker`, `watchChecker`, `watchPermitted`, `watchACL`, `getACL`), `resolveIdentity`, and `isRoot`. |
| `directory()` | `FPDirectory`: `getServiceURLs` and `registerServiceURL`. |
| `discovery()` | `FPDiscovery`: service URL lookup with a five-minute cache, and `setServiceURL` to fix a URL by hand. |
| `http()` | `FPHttpClient`: the signed-in HTTP client. `http().request(service, method)` builds a request to any Factory+ service by its UUID, and `authWebsocket` opens a signed-in WebSocket. |
| `gss()`, `gssClient()`, `gssServer()` | The Kerberos layer: client credentials, server credentials and password checks. |

`FPNotifyV2` is a Notify v2 connection to one service, for watches that `FPConfigDB` does not wrap. `FPUuid` holds well-known UUIDs in `App`, `Class`, `Service` and `Schema` groups. A service that answers with an unexpected status raises `FPServiceException`. The client logs through SLF4J, so the application chooses the logging back end.

The Javadoc comments in `src/main/java/uk/co/amrc/factoryplus/` describe each method.

## Develop

The code is in `src/main/java/uk/co/amrc/factoryplus/`, in the packages `client` (the services), `http`, `gss` (Kerberos) and `util`. Shared dependency versions belong in `lib/java-base-pom/pom.xml`, not in this POM.

To try the client by hand, start JShell with the client on the class path:

```sh
make shell
```

Then run `/open setup.jsh` in JShell. The script imports the client, creates `fplus` from the environment and starts it, and creates `notify`, a Notify v2 connection to ConfigDB.

## Test

```sh
mvn test
```

The JUnit tests in `src/test/java/` need no cluster. No CI workflow runs them on pull requests. They run when a release builds the package.

## Related

- [Factory+ service client (JavaScript)](../js-service-client/README.md): the main client library, with the full set of services.
- [Authentication](../../docs/reference/authentication.md): how ACS services sign in.
- [Notify v2](../../docs/reference/notify-v2.md): the change-notification protocol behind the watch methods.
- [Releasing ACS](../../docs/development/releasing.md): how a release publishes this package.

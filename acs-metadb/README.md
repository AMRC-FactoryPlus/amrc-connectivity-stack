# MetaDB

The MetaDB is an experimental reimplementation of the ConfigDB that keeps its objects, classes and config entries as an RDF graph, so clients can also query them with SPARQL. The MetaDB is not ready for production use, and the chart leaves it off.

| | |
|---|---|
| Type | Central service |
| Status | Experimental |
| Language | Java |
| Image | `ghcr.io/amrc-factoryplus/acs-metadb` |
| Helm values key | `metadb` in `deploy/values.yaml` (off by default) |
| Factory+ service | `MetaDB` (`8abf031c-193f-11f1-b047-d762a2934dfc`). With `metadb.asConfigDB` on, it is also registered as the ConfigDB service |

## What MetaDB does

The MetaDB stores everything in an [Apache Jena](https://jena.apache.org/) TDB2 database on a volume. Its version 2 object and config routes and its notify v2 change notifications have the ConfigDB's shape, so the MetaDB can stand in as the ConfigDB service. On top of those, the MetaDB accepts SPARQL queries and updates and serves the raw RDF.

The MetaDB is incomplete. Do not turn the MetaDB on for an installation that holds real data, because nothing migrates existing ConfigDB content into the MetaDB. The [v6.0.0 release notes](../docs/reference/release-notes.md#v600) give the same warning.

The code is in `src/main/java/uk/co/amrc/factoryplus/`:

| Package | Does |
|---|---|
| `metadb.main` | Entry point (`Main`). Starts the Jetty server with the Jersey routes and the notify handler |
| `metadb.api` | The HTTP routes |
| `metadb.db` | The RDF store, the vocabulary, and the mapping between ConfigDB requests and the graph |
| `notify` | Notify v2 over WebSocket |
| `providers`, `webapi`, `service` | Authentication, JSON handling, error mapping and the ping response |

The store loads the core ontology from `src/main/resources/uk/co/amrc/factoryplus/metadb/db/core.ttl` when it starts. Neither the code nor the build reads the `ttl/` folder at the top of this directory.

## Configuration and interfaces

The chart template, `deploy/templates/metadb/metadb.yaml`, runs the MetaDB at `metadb.<acs.baseUrl>` on the `metadb-storage` claim (10Gi, `ReadWriteOnce`, kept on uninstall). The Helm values are:

| Value | Default | Meaning |
|---|---|---|
| `metadb.enabled` | `false` | Run the MetaDB and register it in the Directory |
| `metadb.asConfigDB` | `false` | Also register the MetaDB in the Directory as the ConfigDB service. The install fails unless `configdb.enabled` is `false` |
| `metadb.image.repository` | `acs-metadb` | The image to run |

The service reads these environment variables. `Main` reads `PORT` and `DATA_DIR`, and the Java service client in `lib/java-service-client` reads the rest.

| Variable | Set by the chart to | Meaning |
|---|---|---|
| `PORT` | `8080` | The port to listen on |
| `DATA_DIR` | `/data` | The TDB2 database |
| `CLIENT_PRINCIPAL`, `CLIENT_KEYTAB` | `sv1metadb@<realm>`, `/keytabs/client` | The account the MetaDB uses to call other services |
| `SERVER_PRINCIPAL`, `SERVER_KEYTAB` | `HTTP/metadb.<namespace>.svc.cluster.local`, `/keytabs/server` | The HTTP principal clients authenticate to |
| `DIRECTORY_URL` | The internal Directory URL | Where to find the other services |
| `ROOT_PRINCIPAL` | `admin@<realm>` | The account that bypasses permission checks |
| `AUTH_PRINCIPAL` | `sv1auth@<realm>` | The Auth service's account. The MetaDB gives it fixed read grants (the registration and Sparkplug address entries, class members and subclasses) without asking Auth, because Auth itself reads from the ConfigDB service |

The HTTP routes are:

| Route | Does |
|---|---|
| `/v2/object`, `/v2/object/rank`, `/v2/class/...` | Objects, ranks and class membership, as in ConfigDB |
| `/v2/app/{app}/object/{object}` | Config entries, with `GET`, `PUT`, `DELETE` and merge-patch `PATCH` |
| `/v2/sparql` | SPARQL queries (read RDF permission) and updates (write RDF permission) |
| `/v2/rdf` | The graph as RDF. `GET` needs the read RDF permission, and `POST` and `PUT` need the write RDF permission |
| `POST /load` | Loads a service-setup dump |
| `/notify/v2` | Notify v2 |

The service role, permissions and other objects the MetaDB needs come from `acs-service-setup/dumps/metadb.yaml`.

## Develop

You need a JDK (the release build uses Java 25, and the code is compiled for Java 17) and Maven 3.8.5 or later. The Makefiles look for Java and Maven under `/usr`. On another system, set `JAVA_HOME` and `M2_HOME`, or `MVN`, in your `config.mk`, as `mk/acs.mvn.mk` explains.

The MetaDB depends on the in-tree Java service client, so build that into the local Maven repository in `lib/mvn` first:

```sh
make -C lib
cd acs-metadb
mvn package
```

`mvn package` builds a single jar in `target/`. To run the MetaDB from a checkout, set the variables above for a test install and run `make exec`. The MetaDB then starts on port 8080, with its database in `tmp/tdb`. `make jshell` opens a JShell with the MetaDB's classes loaded.

To build and push an image, follow [Build and push a service image](../docs/development/README.md#step-6-build-and-push-a-service-image) with `make -C acs-metadb`. The image build runs `mvn package` first and copies the jar into an `eclipse-temurin:25-jre` image. The Makefile sets `k8s.deployment` to `metadb` for `make deploy`.

## Test

The MetaDB has no automated tests. Test a change on a test install with `metadb.enabled: true`, by calling its routes with the same requests you would send to ConfigDB.

## Related

- [ConfigDB](../acs-configdb/README.md), the service the MetaDB reimplements
- [ConfigDB object model](../docs/concepts/configdb-object-model.md)
- [Notify v2](../docs/reference/notify-v2.md)
- [Components](../docs/reference/components.md)

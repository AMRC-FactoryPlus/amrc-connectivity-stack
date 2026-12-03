# Service setup dump files

This folder holds the dump files that service setup loads into the ConfigDB, Auth service and Directory on every install and upgrade. This README is for contributors who add a class, a permission, a grant or a service registration to ACS, and need to know the file format and the load order.

A dump is the normal way to put fixed configuration into the services when ACS is installed. Service setup runs as a Kubernetes Job called `service-setup-<random>`, which the chart starts again on every `helm upgrade`, so a dump must give the same result however many times it is loaded.

## What the dump files do

Service setup reads every `.yaml` file in two places:

- this folder, built into the `acs-service-setup` image
- `/dumps` in the Job's pod (the `EXTRA_DUMPS` environment variable), where the chart mounts the `service-setup-dumps` ConfigMap from `deploy/templates/service-setup.yaml`

The ConfigMap holds `service-urls.yaml`, which the chart writes from the enabled services when `directory.enabled` is on. It registers each service's URL with the Directory and is loaded before anything else, because service setup cannot find the other services until the Directory knows them.

A file can hold several dumps, separated by `---` lines in the usual YAML way. The loader in `lib/dumps.js` turns each one into JSON and posts it to the `/load` endpoint of the service it names. Each dump is a YAML object with at least these keys:

| Key | Meaning |
|---|---|
| `service` | The UUID of the service to load into, usually written as `!u UUIDs.Service.ConfigDB`, `!u UUIDs.Service.Authentication` or `!u UUIDs.Service.Directory` |
| `version` | The dump format version |

Each service accepts one version:

| Service | Version |
|---|---|
| ConfigDB | 2 |
| Auth | 2 |
| Directory | 1 |

## YAML tags

A YAML tag starts with `!` and changes how the loader reads the value after it. The loader adds two.

### `!u`: well-known UUIDs

`!u` looks up a UUID by name. The name is a dot-separated path, like a JavaScript property lookup:

```yaml
service: !u UUIDs.Service.ConfigDB
```

The loader replaces it with the UUID as a string. Names come from three places:

| Name starts with | Comes from |
|---|---|
| `UUIDs.` | `@amrc-factoryplus/service-client` ([`lib/js-service-client`](../../lib/js-service-client)) |
| `Local.` | UUIDs created on this install, which service setup makes before it loads the late dumps (see [Load order](#load-order)) |
| Anything else | `lib/uuids.js` in `acs-service-setup` |

A name the loader cannot find stops the load with an error.

### `!acs`: install settings

`!acs` takes a string and fills in each `${key}` from the `ACS_CONFIG` environment variable, which the chart sets on the Job:

```yaml
url: !acs "http://directory.${namespace}.svc.${k8sdomain}"
```

That example gives the in-cluster URL of the Directory. The keys are:

| Key | Value |
|---|---|
| `organisation` | `acs.organisation` |
| `namespace` | The release namespace |
| `domain` | `acs.baseUrl` |
| `k8sdomain` | `cluster.local` |
| `secure` | `s` when `acs.secure` is on, empty when it is off, for building `http${secure}://` URLs |
| `realm` | `identity.realm` |
| `directory` | The Directory's external URL |

## Load order

A ConfigDB dump can only use a class as a primary class after that class exists, so the order in which files load matters. Service setup (`lib/service-setup.js`) runs in this order:

1. Wait for the Directory.
2. Load the early dumps.
3. Wait for the Auth service and the ConfigDB.
4. Create the install's local UUIDs.
5. Run the upgrade fixups.
6. Load the late dumps, which is every file not marked early.
7. Create the shared Git repositories and run the data migrations.
8. Configure Keycloak, when it is enabled.

Two keywords in YAML comments control where a file goes. A keyword is only recognised in capitals, at the start of a line, straight after `#-`. Put them at the top of the file.

### `REQUIRE`

```yaml
#-REQUIRE: auth sparkplug
```

The file loads after the files named, which are file names in this folder without `.yaml`. Only the first `#-REQUIRE:` line in a file counts, so list every file on that one line.

### `EARLY`

```yaml
#-EARLY
```

The file loads in the early phase. An early dump that is not for the Directory must `REQUIRE` `service-urls`, so that the other services are registered before it loads.

## Develop

To add configuration, add to the file for the area it belongs to, or add a new file with a header comment that says what it is for and a `#-REQUIRE:` line for anything it builds on. Use `!u` names rather than literal UUIDs, and add any new UUID to `lib/uuids.js` first.

Remember that the Auth service treats a dump as the full list of grants for each principal it names, and removes that principal's grants that are not in the dump. Keep all the grants for one principal in one place, and read the comments in `user-admin.yaml` for an example.

## Test

Run the lint script from the `acs-service-setup` folder:

```bash
make lint
```

It runs ESLint over `bin` and `lib`, runs `npm install` so that the UUID names come from the current `lib/js-service-client`, then runs `node bin/check-yaml.js`. That script checks the YAML of every file in this folder, checks that each `!u` name exists, and checks each ConfigDB and Auth dump against the dump schemas in `acs-configdb/lib/dump-schema.js` and `acs-auth/lib/dump-schema.js`. It cannot check `Local.` names, because they only exist on an install, and it cannot check the dumps the chart supplies, which are only checked when they load.

After the lint passes, install the chart on a test cluster and read the service setup Job's log, which names each file as it loads.

## Related

- [`acs-service-setup`](../README.md)
- [ConfigDB object model](../../docs/concepts/configdb-object-model.md): classes, members and subclasses
- [Access control](../../docs/concepts/access-control.md): permissions and grants

# Service setup dump files

Service setup loads the dump files in this folder into the ConfigDB, Auth service and Directory on every install and upgrade. To add a class, a permission, a grant or a service registration to ACS, you add to a dump file.

A dump is the normal way to put fixed configuration into the services when ACS is installed. Service setup runs as a Kubernetes Job called `service-setup-<random>`. A dump must give the same result however many times it is loaded, because the chart starts the Job again on every `helm upgrade`.

## What the dump files do

Service setup reads every `.yaml` file in two places:

- this folder, built into the `acs-service-setup` image
- `/dumps` in the Job's pod (the `EXTRA_DUMPS` environment variable), where the chart mounts the `service-setup-dumps` ConfigMap from `deploy/templates/service-setup.yaml`

The ConfigMap holds `service-urls.yaml`, which the chart writes from the enabled services when `directory.enabled` is on. `service-urls.yaml` registers each service's URL with the Directory. The file loads before anything else, because service setup cannot find the other services until the Directory knows them.

A file can hold several dumps, separated by `---` lines in the usual YAML way. The loader in `lib/dumps.js` turns each dump into JSON and posts the JSON to the `/load` endpoint of the service the dump names. Each dump is a YAML object with at least these keys:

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

A YAML tag starts with `!` and changes how the loader reads the value after the tag. The loader adds the `!u` and `!acs` tags.

### `!u`: well-known UUIDs

`!u` looks up a UUID by name. The name is a dot-separated path, like a JavaScript property lookup:

```yaml
service: !u UUIDs.Service.ConfigDB
```

The loader replaces the tagged name with the UUID as a string. Names come from these places:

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

The example gives the in-cluster URL of the Directory. The keys are:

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

A ConfigDB dump can only use a class as a primary class after that class exists, so the order in which files load matters. Service setup (`lib/service-setup.js`) runs these steps in order:

1. Wait for the Directory.
2. Load the early dumps.
3. Wait for the Auth service and the ConfigDB.
4. Create the install's local UUIDs.
5. Run the upgrade fixups.
6. Load the late dumps, which is every file not marked early.
7. Create the shared Git repositories and run the data migrations.
8. Configure Keycloak, when it is enabled.

The `REQUIRE` and `EARLY` keywords in YAML comments control where a file goes. A keyword is only recognised in capitals, at the start of a line, straight after `#-`. Put the keywords at the top of the file.

### `REQUIRE`

```yaml
#-REQUIRE: auth sparkplug
```

The file loads after the files named, which are file names in this folder without `.yaml`. Only the first `#-REQUIRE:` line in a file counts, so list every file on that one line.

### `EARLY`

```yaml
#-EARLY
```

The file loads in the early phase. An early dump that is not for the Directory must `REQUIRE` `service-urls`, so that the other services are registered before the dump loads.

## Develop

To add configuration, add to the file for the area the configuration belongs to. Otherwise add a new file with a header comment that says what the file is for and a `#-REQUIRE:` line for anything the file builds on. Use `!u` names rather than literal UUIDs, and add any new UUID to `lib/uuids.js` first.

The Auth service treats a dump as the full list of grants for each principal the dump names, and removes that principal's grants that are not in the dump. Keep all the grants for one principal in one place. The comments in `user-admin.yaml` show an example.

## Test

Run the lint script from the `acs-service-setup` folder:

```bash
make lint
```

`make lint` runs ESLint over `bin` and `lib`, then runs `npm install` so that the UUID names come from the current `lib/js-service-client`. Last, `make lint` runs `node bin/check-yaml.js`, which checks:

- the YAML of every file in this folder
- that each `!u` name exists
- each ConfigDB and Auth dump against the dump schemas in `acs-configdb/lib/dump-schema.js` and `acs-auth/lib/dump-schema.js`

`check-yaml.js` cannot check `Local.` names, because those names only exist on an install. The script also cannot check the dumps the chart supplies, which are only checked when they load.

After the lint passes, install the chart on a test cluster and read the service setup Job's log, which names each file as the file loads.

## Related

- [`acs-service-setup`](../README.md)
- [ConfigDB object model](../../docs/concepts/configdb-object-model.md): classes, members and subclasses
- [Access control](../../docs/concepts/access-control.md): permissions and grants

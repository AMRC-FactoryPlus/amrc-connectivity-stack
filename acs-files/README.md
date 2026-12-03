# Files

The Files service stores whole files, such as PDFs, CSV exports, CAD models and zip archives, on a Kubernetes volume and records each one against an object in ConfigDB. This README is for contributors who change the service. Operators and API users should start at the [Files reference](../docs/services/file-service.md), which covers how files are stored, the HTTP API, the permissions and the Helm values.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-files` |
| Helm values key | `files` in `deploy/values.yaml` (on by default) |
| Factory+ service | `Files Hosting` (`a2a6efc5-9793-4486-9fd9-7caf9e3b5451`) |

## What the Files service does

Every file is a ConfigDB object of the `File` class or a subclass of it. A client creates the object first, then uploads the content once against the object's UUID. The service writes the content to the volume as a file named after the UUID, and writes an upload record under the `Files Configuration` application on the File object. Downloads and deletes check the caller's permission on that object through the Auth service.

An upload is written to `<uuid>.temp` first and renamed when the upload record has been saved. When the service starts, `lib/startup.js` looks for `.temp` files left by an interrupted upload. It renames those whose upload record exists and deletes the others.

The Briefcase exporter and the Edge Agent's Edge Scout snapshots are the main users in a standard install.

The code is small:

| File | Does |
|---|---|
| `bin/api.js` | Entry point. Runs the start-up clean-up, then starts the `WebAPI` |
| `lib/routes.js` | Mounts the v1 routes at `/v1/file` |
| `lib/api-v1.js` | The upload, download, delete and list handlers |
| `lib/startup.js` | The start-up clean-up of `.temp` files |
| `lib/parseSize.js` | Parses `BODY_LIMIT` values such as `3gb` |
| `lib/constants.js` | The UUIDs the service uses |

This service does not follow the [house code style](../docs/development/code-style.md) (it uses 2-space indents and `camelCase` names). Match the file you are editing.

## Configuration

The chart template is `deploy/templates/files/files.yaml`. It runs one replica with the `Recreate` strategy, because the `files-storage` claim is `ReadWriteOnce`. The claim carries `helm.sh/resource-policy: keep`, so uninstalling ACS leaves the files in place. The Helm values are in the [reference](../docs/services/file-service.md#configuration).

The service reads these environment variables:

| Variable | Set by the chart to | Meaning |
|---|---|---|
| `FILES_STORAGE` | `/data`, the `files-storage` claim | Where file content is kept |
| `BODY_LIMIT` | `files.bodyLimit` (`3gb`) | The largest upload accepted. The service uses `10GB` when it is not set |
| `REQUEST_TIMEOUT` | `files.requestTimeout`, which `deploy/values.yaml` does not set | Milliseconds a request may take. When it is not set, Node.js stops any request after 5 minutes. `0` turns the timeout off |
| `CACHE_MAX_AGE` | `files.cacheMaxAge` if set, else `acs.cacheMaxAge` (`300`) | `Cache-Control` max age for responses |
| `PORT`, `HOSTNAME`, `REALM` | `8080`, `files.<namespace>.svc.cluster.local`, `identity.realm` | The port and the HTTP principal |
| `CLIENT_KEYTAB`, `SERVER_KEYTAB` | `/keytabs/client`, `/keytabs/server` | Keytabs from the `files-secrets` Secret |
| `ROOT_PRINCIPAL`, `DIRECTORY_URL`, `VERBOSE`, `KRB5_CONFIG`, `OIDC_DISCOVERY_URL` | Set by the chart | The standard ACS service settings |

`.env.example.txt` lists many variables the service does not read, so use the table above instead. The service does not load a `.env` file.

## Interfaces

- **HTTP API.** `PUT`, `GET` and `DELETE` on `/v1/file/<uuid>`, and `GET /v1/file` to list the volume. The [reference](../docs/services/file-service.md#http-api-v1) gives the permission each route checks and its answers.
- **ConfigDB.** Reads and writes the `Files Configuration` application (`731cb924-71bb-49fa-8cb8-1584bd1ebad3`) on File objects. The `File` class, the file types, the permissions and the service role come from `acs-service-setup/dumps/files.yaml`.
- **Auth.** Checks the `Upload`, `Download`, `Delete` and `List Storage` permissions.
- **Clients.** `lib/js-service-client` has a Files interface (`fplus.Files`), which the Briefcase exporter uses to upload and download.

## Develop

Read the [contributor tutorial](../docs/development/README.md) for the shared setup first, then install the dependencies with npm 11.6.0 and `--install-links`, as [Testing ACS](../docs/development/testing.md#install-the-dependencies-first) explains:

```sh
npm install -g npm@11.6.0
cd acs-files
npm install --install-links
```

To run the service outside the cluster, set `FILES_STORAGE` to a local folder and give it a reachable Directory, ConfigDB and Auth service, keytabs or service credentials, and the other variables above. Then run `node bin/api.js`. `package.json` has no `start` script.

To build and push an image of your change, follow [Build and push a service image](../docs/development/README.md#step-6-build-and-push-a-service-image) with `make -C acs-files`. `make` runs ESLint over `bin` and `lib` first. The Makefile sets `k8s.deployment` to `files` for `make deploy`.

## Test

```sh
cd acs-files
npm test
```

`npm test` runs the Node.js test runner over `test/*.test.js`. The tests drive the v1 API over a temporary directory with stub Auth and ConfigDB clients (`test/harness.js`), so they need no running services. The `Files service tests` workflow (`.github/workflows/acs-files-tests.yaml`) runs them on pull requests into `dev`, `main` and `feature/**` that change `acs-files` or the JavaScript libraries it uses.

## Related

- [Files reference](../docs/services/file-service.md)
- [Briefcase exporter](../docs/services/briefcase.md), which stores dataset zips in Files
- [Edge Scout reference](../docs/reference/edge-scout.md), for the scan snapshots the Edge Agent stores
- [Call the ACS APIs](../docs/guides/access/call-the-apis.md)

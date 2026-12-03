# Briefcase exporter

The briefcase exporter packages each released dataset as a zip file (a briefcase) that can be shared with people outside Factory+. This README is for contributors who change the exporter. Operators and data stewards should start at the [Briefcase exporter reference](../docs/services/briefcase.md), which covers turning it on, releasing and withdrawing datasets, delivery, the briefcase format and the permissions.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-briefcase` |
| Helm values key | `briefcase` in `deploy/values.yaml` (off by default) |
| Factory+ service | None. The exporter has no HTTP API |

## What the Briefcase exporter does

The exporter is a worker with no HTTP interface. It watches ConfigDB for datasets in the `Published dataset` class and compares them with the `Briefcase release` entries it has written. A published dataset with no live briefcase gets one built, and a live briefcase whose dataset is no longer published is withdrawn. Because it compares the two sets each time either changes, a restart or a missed notification does not lose work.

To build a briefcase, the exporter downloads the dataset's telemetry from the [Data Access service](../docs/services/data-access.md) as CSV, splits it into one file per device, writes a Parquet copy of each, describes the dataset and its devices as an RO-Crate, and packs all of it into a zipped BagIt bag. It uploads the zip to the [Files service](../docs/services/file-service.md) as a `Briefcase` file and records it in the dataset's `Briefcase release` entry. With delivery turned on, it also writes the zip and a release notice to a sharing platform's Azure Blob Storage container.

The code is split by job:

| File | Does |
|---|---|
| `bin/exporter.js` | Entry point. Reads the environment and starts the exporter |
| `lib/exporter.js` | Plans builds and withdrawals from ConfigDB, one dataset at a time |
| `lib/builder.js` | Builds one briefcase in the work directory |
| `lib/telemetry.js` | Splits a Data Access CSV export into one file per device |
| `lib/parquet.js` | Writes the Parquet copy of a device's telemetry |
| `lib/device.js` | Describes a device from its Device Information config |
| `lib/crate.js` | Writes the RO-Crate metadata |
| `lib/bag.js` | Writes and zips the BagIt bag |
| `lib/store.js` | Uploads to Files and writes the `Briefcase release` entry |
| `lib/delivery.js` | Writes briefcases and notices to the ingest container |
| `lib/constants.js` | The UUIDs the exporter uses |

## Configuration

The chart template is `deploy/templates/briefcase/briefcase.yaml`. It runs one replica with the `Recreate` strategy, so two exporters never build the same briefcase at once. The Helm values are listed in the [reference](../docs/services/briefcase.md#helm-values).

The exporter reads these environment variables (`bin/exporter.js`):

| Variable | Default | Meaning |
|---|---|---|
| `WORK_DIR` | The system temporary directory | Where each briefcase is built and zipped. The chart mounts an `emptyDir` at `/work` |
| `SOURCE_ORGANISATION` | None | The organisation recorded in each briefcase. The chart sets it from `acs.organisation` |
| `SOURCE_URL` | None | The install recorded in each briefcase. The chart builds it from `acs.secure` and `acs.baseUrl` |
| `RETRY_INTERVAL` | `300` | Seconds to wait before a failed build or delivery is tried again. The chart sets it from `briefcase.retryInterval` |
| `DELIVERY_URL` | Not set | The ingest container's URL. Delivery is off unless this is set. The chart reads it from the `url` key of the Secret named by `briefcase.delivery.secretName` |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | Not set | A service principal for the ingest container, used when `DELIVERY_URL` carries no SAS token |
| `DIRECTORY_URL`, `VERBOSE`, `KRB5_CONFIG` | Set by the chart | The standard ACS client settings |

The exporter signs in as `sv1briefcase`, from the `briefcase-keytabs` Secret, which the chart creates through a `KerberosKey` in `deploy/templates/auth/principals/service-clients.yaml`.

## Interfaces

- **ConfigDB.** Reads the members of `Published dataset`, each dataset's `Briefcase release` entry, and each device's `General information` and `Device information`. Writes `Briefcase release`. The objects, schemas and the `Briefcase exporter` and `Briefcase releaser` roles come from `acs-service-setup/dumps/briefcase.yaml`, except `Published dataset` and `Release policy`, which are in `acs-service-setup/dumps/data-access.yaml`.
- **Data Access.** Reads each dataset's metadata, which includes its `Release policy`, and downloads the dataset's telemetry as CSV.
- **Files.** Creates `File` objects of the `Briefcase` file type and uploads to them, and downloads them again for delivery.
- **Azure Blob Storage.** With delivery on, writes `briefcases/<uuid>.zip`, `notices/<uuid>.release.json` and `notices/<uuid>.withdraw.json`. It never reads, lists or deletes.
- **The Admin.** The chart sets `BRIEFCASE_EXPORTER=true` on the Admin when the exporter is on, which shows the **Release** tab on each dataset page.

The [reference](../docs/services/briefcase.md) lists every UUID, the full grant list of each role and the notice format.

## Develop

Read the [contributor tutorial](../docs/development/README.md) for the shared setup first. The exporter depends on `lib/js-rx-client` through a `file:` path, so install its dependencies with npm 11.6.0 and `--install-links`, as [Testing ACS](../docs/development/testing.md#install-the-dependencies-first) explains:

```sh
npm install -g npm@11.6.0
cd acs-briefcase
npm install --install-links
```

The image build writes `lib/git-version.js`, which Git ignores. To run the exporter from a checkout, create it first:

```sh
echo 'export const GIT_VERSION="dev";' > lib/git-version.js
```

To run it outside the cluster you need a reachable Directory, ConfigDB, Data Access and Files service, credentials for a principal with the `Briefcase exporter` role (for example `SERVICE_USERNAME` and `SERVICE_PASSWORD`), and the variables above. Then run `npm start`, which runs `node bin/exporter.js`.

To build and push an image of your change, follow [Build and push a service image](../docs/development/README.md#step-6-build-and-push-a-service-image) with `make -C acs-briefcase`. `make` runs ESLint over `bin` and `lib` before the build, and the Makefile sets `k8s.deployment` to `briefcase` for `make deploy`.

## Test

```sh
cd acs-briefcase
npm test
```

`npm test` runs the Node.js test runner over `test/*.test.js`. To check a sample briefcase with the BagIt validator, the RO-Crate validator and pyarrow, which are the tools researchers will use:

```sh
pip install pyarrow==26.0.0 bagit==1.9.0 roc-validator==0.13.1
out=$(mktemp -d)
node test/validate/make-sample.js "$out"
python test/validate/check.py "$out"/*.zip
```

The `Briefcase exporter` workflow (`.github/workflows/briefcase.yaml`) runs both on pull requests into `dev` and `main` that change `acs-briefcase`.

## Related

- [Briefcase exporter reference](../docs/services/briefcase.md)
- [Data Access reference](../docs/services/data-access.md)
- [Files](../docs/services/file-service.md)
- [Use datasets](../docs/guides/data/use-datasets.md)

# Briefcase exporter

The briefcase exporter (`acs-briefcase`) packages a dataset for sharing outside Factory+. When you release a dataset, the exporter builds a **briefcase** of it, which is one zip file that holds the dataset's telemetry, a description of each device and of the dataset, and the terms the data is released under. The exporter stores the zip in the Files service and records it against the dataset. Withdrawing the dataset withdraws the briefcase.

A briefcase never changes once it is released. Releasing a withdrawn dataset again builds a new briefcase, with a new UUID, which names the one it replaces.

The exporter can also deliver each briefcase to a sharing platform outside Factory+, which then serves it to the people allowed to have it. Delivery is off unless you turn it on.

The exporter is a worker that watches ConfigDB, and it has no HTTP API. The exporter needs the Data Access service and the Files service, which the chart runs by default (`dataAccess.enabled` and `files.enabled`).

## When to turn on the Briefcase exporter

Turn the exporter on when you need to hand a fixed copy of a dataset to someone who has no Factory+ account, for example a research partner at the end of a trial. If everyone who needs the data has an account on your install, you do not need the exporter, because they can read the dataset through Data Access instead. [Use datasets](../guides/data/use-datasets.md) shows how they do that.

The chart does not run the exporter by default (`briefcase.enabled: false`).

## Turn on the Briefcase exporter

1. Set `briefcase.enabled: true` in your values file and [upgrade the release](../guides/operate/upgrade.md).

   ```yaml
   briefcase:
     enabled: true
   ```

   The chart then runs the exporter and tells the Admin to show the **Release** tab on each dataset page. The Admin pod restarts during the upgrade to pick up the setting.

2. Give the people who release datasets the **Briefcase releaser** role, which [Permissions](#permissions) describes. An administrator adds each person to the role by hand, in **Platform > Access Control**.

3. If you want briefcases delivered to a sharing platform, follow [Turn on delivery](#turn-on-delivery) as well.

**Check:** in the Admin, open **Data > Data Explorer**, select **Datasets**, open a dataset, and you see a **Release** tab.

## Release and withdraw a dataset

You release and withdraw a dataset on the **Release** tab of its dataset page. To open the tab, go to **Data > Data Explorer**, select **Datasets**, open the dataset on the timeline and select **Release**. The exporter builds a briefcase only for a dataset that has a start and end time and a release policy.

1. Give the dataset a release policy. Under **Release policy**, select **Add a policy** and fill it in. [ConfigDB objects](#configdb-objects) describes the fields.
2. Select **Release** to add the dataset to the `Published dataset` class. Membership of that class is the release decision.
3. The exporter builds the briefcase, uploads it to Files as a `Briefcase` file, and adds it to the dataset's `Briefcase release` entry. The tab shows **Building** while the exporter works and **Released** when the briefcase is done.
4. Pass the briefcase on. Either download it from the **Briefcases** list on the tab, or, if delivery is on, let the exporter deliver it.

**Check:** the tab shows **Released**, and the **Briefcases** list has a row marked **Live**.

To withdraw a dataset, select **Withdraw** on the same tab and give a reason. Withdrawing removes the dataset from `Published dataset`. The exporter stamps the withdrawal time on the live briefcase and keeps the zip in Files as a record of what left. Withdrawing does not recall copies that were already passed on.

Editing a released dataset does not rebuild its briefcase, so to correct a released dataset, withdraw it and release it again.

## How the exporter works

The exporter compares the members of `Published dataset` with the `Briefcase release` entries, and plans again whenever either changes.

* A published dataset with no live briefcase needs one built.
* A live briefcase whose dataset is no longer published needs withdrawing.

Because the exporter compares the two instead of reacting to each change, a restart or a missed notification cannot lose work. The exporter works on one dataset at a time, withdrawals first.

The exporter makes a briefcase's UUID at the first build attempt. If a build fails, the exporter tries again after `briefcase.retryInterval` seconds under the same UUID. Once a briefcase is recorded, its UUID is never used again.

Before each build, the exporter reads the dataset's entry again, and it remembers work it has done until ConfigDB reports that work. Both checks stop the exporter building a dataset twice.

If ConfigDB refuses to list the members of `Published dataset`, for example while a grant is missing, the exporter logs the refusal and asks again after `briefcase.retryInterval` seconds. Until then the exporter keeps the last membership it read, so a refusal never looks like an empty class. An empty class would withdraw every briefcase.

The chart runs one replica with the `Recreate` strategy, so two exporters never run at once.

## Delivering briefcases

With delivery on, the exporter writes each briefcase to the sharing platform's **ingest container**, over the Azure Blob Storage API. The ingest container is the only connection between Factory+ and the platform. The connection runs one way, because the exporter writes and never reads, lists or deletes. The exporter's credential should allow nothing else.

The exporter names every blob by the briefcase's UUID.

Blob | Written when | Content
---|---|---
`briefcases/<uuid>.zip` | The briefcase is delivered | The zip, exactly as stored in Files
`notices/<uuid>.release.json` | The zip has been accepted | A release notice
`notices/<uuid>.withdraw.json` | The briefcase is withdrawn | A withdrawal notice

The platform acts on notices only. The exporter writes the zip first and its release notice second, so a zip with no notice is an upload that has not finished. A retry is safe, because sending a briefcase again writes the same names with the same content.

A release notice carries what the platform cannot learn from the zip.

```json
{
    "notice": "release",
    "version": 1,
    "briefcase": "<briefcase uuid>",
    "dataset": "<dataset uuid>",
    "replaces": "<uuid of the briefcase this one replaces, if any>",
    "sha256": "<sha-256 of the zip>",
    "size": 123456789,
    "built": "2026-11-11T10:15:00.000Z",
    "exporter": "<exporter version>",
    "source": { "organisation": "...", "url": "..." }
}
```

A withdrawal notice has `"notice": "withdraw"`, the same `version`, `briefcase`, `dataset` and `source`, and the `withdrawn` time. The exporter does not send the reason for a withdrawal.

With delivery on, the exporter's plan also covers deliveries and withdrawal notices.

* A live briefcase of a published dataset that has not been delivered needs delivering. The exporter reads the zip back from Files, checks its size and checksum against the record, sends it, and records the time as `pushed`.
* A withdrawn briefcase that was delivered needs a withdrawal notice. The exporter records the time as `withdrawal_pushed`. A briefcase that was never delivered gets no notice.

A live briefcase built before delivery was turned on has no `pushed` time, so the exporter delivers the briefcase when delivery is turned on. The exporter does not deliver briefcases that were already withdrawn by then.

The exporter does not deliver briefcases at the `enclave-only` tier, and it records each briefcase's tier when it builds the briefcase. For a briefcase built before tiers were recorded, the exporter reads the tier from the release policy inside the zip. The dataset's own policy may have changed since the build, so the exporter does not read the tier from the dataset.

Nothing comes back from the platform, so `pushed` means the platform's storage accepted the briefcase, not that the platform has checked it. If a delivery or notice fails, the exporter tries again after `briefcase.retryInterval` seconds.

### Turn on delivery

Delivery needs a Secret in the release namespace, which you make by hand, and outbound HTTPS from the exporter's pod to the ingest container. The Secret has these keys.

Key | Content
---|---
`url` | The ingest container's URL (`DELIVERY_URL`). With a SAS token in its query string, nothing else is needed
`tenant-id`, `client-id`, `client-secret` | A service principal to sign in as, when the URL has no SAS token (`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`)

Either credential should be able to create and write blobs in the ingest container, and nothing else. For a SAS token, those are the `c` and `w` permissions on the container.

1. Create the Secret.

   ```sh
   kubectl -n <namespace> create secret generic briefcase-delivery \
       --from-literal=url='https://<account>.blob.core.windows.net/<container>?<sas token>'
   ```

2. Set `briefcase.delivery.enabled: true` and upgrade the release.

   ```yaml
   briefcase:
     enabled: true
     delivery:
       enabled: true
   ```

The exporter reads the Secret when it starts, so restart the exporter after you change the Secret.

```sh
kubectl -n <namespace> rollout restart deployment/briefcase
```

## Briefcase format

A briefcase is a [BagIt](https://www.rfc-editor.org/rfc/rfc8493) bag, zipped under a single top-level directory named after the briefcase, with an [RO-Crate 1.3](https://www.researchobject.org/ro-crate/specification/1.3/) in the bag's `data/` directory. The BagIt manifest therefore covers every file the researcher reads.

```text
briefcase-<uuid>/
├── bagit.txt, bag-info.txt
├── manifest-sha256.txt, tagmanifest-sha256.txt
└── data/
    ├── ro-crate-metadata.json
    ├── policy.json
    ├── metadata/
    │   ├── dataset.json
    │   └── devices/<device-uuid>.json
    └── telemetry/
        ├── csv/<device-uuid>.csv
        └── parquet/<device-uuid>.parquet
```

File | Content
---|---
`telemetry/csv/<device-uuid>.csv` | Every data point from one device, one per row. This is the canonical copy.
`telemetry/parquet/<device-uuid>.parquet` | The same rows as the CSV, in the same order, as Parquet. Built from the CSV file, so the two cannot disagree.
`metadata/dataset.json` | The dataset's name, `from` and `to`, tags, and its run's description and reference.
`metadata/devices/<device-uuid>.json` | The device's name and schema, its objects with their schemas and instances, and each metric recorded to the historian with its type, unit and documentation.
`policy.json` | The dataset's release policy.
`ro-crate-metadata.json` | Describes the briefcase and every file in it.

The CSV has these columns.

Column | Content
---|---
`timestamp` | UTC, RFC 3339, always with nine fractional digits. InfluxDB drops trailing zeros, and the exporter puts them back
`metric` | The full Sparkplug metric name, with its folders
`type` | `double`, `int`, `uint`, `boolean` or `string`
`value` | The value exactly as InfluxDB returned it
`unit` | The engineering unit, empty if there is none

The Parquet columns are `timestamp` (`TIMESTAMP(isAdjustedToUTC=true, MICROS)`, truncated to the microsecond), `timestamp_ns` (`INT64`, the exact time in nanoseconds since the epoch), `metric`, `type`, `unit`, and one nullable value column per type, which are `value_double`, `value_int`, `value_uint` (`INT64` with the `UINT_64` converted type), `value_boolean` and `value_string`. Each row sets only the column its `type` names. The files use zstd compression and row groups of 100,000 rows.

In the RO-Crate, each device is an `IndividualProduct`. Each telemetry and device file says which device it is `about`, and each telemetry file gives the time range it covers. The briefcase's identifier is a `PropertyValue` holding its UUID. A briefcase that replaces a withdrawn one says so with Dublin Core's `replaces` (`http://purl.org/dc/terms/replaces`), added to the `@context`, pointing at `urn:uuid:<withdrawn briefcase>`.

### What a briefcase leaves out

Only the fields above leave Factory+. In particular, a briefcase never contains any of these:

* Factory+ principals, account names or permissions. The data owner is an organisation and a contact from the release policy.
* The rest of the run metadata, such as who created or ran a recording, notes, and MES identifiers.
* Device connection details from the origin map, such as protocol addresses.
* The dataset's internal structure definition.

## ConfigDB objects

`acs-service-setup/dumps/briefcase.yaml` creates these, except `Published dataset` and `Release policy`, which are in `acs-service-setup/dumps/data-access.yaml`.

Kind | Name | UUID
---|---|---
Class | `Published dataset` | `414d2d10-6be8-4c27-8e9f-c716ef5432b9`
Application | `Release policy` (a member of `Dataset metadata`) | `cb9b2307-3b82-4ffd-9665-0d214379ac21`
Application | `Briefcase release` | `dee3e12f-4908-4f2d-b793-85847c2a4a3c`
Application | `Briefcase notes` | `935c7cda-6fad-4a4a-aa89-d5f5b8162e22`
File type | `Briefcase` | `9327645a-d4de-4366-88e2-d102fa92799a`
Service role | `Briefcase exporter` | `cae0ccc0-a85a-4ab6-8c98-0cd4ee590ef7`
Client role | `Briefcase releaser` | `146755a2-f3bc-483e-8bdf-3cb3fb4d8bec`

Each application has a schema in ConfigDB, so ConfigDB refuses a malformed entry.

Releasers write **`Release policy`** on the dataset. Because the application is a member of `Dataset metadata`, Data Access returns the policy with the dataset's metadata.

Field | Content
---|---
`tier` | Who may have the data: `open`, `registered`, `approved-project` or `enclave-only`
`data_owner` | `{ organisation, contact: { name, email } }`
`terms` | Exactly one of `{ licence }`, an SPDX identifier, or `{ agreement }`, a data sharing agreement reference
`permitted_use` | One paragraph, shown to everyone who gets the data
`trial` | Optional trial reference
`embargo_until`, `review_by` | Optional dates

Only the exporter writes **`Briefcase release`** on the dataset. The entry is `{ "briefcases": [...] }`, which lists every briefcase built from the dataset, oldest first. Each briefcase has its `uuid`, the `file` (its Files object), its `sha256` and `size`, when it was `built`, the `exporter` version, the briefcase it `replaces` if any, and when it was `withdrawn` if it has been. The live briefcase is the last one in the list, if that one has no `withdrawn`. A briefcase also has the `tier` it was built under, and, with delivery on, when it was `pushed` and when its withdrawal was sent (`withdrawal_pushed`).

Releasers write **`Briefcase notes`** on the dataset. The entry records why each briefcase was withdrawn, keyed by briefcase UUID, as `{ "<uuid>": { "reason", "by" } }`, and stays inside Factory+. `Briefcase notes` is a separate application so that releasers can say why without being able to change the release record.

## Permissions

The exporter runs as `sv1briefcase`, in the `Briefcase exporter` role. The role can:

* Read the members of `Published dataset`, and read published datasets through Data Access (`Read dataset`).
* Read `Briefcase release`, and the `General information` and `Device information` of each device.
* Write `Briefcase release`.
* Create `File` objects, add them to the `Briefcase` file type, and upload to the Files service.
* Download `Briefcase` files, to deliver them.

The Files service checks `Upload` against the wildcard target, so the exporter's `Upload` grant uses the wildcard target.

Administrators give people the `Briefcase releaser` role by hand. The releaser role can read datasets through Data Access, read and change membership of `Published dataset`, read and write `Release policy` and `Briefcase notes`, read `Briefcase release`, and download `Briefcase` files.

Auth applies a role's grants to its members only if the role is a subclass of `Principal`, so the releaser role is a subclass of `Principal`.

## Helm values

Value | Default | Content
---|---|---
`briefcase.enabled` | `false` | Run the exporter, and show the Admin's Release tab
`briefcase.image.repository` | `acs-briefcase` | The image to run
`briefcase.verbosity` | `ALL,!service,!token` | Debug log tags (`VERBOSE`)
`briefcase.retryInterval` | `300` | Seconds before a failed build or delivery is tried again (`RETRY_INTERVAL`)
`briefcase.delivery.enabled` | `false` | Deliver briefcases to the sharing platform
`briefcase.delivery.secretName` | `briefcase-delivery` | The Secret holding the ingest container's URL and credential

The chart also sets these environment variables on the exporter:

* `DIRECTORY_URL`, the in-cluster Directory.
* `WORK_DIR`, an `emptyDir` at `/work`, where each briefcase is built and zipped.
* `SOURCE_ORGANISATION`, from `acs.organisation`, and `SOURCE_URL`, built from `acs.secure` (for the scheme) and `acs.baseUrl`. Each briefcase records these as the instance it came from.

On the Admin, the chart sets `BRIEFCASE_EXPORTER=true`, which shows the Release tab. The chart also puts a pod annotation on the Admin, so turning the exporter on or off restarts the Admin to pick up the setting.

## Test the exporter

Run the unit tests with `npm test` in `acs-briefcase`. To check a briefcase with the tools researchers use, build a sample from fake services and check the sample.

```sh
cd acs-briefcase
mkdir -p /tmp/briefcase
node test/validate/make-sample.js /tmp/briefcase
pip install pyarrow bagit roc-validator
python test/validate/check.py /tmp/briefcase/*.zip
```

`check.py` validates the bag with the Library of Congress BagIt validator, runs every required RO-Crate 1.3 check, and reads each Parquet file with pyarrow, which must match its CSV row for row. The `Briefcase exporter` workflow (`.github/workflows/briefcase.yaml`) runs both on pull requests into `dev` and `main` that touch `acs-briefcase` or the workflow file.

## Known gaps

* Device details are as they are now, not as they were. Device descriptions, and the metrics of a `Sub-device` dataset, come from each device's current origin map. Build a briefcase at the end of its trial, before the device's configuration changes.
* Editing a released dataset does not rebuild its briefcase. To issue a corrected briefcase, withdraw the dataset and release it again.
* The exporter never learns what the platform did with a briefcase, so a briefcase the platform rejects still shows as delivered. The platform must tell its own operators.
* A failed upload leaves an empty `File` object behind. The exporter cannot delete File objects, so each failed attempt leaves one.

## Related

* [Data Access](data-access.md), which serves the datasets the exporter packages.
* [File service](file-service.md), where briefcases are stored.

# Files

This page describes the Files service in ACS (`acs-files`), which stores whole files such as PDFs, CSV exports, CAD models and zip archives, and links each one to an object in ConfigDB. It is for operators who run the service and for developers who upload or download files from their own code.

Factory+ moves most data as Sparkplug metrics, which suit numbers, strings and short values but not a 200 MB CAD model or a zip of a dataset. The Files service holds that kind of content on a Kubernetes volume, and ConfigDB records which object each file belongs to, who uploaded it and how big it is. Permissions on the files come from the Auth service, like the rest of ACS.

| | |
|---|---|
| Component | `acs-files` |
| Image | `ghcr.io/amrc-factoryplus/acs-files` |
| Helm values key | `files` in `deploy/values.yaml`, on by default |
| Address | `https://files.<acs.baseUrl>/v1` (HTTP when `acs.secure` is `false`) |
| Factory+ service | `Files Hosting` (`a2a6efc5-9793-4486-9fd9-7caf9e3b5451`) |
| Storage | The `files-storage` PersistentVolumeClaim, mounted at `/data` |

## How a file is stored

Every file is a ConfigDB object of the class `File` (`b8fae5ab-678e-4d35-802f-2dd8ee3b5b02`), or of a subclass of it. The object's UUID is the file's UUID, so the object exists before any content does, and a file's content is uploaded exactly once against that UUID.

The service keeps two things for each file:

- **The content**, as a file named after the UUID on the `files-storage` volume.
- **An upload record**, as a config entry under the `Files Configuration` application (`731cb924-71bb-49fa-8cb8-1584bd1ebad3`) on the File object.

The upload record has these fields:

| Field | Meaning |
|---|---|
| `file_uuid` | The File object's UUID |
| `date_uploaded` | When the upload finished |
| `user_who_uploaded` | The principal that uploaded it |
| `file_size` | Size in bytes |
| `original_file_name` | The `original-filename` request header, or `null` if the upload did not send one |
| `device_uuid` | The `device-uuid` request header, or `null` |

### Kinds of file

A file's class says what kind of file it is. Each kind is a subclass of `File`, and a member of the `File Group` class (`cd5b941e-f952-4cba-9db5-323b1db80d23`) so the Admin and other tools can find the kinds. PDF, CAD, CSV, TXT and Briefcase are members of `File Type` (`923801b3-c97a-48d8-8af9-da97dc13fe2d`), which is a subclass of `File Group`. ACS defines these:

| Kind | UUID or name | Defined by |
|---|---|---|
| PDF | `291aa8d4-b743-46b2-a883-0fa1c94e419a` | Files |
| CAD | `ff7c1a80-7866-48a7-aa2b-c4beb1878a4b` | Files |
| CSV | `d006b2ab-0df2-4f99-abd9-e15d8c9cd359` | Files |
| TXT | `68a241cc-5ea7-45df-a1c4-87a35079795d` | Files |
| Briefcase | `Briefcase` | The [Briefcase exporter](briefcase.md), for its dataset zips |
| Edge scout result | `Edge scout result` | The Edge Agent, for [Edge Scout](../reference/edge-scout.md) scan snapshots |
| Edge delivery file | `Edge delivery file` | The `edge-ftp` driver. An Edge Agent may fetch a file in this class and write it to a device |

The kind matters for permissions, because a grant on a class covers every file in it. The service itself does not read the kind or check the content against it.

## Upload a file

An upload has two steps:

1. Create a File object in ConfigDB, in the `File` class or one of the kinds above. This needs the ConfigDB permission to create objects in that class.
2. Send the content with `PUT /v1/file/<File object UUID>`.

The JavaScript service client does both in one call, `fplus.Files.upload_file(typeUUID, file)`. It creates the object in the `File` class, uploads the content, and then adds the object to the kind you name. That membership is added after the upload, so the caller needs the `Upload` permission on the new object through a grant on `File`, on its own objects (`Mine`) or on the wildcard. A grant on the kind alone does not cover the upload.

For example, with a Kerberos ticket and an existing File object:

```bash
curl --negotiate -u : \
  -X PUT \
  -H "Content-Type: application/octet-stream" \
  -H "original-filename: report.pdf" \
  --data-binary @report.pdf \
  "https://files.acs.example.com/v1/file/<File object UUID>"

curl --negotiate -u : \
  -o report.pdf \
  "https://files.acs.example.com/v1/file/<File object UUID>"
```

[Call the ACS APIs](../guides/access/call-the-apis.md) explains how to get a ticket or a token.

## HTTP API (v1)

The service accepts the same credentials as the other ACS HTTP services: Kerberos (`Negotiate`), `Basic` with a Kerberos principal name, a bearer token from `POST https://files.<acs.baseUrl>/token`, and a Keycloak JWT when `openid.enabled` is `true`.

| Method and path | Permission | What it does |
|---|---|---|
| `PUT /v1/file/:uuid` | `Upload` on the file | Stores the request body as the file's content |
| `GET /v1/file/:uuid` | `Download` on the file | Returns the content |
| `DELETE /v1/file/:uuid` | `Delete` on the file | Removes the content and the upload record |
| `GET /v1/file` | `List Storage` on the wildcard | Lists the files on the volume |
| `POST /v1/file` | None | Answers `410`. This route is no longer used |

Permission checks on a single file apply class grants, so a grant on a kind of file covers its members and a grant on `Mine` covers the File objects the caller owns.

### PUT /v1/file/:uuid

The request body is the raw content. Send `Content-Type: application/octet-stream`. Two headers are optional:

- `original-filename` is stored in the upload record.
- `device-uuid` links the file to a device. It must be the UUID of a device, which is an object in the `Device` class.

The service answers with these statuses:

| Status | Meaning |
|---|---|
| `400` | The file UUID is not a valid UUID, or `device-uuid` is not |
| `403` | The caller has no `Upload` permission on the file |
| `404` | There is no File object with this UUID (an object in `File` or a subclass of it), or `device-uuid` does not name a device |
| `503` | Another upload to the same UUID is in progress, or the upload record could not be written to ConfigDB |
| `409` | The file already has content. Content cannot be replaced, so upload to a new File object instead |
| `413` | The content is larger than `files.bodyLimit` |
| `201` | Stored. The body is `{"message": "File uploaded successfully.", "uuid": "<file UUID>"}` |

The service writes the content to a temporary file first, writes the upload record, and only then gives the file its final name, so a failed upload never leaves content that can be downloaded.

### GET /v1/file/:uuid

Returns the content with `Content-Type: application/octet-stream`. The response does not carry the original file name, so read `original_file_name` from the upload record if you need it.

| Status | Meaning |
|---|---|
| `410` | The file UUID is not a valid UUID |
| `403` | The caller has no `Download` permission on the file |
| `404` | The file has no content |
| `200` | The content |

### DELETE /v1/file/:uuid

Removes the content and then the upload record. The File object stays in ConfigDB, so the caller deletes it afterwards if it wants to. The `Delete` check needs the File object, so delete the content before the object.

| Status | Meaning |
|---|---|
| `400` | The file UUID is not a valid UUID |
| `403` | The caller has no `Delete` permission on the file |
| `204` | Deleted, or there was no content to delete |

A file with no content is not an error, because a File object is made before its upload and the upload may never happen. So the call can be repeated, and if removing the upload record fails, a retry finishes the job. An upload that is still in progress is not stopped.

Edge Scout uses this route to delete scan snapshots, as the [Edge Scout reference](../reference/edge-scout.md#files-delete-route) describes.

### GET /v1/file

Returns `{"files": [...]}`, the names of every file on the volume. A name with `.temp` on the end is an upload in progress. This route needs `List Storage` on the wildcard, which by default only administrators hold.

## Permissions

The `Files Permission` set (`09cce2eb-dc82-4a5a-b2ec-bca12f456ab8`) holds four permissions:

| Permission | UUID | Allows |
|---|---|---|
| Upload | `81ed0b6c-7305-4f51-85c5-5c66bdac7920` | `PUT` on a file |
| Download | `3b436260-2100-454b-aea5-8f933a1ed7e5` | `GET` on a file |
| Delete | `82a2206b-b9d8-4eee-bc0e-63fb8785019e` | `DELETE` on a file |
| List Storage | `c9dc7146-3f55-4721-8638-0ab8c7834e72` | `GET /v1/file` |

These grants exist by default:

- The Administrator group holds the whole set on the wildcard, so administrators can do everything.
- Every Edge Agent can upload, download and delete the File objects it owns, which are its Edge Scout snapshots. It can also download members of `Edge delivery file`, so the `edge-ftp` driver can write them to a device.
- The Briefcase exporter can upload, and can download Briefcase files. The `Briefcase releaser` role can download Briefcase files.

Anyone else needs a grant before they can use a file. [Manage users and permissions](../guides/access/manage-users-and-permissions.md) explains how to add one.

## The Admin Files page

**Platform > Files** in the Admin lists every File object with its upload record. Select a row to see its details and select **Download** to save the content. The page has an **Upload File** button, but it is turned off, so upload through the API or the service client.

## Configuration

| Helm value | Default | Meaning |
|---|---|---|
| `files.enabled` | `true` | Run the Files service and its `files.<acs.baseUrl>` route |
| `files.bodyLimit` | `3gb` | The largest file the service accepts. Larger uploads answer `413`. The service's own default, when the value is empty, is `10GB` |
| `files.storage` | `20Gi` | Size of the `files-storage` claim |
| `files.requestTimeout` | not set | Milliseconds an upload may take, passed to Node.js as its request timeout. When it is not set, Node.js stops any request after 5 minutes, which can cut off a large upload on a slow link. `0` turns the timeout off |

The `files-storage` claim is `ReadWriteOnce` and carries `helm.sh/resource-policy: keep`, so Helm does not delete it when you uninstall ACS or turn the service off. Delete the claim yourself if you want the files gone. Because the claim is `ReadWriteOnce`, the service runs one replica and the Deployment stops the old pod before it starts a new one.

Size `files.storage` for the files you expect to keep. Briefcase zips and Edge Scout snapshots are the main users in a standard install.

## Start-up clean-up

When the service starts, it looks for `.temp` files left by uploads that a restart interrupted. If the upload record for one exists, the upload had finished, so the service gives the file its final name. If there is no record, it deletes the temporary file, and the File object is left with no content, ready for another upload.

## Known issues

- `GET /v1/file/:uuid` answers `410` for an invalid UUID, where the other routes answer `400`.
- The Admin's **Upload File** button is turned off.
- Content cannot be replaced. To change a file, upload a new File object and delete the old one.

## Related

- [Briefcase exporter](briefcase.md), which stores dataset zips in Files.
- [Edge Scout reference](../reference/edge-scout.md), for how the Edge Agent stores scan snapshots.
- [Call the ACS APIs](../guides/access/call-the-apis.md), to sign in from a script.
- [Services](README.md), for the other optional and add-on services.

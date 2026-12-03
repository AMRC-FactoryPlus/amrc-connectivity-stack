# FTP driver (edge-ftp)

The FTP driver reads files and directory listings from FTP, FTPS and SFTP servers, and writes, deletes and renames files on command. Operators use it for equipment that exchanges files, such as a robot controller that takes programs over FTP or a folder where another system drops results.

| | |
|---|---|
| Type | Edge driver |
| Status | Stable |
| Language | JavaScript, on [`lib/js-edge-driver`](../lib/js-edge-driver/README.md) |
| Image | `ghcr.io/amrc-factoryplus/edge-ftp` |
| Helm values key | None. The Admin adds the driver to an Edge Agent's deployment as a sidecar container when a connection uses it |
| Name in the Admin | **FTP / SFTP** |

## What the FTP driver does

Each time the Edge Agent polls, the driver reads each address from the server: a file, a file's details, a directory listing or the newest file matching a pattern. It hands the Edge Agent the bytes for each address, and the Edge Agent picks values out of them with each metric's path.

Writes to command metrics make the driver write, delete or rename files on the server. A file to write can come from the ACS File service, which the Edge Agent fetches on the driver's behalf. Who may send each command is controlled through Command Escalation permissions.

## Configuration

The driver reads the standard driver environment variables, which the edge-agent chart sets: `EDGE_MQTT`, `EDGE_USERNAME`, `EDGE_PASSWORD` and `VERBOSE` (see [Connection and authentication](../docs/reference/edge-driver-protocol.md#connection-and-authentication)).

The Edge Agent refuses to fetch a file from the File service for a write if it is larger than the edge-agent chart's `driverFileLimit`, 10485760 bytes (10 MiB) by default.

## Interfaces

- FTP, FTPS or SFTP to the server.
- Edge Agent driver protocol over the Edge Agent's driver broker: `poll` and `data` for reads, `cmd` for commands, and `req/file` and `rsp/file` to ask the Edge Agent for a file from the File service.
- Service-setup loads `acs-service-setup/dumps/edge-ftp.yaml`, which registers the driver definition, two Command Escalation permissions with their command definitions, and the **Edge delivery file** class of files an Edge Agent may fetch.

## Driver connection and addresses

### Connection

| Field in the Admin | Key | Meaning |
|---|---|---|
| **Protocol** | `protocol` | `ftp` (unencrypted, password included), `ftps` (port 21 upgraded to TLS), `ftps-implicit` (TLS from the start, usually port 990) or `sftp` (over SSH). Default `ftp`. Required. |
| **Hostname/IP** | `host` | The server. Required. |
| **Port** | `port` | Leave it empty for the protocol's usual port: 21, 990 for implicit FTPS, or 22 for SFTP. |
| **Username**, **Password** | `username`, `password` | Leave the username empty for anonymous FTP. SFTP needs one. The driver logs in with a password only. |
| **Server fingerprint** | `fingerprint` | The SHA-256 fingerprint of the server's TLS certificate or SSH host key. See below. |
| **Write through a temporary file** | `atomicWrites` | On by default. See [Writes](#writes). |

Set the connection's **Payload Format** to **JSON**, and pick values out with each metric's JSONPath. The only exception is a `file:` address on a file that is not JSON.

**Fingerprints.** With a fingerprint, an FTPS certificate is trusted if it matches, even if it is self-signed, which is how most devices' certificates have to be trusted. Without one, the certificate must pass the usual CA and hostname checks. An SFTP server is only trusted if its host key matches, because there is no CA for SSH keys. Both the `AB:CD:...` form (openssl, browsers) and the `SHA256:...` form (ssh-keygen) work.

When a server is refused, the driver logs what it presented:

```text
192.0.2.10 presented ssh-ed25519 host key SHA256:iepW...coo. If that
is the right server, put that fingerprint in the connection's
fingerprint setting.
```

Check it against the server before you use it, for example with `ssh-keyscan -p 22 host | ssh-keygen -lf -`, or `openssl s_client -connect host:21 -starttls ftp | openssl x509 -noout -fingerprint -sha256`.

The connection reports `AUTH` when the server refuses the login, and `CONN` when the driver cannot connect or does not trust the server.

### Reading

An address is a kind and a path, separated by the first colon. The path is everything after that colon, so a device prefix such as `md:` in the path is kept.

| Address | Value |
|---|---|
| `file:<path>` | The file, unchanged. |
| `text:<path>` | `{ "path", "content" }`, with the file as text. |
| `stat:<path>` | `{ "path", "exists", "type", "size", "modified" }`. `type` is `file`, `dir`, `link` or `other`. |
| `list:<dir>` | `{ "path", "exists", "count", "entries" }`, each entry `{ "name", "type", "size", "modified" }`, sorted by name. |
| `latest:<dir>/<glob>` | The newest file in `<dir>` whose name matches the glob, as `{ "path", "name", "size", "modified", "content" }`. |

For example, with `/status/cell3.json` holding `{"state": "RUNNING", "parts": 1423}`:

| Metric | Type | Address | Path |
|---|---|---|---|
| `Cell3/State` | String | `file:/status/cell3.json` | `$.state` |
| `Cell3/Parts` | UInt32 | `file:/status/cell3.json` | `$.parts` |
| `Programs/Pick_Size` | UInt32 | `stat:/programs/PICK.TP` | `$.size` |
| `Drop/Latest_Name` | String | `latest:/drop/*.csv` | `$.name` |

Metrics that share an address share one read per poll.

Things to know:

- **A read is limited to 1 MiB.** A file becomes a single metric value, so anything near that size is already too big to be useful.
- **A missing file publishes nothing** for `file:`, `text:` and `latest:`, so their metrics keep their last value. `stat:` and `list:` report `exists: false`.
- **`latest:` waits for a file to stop changing.** A file only counts once its size and time are the same on two polls in a row, so a file that is still being uploaded is not read half-written. Globs use `*` and `?` only. While nothing matches, nothing is published.
- **Times.** `modified` is an ISO time, or null if the server cannot give one. Over FTP, listings only have times from servers that support MLSD. On other servers the driver asks for each file's time (MDTM) where it needs one.
- **A poll has 30 seconds** to read every address in it. Keep the number of large reads per device small.

### Commands

A command is a write to a String metric whose address is one of these. The value is a JSON object.

| Address | Value |
|---|---|
| `cmd:write` | `{ "path", "content" }` writes text, or `{ "path", "file" }` writes a file from the File service by UUID. |
| `cmd:delete` | `{ "path" }` |
| `cmd:rename` | `{ "from", "to" }`. Use it to move a dropped file into a `processed/` folder, for example. |
| `cmd:result` | Read-only: the outcome of the last command. |

The remote path goes in the value, not the address, so one command metric can act on any file. Any command can carry an `"id"`, which comes back in the result, so a caller can match a result to its write. Commands run one at a time, in the order they arrive.

#### Results

The Edge Agent reports a command as sent once it has passed it to the driver, so the only way to know whether it worked is `cmd:result`:

```json
{ "id": "job-17", "command": "write", "path": "/programs/PICK.TP",
  "from": "", "to": "", "file": "0e3f4b1c-…", "size": 20480,
  "ok": true, "error": "", "at": "2026-10-14T09:31:02.118Z" }
```

Every field is always present, and empty where it does not apply, so a metric reading one is cleared by the next command rather than left with an old value. Read it with metrics such as `$.ok` (Boolean), `$.error` (String), `$.id` (String) and `$.at` (DateTime).

#### Who can send commands

Commands go through Command Escalation. The driver registers two permissions, whose command definitions list the metric names `File_Commands/Write`, `File_Commands/Delete` and `File_Commands/Rename` (all String):

- **Write files over FTP**: `File_Commands/Write`.
- **Delete and rename files over FTP**: `File_Commands/Delete` and `File_Commands/Rename`.

So give the device a `File_Commands` folder with `Write`, `Delete` and `Rename` metrics on the `cmd:*` addresses, and grant the permissions, per device, to the principals that should use them.

#### Writes

With **Write through a temporary file** on, a write uploads to `.<name>.<random>.part` in the same directory and renames it into place, so nothing reading the directory sees a half-written file. If the server will not rename over an existing file, the driver deletes the old one first. Turn this off for servers that refuse unexpected file names or cannot rename, as some robot controllers do. The driver then writes straight to the path.

A write from the File service is fetched by the Edge Agent, because the driver has no Factory+ credentials of its own. The driver asks for the file on `req/file` and the agent replies on `rsp/file`. The agent fetches with its own identity, and its role can only download members of the **Edge delivery file** class. So to deliver a file, upload it to the File service, make it a member of that class, and send its UUID.

### Edge Scout

The driver cannot scan a server for addresses. A scan from the **Addresses** panel ends with the answer that the driver does not support it.

## Develop

The shared setup is in the [contributor tutorial](../docs/development/README.md). From this directory:

```sh
npm ci --install-links
npm test
docker buildx build --build-context lib=../lib -t edge-ftp:dev --load .
```

## Test

`npm test` runs the tests in `test/`, which use a fake server. CI runs them in `.github/workflows/edge-js-drivers.yaml`.

`test/servers.js` runs the FTP and SFTP code against real servers. It is skipped unless `EDGE_FTP_TEST_SERVERS` is set. The servers are built from Alpine packages and listen on localhost only:

```sh
docker build -t edge-ftp-testservers test/servers
docker run -d --rm --name edge-ftp-testservers --network host edge-ftp-testservers
EDGE_FTP_TEST_SERVERS=1 node --test test/servers.js
```

## Troubleshooting

The driver's log is in the `driver-<id>` container of the Edge Agent's pod, where `<id>` is the connection's driver id in lowercase. The driver id is the connection name when the name has only letters, digits and hyphens, ends in a letter or digit, and is at most 56 characters long. Otherwise it is the name in lowercase with a hyphen for each run of other characters and the first 8 hex digits of the connection's UUID on the end, such as `line-1-plc-1a2b3c4d` for a connection named `Line 1 PLC`. On the edge host, as root:

```sh
kubectl get pods -A | grep edge-agent
kubectl logs -n <namespace> <pod> -c driver-<id>
```

A refused server certificate or host key is logged with its fingerprint, as shown under [Connection](#connection).

## Related

- [Drivers](../docs/reference/drivers.md), the list of every driver
- [File service](../docs/services/file-service.md), where files for `cmd:write` are stored
- [Connect a device](../docs/guides/edge/connect-a-device.md)
- [Edge Agent driver protocol](../docs/reference/edge-driver-protocol.md), which describes `req` and `rsp`

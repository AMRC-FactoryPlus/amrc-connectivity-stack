# Catalogue SMB shares in OpenMetadata

This page is for operators who run the [OpenMetadata](openmetadata.md) add-on and want it to catalogue files on Windows or SMB file shares. It explains how the ACS chart bridges SMB shares to OpenMetadata, why it works that way, how to set it up, and how to fix common problems.

Server names, share names, accounts and domains below are placeholders (`<file-server>`, `<share>`, `<account>`, `<DOMAIN>`). Use your own, and never commit real credentials in plain text.

## What the SMB bridge is

A lot of the data worth cataloguing (CSV exports, test results, reports) lives on SMB/CIFS file shares, but **OpenMetadata has no SMB connector**. Its closest equivalent is the **SFTP Drive connector** (beta), which catalogues directories and files, and reads the schema and sample rows of CSV and TSV files.

The *SMB bridge* (`openmetadataSmb` in the Helm values) closes that gap. It mounts each configured SMB share read-only inside the cluster and serves it again over SFTP, so OpenMetadata's SFTP connector can catalogue it as if it were an SFTP server.

```text
SMB file server ──(CIFS, TCP 445)──> csi-driver-smb ──> openmetadata-sftp pod
                                                            │  /shares/<name>
OpenMetadata SFTP connector ──(SFTP, port 22, in-cluster)───┘
```

## Why the bridge serves the share over SFTP

Three approaches were possible.

- **Write a custom SMB connector for OpenMetadata.** This is the most flexible, but it means maintaining a Python ingestion plugin against a fast-moving upstream API, and rebuilding the ingestion image.
- **Copy files from the share into object storage** (for example MinIO or S3) and catalogue that. This duplicates data, needs a sync job, and the catalogue would describe the copy rather than the source of truth.
- **Bridge SMB to a protocol OpenMetadata already speaks.** This needs no custom code in OpenMetadata, copies no data, and the catalogue reflects the live share. It uses two maintained off-the-shelf components and plain Kubernetes resources. The chart uses this approach.

The bridge also follows these rules.

- **Read-only end to end.** The share is mounted `ro` with read-only file and directory modes, the PersistentVolume and claim are `ReadOnlyMany`, and the volume is mounted read-only in the pod. The catalogue can never change the source files.
- **In-cluster only.** The SFTP server is exposed by a `ClusterIP` Service, so nothing is reachable from outside the cluster.
- **Credentials kept out of Git.** The SMB login is read from a Kubernetes Secret. You can supply it as a [Sealed Secret](https://github.com/bitnami-labs/sealed-secrets), which is encrypted and safe to commit in a values file, or create it by hand.
- **Off by default.** The bridge and the sealed credentials are deployed only when both `openmetadata.enabled` and `openmetadataSmb.enabled` are true. The `csi-driver-smb` subchart is different, because it installs whenever `openmetadataSmb.enabled` is true, even with OpenMetadata off, and it is cluster-wide.

## What the chart creates

### The bridge (`deploy/templates/openmetadata/smb-bridge.yaml`)

For each entry in `openmetadataSmb.shares` the chart creates these.

- A **PersistentVolume** using the `smb.csi.k8s.io` driver, pointing at the share's UNC path and authenticating with the credentials Secret. PersistentVolumes are cluster-scoped, so the name includes the release namespace (`<namespace>-openmetadata-smb-<name>`).
- A **PersistentVolumeClaim** (`openmetadata-smb-<name>`) bound to it.

Once per release it creates these.

- An **`openmetadata-sftp` Deployment** running [linuxserver/openssh-server](https://github.com/linuxserver/docker-openssh-server), with each share mounted read-only at `/shares/<name>` and a single SFTP user, `openmetadata`.
- An **`openmetadata-sftp` Service** on port 22, forwarding to the container's port 2222.
- An **`openmetadata-sftp` Secret** holding a random SFTP password. It is generated only if it does not already exist and is marked `helm.sh/resource-policy: keep`, so the password stays the same across upgrades and the OpenMetadata connection keeps working.

The SSH host key is made again each time the pod restarts. That is acceptable because OpenMetadata's SFTP connector does not check host keys, and it avoids storing another secret.

### The SMB CSI driver (`deploy/Chart.yaml`)

[csi-driver-smb](https://github.com/kubernetes-csi/csi-driver-smb) is a subchart, version 1.20.4, installed when `openmetadataSmb.enabled` is true. Its `CSIDriver` object and ClusterRoles are cluster-wide, so only one Helm release per cluster can own them. If the cluster already has the driver, set `csi-driver-smb.enabled: false`. Windows node support is turned off.

### Sealed credentials (`deploy/templates/openmetadata/smb-credentials.yaml`)

If `openmetadataSmb.sealedCredentials` is set, the chart creates a `SealedSecret`, which the sealed-secrets controller decrypts into the credentials Secret (`openmetadataSmb.credentialsSecret`, default `openmetadata-smb-creds`) with the keys `username`, `password` and, optionally, `domain`. If it is not set, you create the Secret by hand before the upgrade.

### Helm values

```yaml
openmetadataSmb:
  enabled: false
  credentialsSecret: openmetadata-smb-creds
  sealedCredentials: {}      # username / password / domain, sealed
  shares: []                 # - name: <name>
                             #   source: //<file-server>/<share>/<folder>
  mountOptions: [ro, dir_mode=0555, file_mode=0444, uid=1000, gid=1000]
  sftp:
    image:
      registry: docker.io
      repository: linuxserver/openssh-server
      tag: 10.3_p1-r2-ls242

csi-driver-smb:
  # enabled: false           # set if the cluster already has the driver
  windows:
    enabled: false
```

## Set up the SMB bridge

### Before you begin

- OpenMetadata is turned on in the ACS release (`openmetadata.enabled` and `openmetadata-dependencies.enabled`). See [OpenMetadata](openmetadata.md).
- Every cluster node can reach the file server on TCP 445 and has the `cifs` kernel module, which most Linux distributions include.
- You have a service account with **read** access to the share.

### 1. Find the real share path

Use the file server's own share, **not** a DFS namespace path such as `//<domain>/<namespace>/<folder>`. A DFS link's target name often does not match the real share name, and following the referral fails with `NT_STATUS_BAD_NETWORK_NAME`.

```sh
smbclient -L //<file-server> -U '<DOMAIN>\<account>' -m SMB3
smbclient //<file-server>/<share> -U '<DOMAIN>\<account>' -m SMB3 -c 'ls <folder>/*'
```

The share `source` is the UNC path with forward slashes, `//<file-server>/<share>/<folder>`.

**Check:** the second command lists the files you want catalogued.

### 2. Check for an existing SMB CSI driver

```sh
helm list -A | grep csi-driver-smb
kubectl get csidriver smb.csi.k8s.io
```

If either returns something, set `csi-driver-smb.enabled: false` in step 4 and make sure the existing driver has a `csi-smb-node` pod running on every node that can run pods.

```sh
kubectl -n kube-system get pods -l 'app in (csi-smb-controller,csi-smb-node)'
```

### 3. Provide the SMB credentials

Read the password without echoing it, so it stays off screen and out of shell history. In zsh, run `read -rs "SMB_PASS?SMB password: "`. In bash, run `read -rsp "SMB password: " SMB_PASS`.

**Option A, a sealed secret (recommended).** This needs the sealed-secrets controller on the cluster and `kubeseal` on your workstation.

```sh
kubeseal --fetch-cert > sealed-secrets-cert.pem   # public, but don't commit it

seal () {
  printf '%s' "$1" | kubeseal --raw --cert sealed-secrets-cert.pem \
    --namespace <namespace> --name openmetadata-smb-creds
  echo
}
seal '<account>'
seal "$SMB_PASS"
seal '<DOMAIN>'
unset SMB_PASS
```

A sealed value only decrypts into a Secret with the same name and namespace, so these must match `openmetadataSmb.credentialsSecret` and the release namespace. Put the outputs under `openmetadataSmb.sealedCredentials.username`, `.password` and `.domain`.

If you created the Secret by hand before, let the controller take it over.

```sh
kubectl -n <namespace> annotate secret openmetadata-smb-creds \
  sealedsecrets.bitnami.com/managed=true
```

**Option B, a Secret created by hand** (for quick tests only). Leave `sealedCredentials` unset.

```sh
kubectl create secret generic openmetadata-smb-creds -n <namespace> \
  --from-literal=username='<account>' \
  --from-file=password=<(printf '%s' "$SMB_PASS") \
  --from-literal=domain='<DOMAIN>'
unset SMB_PASS
```

After you change the credentials either way, restart the bridge so the share is mounted again.

```sh
kubectl -n <namespace> rollout restart deploy/openmetadata-sftp
```

### 4. Turn on the bridge

```yaml
openmetadataSmb:
  enabled: true
  shares:
    - name: <name>
      source: //<file-server>/<share>/<folder>

# Only if the cluster already has csi-driver-smb (step 2). Top level.
csi-driver-smb:
  enabled: false
```

Then upgrade the release (see [Upgrade ACS](../guides/operate/upgrade.md)). A share's `source` and the `mountOptions` cannot change on an existing PersistentVolume. To change them, delete the PersistentVolume and its claim first, then upgrade again.

### 5. Check the mount

```sh
kubectl -n <namespace> get pods -l component=openmetadata-sftp
kubectl -n <namespace> exec deploy/openmetadata-sftp -- ls /shares/<name>
```

**Check:** the pod is `Running` and the second command lists the files on the share.

### 6. Add the SFTP service in OpenMetadata

Fetch the generated SFTP password.

```sh
kubectl -n <namespace> get secret openmetadata-sftp -o jsonpath='{.data.password}' | base64 -d; echo
```

In OpenMetadata go to **Settings > Services > Drive > Add New Service > SFTP** and fill in these fields.

| Field            | Value                                          |
| ---------------- | ---------------------------------------------- |
| Host             | `openmetadata-sftp`                            |
| Port             | `22`                                           |
| Auth             | Username and password: `openmetadata` and the password above |
| Root Directories | `/shares/<name>` (or `/shares` for all shares) |

Test the connection, then add a metadata ingestion pipeline with a schedule.

**Check:** after the pipeline has run, the share's folders and files appear under the new service in OpenMetadata.

## Troubleshooting

**The SFTP pod is stuck in `ContainerCreating`.** The share failed to mount. Run `kubectl -n <namespace> describe pod -l component=openmetadata-sftp` and look at the events.

| Event message                                   | Cause                                                                              |
| ----------------------------------------------- | ---------------------------------------------------------------------------------- |
| `secret "openmetadata-smb-creds" not found`     | Credentials not provided, or the SealedSecret did not decrypt (check its status).  |
| `Permission denied` / `STATUS_LOGON_FAILURE`    | Wrong username, password or domain.                                                |
| `NT_STATUS_BAD_NETWORK_NAME` / `No such file`   | `source` is a DFS path or misspelt (step 1).                                       |
| `Host is down` / timeouts                       | The node cannot reach the file server on TCP 445.                                  |
| `driver name smb.csi.k8s.io not found`          | No `csi-smb-node` pod on that node (step 2).                                       |

A SealedSecret fails to decrypt if it was sealed for a different name or namespace, or with another cluster's certificate.

**The upgrade fails with an ownership error on `smb-*` ClusterRoles.** The cluster already has csi-driver-smb. Set `csi-driver-smb.enabled: false` and upgrade again.

**The connection test fails in OpenMetadata.** Check that the SFTP pod is `Ready`, that the host is `openmetadata-sftp`, and that the port is `22` (the Service port, not the container's 2222).

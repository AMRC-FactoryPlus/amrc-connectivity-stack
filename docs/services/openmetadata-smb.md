# Catalogue SMB shares in OpenMetadata

The ACS chart can bridge Windows or SMB file shares to the [OpenMetadata](openmetadata.md) add-on, so OpenMetadata can catalogue the files on them.

Server names, share names, accounts and domains below are placeholders (`<file-server>`, `<share>`, `<account>`, `<DOMAIN>`). Use your own, and never commit real credentials in plain text.

## What the SMB bridge is

A lot of the data worth cataloguing (CSV exports, test results, reports) lives on SMB/CIFS file shares, but **OpenMetadata has no SMB connector**. OpenMetadata's closest equivalent is the **SFTP Drive connector** (beta). The SFTP connector catalogues directories and files, and reads the schema and sample rows of CSV and TSV files.

The *SMB bridge* (`openmetadataSmb` in the Helm values) mounts each configured SMB share read-only inside the cluster and serves the share again over SFTP. OpenMetadata's SFTP connector can then catalogue the share as if it were an SFTP server.

```text
SMB file server ──(CIFS, TCP 445)──> csi-driver-smb ──> openmetadata-sftp pod
                                                            │  /shares/<name>
OpenMetadata SFTP connector ──(SFTP, port 22, in-cluster)───┘
```

## Why the bridge serves the share over SFTP

The chart bridges SMB to a protocol OpenMetadata already speaks. That approach needs no custom code in OpenMetadata and copies no data, so the catalogue reflects the live share. The bridge is built from two maintained off-the-shelf components and plain Kubernetes resources.

Other approaches were possible:

- A custom SMB connector for OpenMetadata would be the most flexible. It would mean maintaining a Python ingestion plugin against a fast-moving upstream API, and rebuilding the ingestion image.
- Copying files from the share into object storage (for example MinIO or S3) would duplicate data and need a sync job. The catalogue would then describe the copy rather than the source of truth.

The bridge is read-only end to end, so the catalogue can never change the source files. The share is mounted `ro` with read-only file and directory modes, the PersistentVolume and claim are `ReadOnlyMany`, and the pod mounts the volume read-only.

The SFTP server is exposed by a `ClusterIP` Service, so nothing is reachable from outside the cluster.

The bridge reads the SMB login from a Kubernetes Secret, which keeps the credentials out of Git. You can supply the Secret as a [Sealed Secret](https://github.com/bitnami-labs/sealed-secrets), which is encrypted and safe to commit in a values file, or create the Secret by hand.

The bridge is off by default. The chart deploys the bridge and the sealed credentials only when both `openmetadata.enabled` and `openmetadataSmb.enabled` are true. The `csi-driver-smb` subchart is different, because the subchart installs whenever `openmetadataSmb.enabled` is true, even with OpenMetadata off. The subchart is also cluster-wide.

## What the chart creates

### The bridge (`deploy/templates/openmetadata/smb-bridge.yaml`)

For each entry in `openmetadataSmb.shares` the chart creates:

- A PersistentVolume using the `smb.csi.k8s.io` driver, pointing at the share's UNC path and authenticating with the credentials Secret. PersistentVolumes are cluster-scoped, so the name includes the release namespace (`<namespace>-openmetadata-smb-<name>`).
- A PersistentVolumeClaim (`openmetadata-smb-<name>`) bound to that PersistentVolume.

Once per release the chart creates:

- An `openmetadata-sftp` Deployment running [linuxserver/openssh-server](https://github.com/linuxserver/docker-openssh-server), with each share mounted read-only at `/shares/<name>` and a single SFTP user, `openmetadata`.
- An `openmetadata-sftp` Service on port 22, forwarding to the container's port 2222.
- An `openmetadata-sftp` Secret holding a random SFTP password. The chart generates the password only if the Secret does not already exist, and marks the Secret `helm.sh/resource-policy: keep`. The password therefore stays the same across upgrades and the OpenMetadata connection keeps working.

The pod makes a new SSH host key each time it restarts, which avoids storing another secret. OpenMetadata's SFTP connector does not check host keys, so a new key does not break the connection.

### The SMB CSI driver (`deploy/Chart.yaml`)

[csi-driver-smb](https://github.com/kubernetes-csi/csi-driver-smb) is a subchart, version 1.20.4, installed when `openmetadataSmb.enabled` is true. The driver's `CSIDriver` object and ClusterRoles are cluster-wide, so only one Helm release per cluster can own them. If the cluster already has the driver, set `csi-driver-smb.enabled: false`. The chart turns off Windows node support.

### Sealed credentials (`deploy/templates/openmetadata/smb-credentials.yaml`)

If `openmetadataSmb.sealedCredentials` is set, the chart creates a `SealedSecret`. The sealed-secrets controller decrypts the `SealedSecret` into the credentials Secret (`openmetadataSmb.credentialsSecret`, default `openmetadata-smb-creds`) with the keys `username`, `password` and, optionally, `domain`. If `sealedCredentials` is not set, you create the Secret by hand before the upgrade.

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

- [OpenMetadata](openmetadata.md) is turned on in the ACS release (`openmetadata.enabled` and `openmetadata-dependencies.enabled`).
- Every cluster node can reach the file server on TCP 445 and has the `cifs` kernel module, which most Linux distributions include.
- You have a service account with **read** access to the share.

### 1. Find the real share path

Use the file server's own share, **not** a DFS namespace path such as `//<domain>/<namespace>/<folder>`. A DFS link's target name often does not match the real share name, and following the referral fails with `NT_STATUS_BAD_NETWORK_NAME`.

```sh
smbclient -L //<file-server> -U '<DOMAIN>\<account>' -m SMB3
smbclient //<file-server>/<share> -U '<DOMAIN>\<account>' -m SMB3 -c 'ls <folder>/*'
```

The share `source` is the UNC path with forward slashes, `//<file-server>/<share>/<folder>`.

Check: the second command lists the files you want catalogued.

### 2. Check for an existing SMB CSI driver

```sh
helm list -A | grep csi-driver-smb
kubectl get csidriver smb.csi.k8s.io
```

If either command returns something, set `csi-driver-smb.enabled: false` in step 4. Then make sure the existing driver has a `csi-smb-node` pod running on every node that can run pods.

```sh
kubectl -n kube-system get pods -l 'app in (csi-smb-controller,csi-smb-node)'
```

### 3. Provide the SMB credentials

Read the password without echoing it, so the password stays off screen and out of shell history. In zsh, run `read -rs "SMB_PASS?SMB password: "`. In bash, run `read -rsp "SMB password: " SMB_PASS`.

Then provide the credentials as a sealed secret or as a Secret you create by hand.

#### Option A: a sealed secret

A sealed secret is the recommended option. You need the sealed-secrets controller on the cluster and `kubeseal` on your workstation.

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

A sealed value only decrypts into a Secret with the same name and namespace, so the `--name` and `--namespace` must match `openmetadataSmb.credentialsSecret` and the release namespace. Put the outputs under `openmetadataSmb.sealedCredentials.username`, `.password` and `.domain`.

If you created the Secret by hand before, let the controller take the Secret over.

```sh
kubectl -n <namespace> annotate secret openmetadata-smb-creds \
  sealedsecrets.bitnami.com/managed=true
```

#### Option B: a Secret created by hand

Use a Secret created by hand for quick tests only. Leave `sealedCredentials` unset.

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

Then [upgrade the release](../guides/operate/upgrade.md). A share's `source` and the `mountOptions` cannot change on an existing PersistentVolume. To change either, delete the PersistentVolume and its claim first, then upgrade again.

### 5. Check the mount

```sh
kubectl -n <namespace> get pods -l component=openmetadata-sftp
kubectl -n <namespace> exec deploy/openmetadata-sftp -- ls /shares/<name>
```

Check: the pod is `Running` and the second command lists the files on the share.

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

Check: after the pipeline has run, the share's folders and files appear under the new service in OpenMetadata.

## Troubleshooting

### The SFTP pod is stuck in ContainerCreating

A pod stuck in `ContainerCreating` means the share failed to mount. Run `kubectl -n <namespace> describe pod -l component=openmetadata-sftp` and look at the events.

| Event message                                   | Cause                                                                              |
| ----------------------------------------------- | ---------------------------------------------------------------------------------- |
| `secret "openmetadata-smb-creds" not found`     | Credentials not provided, or the SealedSecret did not decrypt (check its status).  |
| `Permission denied` / `STATUS_LOGON_FAILURE`    | Wrong username, password or domain.                                                |
| `NT_STATUS_BAD_NETWORK_NAME` / `No such file`   | `source` is a DFS path or misspelt (step 1).                                       |
| `Host is down` / timeouts                       | The node cannot reach the file server on TCP 445.                                  |
| `driver name smb.csi.k8s.io not found`          | No `csi-smb-node` pod on that node (step 2).                                       |

A SealedSecret fails to decrypt if it was sealed for a different name or namespace, or with another cluster's certificate.

### The upgrade fails with an ownership error

An ownership error on `smb-*` ClusterRoles means the cluster already has csi-driver-smb. Set `csi-driver-smb.enabled: false` and upgrade again.

### The connection test fails in OpenMetadata

Check that the SFTP pod is `Ready`, that the host is `openmetadata-sftp`, and that the port is `22` (the Service port, not the container's 2222).

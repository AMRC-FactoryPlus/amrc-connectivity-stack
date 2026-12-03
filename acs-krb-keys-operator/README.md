# Kerberos keys operator

The Kerberos keys operator is a Kubernetes operator that turns `KerberosKey` resources into Kerberos principals, and keeps their keytabs or passwords in Kubernetes Secrets.

| | |
|---|---|
| Type | Central service, also run on every edge cluster |
| Status | Stable |
| Language | Python ([kopf](https://kopf.readthedocs.io/)) |
| Image | `ghcr.io/amrc-factoryplus/acs-krb-keys-operator` |
| Helm values key | `identity.krbKeysOperator` in `deploy/values.yaml`, and `image.krbKeys` in the `edge-cluster` chart |

## What the Kerberos keys operator does

Every ACS service signs in with its own Kerberos principal. Instead of creating those principals by hand, the chart declares each one as a `KerberosKey` resource. The operator creates the principal in the KDC, generates its key and writes the key into a Secret that the service's pod mounts. The ACS chart declares more than 30 `KerberosKey` resources in `deploy/templates`, nearly all with random keys.

The operator can also create the matching Factory+ account: a ConfigDB object of a given class, its Kerberos identity in the Auth service, its group memberships (as ConfigDB class memberships) and a Sparkplug address. One resource then gives a service both its Kerberos key and its place in Factory+.

The operator runs in two places:

- On the central cluster, as the `krb-keys-operator` Deployment (`deploy/templates/identity/krb-keys-operator.yaml`), when `identity.enabled` is on. The central operator signs in to the KDC as `op1krbkeys`.
- On every edge cluster, as the `krb-keys` Deployment in the `edge-cluster` chart (`edge-helm-charts/charts/edge-cluster/templates/krb-keys.yaml`). The edge operator creates principals for the edge cluster's own accounts, and also handles `LocalSecret` resources.

The KDC pod also runs this image once, as the `krbkeys` init container, with the `amrc.factoryplus.krbkeys.bootstrap` module. The bootstrap step creates `op1krbkeys` and stores its keytab, so the operator has an account to start with.

### The `KerberosKey` resource

The CRD is `kerberos-keys.factoryplus.app.amrc.co.uk` (kind `KerberosKey`, short names `krb` and `krbs`), defined in `crd/kerberos-keys.yaml` and copied to `deploy/crds/kerberos-keys-crd.yaml`. `kubectl get krbs` lists the resources with their type, principal and Secret.

| Field | Meaning |
|---|---|
| `type` | Required. The kind of key, from the table below |
| `principal` | Required. The Kerberos principal name |
| `secret` | Where to store the key, as `secret/key` in the same namespace |
| `additionalPrincipals` | More principals in the same keytab, for a server with several names. `Random` only |
| `keepOldKeys` | Keep old keys in the keytab after a rekey. `Random` only |
| `sealWith` | A ConfigMap entry (`configmap/key`) holding a certificate. The operator then writes a SealedSecret instead of a Secret |
| `cluster` | An edge cluster UUID, and optionally a namespace. The Secret goes to the Cluster Manager to deliver to that edge cluster |
| `account` | A Factory+ account to create or link: `uuid` or `class`, and optionally `name`, `groups` and `sparkplug`. The schema also accepts `aces`, but the operator no longer grants them and logs a warning instead |

| Type | Key | Stored as |
|---|---|---|
| `Random` | A random key | A keytab |
| `Password` | A random password | The password |
| `PresetPassword` | A password you have already put in the Secret | Used as it is |
| `Trust` | A cross-realm trust key with a random password | JSON with the key details and the password |
| `PresetTrust` | A trust key you have already put in the Secret | Used as it is |
| `Disabled` | None | Nothing. The principal exists but has no usable key |

If you leave out `secret`, a resource in the operator's own namespace uses `krb5-keytabs` for `Random`, `krb5-passwords` for `Password` and `krb5-presets` for `PresetPassword`, with the resource name as the key. Other key types, and resources in other namespaces, must give `secret`. The default Secrets exist for older resources, so new resources should always name their own Secret. For example, the built-in `admin` account's password is in `admin-password/password`.

### When the operator replaces a key

The operator replaces a key when the resource's spec changes, or when the `krbkeys.factoryplus.app.amrc.co.uk/force-rekey` annotation is set.

When the operator starts, it checks every existing key that it can read back from a local Secret, by signing in with the key. The operator cannot read a sealed or edge-cluster Secret, so it does not check those keys. At start, the operator replaces a key only if the KDC rejects the key for one of these reasons:

- unknown principal
- expired password
- failed pre-authentication
- a key that does not match
- a keytab with no usable entry

Any other error, such as a KDC that cannot be reached, leaves the key alone, and the operator retries the check after 60 seconds. Leaving a valid key alone matters when a copy of a password is held outside the cluster, because a new key would stop that copy working.

If the KDC rejects a `PresetPassword` or `PresetTrust` key, the operator pushes the key back into the KDC from the Secret.

The operator writes only to Secrets it created, which carry the label `app.kubernetes.io/managed-by=krbkeys.factoryplus.app.amrc.co.uk`, and refuses to change any other Secret. With `keepOldKeys`, old keys stay in the keytab until the operator trims them, after `EXPIRE_OLD_KEYS` seconds (default 86400).

The annotation `krbkeys.factoryplus.app.amrc.co.uk/suspend` makes the operator skip a resource.

### The `LocalSecret` resource

`LocalSecret` (`crd/local-secret.yaml`) asks the operator to put a random password into one key of a Secret, if that key has no value yet. The operator never changes a value that is already there, so to change the password, delete the key from the Secret. The edge charts use `LocalSecret` for passwords that only live on the edge cluster, for example in the `edge-agent` and `opcua-server` charts.

## Configuration

The central chart template sets these environment variables. The edge chart sets its own from the `cluster-config` ConfigMap.

| Variable | Central value | Meaning |
|---|---|---|
| `WATCH_NAMESPACES` | The release namespace (or `identity.krbKeysOperator.namespaces`) and `addon-*` | Comma-separated namespaces to watch. Entries may be glob patterns. Without it the operator watches its own namespace |
| `DEFAULT_NAMESPACE` | The release namespace | The namespace where the default Secrets below apply |
| `KEYTABS_SECRET`, `PASSWORDS_SECRET`, `PRESETS_SECRET` | `krb5-keytabs`, `krb5-passwords`, `krb5-presets` | The default Secrets |
| `KRB5CCNAME`, `KADMIN_CCNAME` | `/ccache/krbkeys`, `/ccache/kadmin` | Ticket caches. Two `k5start` sidecars (`tgt-creds` and `kadmin-creds`) keep them fresh from the `op1krbkeys` keytab |
| `DIRECTORY_URL` | The in-cluster Directory | Used to find ConfigDB and Auth for the `account` field |
| `EXPIRE_OLD_KEYS` | Not set (86400) | Seconds to keep old keys when `keepOldKeys` is on |
| `CLUSTER_UUID` | Not set | On an edge cluster, the cluster's UUID, used for the default Sparkplug group |

| Helm value | Default | Meaning |
|---|---|---|
| `identity.krbKeysOperator.namespaces` | `""` | Comma-separated namespaces to watch. When set, the template uses this list in place of the release namespace, so include the release namespace in it. `addon-*` is always added |
| `identity.krbKeysOperator.image.repository` | `acs-krb-keys-operator` | The image |

## Develop

The code is in `lib/amrc/factoryplus/krbkeys/`:

- `__init__.py` registers the kopf handlers.
- `event.py` turns kopf events into actions.
- `spec.py` reads a resource.
- `keyops.py` holds the per-type key operations.
- `kadmin.py`, `kubernetes.py`, `kubeseal.py` and `account.py` talk to the KDC, Kubernetes, sealed-secrets and Factory+.

`bin/krb-keys.sh` starts `kopf run --standalone` for the watched namespaces.

The image is built in two stages. The first compiles the dependencies in `requirements.txt`, including the patched kadmin bindings from [`lib/py-python-kadmv`](../lib/py-python-kadmv/README.md) and the Python Factory+ client from [`lib/py-service-client`](../lib/py-service-client/README.md), and downloads `kubeseal`. To build and push the image, run `make` in this folder, as [`mk/README.md`](../mk/README.md) describes.

## Test

The operator has no automated tests. To check a change, run the operator on a test cluster:

1. Create a `KerberosKey` with its own Secret.
2. Check that the Secret appears and that `kinit` works with the key.
3. Restart the operator, and check that its log says the key is still valid and the Secret is unchanged.

## Related

- [`acs-identity`](../acs-identity/README.md): the KDC
- [Access control](../docs/concepts/access-control.md): principals, identities and grants
- [Authentication reference](../docs/reference/authentication.md): built-in principals and generated secrets
- [Writing a central service](../docs/development/writing-a-service.md): how a new service gets its `KerberosKey`
- [Create a user through the operator](../docs/design/2026-11-09-create-user-via-operator.md): a design record that lists the operator's limits for interactive use

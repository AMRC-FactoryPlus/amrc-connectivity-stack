# ACS Identity

`acs-identity` is the image for the Kerberos KDC that holds every principal in an ACS install, for people, services and edge clusters. To create users and grant permissions, follow [Manage users and permissions](../docs/guides/access/manage-users-and-permissions.md).

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | Dockerfile and shell |
| Image | `ghcr.io/amrc-factoryplus/acs-identity` |
| Helm values key | `identity` in `deploy/values.yaml` |
| Factory+ service | None. The KDC speaks Kerberos, not HTTP, and is not registered in the Directory |

## What ACS Identity does

Every ACS component signs in with Kerberos, so the KDC is the first thing that has to work in an install. The image is MIT Kerberos (`krb5` and `krb5-server`) on Alpine, plus one script. The chart runs the image as the `kdc` Deployment in `deploy/templates/identity/kdc.yaml`. The Deployment has one replica and uses the `Recreate` strategy, so only one pod uses the database at a time.

The pod runs these containers from the `acs-identity` image, as the `kdc` user (UID 100):

| Container | Kind | What the container does |
|---|---|---|
| `chown-storage` | Init, as root | Gives the `kdc` user ownership of `/var/lib/krb5kdc` on the volume |
| `kdb-init` | Init | Runs `init-kdb.sh`, which creates the Kerberos database, with a random master password and a stash file, only if no database exists yet |
| `kdc` | Main | `krb5kdc -n`, which issues tickets |
| `kadmind` | Main | `kadmind -nofork`, which handles administration and password changes |

The [Kerberos keys operator](../acs-krb-keys-operator/README.md) creates service principals and their keytabs. A third init container, `krbkeys`, runs the bootstrap module of the operator's image to create the `op1krbkeys` principal the operator signs in as.

The database lives on the `kdc-storage` PersistentVolumeClaim (2 GiB, `ReadWriteOnce`). The claim carries `helm.sh/resource-policy: keep`, so `helm uninstall` leaves it in place. Back up the KDC database with the rest of the install, as [Back up and restore](../docs/guides/operate/back-up-and-restore.md) describes.

## Configuration

| Value | Default | Meaning |
|---|---|---|
| `identity.enabled` | `true` | Deploy the KDC and the Kerberos keys operator |
| `identity.realm` | `FACTORYPLUS.MYORGANISATION.COM` | The Kerberos realm. Set the realm before the first install, because every principal is created in it |
| `identity.kadminUsers` | `[]` | Extra kadmin ACL lines, each with `principal`, `permission` and optional `restrictions`, in the format of the MIT `kadm5.acl` file |
| `identity.crossRealm` | `[]` | Other realms to add to `krb5.conf`, each with `realm`, `domain` and optional `otherDomains`. [Let users from another Kerberos realm sign in](../docs/guides/access/cross-realm-sign-in.md) shows how to set them |
| `identity.identity.image.repository` | `acs-identity` | The image |
| `identity.identity.manualInit` | `false` | When `true`, `kdb-init` waits instead of creating a database, until a file `/tmp/KDB-INIT-COMPLETE` exists in the container. Use the setting to hold the KDC while you restore a database. The setting applies on every pod start until you set it back |

The chart writes `kdc.conf` and the kadmin ACL into the `kdc-conf` ConfigMap from these values. The ACL gives these rights:

- `op1krbkeys` and `admin` get every right except extracting an existing key without changing it.
- The Cluster Manager and enrolment principals get the narrow rights edge clusters need.
- When User Admin is on, `op1useradmin` can add principals in the realm and nothing else.

kadmind reads the ACL only when it starts, so the Deployment carries the annotation `factoryplus.app.amrc.co.uk/kdc-acl-revision`. Bump the annotation whenever you change the ACL template, which makes the pod restart on upgrade.

## Interfaces

The containers listen on unprivileged ports, and Kubernetes Services and Traefik map them to the standard Kerberos ports.

| Port | Protocol | Service in the cluster | Exposed by Traefik |
|---|---|---|---|
| 88 | Kerberos (KDC) | `kdc` (target 8888) | Yes, entry point `kdc` |
| 464 | kpasswd | `kadmin` (target 8464) | Yes, entry point `kpasswd` |
| 749 | kadmin | `kadmin` (target 8749) | Yes, entry point `kadmin` |

All three ports are TCP only. The chart's `krb5.conf` sets `udp_preference_limit = 1`, so clients use TCP. Workstations that call the APIs with `kinit` need the realm in their own `krb5.conf`, as [Call the APIs](../docs/guides/access/call-the-apis.md) shows.

## Develop

The image has no code of its own beyond `init-kdb.sh`. To build and push the image, run `make` in this folder ([`mk/README.md`](../mk/README.md) lists the targets). The `Makefile` names the Deployment `kdc`, for the restart target in `mk/acs.k8s.mk`.

## Test

There are no automated tests. After a change, install the chart on a test cluster. Check that the `kdc` pod is ready and that `kinit admin@<realm>` from a workstation succeeds.

## Related

- [Access control](../docs/concepts/access-control.md): how principals, identities and grants fit together
- [Authentication reference](../docs/reference/authentication.md): ports, built-in principals and generated secrets
- [`acs-user-admin`](../acs-user-admin/README.md): creates people's principals for the Admin

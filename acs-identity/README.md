# ACS Identity

`acs-identity` is the image for the Kerberos KDC that holds every principal in an ACS install, for people, services and edge clusters. This README is for contributors and for operators who need to know how the KDC runs. To create users and grant permissions, see [Manage users and permissions](../docs/guides/access/manage-users-and-permissions.md).

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | Dockerfile and shell |
| Image | `ghcr.io/amrc-factoryplus/acs-identity` |
| Helm values key | `identity` in `deploy/values.yaml` |
| Factory+ service | None. The KDC speaks Kerberos, not HTTP, and is not registered in the Directory |

## What ACS Identity does

Every ACS component signs in with Kerberos, so the KDC is the first thing that has to work in an install. This image is MIT Kerberos (`krb5` and `krb5-server`) on Alpine, plus one script, and the chart runs it as the `kdc` Deployment in `deploy/templates/identity/kdc.yaml`. The Deployment has one replica and uses the `Recreate` strategy, so only one pod uses the database at a time.

The pod runs these containers from this image, as the `kdc` user (UID 100):

| Container | Kind | What it does |
|---|---|---|
| `chown-storage` | Init, as root | Gives the `kdc` user ownership of `/var/lib/krb5kdc` on the volume |
| `kdb-init` | Init | Runs `init-kdb.sh`, which creates the Kerberos database with a random master password and a stash file the first time, and does nothing if the database already exists |
| `kdc` | Main | `krb5kdc -n`, which issues tickets |
| `kadmind` | Main | `kadmind -nofork`, which handles administration and password changes |

A third init container, `krbkeys`, runs the bootstrap module of the [Kerberos keys operator](../acs-krb-keys-operator/README.md) image to create the `op1krbkeys` principal the operator signs in as.

The database lives on the `kdc-storage` PersistentVolumeClaim (2 GiB, `ReadWriteOnce`), which carries `helm.sh/resource-policy: keep`, so `helm uninstall` leaves it in place. Back it up with the rest of the install (see [Back up and restore](../docs/guides/operate/back-up-and-restore.md)).

## Configuration

| Value | Default | Meaning |
|---|---|---|
| `identity.enabled` | `true` | Deploy the KDC and the Kerberos keys operator |
| `identity.realm` | `FACTORYPLUS.MYORGANISATION.COM` | The Kerberos realm. Set it before the first install, because every principal is created in it |
| `identity.kadminUsers` | `[]` | Extra kadmin ACL lines, each with `principal`, `permission` and optional `restrictions`, in the format of the MIT `kadm5.acl` file |
| `identity.crossRealm` | `[]` | Other realms to add to `krb5.conf`, each with `realm`, `domain` and optional `otherDomains`. See [Let users from another Kerberos realm sign in](../docs/guides/access/cross-realm-sign-in.md) |
| `identity.identity.image.repository` | `acs-identity` | The image |
| `identity.identity.manualInit` | `false` | When `true`, `kdb-init` waits instead of creating a database, until a file `/tmp/KDB-INIT-COMPLETE` exists in it. Use it to hold the KDC while you restore a database. It applies on every pod start until you set it back |

The chart writes `kdc.conf` and the kadmin ACL into the `kdc-conf` ConfigMap from these values. The ACL gives `op1krbkeys` and `admin` every right except extracting an existing key without changing it, gives the Cluster Manager and enrolment principals the narrow rights edge clusters need, and, when User Admin is on, lets `op1useradmin` add principals in the realm and nothing else. kadmind reads the ACL only when it starts, so the Deployment carries an annotation (`factoryplus.app.amrc.co.uk/kdc-acl-revision`) that a contributor bumps whenever the ACL template changes, which restarts the pod on upgrade.

## Interfaces

The containers listen on unprivileged ports, and Kubernetes Services and Traefik map them to the standard Kerberos ports.

| Port | Protocol | Service in the cluster | Exposed by Traefik |
|---|---|---|---|
| 88 | Kerberos (KDC) | `kdc` (target 8888) | Yes, entry point `kdc` |
| 464 | kpasswd | `kadmin` (target 8464) | Yes, entry point `kpasswd` |
| 749 | kadmin | `kadmin` (target 8749) | Yes, entry point `kadmin` |

All three are TCP only. The chart's `krb5.conf` sets `udp_preference_limit = 1`, so clients use TCP. Workstations that call the APIs with `kinit` need the realm in their own `krb5.conf` (see [Call the APIs](../docs/guides/access/call-the-apis.md)).

## Develop

The image has no code of its own beyond `init-kdb.sh`. To build and push it, run `make` in this folder (see [`mk/README.md`](../mk/README.md)). The `Makefile` names the Deployment `kdc`, for the restart target in `mk/acs.k8s.mk`.

## Test

There are no automated tests. After a change, install the chart on a test cluster and check that the `kdc` pod is ready and that `kinit admin@<realm>` from a workstation succeeds.

## Related

- [Access control](../docs/concepts/access-control.md): how principals, identities and grants fit together
- [Authentication reference](../docs/reference/authentication.md): ports, built-in principals and generated secrets
- [`acs-krb-keys-operator`](../acs-krb-keys-operator/README.md): creates service principals and their keytabs
- [`acs-user-admin`](../acs-user-admin/README.md): creates people's principals for the Admin

# ACS Kerberos shell utilities

`acs-krb-utils` builds a small Alpine image with the Kerberos command line tools, which the ACS Helm chart uses for its helper containers. This README is for contributors who change the chart or the image.

| | |
|---|---|
| Type | Tool (support image) |
| Status | Stable |
| Language | Dockerfile |
| Image | `ghcr.io/amrc-factoryplus/acs-krb-utils` |
| Helm values key | `shell.image` in `deploy/values.yaml` |

## What the Kerberos shell utilities do

The image installs the Alpine `krb5` and `kstart` packages, so it has `kinit`, `klist` and the other MIT Kerberos client tools, and `k5start`, which keeps a ticket cache fresh from a keytab. It runs as an unprivileged `app` user. Its default command is `sleep 100`, and the chart always gives it a command of its own.

The chart uses it wherever a pod needs a shell step that is not part of a service image:

- the `wait-for-kdc` init container (the `amrc-connectivity-stack.wait-for-kdc` helper in `deploy/templates/_helpers.tpl`), which waits until the KDC accepts TCP connections on port 88, and which 19 templates include
- the storage set-up init containers of the Git server (`deploy/templates/git/git.yaml`)
- the storage set-up init container of the MetaDB (`deploy/templates/metadb/metadb.yaml`)

The `wait-for-kdc` loop tries `acs.kdcWait.attempts` times (default 60), `acs.kdcWait.interval` seconds apart (default 5), and fails the init container if the KDC is still not reachable.

## Develop

To build and push the image, run `make` in this folder (see [`mk/README.md`](../mk/README.md)). If you add a tool, add the Alpine package to the `apk add` line in the `Dockerfile`.

## Test

There are no automated tests. After a change, install the chart on a test cluster and check that pods with a `wait-for-kdc` init container start.

## Related

- [`acs-identity`](../acs-identity/README.md): the KDC these containers wait for
- [Helm values reference](../docs/reference/helm-values.md)

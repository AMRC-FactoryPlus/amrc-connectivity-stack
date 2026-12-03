# ACS Auth

Auth is the Factory+ Authorisation service: it records which principal each Kerberos or Sparkplug identity belongs to, holds the grants that say which principal may do what to which object, and answers every other service's question "may this caller do this?". This README is for contributors and for operators who need to know how the service runs.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-auth` |
| Helm values key | `auth` in `deploy/values.yaml` |
| Factory+ service | `Auth` (`cab2642a-f7d9-42e5-8845-8f35affe1fd4`). The service client also calls this UUID `Authentication`, an older name kept for compatibility |

## What ACS Auth does

Every ACS service checks each request against Auth before it acts, and caches the answer. Auth works from two sources:

- **Its own PostgreSQL database** (`auth`, on the chart's shared PostgreSQL server) holds the identities, which link a principal's UUID to its Kerberos name and Sparkplug address, and the grants. A grant names a principal (or a group of principals), a permission (or a group of permissions), a target object and whether the grant also covers the members of a target group.
- **The ConfigDB** holds the principals and permissions themselves and the groups they belong to (the `Principal` and `Permission` classes and their subclasses), and the owner of each object (the `Registration` application). Auth watches these, so a change to a group in the ConfigDB changes what its members may do without any change in Auth.

From these Auth works out each principal's access control list (ACL), the full list of permissions and targets that principal holds, and serves it to the services. A grant can name a special target instead of an object: `Self` (the principal itself), `Mine` (the objects the principal owns) or the wildcard (every object). [Access control](../docs/concepts/access-control.md) explains principals, groups, permissions and grants in full.

Auth also answers password sign-ins. A request with HTTP Basic credentials is checked against the KDC, using the service's own Kerberos key, and `/authn/authenticate` returns the principal name in the `X-Auth-Principal` header.

The principal named in `ROOT_PRINCIPAL` (the `admin` Kerberos user that the chart creates) bypasses every check. It is there so an install can be bootstrapped before any grants exist, and it also lets you recover an install whose grants have been lost.

## Configuration

| Helm value | Default | Meaning |
|---|---|---|
| `auth.enabled` | `true` | Deploy Auth. Every other service needs it |
| `auth.image.repository` | `acs-auth` | The image to run. The registry and tag follow the chart-wide `acs` settings unless you set `auth.image.registry` or `auth.image.tag` |
| `auth.verbosity` | `"ALL,!service,!token,!query"` | Debug log tags, passed as `VERBOSE` |

The chart sets the service's environment in `deploy/templates/auth/auth.yaml`. Besides the standard settings every ACS service reads (`SERVER_KEYTAB`, `CLIENT_KEYTAB`, `PORT`, `DIRECTORY_URL`, `PGHOST`, `PGUSER`, `PGDATABASE`, `VERBOSE`), Auth reads these:

| Variable | Meaning |
|---|---|
| `HOSTNAME`, `REALM` | Together they name the Kerberos service principal Auth holds a key for, which it uses to check passwords for Basic sign-in |
| `ROOT_PRINCIPAL` | The Kerberos principal that bypasses every check. The chart sets `admin@<identity.realm>` |
| `OIDC_DISCOVERY_URL` | Where to find Keycloak, so Auth accepts Keycloak tokens as well as Kerberos. The chart sets it when Keycloak is on |
| `CACHE_MAX_AGE` | How long, in seconds, clients may cache Auth's answers. The chart sets it from `auth.cacheMaxAge`, or `acs.cacheMaxAge` (default `300`) when that is not set. Auth uses 60 when the variable is missing |
| `HTTP_API_URL`, `CONFIGDB_URL` | The Auth and ConfigDB URLs the built-in editor calls. The chart does not set them |

After an init container that waits for the KDC, two more init containers run before the service starts. `db-init` creates or migrates the database with `sql/migrate.sql`, and `load-dumps` loads the JSON dumps in the `auth-json-dumps` ConfigMap with `bin/load-dump.js`.

## Interfaces

- **HTTP, `/v2`.** The current API (`lib/api_v2.js`):
  - `/v2/acl/<principal UUID>` and `/v2/acl/kerberos/<name>` return a principal's ACL.
  - `/v2/grant` lists and creates grants, `/v2/grant/<UUID>` reads, replaces and deletes one, and `POST /v2/grant/find` searches them.
  - `/v2/principal`, `/v2/principal/<UUID>`, `/v2/principal/<UUID>/groups` and `/v2/principal/<UUID>/<kind>` read and change a principal's identities, and `/v2/identity/<kind>/<name>` finds the principal for an identity.
  - `/v2/whoami`, `/v2/whoami/uuid` and `/v2/whoami/acl` describe the caller.
- **HTTP, `/authn/authenticate`.** Checks Basic credentials and returns the principal in `X-Auth-Principal`, for proxies that need to check a password.
- **HTTP, `/authz`.** The older API, kept for older clients. Several of its routes answer `410 Gone`. The ACL, principal lookup and group routes still work, because older clients and the service client's Sparkplug address lookup use them.
- **HTTP, `/load`.** Loads a dump of grants and identities, checked against `dump-schema.yaml`. The caller needs the `WriteACL` permission on each object the dump changes, or a wildcard `WriteACL` grant. Service setup loads the ACS dumps through it on every install and upgrade.
- **HTTP, `/editor`.** An older built-in grant editor. The Admin's **Access Control** page is the normal way to manage grants.
- **WebSocket, `/notify/v2`.** Change notification for principals, identities and ACLs (`lib/notify.js`), described in [notify v2](../docs/reference/notify-v2.md).
- **Grants.** Auth checks its own permissions, in `lib/uuids.js` (`Perm`): `ReadACL` and `WriteACL` for grants, and `ReadKrb` and `WriteKrb` for Kerberos identities.

Auth does not publish to MQTT.

## Develop

[Develop ACS](../docs/development/README.md) covers the shared setup: Node.js, npm 11.6.0 and installing a service with `npm install --install-links`. The image builds from `Dockerfile` on the ACS PostgreSQL base images, and `make` targets come from `mk/acs.js.mk`.

Other files you may need:

- `GROUPS` is a map of the ConfigDB classes Auth and the other services use for principals, permissions and their groups.
- `bench/registration-update.js` (`npm run bench`) measures how long Auth takes to absorb a change to the `Registration` application.

## Test

```sh
cd acs-auth
npm test
```

`npm test` runs `node --test test/*.test.js`. The tests cover grant requests, reading your own ACL, ownership through `Mine`, and a randomised test that checks the incremental ownership update against a full rebuild. That last test takes `DIFF_SEED`, `DIFF_RUNS` and `DIFF_STEPS` from the environment so you can repeat a failing run. None of the tests needs a database. No CI workflow runs them, so run them yourself before you open a pull request.

## Related

- [Access control](../docs/concepts/access-control.md)
- [Authentication reference](../docs/reference/authentication.md)
- [Manage users and permissions](../docs/guides/access/manage-users-and-permissions.md)
- [Call the ACS APIs](../docs/guides/access/call-the-apis.md)
- [Postman collection](../postman/README.md)

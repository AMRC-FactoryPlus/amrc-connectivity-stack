# ACS User Admin

`acs-user-admin` is the service behind the Admin's Create User button, which makes a person's Kerberos principal and their Factory+ user in one request. This README is for contributors who change the service, and for operators who need to know what it is allowed to do. To add users, see [Manage users and permissions](../docs/guides/access/manage-users-and-permissions.md).

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | Python (Flask, served by gunicorn) |
| Image | `ghcr.io/amrc-factoryplus/acs-user-admin` |
| Helm values key | `userAdmin` in `deploy/values.yaml` |
| Factory+ service | User Admin, `5989c266-ecb9-4285-bad2-e60f0b772d93` |

## What User Admin does

A person in ACS needs three things: a principal in the KDC with a password, a `HumanUser` object in the ConfigDB with a name, and a Kerberos identity in the Auth service that links the two. This service does all three in one call, so the Admin can offer a single form.

For each request it:

1. checks that the caller holds `ManageUsers` (`d4a080f8-eca7-4063-b22a-a6f14a4721eb`) on Wildcard, which service setup grants to the Administrator group
2. turns the principal into a full name in the install's realm, and refuses names in another realm, names with a `/` and names with spaces
3. checks that the Auth service has no identity with that principal
4. asks the KDC to create the principal with the given password
5. creates a `HumanUser` object in the ConfigDB, writes its name to the Info app, and adds the Kerberos identity in the Auth service

The service never changes a principal that already exists. If the KDC already holds the name, for example a service principal or a user made by hand, the request fails with 409 and the password is left alone.

There is no rollback. If step 5 fails after the KDC has made the principal, the principal stays, the response is a 500 that says to finish the account with Link User in the Admin, and a retry gets a 409.

### What User Admin is allowed to do

The service signs in as `op1useradmin`, which the [Kerberos keys operator](../acs-krb-keys-operator/README.md) creates from `deploy/templates/user-admin/krbkeys.yaml`. Its rights are kept narrow:

- In the KDC, the chart's kadmin ACL gives `op1useradmin` the `a` and `i` rights on `*@<realm>`, so it can add principals and look them up, and cannot change or delete any principal.
- In Factory+, `acs-service-setup/dumps/user-admin.yaml` lets it read and add Kerberos identities, create principal objects and write the Info app. It has no right to change group membership, so whoever calls it cannot put a new user into a role through it.

## Configuration

| Value | Default | Meaning |
|---|---|---|
| `userAdmin.enabled` | `true` | Deploy the service, its principals and its kadmin ACL line |
| `userAdmin.image.repository` | `acs-user-admin` | The image |
| `userAdmin.resources` | `{}` | Resource requests and limits for the `user-admin` container |
| `userAdmin.tlsSecretName` | Not set | A TLS secret for its ingress, in place of `acs.tlsSecretName` |

The chart sets these environment variables:

| Variable | Value | Meaning |
|---|---|---|
| `REALM` | `identity.realm` | The realm new principals are created in |
| `DIRECTORY_URL` | The in-cluster Directory | How it finds the ConfigDB and Auth service |
| `KRB5_CONFIG` | `/config/krb5-conf/krb5.conf` | The chart's Kerberos configuration |
| `KRB5CCNAME` | `/ccache/krbkeys` | Ticket cache for calls to Factory+ services, kept fresh by the `tgt-creds` sidecar |
| `KADMIN_CCNAME` | `/ccache/kadmin` | Ticket cache for kadmin, kept fresh by the `kadmin-creds` sidecar |
| `KRB5_KTNAME` | `/keytabs/server` | The server keytab for callers that use Negotiate |
| `OIDC_DISCOVERY_URL` | Keycloak's discovery URL, or empty when `openid.enabled` is off | Where to find the keys for checking Keycloak tokens. Empty turns token checks off |

## Interfaces

The service listens on port 8080, behind the `user-admin` Service on port 80, and Traefik serves it at `user-admin.<acs.baseUrl>`.

### `POST /v1/user`

Request body:

```json
{
    "name": "Alice Example",
    "principal": "alice",
    "password": "a-new-password"
}
```

`principal` may be a bare username or `username@<realm>`. All three fields must be non-empty strings.

| Status | Meaning |
|---|---|
| 201 | Created. The body is `{"uuid": "<principal UUID>", "principal": "alice@ACS.EXAMPLE.COM"}` |
| 400 | The body is not a JSON object, a field is missing or empty, or the principal is not acceptable |
| 401 | The caller did not sign in |
| 403 | The caller does not hold `ManageUsers` |
| 409 | The principal already exists in the Auth service or in the KDC |
| 500 | The KDC refused the principal, or the principal was made but the Factory+ user was not |

### `POST /token`

Returns `{"token": ..., "expiry": ...}`, a bearer token that lasts 3 hours, for a caller that signed in with another scheme. Tokens are held in the process's memory, which is why gunicorn runs one worker with four threads.

### Signing in

Every route needs an `Authorization` header with one of: Basic (a password checked against the KDC), Negotiate (Kerberos), a Keycloak access token, or a token from `/token`. The Admin finds the service through the Directory and calls it with the same sign-in it uses for the other services, and the Create User button only appears for people who hold `ManageUsers`. CORS allows credentials, so the Admin can call it from its own host name.

## Develop

The code is in `src/amrc/factoryplus/user_admin/`. `app.py` builds the Flask app, `lib/routes.py` holds `POST /v1/user`, `lib/auth.py` handles sign-in and tokens, `lib/oidc.py` checks Keycloak tokens, `lib/kadmin.py` wraps the kadmin bindings and `lib/uuids.py` holds the service's own UUIDs.

It depends on two local libraries through Poetry path dependencies: the Python Factory+ client in [`lib/py-service-client`](../lib/py-service-client/README.md) and the kadmin bindings in [`lib/py-python-kadmv`](../lib/py-python-kadmv/README.md).

To build and push the image, run `make` in this folder (see [`mk/README.md`](../mk/README.md)). CI builds it in `.github/workflows/publish.yml`.

## Test

The tests in `tests/` use pytest. `conftest.py` stubs the `kadmin` and `krb5` modules, so the tests need no KDC. Installing the dependencies still builds the Kerberos bindings, so you need the MIT Kerberos development headers (`libkrb5-dev` on Debian or Ubuntu).

```bash
poetry install
poetry run pytest
```

No CI workflow runs these tests, so run them before you open a pull request.

## Related

- [Manage users and permissions](../docs/guides/access/manage-users-and-permissions.md)
- [`acs-identity`](../acs-identity/README.md): the KDC
- [Access control](../docs/concepts/access-control.md): principals, identities and grants
- [Create a user directly in the KDC](../docs/design/2026-11-10-create-user-direct-kdc.md): the design record for this service

# Factory+ user storage provider for Keycloak

`acs-keycloak-spi` is a Keycloak extension that makes Keycloak take its users from the Factory+ Auth service and check their passwords against the ACS KDC. This README is for contributors who change the provider. To let people from another Kerberos realm sign in, see [Let users from another Kerberos realm sign in](../docs/guides/access/cross-realm-sign-in.md).

| | |
|---|---|
| Type | Central service component (Keycloak extension) |
| Status | Stable |
| Language | Java 17, Maven |
| Image | Built into `ghcr.io/amrc-factoryplus/acs-keycloak` |
| Helm values key | `openid` in `deploy/values.yaml` |

## What the user storage provider does

Keycloak signs people in to the Admin, Grafana and the other browser front ends. With this provider loaded, the Factory+ Auth service is the only place a person's account lives, and Keycloak holds no users of its own. The provider:

- registers as the `factoryplus` user storage provider, which service setup adds to the realm as its user federation (`acs-service-setup/lib/openid.js`)
- looks people up in the Auth service's v2 API, signing in to it with Kerberos (SPNEGO) as `sv1openid`
- checks a password by signing in to the KDC with it (`Krb5LoginModule`)
- adds two claims to every token through two protocol mappers: `fp_principal_uuid` (mapper `factoryplus-principal-uuid-mapper`), the person's Factory+ principal UUID, and `fp_permissions` (mapper `factoryplus-permissions-mapper`), the UUIDs of the permissions granted to them on Wildcard
- keeps found and not-found answers in a cache for `cache.ttl.seconds`
- lets people from other trusted Kerberos realms sign in, when that is configured

It does not look people up by email, because Factory+ has no email field, and it does not support free-text user search, other user attributes or group membership. The only thing it writes to Factory+ is the Kerberos identity of a person from a trusted realm, after their home KDC has accepted the password.

### How a sign-in works

```text
Keycloak starts
    finds FactoryPlusUserStorageProviderFactory through META-INF/services

Someone types a username and password
    Keycloak calls FactoryPlusUserStorageProvider.getUserByUsername
    the provider asks its FactoryPlusUserStore:
        CachingFactoryPlusUserStore   answers from the cache if it can
        FPAuthBackedUserStore         otherwise calls the Auth service:
            GET /v2/identity/kerberos/{upn}   UPN to principal UUID
            GET /v2/principal/{uuid}          the principal record
    the provider wraps the result in FactoryPlusUserAdapter
    KerberosPasswordValidator checks the password against the KDC

Keycloak issues a token
    FactoryPlusPrincipalUuidMapper adds fp_principal_uuid
    FactoryPlusPermissionsMapper   asks the store, which calls GET /v2/acl/{uuid},
                                   and adds fp_permissions
```

If `auth.url` is blank the factory hands the provider a `NullFactoryPlusUserStore`, which finds no one. Service setup sets the `factoryplus` federation's cache policy to `NO_CACHE`, so Keycloak asks the provider each time it issues a token and a change in Factory+ takes effect within the provider's own cache time.

### Username casing

A person's Kerberos name, or UPN, has a user part and a realm, as in `alice@ACS.EXAMPLE.COM`. Keycloak lower-cases a username before the provider sees it. A name typed without `@realm` gets `@<default.realm>` added. The provider then tries the name as it stands, and if that finds no one, tries again with the realm part (everything after the last `@`) in capitals. That covers the usual upper-case realms and installs whose realm is lower case.

Only the realm part is changed, so a Factory+ identity with capitals in the user part (`Alice@REALM`) can never be matched. Store the user part in lower case.

### Users from trusted realms

When `trusted.realms` lists a realm, a person from that realm can sign in with no principal on this install. Once their home KDC accepts the password, the provider writes their Kerberos identity to this install's Auth service with `PUT /v2/principal/{uuid}/kerberos`, so they appear in the Admin with no permissions until someone grants some. Nothing is written before the KDC accepts the password. `sv1openid` needs the "Manage Kerberos mappings" permission (`327c4cc8-9c46-4e1e-bb6b-257ace37b0f6`) on Wildcard for this, which service setup grants from `acs-service-setup/dumps/service-accounts.yaml`.

The person's principal UUID comes from one of two places:

- With no entry in `trusted.realm.auth.urls`, it is a UUIDv5 of the person's Kerberos name (realm in capitals, user part as typed) in the namespace `cb3714c4-c85c-482a-987b-408293aa141e`. For example `alice@HOME.EXAMPLE.ORG` gives `8f9990d2-ce64-5952-905d-382d25852a80`. Every install works out the same UUID, so an administrator can grant permissions before the person first signs in. The namespace must never change, because every derived principal would lose its grants, and a unit test pins it and this example.
- With an entry, the provider asks the home install's Auth service for the UUID. The home install must give this install's `sv1openid` the "Read Kerberos mappings" permission (`e8c9c0f7-0d54-4db2-b8d6-cd80c45f6a5c`) on Wildcard. Without it the home install answers 403 and the sign-in fails, with a log message that names the missing permission, the principal and the install that refused. The provider does not fall back to a derived UUID, because that would mix two kinds of UUID for one realm and stop the home install from ending the trust. A 403 is cached for 30 seconds, and server errors and timeouts are not cached.

The [cross-realm guide](../docs/guides/access/cross-realm-sign-in.md) explains how to choose between the two and why the choice should not change once people have signed in.

## Configuration

These keys are set on the `factoryplus` user federation component. Service setup sets them all on every install and upgrade, so on an ACS install you change them through the `openid` Helm values, not by hand.

| Key | Default | Value service setup sets | Meaning |
|---|---|---|---|
| `auth.url` | blank | The internal Auth service URL | Base URL of the Auth service. Blank turns off lookups, so the federation loads but finds no users |
| `auth.timeout.seconds` | `2` | `2` | Timeout for each call to the Auth service |
| `cache.ttl.seconds` | `60` | `60` | How long to cache a lookup, including a not-found answer. `0` turns the cache off |
| `auth.principal` | blank | `sv1openid@<realm>` | The principal the provider signs in to the Auth service as. Blank makes unauthenticated calls, which only works against a test server |
| `auth.keytab.path` | blank | `/etc/keytabs/client` | The keytab for that principal. Keycloak's process must be able to read it |
| `default.realm` | blank | `identity.realm` | The realm added to a username typed without `@realm` |
| `trusted.realms` | blank | From `openid.trustedRealms` | Comma-separated realms whose people may sign in. Blank means none |
| `trusted.realm.auth.urls` | blank | From `openid.trustedRealms` | Comma-separated `REALM=url` entries giving a trusted realm's own Auth service |
| `trusted.realm.timeout.seconds` | `1.5` | `1.5` | Timeout for each call to a trusted realm's Auth service |

### The 3-second limit

Keycloak stops a user storage lookup after 3 seconds, and when that happens the log shows an `InterruptedException` that does not name the slow service. The trusted-realm lookup runs after the local lookup has found no one, so both timeouts come out of the same 3 seconds. Do not raise one without lowering the other. The local lookup and a trusted-realm lookup at their full timeouts already add up to 3.5 seconds, which is noted in `FactoryPlusUserStorageProviderFactory`.

## Develop

The code is in `src/main/java/uk/co/amrc/app/factoryplus/keycloak/`:

| Class | Purpose |
|---|---|
| `FactoryPlusUserStorageProviderFactory` | The SPI factory. Reads the configuration and builds the store |
| `FactoryPlusUserStorageProvider` | The per-request provider Keycloak calls. Hands lookups to the store and passwords to the validator |
| `FactoryPlusUserStore` | The interface between the Keycloak side and the Factory+ side |
| `FPAuthBackedUserStore` | The store that calls the Auth service, including the trusted-realm lookups |
| `CachingFactoryPlusUserStore` | Wraps a store with the `cache.ttl.seconds` cache |
| `NullFactoryPlusUserStore` | The empty store used when `auth.url` is blank |
| `FactoryPlusUser`, `FactoryPlusUserAdapter` | The user record, and its wrapper as a Keycloak `UserModel` |
| `KerberosAuthenticator`, `JaasKerberosAuthenticator` | Sign the provider in to the Auth service with its keytab, through `FPGssClientKeytab` from [`lib/java-service-client`](../lib/java-service-client) |
| `KerberosPasswordValidator` | Checks a person's password against the KDC |
| `FactoryPlusPrincipalUuidMapper`, `FactoryPlusPermissionsMapper` | The two protocol mappers |
| `FactoryPlusAuthException`, `FactoryPlusAccessDeniedException` | Errors from the Auth service, and the 403 case |

`src/main/resources/META-INF/services/` registers the factory (`org.keycloak.storage.UserStorageProviderFactory`) and the mappers (`org.keycloak.protocol.ProtocolMapper`), which is how Keycloak finds them.

### Build

The `pom.xml` inherits from [`lib/java-base-pom`](../lib/java-base-pom) and depends on `lib/java-service-client`. Install both into the local Maven repository that `lib/mvn` provides first:

```bash
make -C lib
cd acs-keycloak-spi
mvn -B package
```

The jar is `target/acs-keycloak-spi-<version>.jar`. You do not normally use it on its own, because the [`acs-keycloak`](../acs-keycloak/README.md) image build compiles the provider from source and builds it into Keycloak. To try a jar in a stock Keycloak, put it in `/opt/keycloak/providers/` and restart Keycloak, which then offers `factoryplus` as a user federation.

### Add a capability

1. Choose the Keycloak interface to implement, for example a lookup provider or an OIDC protocol mapper.
2. If it is a new provider type rather than a method on the existing provider, register it in a file under `src/main/resources/META-INF/services/` named after the interface.
3. Write a failing unit test for the new behaviour.
4. Implement it, and run `mvn -B test` until the tests pass.
5. If the change touches how Keycloak starts, finds or stores the provider, add a case to `FactoryPlusFederationIT` and run `mvn -B verify`.

Anything new that needs Factory+ data should extend `FactoryPlusUserStore`, so that the Keycloak side never calls the Auth service directly.

## Test

```bash
mvn -B test      # unit tests, no Docker needed
mvn -B verify    # unit tests and the integration test, needs Docker
```

The unit tests in `src/test/java/` use Mockito and AssertJ. The integration test, `integration/FactoryPlusFederationIT`, uses Testcontainers to start a `quay.io/keycloak/keycloak:26.1.1` container with the jar in its providers folder, and checks that the provider loads and accepts a federation configuration. That Keycloak version is older than the one in the `acs-keycloak` image. The test skips itself when it cannot find Docker, so `mvn -B verify` is safe to run anywhere.

If your Docker runs in a VM that Testcontainers does not start on its own, such as OrbStack, Colima or Rancher Desktop on macOS, start the VM first and point `DOCKER_HOST` at its socket.

No CI workflow runs these tests, because the image build packages the provider with `-DskipTests`. Run them yourself before you open a pull request.

## Related

- [`acs-keycloak`](../acs-keycloak/README.md): the Keycloak image this provider is built into
- [Let users from another Kerberos realm sign in](../docs/guides/access/cross-realm-sign-in.md)
- [Authentication reference](../docs/reference/authentication.md#keycloak)
- [Factory+ user storage for Keycloak](../docs/design/2026-05-07-keycloak-user-storage-spi.md): the design record for the provider
- [Cross-realm sign-in](../docs/design/2026-07-27-keycloak-cross-realm.md): the design record for trusted realms

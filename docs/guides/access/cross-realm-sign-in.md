# Let users from another Kerberos realm sign in

This guide shows you how to let people who already have an account in another Kerberos realm sign in to your ACS install without a local account. It is for operators who run more than one ACS install, or whose users already have accounts in another Kerberos realm that trusts the ACS realm.

Without this, every person needs an account in your install's own realm (see [Manage users and permissions](manage-users-and-permissions.md)). With it, a person from a trusted realm types their full Kerberos name on the ACS sign-in page, their home KDC checks the password, and ACS records them as a principal with no permissions until you grant some.

The examples use these names:

| Name | Meaning |
|---|---|
| `ACS.EXAMPLE.COM` | The realm of the ACS install you are configuring (`identity.realm`) |
| `acs.example.com` | That install's base URL (`acs.baseUrl`) |
| `HOME.EXAMPLE.ORG` | A trusted realm whose users get a UUID worked out from their name |
| `PARTNER.EXAMPLE.ORG` | A trusted realm, run by another ACS install at `partner.example.org`, whose users keep the UUID they have there |
| `alice` | A user from one of the trusted realms |

## Before you begin

- ACS v6.3.0 or later, with `openid.enabled: true` (the default).
- Kerberos cross-realm trust between your realm and each realm you want to trust. Each pair of KDCs must share the cross-realm trust principals (`krbtgt/...`). The ACS chart does not set up this trust, and listing a realm in the values below does not create it.
- Each trusted realm's KDC must answer on TCP port 88 at `kdc.<domain>`, where `<domain>` is the DNS domain you give for that realm in step 1. ACS's Kerberos configuration uses TCP only. Another ACS install answers there if its base URL is `<domain>` and it has the usual wildcard DNS record.

## 1. Add the realm to the cluster's Kerberos configuration

Keycloak checks a person's password against their home KDC, so the cluster's `krb5.conf` must know where that KDC is. List each realm under `identity.crossRealm` in your values:

```yaml
identity:
  realm: ACS.EXAMPLE.COM
  crossRealm:
    - realm: HOME.EXAMPLE.ORG
      domain: home.example.org
    - realm: PARTNER.EXAMPLE.ORG
      domain: partner.example.org
      otherDomains:
        - partner.example.net
```

For each entry the chart adds a `[realms]` section with `kdc = kdc.<domain>` and `admin_server = kadmin.<domain>`, and maps `<domain>` and each of `otherDomains` to the realm in `[domain_realm]`. The ConfigMap is `krb5-conf` in the ACS namespace, and every ACS component uses it.

## 2. Choose how each realm's users get a principal UUID

Every principal in ACS has a UUID, and grants are made to that UUID. For a person from a trusted realm, ACS can get the UUID in one of two ways, and you choose per realm.

| | Derived UUID (recommended) | Home cluster's UUID (`authUrl`) |
|---|---|---|
| How the UUID is made | Worked out from the person's Kerberos name (UUIDv5), so every ACS install gets the same UUID for the same person | Looked up on the person's home ACS install, so they keep the UUID they have there |
| Set-up on the home side | None | A principal and a `ReadKrb` grant on the home install (step 4) |
| Sign-in when the home install is down | Works, as long as the home KDC answers | Fails |
| Grants made on the home install | Do not apply here | Belong to the same UUID, so the two installs can be administered together |
| Grant before first sign-in | Yes, because you can work out the UUID in advance | Yes, using the UUID from the home install |

Choose the derived UUID unless you need this install to share principal UUIDs with the home install.

> [!WARNING]
> Choose once, before anyone from that realm signs in. Changing the choice later does not move anyone: people who already signed in keep their old UUID, and new people get UUIDs the new way. Your users end up split by the date they first signed in, and bringing them back together means changing identity records by hand.

## 3. Trust the realms

List the realms under `openid.trustedRealms`. Give `authUrl`, the home install's Auth service URL, only for realms that use the home cluster's UUID:

```yaml
openid:
  trustedRealms:
    - realm: HOME.EXAMPLE.ORG
    - realm: PARTNER.EXAMPLE.ORG
      authUrl: https://auth.partner.example.org
```

The default is an empty list, which turns cross-realm sign-in off.

## 4. Grant this install read access on the home install (authUrl only)

Skip this step for realms without `authUrl`.

For a realm with `authUrl`, Keycloak on this install looks people up in the home install's Auth service as `sv1openid@ACS.EXAMPLE.COM`. An administrator of the home install must:

1. Make a principal on the home install whose Kerberos identity is `sv1openid@ACS.EXAMPLE.COM`. **Link User** in the home install's Admin (**Platform > Access Control**) links a Kerberos name to an existing principal UUID, so the principal object must exist first.
2. Grant that principal the Auth `ReadKrb` permission (UUID `e8c9c0f7-0d54-4db2-b8d6-cd80c45f6a5c`) on Wildcard.

> [!IMPORTANT]
> `ReadKrb` can only be granted on Wildcard, and the Auth service treats it as permission to read and list every identity it holds. The grant lets this install read the home install's whole identity table at any time, whoever signs in. Removing the grant is how the home install ends the trust.

Without the grant the home install answers `403` and the sign-in fails. ACS does not fall back to a derived UUID, because that would split users between the two methods. The Keycloak log names the missing permission, the principal that was refused and the install that refused it. ACS remembers a refusal for 30 seconds, so fixing the grant can take that long to show.

## 5. Apply the values

Run `helm upgrade` with your values file (see [Upgrade ACS](../operate/upgrade.md)) and wait for the new `service-setup-*` Job to complete. Service setup writes the trusted realms into Keycloak's Factory+ federation settings.

## 6. Grant access before people sign in (optional)

A person from a trusted realm lands with no permissions on their first sign-in. To give them access from the start, work out their UUID and grant to it in advance.

For a realm without `authUrl`, the UUID is a UUIDv5 of the person's Kerberos name, in the fixed namespace `cb3714c4-c85c-482a-987b-408293aa141e`. Write the realm in capitals and the user part in lower case, as the sign-in page lower-cases what people type:

```sh
python3 -c "import uuid; print(uuid.uuid5(uuid.UUID('cb3714c4-c85c-482a-987b-408293aa141e'), 'alice@HOME.EXAMPLE.ORG'))"
```

```text
8f9990d2-ce64-5952-905d-382d25852a80
```

For a realm with `authUrl`, use the person's UUID from the home install.

The person does not appear in **Platform > Access Control** until they first sign in, so make the grant through the Auth API. You need the UUID of the permission and of the target (`00000000-0000-0000-0000-000000000000` for Wildcard). This example uses an administrator's password with Basic sign-in:

```sh
curl -s -u <admin user> -X POST https://auth.acs.example.com/v2/grant \
  -H "Content-Type: application/json" \
  -d '{"principal": "8f9990d2-ce64-5952-905d-382d25852a80",
       "permission": "<permission UUID>",
       "target": "<target UUID>",
       "plural": false}'
```

Check: the response holds the new grant's `uuid`.

## 7. Test a sign-in

1. Open the Admin at `https://acs.example.com` and sign in with the full Kerberos name, for example `alice@HOME.EXAMPLE.ORG`, and that person's password. A name without `@` is taken to be in your own realm.
2. As an administrator, open **Platform > Access Control** and find the person on the **Principals** tab. They are listed by their Kerberos name, because ACS records no display name for them.
3. Grant them a permission, then have them sign out and in again after a minute.

Check: the person appears with the Kerberos name `alice@HOME.EXAMPLE.ORG`, and after the grant the Admin shows them the pages it allows. Keycloak caches each user's details for 60 seconds, which is why the second sign-in waits a minute.

## Troubleshooting

| Symptom | Cause | What to do |
|---|---|---|
| The sign-in page refuses a user from a trusted realm | The realm is not in `openid.trustedRealms`, the user typed a short name, or Keycloak cannot reach the home KDC | Check the values, have the person type the full name with `@REALM`, and check that `kdc.<domain>` resolves from the cluster and answers on TCP 88. |
| Sign-in fails for an `authUrl` realm, and the Keycloak log names a missing permission | Step 4 was not done on the home install | Make the `ReadKrb` grant there, or remove `authUrl` if no one from that realm has signed in yet. |
| Sign-in for an `authUrl` realm fails only when the home install is slow | The lookup ran out of time | Keycloak allows 3 seconds for a user lookup in all. ACS gives the local lookup 2 seconds and the home install 1.5 seconds. Make the home install's Auth service reachable quickly, or use a derived UUID instead. |
| A person's grants from the home install do not apply here | The realm uses derived UUIDs | This is expected. Grant to the derived UUID on this install. |

To read Keycloak's log:

```sh
kubectl logs -n <namespace> deploy/openid -c keycloak --since=10m
```

## Next steps

- [Manage users and permissions](manage-users-and-permissions.md): grant access once people have signed in.
- [Authentication reference](../../reference/authentication.md): the Helm values used here and how sign-in works.
- [Keycloak cross-realm design record](../../design/2026-07-27-keycloak-cross-realm.md): why the two modes work as they do.

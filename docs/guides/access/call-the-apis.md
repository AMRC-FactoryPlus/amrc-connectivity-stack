# Call the ACS APIs

This guide shows you how to call the ACS HTTP APIs as yourself from Postman, `curl` or a script, and how to check after an install or upgrade that API sign-in works. It is for operators and developers who have a Factory+ user name and password on an ACS install.

Every central service reads the `Authorization` header, so the same credential works on every service. You can use:

- **A Keycloak token (JWT).** This is the usual route. You sign in once in a browser and send the token as `Authorization: Bearer <token>`.
- **A Kerberos ticket.** You run `kinit` on your workstation and let `curl --negotiate` send the ticket. This needs a `krb5.conf` for the ACS realm.
- **Your password.** You send `Authorization: Basic`, or swap your password for a short-lived service token. This is the fallback when Keycloak is turned off.

To sign users in to a web application of your own, follow [Connect a web application](connect-a-web-app.md) instead. Service-to-service calls inside the cluster use each service's own Kerberos key and need none of this. [Authentication reference](../../reference/authentication.md) lists every scheme, client and claim in one place.

The examples use `acs.example.com` as the ACS base URL (`acs.baseUrl`), `ACS.EXAMPLE.COM` as the Kerberos realm (`identity.realm`), the default Keycloak realm `factory_plus` (`openid.realm`) and `jane.smith` as the user. Replace them with your own.

## Before you begin

- ACS v6.0.0 or later with `openid.enabled: true` (the default) for the Keycloak routes.
- A Factory+ user. To make one, see [Manage users and permissions](manage-users-and-permissions.md). A new user can sign in but holds no permissions until someone grants them some, so most calls return an empty list or `403` until then.
- `curl` and `jq` for the command-line examples.

## Get a token with Postman

The Postman collection in this repository is already set up for this flow. See [the Postman collection](../../../postman/README.md) to open it, then skip to [Call a service with your token](#call-a-service-with-your-token).

To set up a request of your own instead:

1. Open the request and go to the **Authorization** tab.
2. Set **Type** to **OAuth 2.0**.
3. Fill in the token settings:

   | Field | Value |
   |---|---|
   | Grant Type | `Authorization Code (With PKCE)` |
   | Callback URL | `https://oauth.pstmn.io/v1/callback` |
   | Auth URL | `https://openid.acs.example.com/realms/factory_plus/protocol/openid-connect/auth` |
   | Access Token URL | `https://openid.acs.example.com/realms/factory_plus/protocol/openid-connect/token` |
   | Client ID | `acs-cli` |
   | Client Secret | leave empty |
   | Code Challenge Method | `SHA-256` |
   | Scope | `openid` |
   | Client Authentication | `Send client credentials in body` |

4. Click **Get New Access Token**. A browser opens on the ACS sign-in page.
5. Sign in with your user name (for example `jane.smith`) and password.
6. Click **Use Token**.

Check: Postman shows the new token, a long string with two dots in it, and sends it as `Authorization: Bearer <token>` when you send the request.

The `acs-cli` client is a public client, so it has no secret to keep safe. ACS enforces PKCE on it, which means only the program that started a sign-in can collect its token. Access tokens last 5 minutes by default, and Postman renews them with the refresh token while your Keycloak session lasts.

## Get a token with curl

For a terminal or a script, use the device flow. You start it in the terminal, sign in once in any browser, and the script collects the token.

```sh
OIDC=https://openid.acs.example.com/realms/factory_plus/protocol/openid-connect

# 1. Start the flow.
RESP=$(curl -s -X POST "$OIDC/auth/device" -d client_id=acs-cli -d scope=openid)
DEVICE_CODE=$(echo "$RESP" | jq -r .device_code)
echo "Open this in a browser and sign in: $(echo "$RESP" | jq -r .verification_uri_complete)"

# 2. Wait until you have signed in.
while true; do
    TOK=$(curl -s -X POST "$OIDC/token" \
        -d grant_type=urn:ietf:params:oauth:grant-type:device_code \
        -d device_code="$DEVICE_CODE" \
        -d client_id=acs-cli)
    echo "$TOK" | jq -e .access_token >/dev/null && break
    sleep 5
done
JWT=$(echo "$TOK" | jq -r .access_token)
```

To read the claims in a token, define this shell function. A JWT's middle part is base64url without padding, which `base64 -d` cannot read as it is, so the function converts it first:

```sh
jwt_payload () {
    printf '%s' "$1" | cut -d. -f2 | tr '_-' '/+' \
        | awk '{ while (length($0) % 4) $0 = $0 "="; print }' | base64 -d
}
```

Check: `jwt_payload "$JWT" | jq .fp_principal_uuid` prints your principal UUID.

The `acs-cli` client does not allow the password grant, so a script cannot swap a user name and password for a token directly.

## Call a service with your token

Send the token as a Bearer credential. Ask the Auth service who you are first, because that call needs no permission:

```sh
curl -s -H "Authorization: Bearer $JWT" https://auth.acs.example.com/v2/whoami | jq
```

Check: the response holds your Kerberos name and your principal UUID, for example `{"kerberos": "jane.smith@ACS.EXAMPLE.COM", "uuid": "..."}`.

Then call the service you need, for example to count the i3X objects you may read:

```sh
curl -s -H "Authorization: Bearer $JWT" https://i3x.acs.example.com/v1/objects | jq '.result | length'
```

The same token works on every service in the table under [Services that accept Keycloak JWTs](../../reference/authentication.md#services-that-accept-keycloak-jwts). It expires after 5 minutes by default, so get a new one when calls start returning `401`.

## Get a token for a program that runs on its own

A scheduled job or an unattended display cannot sign in through a browser. Give it its own Keycloak client with the client credentials grant:

1. Add a client to your Helm values:

   ```yaml
   serviceSetup:
     config:
       openidClients:
         nightly-report:
           enabled: true
           name: Nightly report
           serviceAccountsEnabled: true
           standardFlowEnabled: false
   ```

2. Apply the values with `helm upgrade` (see [Upgrade ACS](../operate/upgrade.md) for the command) and wait for the `service-setup-*` Job to complete.
3. Read the client secret:

   ```sh
   kubectl get secret keycloak-clients -n <namespace> -o jsonpath="{.data.nightly-report}" | base64 --decode
   ```

4. In **Platform > Access Control**, find the principal named **Service account: Nightly report** and grant it the permissions the program needs. It starts with none.
5. In the program, swap the client ID and secret for a token:

   ```sh
   curl -s -X POST https://openid.acs.example.com/realms/factory_plus/protocol/openid-connect/token \
       -d grant_type=client_credentials \
       -d client_id=nightly-report \
       -d client_secret="$CLIENT_SECRET" | jq -r .access_token
   ```

Check: calling `https://auth.acs.example.com/v2/whoami` with that token returns the service account's UUID.

## Call a service with a Kerberos ticket

Kerberos needs no Keycloak and no token handling, which makes it the most direct route from a workstation. ACS exposes its KDC on TCP port 88 through the same load balancer as the web services.

1. Install the Kerberos client tools (`kinit`, `klist`). Linux distributions package them as `krb5-user` or `krb5-workstation`. macOS includes them.
2. Save this as `krb5.conf`, with your realm and base URL:

   ```ini
   [libdefaults]
       default_realm = ACS.EXAMPLE.COM
       dns_lookup_kdc = false
       dns_canonicalize_hostname = false
       rdns = false
       udp_preference_limit = 1

   [realms]
       ACS.EXAMPLE.COM = {
           kdc = kdc.acs.example.com
           admin_server = kadmin.acs.example.com
       }

   [domain_realm]
       .acs.example.com = ACS.EXAMPLE.COM
       acs.example.com = ACS.EXAMPLE.COM
   ```

   `udp_preference_limit = 1` makes the tools use TCP, because ACS exposes no UDP port for Kerberos. The KDC host can be any DNS name that points at the ACS load balancer. With the usual wildcard record for `*.acs.example.com`, `kdc.acs.example.com` works.

3. Get a ticket:

   ```sh
   export KRB5_CONFIG=$PWD/krb5.conf
   kinit jane.smith@ACS.EXAMPLE.COM
   klist
   ```

   Check: `klist` lists a ticket for `krbtgt/ACS.EXAMPLE.COM@ACS.EXAMPLE.COM`.

4. Call a service:

   ```sh
   curl -s --negotiate -u : https://auth.acs.example.com/v2/whoami | jq
   ```

   Check: the response holds your Kerberos name and UUID.

`curl` must be built with GSS-API support, which is the case on macOS and in most Linux distributions. Negotiate works on the services that have a key for their external host name, which the reference lists under [Services that accept Keycloak JWTs](../../reference/authentication.md#services-that-accept-keycloak-jwts). The User Admin service is the exception, so use a token or Basic for it.

## Call a service with your password

Basic authentication sends your user name and password on every request, and each service checks them against the KDC. Use it when Keycloak is turned off, or for a quick test.

```sh
curl -s -u jane.smith https://auth.acs.example.com/v2/whoami | jq
```

`curl` asks for the password, which keeps it out of your shell history. A user name without `@` gets your realm added.

To avoid sending the password on every request, swap it for a service token. A service token works for 3 hours, and only on the service that issued it:

```sh
TOKEN=$(curl -s -u jane.smith -X POST https://auth.acs.example.com/token | jq -r .token)
curl -s -H "Authorization: Bearer $TOKEN" https://auth.acs.example.com/v2/whoami | jq
```

To call another service, get a token from that service's own `/token`.

> [!WARNING]
> Basic authentication as `admin`, or a Kerberos ticket for `admin`, bypasses every permission check on most services. Signing in as `admin` through Keycloak does not, because the services then identify the caller by UUID and apply the `Administrator` group's grants. Keep `admin` for setting up and recovering the install, and use a named user for daily work.

## Check API sign-in after an install or upgrade

Run these checks after you install ACS or upgrade it, or when token sign-in stops working. They need `kubectl` access to the ACS namespace for steps 2 and 3, and a user who holds `Read i3X objects` on at least one device for step 5.

1. Check that Keycloak answers and that the `acs-cli` client allows the device flow:

   ```sh
   curl -s https://openid.acs.example.com/realms/factory_plus/.well-known/openid-configuration | jq -r .issuer
   curl -s -X POST https://openid.acs.example.com/realms/factory_plus/protocol/openid-connect/auth/device \
       -d client_id=acs-cli -d scope=openid | jq 'has("device_code")'
   ```

   Check: the first command prints `https://openid.acs.example.com/realms/factory_plus` and the second prints `true`. If the second prints `false`, Keycloak refused the request for the `acs-cli` client, so look in the logs of the latest `service-setup-*` Job for the line `OpenID setup complete`:

   ```sh
   JOB=$(kubectl get jobs -n <namespace> --sort-by=.metadata.creationTimestamp -o name | grep service-setup | tail -1)
   kubectl logs -n <namespace> "$JOB" -c service-setup | grep -i openid
   ```

2. Check that every service has the Keycloak discovery URL set:

   ```sh
   for d in auth cluster-manager cmdescd configdb data-access directory-webapi files gateway-depot git i3x mqtt user-admin visualiser; do
     v=$(kubectl get deploy -n <namespace> "$d" \
       -o jsonpath='{.spec.template.spec.containers[*].env[?(@.name=="OIDC_DISCOVERY_URL")].value}' 2>/dev/null) \
       || v="(not deployed)"
     echo "$d: ${v:-<missing>}"
   done
   ```

   Check: every deployed service prints `https://openid.acs.example.com/realms/factory_plus/.well-known/openid-configuration`. Services you turned off in your values print `(not deployed)`.

3. Check that a service can reach Keycloak from inside the cluster. Services fetch Keycloak's keys from the external `openid.` address, so a cluster that cannot resolve that name refuses every token:

   ```sh
   kubectl logs -n <namespace> deploy/i3x --since=1h | grep -i "auth unavailable"
   ```

   Check: no output. If you see `Auth unavailable: OIDC discovery failed`, fix the cluster's DNS for `openid.acs.example.com`, or set `coredns.traefikRedirect.enabled: true` on a site without external DNS.

4. Get a token with the device flow, and decode it with the `jwt_payload` function from the same section ([Get a token with curl](#get-a-token-with-curl)):

   ```sh
   jwt_payload "$JWT" | jq '{iss, preferred_username, fp_principal_uuid, fp_permissions}'
   ```

   Check: `iss` is the realm URL, `preferred_username` is your Kerberos name and `fp_principal_uuid` is a UUID. `fp_permissions` is missing if you hold no permissions on the Wildcard target, which is normal for most users.

5. Call i3X without a token and then with one:

   ```sh
   curl -s https://i3x.acs.example.com/v1/info | jq .success
   curl -s -o /dev/null -w "%{http_code}\n" https://i3x.acs.example.com/v1/objects
   curl -s -H "Authorization: Bearer $JWT" https://i3x.acs.example.com/v1/objects | jq '.result | length'
   ```

   Check: the first prints `true` (`/v1/info` needs no sign-in), the second prints `401`, and the third prints the number of objects you may read. i3X answers `503` until it has loaded its object tree after a start, so wait and retry if you see that.

6. Check that permissions apply to you and not to the service. Repeat the last call with a token for a user who holds no i3X grant.

   Check: the call succeeds with `0` objects. A `401` would mean the token was refused, which is a sign-in fault, not a permissions one.

7. Check that the service identifies you by your principal UUID. While you repeat the call in step 5, watch the i3X log:

   ```sh
   kubectl logs -n <namespace> -f deploy/i3x | grep "Auth succeeded"
   ```

   Check: each request logs `Auth succeeded for [<your UUID>]`, which is the `fp_principal_uuid` from your token.

## Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| `401` on every request with a token | The header is wrong, or the token has expired | Send `Authorization: Bearer <token>` with the word `Bearer`. Check the expiry with `jwt_payload "$JWT" \| jq .exp` (the function is under [Get a token with curl](#get-a-token-with-curl)) and get a new token. |
| `401` with a token that has not expired | The token came from another Keycloak, or carries no `fp_principal_uuid` | Get the token from `openid.<baseUrl>` of the same install. Read the reason in the service log: `kubectl logs -n <namespace> deploy/<deployment> --tail=50 \| grep "Auth failed"`. |
| `503` "Authentication is temporarily unavailable" | The service cannot reach Keycloak | See step 3 of [Check API sign-in](#check-api-sign-in-after-an-install-or-upgrade). Kerberos and Basic keep working meanwhile. |
| `403`, or an empty list | You are signed in but lack a permission | Call `GET https://auth.acs.example.com/v2/whoami/acl` to see every permission you hold, then ask an administrator for the one you need. See [Manage users and permissions](manage-users-and-permissions.md). |
| A grant made in the last minute is missing from `fp_permissions` | Keycloak caches user lookups for 60 seconds, and the claim is set when the token is issued | Wait a minute and get a new token. Services do not read `fp_permissions`, so API calls see the new grant once the services' cached answers from Auth expire, within 300 seconds by default (`acs.cacheMaxAge`). |
| One service prints `<missing>` in step 2 | That deployment has no discovery URL | Check that `openid.enabled` is `true` and that the upgrade completed. Report it as a chart fault if it persists. |
| `kinit` hangs or says it cannot reach the KDC | The tools are trying UDP, or the KDC name does not resolve | Set `udp_preference_limit = 1`, and check that the `kdc` name in `krb5.conf` resolves to the ACS load balancer. |

## Limits

- Tokens cannot be revoked one by one. A token stays valid until it expires, even after you sign out.
- Services accept tokens only from this install's own Keycloak realm.
- The `acs-cli` client is for people and scripts. A web application should sign users in through its own Keycloak client, as [Connect a web application](connect-a-web-app.md) describes.

## Next steps

- [Postman collection](../../../postman/README.md): ready-made requests for most services.
- [Authentication reference](../../reference/authentication.md): every scheme, client, claim and port.
- [Manage users and permissions](manage-users-and-permissions.md): create users and grant them access.

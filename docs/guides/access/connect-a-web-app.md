# Connect a web application to ACS sign-in

This guide shows you how to let people sign in to your own web application with their ACS account, and how to decide what they may do in it from ACS permissions. It is for operators who run a web application, dashboard or internal tool beside ACS and want one set of accounts.

ACS runs Keycloak as an OpenID Connect (OIDC) provider at `openid.<baseUrl>`. You declare a client for your application in the ACS Helm values, and ACS creates the client in Keycloak, makes its secret and adds two Factory+ claims to every token: the user's principal UUID and the permissions they hold. Grafana is connected to ACS in this way, so you can compare your set-up with Grafana's at any step.

To call the ACS APIs as yourself from Postman or a script, follow [Call the ACS APIs](call-the-apis.md) instead, which needs no new client. [Connect JupyterHub](connect-jupyterhub.md) is a worked example of this guide for one application.

The examples use `acs.example.com` as the ACS base URL (`acs.baseUrl`), the default Keycloak realm `factory_plus` and a client called `myapp` served at `https://myapp.acs.example.com`.

## Before you begin

- ACS with `openid.enabled: true` (the default).
- An application that can sign users in with OIDC using the Authorization Code flow. Most web frameworks have a library for this.
- A DNS record and TLS certificate for the application's host name. The defaults below assume `myapp.acs.example.com`, which a wildcard record and certificate for `*.acs.example.com` already cover. An application on another host works too, with the overrides in step 1.
- Your ACS Helm values file, and `kubectl` access to the ACS namespace.

## How sign-in works

1. Your application sends the browser to the ACS sign-in page on `openid.acs.example.com`.
2. The person signs in with their ACS user name and password. Keycloak checks the password against the ACS Kerberos KDC.
3. Keycloak sends the browser back to your application's redirect URI with a code, and your application swaps the code (and its client secret) for tokens.
4. Your application reads the claims in the token and decides what the person may do.

| Claim | What your application uses it for |
|---|---|
| `preferred_username` | The person's Kerberos name, for example `jane.smith@ACS.EXAMPLE.COM`. Use it as the user name. ACS has no email field, so use it wherever your application wants an email address. |
| `fp_principal_uuid` | The person's Factory+ principal UUID, which stays the same if their name changes. |
| `fp_permissions` | The UUIDs of the permissions the person holds on the Wildcard target. Map these to your application's roles. The claim is missing, not empty, when the person holds none. |

## 1. Declare the client

Add an entry under `serviceSetup.config.openidClients` in your values file. The key is the client ID.

```yaml
serviceSetup:
  config:
    openidClients:
      myapp:
        enabled: true
        name: My Application
        redirectPath: /oauth2/callback
```

Helm merges maps, so this adds `myapp` and leaves the default clients (`grafana`, `visualiser`, `admin`, `acs-cli`) in place.

With these settings service setup makes a confidential client that allows the Authorization Code flow, with:

- root URL, home URL and allowed web origin `https://myapp.acs.example.com`
- redirect URI `https://myapp.acs.example.com/oauth2/callback`
- allowed post-logout redirects `https://myapp.acs.example.com` and `https://myapp.acs.example.com/*`

If your application is served somewhere else, set the full values instead. A list you set replaces the default for that field:

```yaml
      myapp:
        enabled: true
        name: My Application
        rootUrl: https://myapp.example.com
        baseUrl: https://myapp.example.com
        redirectUris:
          - https://myapp.example.com/oauth2/callback
        webOrigins:
          - https://myapp.example.com
        postLogoutRedirectUris:
          - https://myapp.example.com/*
```

For a single-page application that runs only in the browser, add `publicClient: true`. A public client has no secret, and ACS enforces PKCE (S256) on it instead. [Client settings](../../reference/authentication.md#client-settings) lists every key.

## 2. Apply the values

Run `helm upgrade` with your values file, using the command in [Upgrade ACS](../operate/upgrade.md) with the version you already run. `helm upgrade` returns before ACS has configured Keycloak, so wait for the new `service-setup-*` Job and read its log:

```sh
kubectl get jobs -n <namespace> | grep service-setup
kubectl logs -n <namespace> job/service-setup-<id> -c service-setup | grep -i "client myapp\|OpenID setup complete"
```

Check: the log shows `Creating client myapp` (or `Updating client myapp` on later runs) and `OpenID setup complete`.

## 3. Give the application its client secret

Helm generated a random secret for the client and stored it in the `keycloak-clients` Secret under the client ID. It stays the same across upgrades.

```sh
kubectl get secret keycloak-clients -n <namespace> -o jsonpath="{.data.myapp}" | base64 --decode
```

If the application runs in the same namespace, mount the key rather than copying it:

```yaml
# In the application's Pod spec
volumes:
  - name: oauth-secret
    secret:
      secretName: keycloak-clients
      items:
        - key: myapp
          path: client_secret
containers:
  - name: myapp
    volumeMounts:
      - name: oauth-secret
        mountPath: /etc/oauth
        readOnly: true
```

The application then reads `/etc/oauth/client_secret`. Grafana gets its secret in the same way, through `grafana.extraSecretMounts` in the ACS values.

## 4. Configure the application

Give your OIDC library these settings:

| Setting | Value |
|---|---|
| Issuer (discovery) | `https://openid.acs.example.com/realms/factory_plus` (the library adds `/.well-known/openid-configuration`) |
| Client ID | `myapp` |
| Client secret | from step 3 (none for a public client) |
| Redirect URI | `https://myapp.acs.example.com/oauth2/callback` |
| Scopes | `openid profile` |
| User name claim | `preferred_username` |

Use `http://` throughout if ACS runs with `acs.secure: false`. If your library cannot use discovery, the [endpoint list](../../reference/authentication.md#endpoints) gives each URL. To sign people out, send them to the logout endpoint with `client_id=myapp` and a `post_logout_redirect_uri` from the allowed list.

If your application runs inside the ACS cluster, its pods must be able to resolve `openid.acs.example.com`, because it calls the token endpoint at that address. On a site without external DNS, `coredns.traefikRedirect.enabled: true` does this.

Check: open your application, and it sends you to the ACS sign-in page. Sign in, and the application shows your Kerberos name.

## 5. Decide what each person may do

There are two ways to base your application's decisions on ACS permissions. Both keep the permissions in one place, so an administrator manages them in **Platform > Access Control** in the ACS Admin.

### Map permissions to roles

Use this when your application has a few fixed roles.

1. In the ACS Admin, open **Platform > ConfigDB**, go to the **Objects** tab and click **Create Object**.
2. Enter a **Name** such as `My Application admin`, choose **Permission** as the **Type**, and create it. Repeat for each role, for example `My Application user`.
3. Note the UUID of each new object. Your application's role mapping uses these.
4. Grant each person the permission for their role with **Wildcard** as the target. See [Grant a permission](manage-users-and-permissions.md#grant-a-permission). Grants on any other target do not appear in the token.
5. In your application, map the UUIDs in `fp_permissions` to roles. Treat a missing claim as an empty list.

Grafana does this with a JMESPath expression, which many OIDC applications accept for role mapping:

```text
contains(not_null(fp_permissions, `[]`)[*], '<admin permission UUID>') && 'Admin'
  || contains(not_null(fp_permissions, `[]`)[*], '<editor permission UUID>') && 'Editor'
  || 'Viewer'
```

The `not_null(...)` part handles users who hold no permissions. Without it, some JMESPath libraries return a stray value instead of falling through to the last choice.

If your application only promotes users from the token and never demotes them, turn on its strict role mapping setting (Grafana's is `role_attribute_strict`), so that a revoked permission takes effect at the next sign-in.

### Ask ACS each time

Use this when access depends on the object, for example which devices someone may see.

- Your application can call the ACS APIs with the person's access token, as `Authorization: Bearer <token>`. ACS services accept tokens issued to any client in the realm, so each service applies that person's own grants. Note that ACS cannot limit such a token to some services and not others.
- Your application can read a person's permissions from the Auth service with `GET https://auth.acs.example.com/v2/acl/<principal UUID>`, using its own credentials. Reading another principal's permissions needs the Auth `ReadACL` permission. Cache the answer for as long as your application can tolerate a stale grant.

## Troubleshooting

| Symptom | Cause | What to do |
|---|---|---|
| Keycloak says "Invalid parameter: redirect_uri" | The redirect URI the application sends is not in the client's list | Make `redirectPath` match what the application sends, or set `redirectUris` to the exact URI, then run `helm upgrade` again. |
| Sign-in works but `fp_permissions` is missing | The person holds no permission on Wildcard | Grant the permission with **Wildcard** as the target. Wait up to 60 seconds, because Keycloak caches user details for that long, then sign in again. |
| The application gives everyone the lowest role | The role mapping does not match the claim | Decode a token with the `jwt_payload` function in [Call the ACS APIs](call-the-apis.md#get-a-token-with-curl) and compare `fp_permissions` with the UUIDs in the mapping. |
| The application asks for an email address or fails fetching one | ACS users have no email field | Point the application's email setting at `preferred_username`, as Grafana's `email_attribute_path` does. |
| Keycloak logs `ReadOnlyException` at sign-in | The application or a Keycloak setting tried to update the user's profile | ACS users are read-only in Keycloak. Turn off any profile update step in the application. |
| The token call fails from inside the cluster | The pod cannot resolve `openid.acs.example.com` | Fix the cluster's DNS, or set `coredns.traefikRedirect.enabled: true`. |

Service setup overwrites the client on every install and upgrade, so change the Helm values rather than editing the client in Keycloak's console.

## Next steps

- [Connect JupyterHub](connect-jupyterhub.md): this guide applied to JupyterHub, with a complete values file.
- [Authentication reference](../../reference/authentication.md): every client setting, claim and endpoint.
- [Manage users and permissions](manage-users-and-permissions.md): grant the permissions your application reads.

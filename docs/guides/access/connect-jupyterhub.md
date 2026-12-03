# Connect JupyterHub to ACS sign-in

This guide shows you how to run JupyterHub beside ACS so that people sign in with their ACS account, and how to control who may use the hub, and who administers it, with ACS permissions. It is for operators who already have ACS running and want to offer notebooks to its users.

It applies [Connect a web application](connect-a-web-app.md) to one application. JupyterHub runs from its own Helm chart (Zero to JupyterHub), and nothing in ACS changes apart from one Keycloak client. Read that guide first if you want to know why each step is there.

The examples use `acs.example.com` as the ACS base URL, the default Keycloak realm `factory_plus`, and plain `http://` URLs. If your ACS install has `acs.secure: true`, use `https://` in every URL and give the hub's Ingress the TLS settings your site uses.

## Before you begin

- ACS with `openid.enabled: true` (the default), and `kubectl` and `helm` access to the cluster.
- A DNS record for `jupyterhub.acs.example.com` that points at the ACS load balancer. A wildcard record for `*.acs.example.com` already covers it.
- The values below are for version 4.0.0 of the JupyterHub chart. For another version, check its settings against the [Zero to JupyterHub documentation](https://z2jh.jupyter.org/).

## 1. Add a Keycloak client for the hub

Add a `jupyterhub` entry to `serviceSetup.config.openidClients` in your ACS values. JupyterHub's OAuth callback path is `/hub/oauth_callback`.

```yaml
serviceSetup:
  config:
    openidClients:
      jupyterhub:
        enabled: true
        name: JupyterHub
        redirectPath: /hub/oauth_callback
```

Run `helm upgrade` for ACS with your values file (see [Upgrade ACS](../operate/upgrade.md)) and wait for the new `service-setup-*` Job to complete. Service setup creates a confidential client called `jupyterhub` in the `factory_plus` realm, with redirect URI `http://jupyterhub.acs.example.com/hub/oauth_callback`, and adds the Factory+ claim mappers to it. Helm adds a random client secret to the `keycloak-clients` Secret under the key `jupyterhub`.

Read the secret for step 4. Replace `<namespace>` with your ACS namespace:

```sh
kubectl get secret keycloak-clients -n <namespace> -o jsonpath="{.data.jupyterhub}" | base64 --decode
```

Check: the command prints a 32-character secret.

## 2. Make two permissions for the hub

JupyterHub decides who may use the hub, and who administers it, from group names in the sign-in token. Here those groups are the UUIDs of two ACS permissions.

1. In the ACS Admin, open **Platform > ConfigDB**, go to the **Objects** tab and click **Create Object**.
2. Enter the **Name** `JupyterHub admin`, choose **Permission** as the **Type**, and create it.
3. Repeat with the name `JupyterHub user`.
4. Note the UUID of each object.

Check: both objects appear in **Platform > Access Control** on the **Permissions** tab.

## 3. Grant the permissions

Grant `JupyterHub admin` to each person who administers the hub, and `JupyterHub user` to everyone else who may use it, with **Wildcard** as the target. See [Grant a permission](manage-users-and-permissions.md#grant-a-permission). Only grants on Wildcard appear in the token.

To manage this for many people, grant the permission to a group once and add people to the group.

## 4. Write the JupyterHub values

Save this as `jupyterhub-values.yaml`, and replace `<client secret>` and the two permission UUIDs:

```yaml
hub:
  config:
    JupyterHub:
      authenticator_class: generic-oauth
    GenericOAuthenticator:
      client_id: jupyterhub
      client_secret: "<client secret>"
      oauth_callback_url: "http://jupyterhub.acs.example.com/hub/oauth_callback"
      authorize_url: "http://openid.acs.example.com/realms/factory_plus/protocol/openid-connect/auth"
      token_url: "http://openid.acs.example.com/realms/factory_plus/protocol/openid-connect/token"
      userdata_url: "http://openid.acs.example.com/realms/factory_plus/protocol/openid-connect/userinfo"
      logout_redirect_url: "http://openid.acs.example.com/realms/factory_plus/protocol/openid-connect/logout"
      scope: [openid, profile]
      # The Kerberos name is the user name.
      username_claim: preferred_username
      # Use the ACS permissions in the token as JupyterHub groups.
      manage_groups: true
      auth_state_groups_key: oauth_user.fp_permissions
      admin_groups:
        - "<JupyterHub admin permission UUID>"
      allowed_groups:
        - "<JupyterHub admin permission UUID>"
        - "<JupyterHub user permission UUID>"

proxy:
  service:
    # Reach the hub through the ACS ingress, not a load balancer of its own.
    type: ClusterIP

singleuser:
  image:
    name: jupyter/minimal-notebook
    tag: latest
  storage:
    capacity: 1Gi

ingress:
  enabled: true
  hosts:
    - "jupyterhub.acs.example.com"
  ingressClassName: acs-traefik
```

Three settings need care:

- **`ingressClassName`** must be the ACS Traefik ingress class. It is `acs-traefik` when the ACS Helm release is named `acs`. Check with `kubectl get ingressclass`. With the wrong class the Ingress is created but ignored, and the hub answers `404`.
- **`auth_state_groups_key`** reads the groups from the token. Recent versions of JupyterHub's OAuthenticator replaced the older `claim_groups_key`, and with the old key the groups list is empty, so every sign-in is refused.
- **`manage_groups: true`** is needed alongside `admin_groups`, or the hub does not start.

The `singleuser` image is small so that the first notebook starts quickly. Choose your own image for real work.

The client secret sits in this file in plain text. Keep the file out of version control, or put the secret in a Kubernetes Secret in the JupyterHub namespace and point the chart at it.

## 5. Install JupyterHub

```sh
helm repo add jupyterhub https://hub.jupyter.org/helm-chart/
helm repo update
helm upgrade --install jupyterhub jupyterhub/jupyterhub \
  --namespace jupyterhub --create-namespace \
  --version 4.0.0 \
  -f jupyterhub-values.yaml
kubectl -n jupyterhub rollout status deploy/hub --timeout=120s
```

Check: the `hub` and `proxy` pods show `1/1 Running` in `kubectl -n jupyterhub get pods`. If `hub` restarts in a loop, its log names the setting it rejected:

```sh
kubectl -n jupyterhub logs deploy/hub
```

## 6. Sign in

Open `http://jupyterhub.acs.example.com/` and sign in on the ACS sign-in page with an ACS user name and password.

Check:

- A person with `JupyterHub admin` lands in JupyterLab and can open the hub's admin panel.
- A person with only `JupyterHub user` lands in JupyterLab without the admin panel.
- A person with neither sees a page saying they are not authorized to use the hub.

## Change who has access

Grant or revoke the permissions in **Platform > Access Control**. Keycloak caches each user's details for 60 seconds, and the hub reads the groups when the person signs in, so the change applies at the person's next sign-in after that minute. You do not need to restart Keycloak or the hub.

## Next steps

- [Connect a web application](connect-a-web-app.md): the general steps, for other applications.
- [Call the ACS APIs](call-the-apis.md): read ACS data from a notebook with a token or a Kerberos ticket.
- [Authentication reference](../../reference/authentication.md): token claims and client settings.

# ACS Keycloak

`acs-keycloak` builds the Keycloak image that ACS uses for browser sign-in, with the Factory+ user storage provider and the ACS login theme built in. This README is for contributors who change the image, and for operators who want to run their own Keycloak image in its place.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | Dockerfile |
| Image | `ghcr.io/amrc-factoryplus/acs-keycloak` |
| Helm values key | `openid` in `deploy/values.yaml` |

## What the ACS Keycloak image does

Keycloak is the OpenID Connect provider for the Admin, Grafana, the Visualiser and other browser front ends. The chart runs it as the `openid` Deployment (`deploy/templates/openid/openid.yaml`) at `openid.<acs.baseUrl>`, with the realm `factory_plus` (`openid.realm`). Service setup configures the realm, its clients and the user federation on every install and upgrade (`acs-service-setup/lib/openid.js`). [Access control](../docs/concepts/access-control.md) explains how sign-in fits with Kerberos and the Auth service.

The image is `quay.io/keycloak/keycloak` (version 26.7.2, the `keycloak_version` build argument) with three additions:

- The [Factory+ user storage provider](../acs-keycloak-spi/README.md) jar in `/opt/keycloak/providers/`. It makes Keycloak take its users from the Auth service and check passwords against the ACS KDC.
- The `factory-plus` login theme in `/opt/keycloak/themes/factory-plus`, which gives the sign-in, sign-out and error pages the ACS look. Service setup selects it on the realm from `openid.loginTheme`, and an empty value keeps Keycloak's own theme.
- Keycloak's build step, already run with `kc.sh build --db=postgres --health-enabled=true`.

The build step is why the image exists. The chart starts Keycloak with `start --optimized`, which skips the build, so a pod starts without rebuilding the server first. Building the provider into the image, rather than copying the jar in at start, also means the provider's version always matches the rest of the ACS release.

## Configuration

| Value | Default | Meaning |
|---|---|---|
| `openid.enabled` | `true` | Deploy Keycloak |
| `openid.image.repository` | `acs-keycloak` | The image. The chart puts the registry in front (`acs.defaultRegistry` unless `openid.image.registry` is set) and adds the tag (`openid.image.tag`, then `acs.defaultTag`, then the chart version) |
| `openid.realm` | `factory_plus` | The realm service setup creates |
| `openid.loginTheme` | `factory-plus` | The login theme set on the realm |

The [Authentication reference](../docs/reference/authentication.md#keycloak) lists the other `openid` values.

### Running your own image

If you replace the image, build it `FROM` this one, so that it keeps the provider, the theme and the build step. If you build from upstream Keycloak instead, run the same `kc.sh build --db=postgres --health-enabled=true` in your Dockerfile, because the chart passes `start --optimized` and Keycloak does not rebuild itself. Without the provider jar the `factoryplus` user federation does not load and ACS users cannot sign in.

## Develop

The `Dockerfile` has two stages. The first, a Maven image, installs `lib/java-base-pom` and `lib/java-service-client` into its local Maven cache and packages the provider from `acs-keycloak-spi`. The second copies the jar and the theme into the Keycloak image and runs the build step.

To build and push the image, run `make` in this folder (see [`mk/README.md`](../mk/README.md)). The `Makefile` adds a second build context, `spi=../acs-keycloak-spi`, to the usual `lib=../lib`. CI builds the image in the `build-keycloak` job of `.github/workflows/publish.yml` with the same two contexts.

To change the theme, edit the files under `themes/factory-plus/login/`. Its strings are in `messages/messages_en.properties` and its styles in `resources/css/styles.css`.

## Test

The image build skips the provider's tests. Run them in [`acs-keycloak-spi`](../acs-keycloak-spi/README.md#test). After a change to the image, install the chart on a test cluster and check that you can sign in to the Admin.

## Related

- [`acs-keycloak-spi`](../acs-keycloak-spi/README.md): the user storage provider built into this image
- [Connect a web app](../docs/guides/access/connect-a-web-app.md): add an OpenID Connect client for your own application
- [Authentication reference](../docs/reference/authentication.md)

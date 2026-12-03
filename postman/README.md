# Factory+ Postman collection

This folder holds a Postman collection of requests for the ACS HTTP APIs, set up to sign you in through the install's Keycloak. It is for operators and developers who want to try or test the APIs by hand.

The collection has 128 requests in these folders, under `postman/collections/Factory+/` in this folder (`postman/postman/collections/Factory+/` from the repository root):

| Folder | Requests | Covers |
|---|---|---|
| `info` | 8 | `GET /ping` on each service, and i3X's `GET /v1/info` |
| `auth` | 25 | The Auth service: the `/v2` API, the older `/authz` routes, `/load` and `/token` |
| `configdb` | 28 | ConfigDB: the `/v2` API (objects, classes, configs) and the `/v1` routes |
| `directory` | 27 | Directory: devices, addresses, schemas, service advertisements, alerts and links |
| `cmdesc` | 2 | Command Escalation by node or device address |
| `files` | 4 | The Files service |
| `git` | 4 | Git server status and storage. Use `git` itself to clone and push. |
| `cluster-manager` | 7 | The Cluster Manager at `clusters.<baseUrl>` |
| `i3x` | 23 | i3X 1.0: namespaces, types, objects and subscriptions |

There are no requests yet for Data Access, Gateway Depot, User Admin or the MetaDB. Services such as the historians and Edge Agents speak only MQTT and have no HTTP API.

## Before you begin

- An ACS install at v6.0.0 or later, with `openid.enabled: true` (the default). Earlier releases do not accept Keycloak tokens.
- A Factory+ user name and password on that install. See [Manage users and permissions](../docs/guides/access/manage-users-and-permissions.md).
- Postman.

## Open the collection

The collection is stored in Postman's file format for collections kept in a Git repository: one YAML file per request, with the collection settings in `postman/collections/Factory+/.resources/definition.yaml`. There is no single JSON file to import. Open it with Postman's support for working from a local copy of a repository, pointed at your clone of this repository.

## Point it at your install

1. Open the collection's **Variables**.
2. Set `scheme` to `https`, or `http` if your install has `acs.secure: false`.
3. Set `domain` to your install's base URL (`acs.baseUrl`), for example `acs.example.com`.
4. Save.

Every request URL is built as `{{scheme}}://<service>.{{domain}}<path>`, so nothing else needs to change. To switch to another install, change `domain` and get a new token.

The Keycloak realm `factory_plus` is written into the collection's sign-in URLs. If your install sets a different `openid.realm`, change the realm in the collection's **Authorization** settings too.

## Get a token

The collection signs in at collection level with OAuth 2.0 (Authorization Code with PKCE) through the `acs-cli` Keycloak client, which ACS creates on every install.

1. Open the collection's **Authorization** settings and click **Get New Access Token**.
2. Sign in on the ACS sign-in page that opens, with your user name and password.
3. Click **Use Token**.

Check: open `info` > `auth ping` and send it. The response is `200`.

Every request inherits the collection's token, so open a request and send it. Fill in placeholders such as `:uuid` in the request's path variables rather than editing the URL. Access tokens last 5 minutes by default, and Postman renews them with the refresh token while your Keycloak session lasts.

`GET /ping` needs a token like any other route. Only `i3x info` is sent with no authorization, because i3X serves `/v1/info` without sign-in.

[Call the ACS APIs](../docs/guides/access/call-the-apis.md) explains the same sign-in for `curl` and scripts, and lists the token settings if you want to set up a request of your own.

## Known gaps

- Six requests in the `i3x` folder use single-object routes, such as `GET /v1/objects/:elementId`, that i3X 1.0 does not serve. They return `404`. Use the bulk routes instead, for example `POST /v1/objects/list` and `POST /v1/objects/value`.
- The collection does not cover Data Access, Gateway Depot, User Admin or the MetaDB.

## Change the collection

Edits you make in Postman, while it works from your clone of this repository, become changes to the YAML files, which you commit like any other change. Please keep:

- OAuth 2.0 at collection level, rather than on each request.
- The `{{scheme}}://<service>.{{domain}}<path>` URL pattern.
- `acs.example.com` as the stored value of `domain`, so that the repository never points at a real install.

## Related

- [Call the ACS APIs](../docs/guides/access/call-the-apis.md)
- [Authentication reference](../docs/reference/authentication.md)

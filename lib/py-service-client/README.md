# Factory+ service client (Python)

`amrc.factoryplus.service_client` is a Python client for the Factory+ services that ACS runs. It finds each service through the Directory, signs in with Kerberos or a password, and wraps the parts of the Auth, ConfigDB, Directory and Cluster Manager APIs that the Python services in ACS need.

| | |
|---|---|
| Type | Library |
| Status | Stable |
| Language | Python 3.11 or later |
| Package | `amrc.factoryplus.service_client` |
| Published | Not published. Install it from this repository. |

`acs-user-admin` and `acs-krb-keys-operator` use it. It was taken out of `acs-krb-keys-operator` so that both could share it, and it covers less than the [JavaScript service client](../js-service-client/README.md), which is the main client library. Add to it what a Python service needs.

## Install

The package is not on PyPI. In this repository, depend on it by path, as `acs-user-admin/pyproject.toml` does:

```toml
[tool.poetry.dependencies]
"amrc.factoryplus.service_client" = { path = "../lib/py-service-client", develop = true }
```

The Dockerfiles of `acs-user-admin` and `acs-krb-keys-operator` copy the library into the image from the `lib` build context and install it with pip from `requirements.txt`.

It depends on `requests`, `requests-cache` and `requests-kerberos`.

## Usage

This prints the name of every device in ConfigDB:

```python
import os

from amrc.factoryplus import uuids
from amrc.factoryplus.service_client import ServiceClient

fplus = ServiceClient(env=os.environ)

for uuid in fplus.configdb.class_members(uuids.Class.Device):
    info = fplus.configdb.get_config(uuids.App.Info, uuid)
    print(uuid, info and info.get("name"))
```

Run it with `DIRECTORY_URL` set to the Directory of your install, for example `https://directory.acs.example.com`, and either `SERVICE_USERNAME` and `SERVICE_PASSWORD` or a Kerberos ticket from `kinit`.

## Options

Pass options as keyword arguments, or pass `env=os.environ` to read them from the environment. Options passed by name and read from the environment are merged, and the environment wins where both are set.

| Option | Environment variable | Meaning |
|---|---|---|
| `directory_url` | `DIRECTORY_URL` | URL of the Directory. Required, unless you set the URL of every service you use. |
| `username`, `password` | `SERVICE_USERNAME`, `SERVICE_PASSWORD` | User name and password for Basic sign-in. Without a user name the client uses Kerberos (Negotiate), from the default credentials cache or the one `KRB5CCNAME` names. |
| `configdb_url`, `authn_url`, `mqtt_url` | `CONFIGDB_URL`, `AUTHN_URL`, `MQTT_URL` | Fixed URLs for ConfigDB, the Auth service and the MQTT broker, used instead of asking the Directory. |
| `root_principal` | `ROOT_PRINCIPAL` | Read from the environment and kept in the options. Nothing in the library uses it. |
| | `VERBOSE` | Any value that is not empty sets the library's logger to `DEBUG`. |

The client signs in to each service once, at its `/token` route, and sends the token it gets back on later requests. It asks for a new token when a service answers 401.

## API

`ServiceClient` creates each service interface the first time you use it:

| Property | What it does |
|---|---|
| `fplus.configdb` | Config entries (`get_config`, `put_config`, `patch_config`, `delete_config`), objects (`create_object`) and classes (`class_members`, `class_subclasses`, `class_has_member`, `class_add_member`, `class_remove_member` and the same for subclasses and direct relations). |
| `fplus.auth` | Permission checks (`check_acl`, `fetch_acl`) and identities (`get_principal`, `find_principal`, `add_identity`, `delete_identity`). |
| `fplus.directory` | Service URLs (`get_service_urls`, `register_service_url`). |
| `fplus.discovery` | Looks up and overrides service URLs (`service_url`, `set_service_url`). |
| `fplus.edge_deployment` | Seals and deletes Kubernetes secrets for an edge cluster through the Cluster Manager (`seal_secret`, `delete_secret`). |
| `fplus.http` | The signed-in HTTP client the others use. `fplus.http.fetch(service=..., url=..., method=...)` calls any Factory+ service by its UUID and returns a `requests` response. |

`amrc.factoryplus.uuids` holds the well-known UUIDs the library uses, as `uuid.UUID` values grouped into `App`, `Class`, `Schema` and `Service`, with `FactoryPlus` and `Null` at the top level. Methods raise `ServiceError` (with `service` and `status` attributes) when a service answers with a status the method does not expect. `ServiceError.catch(codes, action)` runs `action` and returns `None` instead of raising for the listed status codes.

## Develop

The code is in `src/amrc/factoryplus/service_client/`, with one module per service, and the UUIDs are in `src/amrc/factoryplus/uuids.py`. Keep the module style of the files around your change.

## Test

```sh
poetry install
poetry run pytest
```

The tests in `tests/` use `pytest` with mocks and need no cluster. No CI workflow runs them.

## Related

- [Factory+ service client (JavaScript)](../js-service-client/README.md): the main client library, with the full set of services.
- [Call the ACS APIs](../../docs/guides/access/call-the-apis.md): signing in from a workstation.
- [Shared libraries](../../docs/development/libraries.md): the other libraries in `lib/`.

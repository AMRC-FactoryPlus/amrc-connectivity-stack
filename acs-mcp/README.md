# ACS MCP server

`acs-mcp` is a [Model Context Protocol](https://modelcontextprotocol.io/) server that lets an AI assistant read from an ACS install's ConfigDB, Auth service, Directory and InfluxDB. This README is for anyone who wants to run it or take over its upkeep. It is not maintained, and the maintainers call the [Factory+ HTTP APIs](../docs/guides/access/call-the-apis.md) directly instead.

| | |
|---|---|
| Type | Tool |
| Status | Unmaintained |
| Language | TypeScript (Node.js 18 or later) |
| Image | None. Published once to npm as `@amrc-factoryplus/mcp` 1.0.0 |
| Helm values key | None |

## What the MCP server does

The server runs on your own computer, started by an MCP client such as Claude Desktop or Cursor, and talks to the client over standard input and output. It signs in to ACS with a username and password, finds the services through the Directory, and offers the client the read-only tools listed under [Interfaces](#interfaces).

It is not part of the ACS chart or the ACS release. The root `Makefile` and the CI workflows do not build it, and it uses the npm release of `@amrc-factoryplus/service-client` (`^1.6.0`), not the copy in `lib/js-service-client`, so it does not pick up library changes made in this repository.

## Configuration

| Variable | Required | Meaning |
|---|---|---|
| `DIRECTORY_URL` | Yes | The Directory URL, for example `https://directory.acs.example.com`. The server exits if it is not set |
| `SERVICE_USERNAME` | Yes, for a password sign-in | The Kerberos principal to sign in as |
| `SERVICE_PASSWORD` | Yes, for a password sign-in | Its password |
| `INFLUX_URL` | For the InfluxDB tools | The InfluxDB URL |
| `INFLUX_TOKEN` | For the InfluxDB tools | An InfluxDB API token |
| `INFLUX_ORG` | For the InfluxDB tools | The InfluxDB organisation |
| `INFLUX_BUCKET` | No | The bucket the InfluxDB tools use when none is given. Default `default` |

Without `INFLUX_URL`, `INFLUX_TOKEN` and `INFLUX_ORG`, the InfluxDB tools answer with a message that InfluxDB is not configured.

> [!WARNING]
> An MCP client keeps these values in plain text in its configuration file. Use an account that can only read what the assistant needs, never `admin`, and keep the InfluxDB token read-only.

### Add the server to an MCP client

MCP clients start the server with a minimal environment, so give the full path to `npx` and a `PATH` that contains your Node.js `bin` folder. `which npx` shows the path.

```json
{
    "mcpServers": {
        "acs": {
            "command": "/usr/local/bin/npx",
            "args": ["-y", "@amrc-factoryplus/mcp"],
            "env": {
                "PATH": "/usr/local/bin:/usr/bin:/bin",
                "DIRECTORY_URL": "https://directory.acs.example.com",
                "SERVICE_USERNAME": "my-read-only-account",
                "SERVICE_PASSWORD": "<password>"
            }
        }
    }
}
```

To run a local build instead, set `command` to your `node` and `args` to the full path of `acs-mcp/dist/index.js`.

## Interfaces

The ConfigDB, Auth and Directory tools only read. `influx_query` runs whatever Flux query it is given, so the InfluxDB token decides what it can do.

| Group | Tools |
|---|---|
| ConfigDB | `list_apps`, `get_config`, `list_configs`, `search_configs`, `get_class_members`, `get_class_subclasses`, `get_object_info` |
| Auth | `list_principals`, `find_principal`, `check_acl`, `list_grants`, `get_grant`, `find_grants`, `whoami` |
| Directory | `get_device_info`, `get_device_address`, `get_service_info`, `get_service_url` |
| Documentation | `search_docs`, `list_docs`, `read_doc`, `search_portal`, `read_portal_page` |
| InfluxDB | `influx_query`, `influx_list_buckets`, `influx_list_measurements`, `influx_get_latest`, `influx_get_history`, `influx_list_tag_values` |

The documentation tools read the `docs` folder of this repository's `main` branch through the GitHub API, and the Factory+ framework site at `factoryplus.app.amrc.co.uk`. The InfluxDB tools expect the tags and measurement names that the ACS historian writes, which [Data and the UNS](../docs/concepts/data-and-the-uns.md) describes.

## Develop

The entry point is `src/index.ts`, and each tool group is a file in `src/tools/`.

```bash
cd acs-mcp
npm install
npm run build    # compiles to dist/
npm run start    # runs dist/index.js
```

The MCP client runs the compiled `dist/index.js`, so build again after every change.

## Test

There are no automated tests. To check a change, point an MCP client at your local build and call each tool you changed against a test install.

## Related

- [Call the APIs](../docs/guides/access/call-the-apis.md): read the same data with `curl` and a Kerberos ticket
- [Components](../docs/reference/components.md): the status of every component

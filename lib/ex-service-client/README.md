# Factory+ service client (Elixir)

`FPlus` is the Factory+ service client for Elixir services in ACS. The client signs in with Kerberos, connects to the MQTT broker and calls the HTTP services.

| | |
|---|---|
| Type | Library |
| Status | Stable |
| Language | Elixir 1.20 on OTP 29 |
| Package | Mix project `:fplus`, module `FPlus` |
| Published | Not published to Hex. Use it from this repository by path or by git. |

`acs-ingest` uses the client. A service in this repository depends on the client by path:

```elixir
{:fplus, path: "../lib/ex-service-client"}
```

The path dependency also brings in the [Sparkplug library](../ex-sparkplug/README.md), which decodes the payloads the client receives, and the [kerlberos fork](../erl-kerlberos/FORK.md), the Kerberos library with the patches ACS carries.

An application outside this repository takes all three from git. The
client refers to the Sparkplug library and kerlberos by relative paths
that don't exist in the application's checkout, so declare the two
alongside the client with `override: true`, at the same ref:

```elixir
@acs "https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack.git"
@ref "..."   # a tag or commit

{:fplus, git: @acs, ref: @ref, sparse: "lib/ex-service-client"},
{:sparkplug_b, git: @acs, ref: @ref, sparse: "lib/ex-sparkplug", override: true},
{:kerlberos, git: @acs, ref: @ref, sparse: "lib/erl-kerlberos", manager: :rebar3, override: true}
```

## Use the client

Add the whole client to the application's supervision tree, reading its
options from the environment ACS pods are given (`DIRECTORY_URL`,
`CLIENT_KEYTAB`, and `KRB5_CONFIG` for the KDC):

```elixir
children = [
  {FPlus, [name: MyApp.FPlus] ++ FPlus.opts_from_env()}
]

:ok = FPlus.MQTT.subscribe(FPlus.mqtt(MyApp.FPlus), "spBv1.0/#")
:ok = FPlus.CmdEsc.rebirth(FPlus.http(MyApp.FPlus), %{group: "Site_1", node: "Edge_1"})
```

The `FPlus` child starts `FPlus.Credentials`, `FPlus.HTTP` and
`FPlus.MQTT`. The principal comes from the keytab. The client finds the
MQTT broker through the Directory unless `MQTT_URL` is set, and
`CONFIGDB_URL` and `AUTHN_URL` override the Directory in the same way.
Setting `mqtt: false` leaves MQTT out. Each part can also be started
on its own, as the sections below show.

## Design

- An application adds the client to its own supervision tree, rather
  than the client starting processes of its own.
- Processes hold only the state that must outlive a single call:
  Kerberos credentials, the MQTT connection, and caches of tokens and
  service URLs. There is no process per Factory+ service.
- Calls to a service are plain functions in a module per service, which
  run in the caller's process. They are named after the JS client's
  methods.

## What the client covers

- Credentials (`FPlus.Credentials`): Kerberos login from a keytab
  or a password, renewal before the TGT expires, service-ticket caching,
  and the GSS-API tokens that authenticate to a service.
- MQTT (`FPlus.MQTT`): an MQTT 5 connection to the broker,
  authenticated with Kerberos, with subscriptions that survive
  reconnects.
- HTTP (`FPlus.HTTP`): requests to Factory+ services, with service
  discovery through the Directory and bearer tokens from Kerberos, plus
  `FPlus.Directory` and `FPlus.CmdEsc` (rebirth requests).
- The whole client (`FPlus`): one child spec, with options from the
  environment.

## Credentials

```elixir
children = [
  {FPlus.Credentials,
   name: MyApp.Credentials,
   principal: "sv1warehouse@ACS.LOCALHOST",
   keytab: "/keytabs/client"}
]

{:ok, token, context} = FPlus.Credentials.initiate(MyApp.Credentials, "mqtt", "mqtt.acs.localhost")
# Send the token to the service; check its reply with verify/2.
:ok = FPlus.Credentials.verify(context, reply)
```

The `FPlus.Credentials` process logs in after it starts, so a KDC that
is down doesn't stop the application starting. Until the process has
logged in, `initiate/4` returns `{:error, :unavailable}`. Each token can
be used once, so make a new one for every connection attempt.

Without the `:kdc` option, kerlberos finds the KDC from `KRB5_CONFIG`
(as ACS pods set it) or `/etc/krb5.conf`. Like MIT Kerberos, kerlberos
asks DNS only when those files name no KDC. When `udp_preference_limit`
says to, as ACS's `krb5.conf` does, kerlberos sends to the KDC by TCP
first. Both behaviours are patches in the fork, and the fork's
[FORK.md](../erl-kerlberos/FORK.md) lists them.

## MQTT

```elixir
children = [
  {FPlus.Credentials, name: MyApp.Credentials, ...},
  {FPlus.MQTT,
   name: MyApp.MQTT,
   credentials: MyApp.Credentials,
   url: "mqtt://mqtt.acs.localhost:1883"}
]

:ok = FPlus.MQTT.subscribe(MyApp.MQTT, "spBv1.0/#")

receive do
  {:fplus_mqtt, topic, payload, _properties} ->
    {:ok, payload} = SparkplugB.decode(payload, timestamp_unit: :auto)
end
```

`FPlus.MQTT` connects after the process starts. Each attempt
authenticates with a fresh token and checks the broker's reply before
the connection is used, and the process retries failed attempts and
dropped connections with backoff.

Subscriptions are held in a registry owned by the
subscribing processes, so they are made again on every reconnect and end
when the subscriber exits. Messages are delivered at QoS 0. Publishing is
QoS 0 only for now, and subscriptions aren't removed from the broker
when their last subscriber exits.

The connection sets emqtt's log level to `:info`, because at debug level
emqtt logs whole packets, including the Kerberos token in CONNECT.

## HTTP

```elixir
children = [
  {FPlus.Credentials, name: MyApp.Credentials, ...},
  {FPlus.HTTP,
   name: MyApp.HTTP,
   credentials: MyApp.Credentials,
   directory_url: "http://directory.acs.localhost"}
]

{:ok, url} = FPlus.Directory.get_service_url(MyApp.HTTP, FPlus.Service.configdb())
:ok = FPlus.CmdEsc.rebirth(MyApp.HTTP, %{group: "Site_1", node: "Edge_1"})

{:ok, %{status: 200, body: body}} =
  FPlus.HTTP.request(MyApp.HTTP, FPlus.Service.configdb(), :get, "v1/app")
```

`FPlus.HTTP.request/5` finds the service through the Directory and
gets a bearer token from the service's `/token` endpoint. The function
then makes the request in the calling process and decodes JSON
responses. The token exchange authenticates with Kerberos (`Negotiate`)
and checks the service's reply.

The client caches service URLs and tokens, and fetches each one only
once at a time however many callers ask. When a service refuses a
token, the client replaces the token and retries the request once.
Requests go through a Finch pool.

## Building

- Kerberos comes from the in-tree kerlberos fork
  (`lib/erl-kerlberos`), which Mix builds with rebar3. Install rebar3
  for Mix once with `mix local.rebar`.
- MQTT comes from emqtt. emqtt lists `quicer`, a QUIC library built
  from Microsoft's msquic with cmake, as a hard dependency, though emqtt
  only uses `quicer` for MQTT over QUIC. `mix.exs` sets `BUILD_WITHOUT_QUIC` and
  stubs `quicer`, so building needs no cmake. Services that depend on
  this project get the same automatically.
- Known advisory: emqtt pulls in `cowlib` 2.21.0 and `gun` 2.7.0,
  which have CVE-2026-43966 (medium, HTTP response splitting). emqtt
  only uses the two for MQTT over WebSocket, which this client does not
  use. Update `cowlib` and `gun` when a fixed release appears.

## Development

```sh
mix deps.get
mix test
mix format --check-formatted
mix credo
```

Tests tagged `:acs_local` need a running ACS install on the same
machine, so they are excluded by default. These tests log in as
`admin` with its password and as `sv1warehouse` from its keytab, then
authenticate to the broker and receive the cluster's Sparkplug traffic.

`sv1warehouse` is the Sparkplug historian's principal, so its
`KerberosKey` and keytab exist only while `historians.sparkplug.enabled`
is on. The chart turns the Sparkplug historian on by default. The tests expect the install to have these settings:

- Base domain `acs.localhost` and realm `ACS.LOCALHOST`, with the
  Directory at `http://directory.acs.localhost/`.
- The KDC reachable on `127.0.0.1` port 88 and the MQTT broker on
  `127.0.0.1` port 1883.
- An edge node `LOCAL-Central/Test_Node` with a device called
  `Test Device`, for the rebirth tests.

Get the keytab and the password from the cluster's secrets, then run
the tests. Replace `factory-plus` with the namespace ACS is installed in:

```sh
umask 077
kubectl get secret krb5-keytabs -n factory-plus \
    -o jsonpath='{.data.sv1warehouse}' | base64 -d > /tmp/sv1warehouse.keytab
ACS_LOCAL_PASSWORD="$(kubectl get secret admin-password -n factory-plus \
    -o jsonpath='{.data.password}' | base64 -d)" \
ACS_LOCAL_KEYTAB=/tmp/sv1warehouse.keytab \
    mix test --include acs_local
rm /tmp/sv1warehouse.keytab
```

The first Kerberos login can take about 10 seconds. With the `:kdc`
option that the tests use, kerlberos tries the KDC over UDP first, so a
local cluster that only exposes the KDC over TCP makes kerlberos wait
for the UDP attempt to time out. Later logins take milliseconds. In a cluster,
the `krb5.conf` that ACS provides has kerlberos use TCP.

CI runs the format check, credo, a compile with warnings as errors and
the tests in `elixir.yaml`.

## Related

- [Factory+ service client (JavaScript)](../js-service-client/README.md): the main client library, which this one names its functions after.
- [Authentication](../../docs/reference/authentication.md): how ACS services sign in.

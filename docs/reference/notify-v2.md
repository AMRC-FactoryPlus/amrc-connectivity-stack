# Change-notify API (notify v2)

Notify v2 is version 2 of the standard Factory+ change-notify interface. Change-notify lets a client of a Factory+ HTTP service stay up to date with changes to the information the service holds. Client developers use notify v2 to watch a service for changes, and service developers add it to a service.

Without change-notify, a client that needs to follow changes has to poll the HTTP API and compare each answer with the last. With change-notify, the client opens one WebSocket to the service and subscribes to HTTP requests over the socket. The service then sends a new response each time the answer to a request changes. Each update carries the new content of the resource, so the client needs no extra GET and cannot miss a change between a notification and its own read.

The set of notifications a principal may request depends on that principal's permissions, so in practice most notifications have only one consumer. For this reason, and to avoid the need for dynamic MQTT access rules, the interface runs over a WebSocket provided by the service and does not use Sparkplug.

## Implementations in ACS

These ACS services serve notify v2, all at `notify/v2` under the service's own URL:

| Service | Server code | What a client can subscribe to |
|---|---|---|
| Auth (`acs-auth`) | JavaScript | Principals, identities and ACLs under `v2/` |
| ConfigDB (`acs-configdb`) | JavaScript | Config entries, entry lists and class relationships under `v1/` and `v2/` |
| Data Access (`acs-data-access`) | JavaScript | Dataset metadata, structure and source lists. The [Data Access reference](../services/data-access.md#notify-interface) lists them |
| Git server (`acs-git`) | JavaScript | Repository status under `v1/status/` |
| MetaDB (`acs-metadb`) | Java | Config entries and class relationships under `v2/` |

The JavaScript server is `lib/js-service-api/lib/notify-v2.js`, which a service uses through the `Notify` class of `@amrc-factoryplus/service-api`. The Java server is in `acs-metadb/src/main/java/uk/co/amrc/factoryplus/notify/`.

In JavaScript, the client library `@amrc-factoryplus/rx-client` (`lib/js-rx-client/lib/notify-v2.js`) gives each service interface methods that return RxJS Observables. In Java, `FPNotifyV2` in `lib/java-service-client` does the same job.

## Namespacing

The HTTP endpoints of notify v2 are all namespaced under `notify/v2`.

The core Factory+ service specification reserves every top-level path that does not match `/^v[0-9]/` for future extensions to the core specification, so a service must always define its own API under a version number prefix.

The Auth service is an exception, because it also serves `/authn`, `/authz`, `/load` and `/editor` beside `/v2`.

The top-level prefix `notify/` is reserved for standard change-notify APIs. The prefix `notify/v2` is reserved for notify v2 and for future compatible extensions.

The path component of a WebSocket request follows the same rules as any other HTTP request.

## Other versions

Versions 0 and 1 of change-notify sent changes over Sparkplug, and no ACS service serves them. The version 1 proposal is kept as a [design record](../design/dyn-deploy/notify-v1.md).

## WebSocket interface

The client opens a WebSocket at the path `notify/v2`, resolved under the service's URL prefix as usual, and translated to the `ws` or `wss` scheme if the WebSocket library needs it. The client must not request a sub-protocol in the WebSocket negotiation.

The WebSocket client in a web browser cannot set the HTTP headers needed for authentication, so the first exchange on the socket is an authentication exchange, which [Authentication](#authentication) describes. Every later message on the WebSocket must be a text frame that contains exactly one JSON value, because message boundaries are significant. Messages from the client are subscription requests, and messages from the server are updates.

For each open WebSocket the server keeps a list of subscriptions. Each subscription maps to a request to the service's plain HTTP API, and makes the server send a response whenever the resource the subscription names has changed. The client could get the same result by polling the HTTP endpoint and ignoring identical responses, so only idempotent HTTP requests can be subscribed to.

The client remembers its own list of subscriptions, because the server does not report the list. If the WebSocket closes for any reason, including a network problem, the server drops the list, and the client must subscribe again once it has reconnected.

### Authentication

The first message from the client must be a text message containing the string `Bearer ` followed by a valid bearer token for the service. `Bearer` is case-sensitive and is followed by exactly one space, and the message must end straight after the token with no whitespace or newline. The client must not send any more messages until it has received a successful response.

The token is one the service would accept in an HTTP `Authorization: Bearer` header. In ACS the token is either a token from the service's own `POST /token` endpoint or, when OpenID is turned on, a Keycloak JWT.

The service must reply with a text message of exactly three characters, which is an HTTP status code from this table:

| Code | Meaning |
|---|---|
| 200 | Successful response |
| 400 | The service did not understand the client's first message |
| 401 | The token is not valid |
| 403 | The client may not use the notify interface at all |
| 404 | This interface is not available |
| 503 | This interface is temporarily unavailable |

A service may return some of these codes as the HTTP status of the WebSocket handshake instead. The JavaScript server sends only `200`, `400` (a binary or malformed first message) and `401` (a token it does not accept), and closes the WebSocket after a failure.

### Requests

A subscription request from the client changes its current set of subscriptions. The client names each subscription with a UUID it makes up, which must be unique for the life of the connection.

A subscription request must be a JSON object with these keys:

* `uuid`: The UUID of the subscription the client is changing.
* `method`: One of the method strings described below.

Some methods need more keys.

Every method except CLOSE requests a new subscription, so its UUID must be new and may not be reused. The server sends at least one update in reply, which gives the state of the subscription. If the subscription succeeds, the first update or updates have subscription status 201 and give the complete current state of the resources being watched. After that the server sends an update with subscription status 200 each time the resources change.

An HTTP-level error does not cancel the subscription. The first HTTP response to a successful subscription may be a 403, and a later update may change that to 200. Do not confuse a subscription status of 201, which marks the start of a new subscription, with an HTTP status of 201, which says that a new resource has been created.

### Responses

A subscription update from the service gives the current state of the subscription and may also carry a new HTTP response. The service's view of the subscription's state is authoritative, and the service may close an open subscription at any time.

A subscription update must be a JSON object with these keys:

* `uuid`: The UUID of the subscription this update refers to.
* `status`: The status of the subscription, as the next section describes.
* `response` (optional): An HTTP response update.

Some subscription types and statuses add more keys.

#### Subscription status code

The `status` key is the status of the subscription, which is a different thing from the status inside an HTTP response update. The subscription status broadly follows HTTP conventions, so a `2xx` code means the subscription is active and a `4xx` or `5xx` code means the subscription is closed. The meanings of `1xx` and `3xx` codes are not defined. These codes are valid:

| Status | Meaning |
|---|---|
| 201 | First HTTP response for a new subscription |
| 200 | A later HTTP response update |
| 400 | The client request was not understood, and no subscription was created |
| 403 | The client may not make this subscription |
| 404 | This request cannot be subscribed to |
| 410 | The subscription was closed because the client asked |
| 500 | The subscription was closed because of a service error |
| 503 | The service is closing this subscription on its own initiative |

Services should not use other codes, but a client must read any code it receives by its first digit. A client that receives a `1xx` or `3xx` status it does not understand must close the WebSocket connection.

#### HTTP response

A 201 or 200 update must include a `response` key, and may include other keys depending on the subscription type. The value of `response` is a JSON object that describes an HTTP response, with these keys:

* `status`: The HTTP status code.
* `headers` (optional): HTTP headers that a plain HTTP request would have returned. These may be an object or an array, read as in the Fetch specification.
* `body` (optional): A value that would have been encoded as JSON and returned as the response body.

Because `body` is a JSON value, only JSON bodies can be returned through this interface. The service includes only the headers it considers meaningful, which normally leaves out `Cache-Control`, and a missing `Content-Type` means `application/json`.

The HTTP status code in `response` is the status of the resource being watched, not of the subscription. For example, an update with 201/404 status (subscription status 201, HTTP status 404) is a first response saying the resource does not exist, and a later 200/201 update might say that it has been created.

The HTTP status code in an update differs from a standalone HTTP response in these ways:

* A 201 status code may say that a resource has been created, even though a GET would not normally return 201.
* A 204 status code may say that a resource exists but its content is not being returned.
* A 412 status code may say, where a subscription watches more than one resource, that this resource has left the set being watched.

A service may answer 403 where permission is denied, or may hide the resource from the client altogether with a 404. Either way, the service should follow one strategy, which should match its HTTP API.

#### Slow clients

A service may combine pending updates for a client that reads more slowly than updates arrive, in which case the client misses some intermediate states:

* For a WATCH, the client may receive only the latest response.
* For a SEARCH, the client may receive only the latest update for each child that changed. A parent update without `child` replaces any pending child updates.

The client still ends up in the same state as if it had received every update. Updates for one subscription still arrive in order, the first still has subscription status 201, and a closing status is still sent last. Clients must treat updates as the current state of the resource, not as a log of events, so a client that needs every change must get it from another source, such as MQTT.

The JavaScript server holds back updates once 8 MiB is waiting to be sent to a client. Set the `NOTIFY_MAX_BUFFER` environment variable on the service (a number of bytes) to change this.

## Subscription methods

Each subscription method requests a different form of subscription. A service supports subscriptions to only some of its HTTP requests, and answers any other subscription request with subscription status 404.

Method names are case-sensitive.

### CLOSE

CLOSE removes an existing subscription. The service may first send updates it has already queued, and must then send an update that closes the subscription, normally with subscription status 410. The client must not reuse the UUID of a closed subscription for a new subscription on the same connection.

### WATCH

A WATCH request is the same as polling one HTTP request and waiting for the response to change. Normally a WATCH is a GET of one URL, but a service may also support WATCH on a POST request where the POST is idempotent (for example, an endpoint that takes a complex search request), or on a HEAD request where the client does not need the response bodies.

The subscription request needs the key `request`, which defines the HTTP request to watch. The `request` value is an object with these keys:

* `url`: The URL to watch, relative to the service's base URL. The URL may include a query string.
* `method` (optional): The HTTP method of the request, case-sensitive and in upper case. The default is `GET`.
* `headers` (optional): An object or array of headers.
* `body` (optional): The JSON value of the request body.

The `url` is a relative URL, so it is URL-decoded where needed. The `method`, `headers` and `body` keys are not normally needed or valid, because only idempotent requests are allowed. They are read in the same way as in HTTP response updates, so a request body can only be JSON. A missing `Content-Type` header means `application/json`.

### SEARCH

A SEARCH request watches a set of resources rather than one. The set is every immediate child of a parent URL path, possibly filtered. The responses to SEARCH always match a set of plain GETs of those resources, together with watching the parent resource to find out which resources exist.

For example, suppose a service supports the GET endpoint `v1/example/`, which returns an array of the UUIDs of the examples that exist, and the endpoints `v1/example/:uuid`, which return each example. A client could keep up with all or some of the examples by polling these URLs. SEARCH fits this case, with `v1/example/` as the parent URL.

A SEARCH request must contain these extra keys:

* `parent`: The parent URL of the resources to watch, which must end with a slash.
* `filter` (optional): A JSON object that filters the resources watched.

#### Watching all children

Without a filter, a SEARCH watches every resource directly under the `parent` URL. Each such resource has a child path, which is a string with no slashes that gives the child's URL when resolved against the parent URL. The parent URL must end in a slash for this resolution to work.

SEARCH sends these forms of update:

* Full updates, with a `children` key.
* Child updates, with a `child` key.
* No-access updates, with neither.

No update includes the body of the parent resource, because where SEARCH fits, the parent's body is normally a list of child paths, which the updates already give. To show that the body is left out, a successful HTTP response for the parent uses status 204 rather than 200 or 201.

A full update holds the complete current state of every child, and the first 201 update must be a full update. Its `children` key is an object that maps each child path to an HTTP response for that child. Its `response` key holds a response for the parent, which is normally `{ status: 204 }`.

Where the client can find out that a child exists but would get a 403 for it, the service should include that child in `children` with HTTP status 403. A service that allows blind lookups that may return 403 therefore also allows the listing of every child, including those the client may not read.

A child update tells the client about a change to one child. The `child` key holds that child's path and the `response` key holds its HTTP response. A 200/404 child update means the child has been removed. A child update must not follow a no-access update unless a full update comes between them.

A no-access update tells the client that it has no access to the whole set of children. Its `response` key holds a response for the parent URL, normally with HTTP status 403 or 404. When a client receives a no-access update, it must discard every response it has received for child resources.

#### Example

Take the `v1/example/` endpoints above. A subscription request like this one (shown in YAML for readability):

```yaml
uuid: eb546f59-26c1-4c80-b40b-992401396bfb
method: SEARCH
parent: v1/example/
```

might return this first update:

```yaml
uuid: eb546f59-26c1-4c80-b40b-992401396bfb
status: 201
response:
    status: 204
children:
    abc-123:
        status: 200
        body:
            name: abc-123
    xyz-789:
        status: 200
        body:
            name: xyz-789
```

The first update says that the parent resource had two children when the subscription started, and gives their paths and contents. These updates might follow:

```yaml
# Update to an existing child
uuid: eb546f59-26c1-4c80-b40b-992401396bfb
status: 200
child: abc-123
response:
    status: 200
    body:
        name: ABC-123
---
# Creation of a new child
uuid: eb546f59-26c1-4c80-b40b-992401396bfb
status: 200
child: def-234
response:
    status: 201
    body:
        name: DEF-234
---
# Deletion of a child
uuid: eb546f59-26c1-4c80-b40b-992401396bfb
status: 200
child: def-234
response:
    status: 404
```

#### Filtering

A client that wants to watch only some of the children can give a `filter`, which selects the children to watch. In this section, a selected child matches the filter and a filtered-out child does not.

* A filtered-out child is not part of any full update and gets no child updates.
* An update that brings an existing child into the selected set is reported as a 200/200 update.
* An update that moves an existing child, which has already been reported, out of the selected set is reported as a 200/412 update.
* A new selected child is reported as a 200/201 update. A removed selected child is reported as a 200/404 update.

The filter is a JSON value, which the service applies to the body of a resource as a JSON Merge Patch. If the patch changes nothing, the resource is selected, and otherwise the resource is filtered out. Because the filter works as a merge patch:

* In practice the filter and the body must both be JSON objects to be useful.
* A filter property of `null` selects resources that do not have that property. Leaving a property out of the filter allows any value, or none.
* So a filter cannot select resources where a property is `null`.
* An array is treated as one value, so a filter cannot match single items in an array.

## Related

- [Authentication](authentication.md), for the tokens a client sends in the first message
- [Libraries](../development/libraries.md), for the client and server libraries

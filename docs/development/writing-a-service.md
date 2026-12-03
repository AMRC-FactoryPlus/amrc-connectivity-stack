# Writing a central service

This page explains how to add a new service to the central ACS cluster, from the code to the Helm chart that deploys it. It is for contributors who have built and tested an existing service ([Develop ACS](README.md) covers that) and now want to add one of their own.

A central service is a long-running Node.js process in the central cluster. It signs in to the other Factory+ services with its own Kerberos account, reads and writes through ConfigDB, Auth and the other services, and may serve an HTTP API of its own. Writing the code is only part of the work, because the service also needs an account, permissions, an image and a place in the chart. This page uses the ISA-95 placement watcher, `acs-placement-watcher`, as its worked example, because it is one of the smallest complete services in the repository and shows every one of those parts. It has no HTTP API, so the HTTP parts come from `acs-configdb` and `acs-gateway-depot`.

## What the example does

The placement watcher keeps each device's place in the ISA-95 hierarchy (enterprise, site, area and so on) up to date in its Edge Agent's configuration. It follows two things in ConfigDB through change notifications: the placements, and the names of the hierarchy levels. Whenever a device's place changes, it patches that device's tags in the configuration of the node the device is on.

Adding it changed these files:

| Area | Files |
|---|---|
| The service | Everything in `acs-placement-watcher/` |
| Build and publish | `Makefile` (top level), `.github/workflows/publish.yml` |
| Account and permissions | `acs-service-setup/lib/uuids.js`, `acs-service-setup/dumps/isa95-placement.yaml`, `deploy/templates/auth/principals/service-clients.yaml` |
| Deployment | `deploy/templates/placement-watcher/placement-watcher.yaml`, `deploy/values.yaml` |

The sections below go through them in that order. For your own service, copy each file and use your service's name wherever the example says `placement-watcher` or `placementWatcher`.

## 1. The code

### Layout

```text
acs-placement-watcher/
  bin/watcher.js        the entry point
  lib/watcher.js        the PlacementWatcher class
  lib/constants.js      UUIDs and other protocol constants
  lib/git-version.js    a placeholder that the Docker build overwrites
  test/watcher.test.js  tests, run with node --test
  package.json
  eslint.config.mjs
  Dockerfile
  .dockerignore
  Makefile
```

The entry point goes in `bin/` and everything else goes in `lib/`. A service with an HTTP API calls its entry point `bin/api.js`. [Code style](code-style.md) has the full set of conventions.

### `package.json`

The watcher's `package.json`, without its version, description and ESLint development dependencies:

```json
{
  "name": "acs-placement-watcher",
  "type": "module",
  "scripts": {
    "start": "node bin/watcher.js",
    "test": "node --test 'test/*.test.js'"
  },
  "dependencies": {
    "@amrc-factoryplus/rx-client": "file:../lib/js-rx-client",
    "@amrc-factoryplus/service-client": "file:../lib/js-service-client",
    "rxjs": "^7.8.2"
  },
  "optionalDependencies": {
    "@amrc-factoryplus/gssapi": "file:../lib/js-gssapi"
  }
}
```

The shared libraries come in as `file:` dependencies, and the Kerberos fork is an optional dependency that every service which signs in with Kerberos declares itself. [Shared libraries](libraries.md) explains both. A service with an HTTP API also depends on `"@amrc-factoryplus/service-api": "file:../lib/js-service-api"`.

### The entry point

`bin/watcher.js` creates the Factory+ client, creates the service's main object with it, and starts it:

```js
#!/usr/bin/env node

/*
 * ACS ISA-95 placement watcher
 * Application entrypoint
 * Copyright 2026 University of Sheffield AMRC
 */

import { RxClient }         from "@amrc-factoryplus/rx-client";

import { GIT_VERSION }      from "../lib/git-version.js";
import { PlacementWatcher } from "../lib/watcher.js";

console.log("Starting ACS ISA-95 placement watcher, revision %s", GIT_VERSION);

const { env } = process;

const fplus = await new RxClient({ env }).init();

const watcher = new PlacementWatcher({
    fplus,
    debounce:   env.DEBOUNCE_MS ? Number(env.DEBOUNCE_MS) : undefined,
});

watcher.run();
```

`RxClient` reads its settings from the environment. In the cluster the chart sets `DIRECTORY_URL`, from which the client finds every other service, and `VERBOSE`, which chooses the log channels. The client signs in with Kerberos, using the ticket that `k5start` keeps fresh from the service's keytab (see [the Deployment](#the-deployment)). Read any setting of your own from `env` here, in the entry point, and pass it in, so the classes in `lib/` never read the environment themselves.

### The service class

`lib/watcher.js` holds the `PlacementWatcher` class. Its constructor takes one `opts` object, and its `run()` method starts the work and returns:

```js
export class PlacementWatcher {
    constructor (opts) {
        const { fplus } = opts;

        this.cdb = opts.cdb ?? fplus.uncached().ConfigDB;
        this.placements = opts.placements ?? placement_feed(fplus.ConfigDB);
        this.vocabulary = opts.vocabulary ?? vocabulary_feed(fplus.ConfigDB);
        this.log = opts.log ?? fplus.debug.bound("watcher");
        this.debounce = opts.debounce ?? 500;
        // ...
    }

    run () {
        this.subscription = this.jobs().pipe(
            rx.concatMap(job => this.apply(job)),
        ).subscribe({
            error: e => {
                this.log("Placement watcher failed: %s", e);
                process.exit(1);
            },
        });
        this.log("Watching ISA-95 placements");
        return this;
    }
}
```

Three things in this class are worth copying.

- **It follows ConfigDB through `rxjs`.** `fplus.ConfigDB` on an `RxClient` returns Observables, such as `search_app(app)`, that emit again whenever the data changes. The service combines these and reacts to each change, so it never polls.
- **Everything it talks to can be passed in.** The constructor uses `opts.cdb`, `opts.placements` and `opts.vocabulary` when they are given and builds them from `fplus` when they are not. The tests in `test/watcher.test.js` pass a fake ConfigDB and plain Observables, so they run with `npm test` and no cluster.
- **It exits when it cannot carry on.** An error that ends the stream exits the process, and Kubernetes restarts the container. Errors it can recover from, such as a write that lost a race with another writer, are retried inside `apply()` and logged.

### Constants

`lib/constants.js` holds the UUIDs the service uses, grouped into exported `PascalCase` objects. Well-known UUIDs that other components also use, such as the ConfigDB applications the watcher reads, are defined in `lib/js-service-client/lib/uuids.js` and imported as `UUIDs`.

### Tests

Write tests with Node's built-in runner (`node:test` and `node:assert/strict`) in `test/*.test.js`, and run them from the service's directory:

```sh
npm install --install-links
npm test
```

To run them on pull requests, add a workflow in `.github/workflows/` modelled on `acs-files-tests.yaml`, which installs the shared libraries' dependencies and then runs the service's tests. [Testing](testing.md) lists the existing workflows.

## 2. Serving an HTTP API

A service that serves an HTTP API builds a `WebAPI` from `@amrc-factoryplus/service-api` in its entry point. `acs-configdb/bin/api.js` is the model:

```js
const fplus = await new RxClient({
    env,
    bootstrap_uuids:    BootstrapUUIDs,
}).init();
const auth = new Auth({ fplus });
const model = await new Model({
    auth,
    debug:  fplus.debug,
}).init();

const mqtt = MQTTCli.fromEnv(fplus, env);

const api = await new WebAPI({
    ping:       {
        version:    Version,
        service:    Service.Registry,
        device:     env.DEVICE_UUID,
        software: {
            vendor:         "AMRC",
            application:    "acs-configdb",
            revision:       GIT_VERSION,
        },
    },
    debug:      fplus.debug,
    realm:      env.REALM,
    hostname:   env.HOSTNAME,
    keytab:     env.SERVER_KEYTAB,
    http_port:  env.PORT,
    max_age:    env.CACHE_MAX_AGE,
    body_limit: env.BODY_LIMIT,

    routes:     routes({ auth, model, fplus, mqtt }),
}).init();

// ...
api.run();
```

- `routes()` returns a function that receives the Express app and mounts the service's routers on it, as `acs-configdb/lib/routes.js` does.
- `WebAPI` checks every request's credentials before your routes see it. It accepts Kerberos (`Negotiate`), a username and password (`Basic`, checked through Kerberos, which is why it needs `REALM`, `HOSTNAME` and the server keytab) and `Bearer` tokens. It also serves `/ping` with the `ping` object (behind the same authentication), and listens on `http_port`, which defaults to 80.
- In a route handler, report an error by throwing `APIError` with an HTTP status, as in `throw new APIError(403)`. `WebAPI` turns it into the response. A `ServiceError` from a call to another service becomes a 503, and any other error becomes a 500.
- Check the caller's permissions through `fplus.Auth`, in the way `acs-configdb/lib/auth.js` wraps `fetch_acl` and `check_acl`.

`acs-gateway-depot/bin/api.js` is a newer example of the same shape.

## 3. Dockerfile and Makefile

Copy `acs-placement-watcher/Dockerfile`, `.dockerignore` and `Makefile` and change the names. The Dockerfile builds on the ACS base images: `acs-base-js-build` installs the dependencies with `npm install --save=false --omit=dev --install-links`, and `acs-base-js-run` runs the service. The run image includes the Kerberos libraries and `k5start`. The last steps write the build's revision into `lib/git-version.js` and set the command, `CMD node bin/watcher.js`.

The `Makefile` names the image, the Kubernetes Deployment for `make deploy`, and the directories to lint:

```make
top=..
include ${top}/mk/acs.init.mk

repo?=acs-placement-watcher
k8s.deployment?=placement-watcher

eslint= bin lib

include ${mk}/acs.js.mk
```

`make build` lints the code, then builds the image and pushes it. Before you run it, set `registry` to a registry you can push to and `base_version=v4.1.0` (the version of the JavaScript base images) in `config.mk`, because the defaults point at a registry that outside contributors cannot write to and at a base image tag that does not exist. Commit your work first, because the build refuses to run while the service's directory has uncommitted changes. [Develop ACS](README.md) explains `config.mk` and the GNU make version you need.

## 4. Build and publish

- Add the directory to the `subdirs` list in the top-level `Makefile`, so `make` at the top of the repository builds it.
- Add it to the `build-x86-js` service list in `.github/workflows/publish.yml`, so every ACS release builds and publishes `ghcr.io/amrc-factoryplus/<directory>:<version>`. Central services are built for amd64 only. A service that must also run on arm64 edge clusters goes in the three `build-arm-js-*` lists instead, as the Edge Agent and drivers do.

## 5. The account and its permissions

The service signs in as its own Kerberos principal, and it can only do what its grants allow. Three files set this up.

1. **A UUID for its role.** `acs-service-setup/lib/uuids.js` defines a UUID for a `ServiceRole` group that the service's account will belong to. The watcher's is `ISA95.Requirement.PlacementWatcher`. A service with an HTTP API also gives the service itself a UUID here (see `GatewayDepot.Service.GatewayDepot`), and uses the same value in its own `lib/constants.js`.

2. **A dump with the group and its grants.** `acs-service-setup/dumps/isa95-placement.yaml` creates the group in ConfigDB as a subclass of `Auth.Class.CentralService`, then grants the group exactly the permissions the service needs. For the watcher that is reading five ConfigDB applications, writing the Edge Agent configuration, and reading the members of the ISA-95 level classes:

   ```yaml
   #-REQUIRE: auth isa95
   ---
   service: !u UUIDs.Service.ConfigDB
   version: 2
   objects:
     !u Auth.Class.ServiceRole:
       !u ISA95.Requirement.PlacementWatcher:
         name: "ISA-95 placement watcher"
         subclassOf:
           - !u Auth.Class.CentralService
   ---
   service: !u UUIDs.Service.Authentication
   version: 2
   grants:
     !u ISA95.Requirement.PlacementWatcher:
       !u ConfigDB.Perm.ReadConfig:
         !u UUIDs.App.ISA95Placement: false
         !u UUIDs.App.ISA95Vocabulary: false
         !u UUIDs.App.Info: false
         !u UUIDs.App.DeviceInformation: false
         !u UUIDs.App.EdgeAgentConfig: false
       !u ConfigDB.Perm.WriteConfig:
         !u UUIDs.App.EdgeAgentConfig: false
       !u ConfigDB.Perm.ReadMembers:
         !u UUIDs.Class.ISA95Level: "both"
   ```

   The service-setup Job loads every file in `acs-service-setup/dumps/` each time ACS is installed or upgraded. Give each service's role its own dump file, because loading a dump replaces every grant of each principal it names. [`acs-service-setup/dumps/README.md`](../../acs-service-setup/dumps/README.md) explains the `!u` tag, the `#-REQUIRE` ordering comments and the lint script. [Access control](../concepts/access-control.md) explains grants.

3. **A `KerberosKey` for the principal.** `deploy/templates/auth/principals/service-clients.yaml` holds the `KerberosKey` of the watcher and of many other service accounts (some services, such as Gateway Depot, keep theirs in their own template). The Kerberos keys operator creates the principal with a random key, stores the keytab in a Kubernetes Secret, creates the account in ConfigDB and Auth, and adds it to the groups listed:

   ```yaml
   {{- if .Values.placementWatcher.enabled }}
   apiVersion: factoryplus.app.amrc.co.uk/v1
   kind: KerberosKey
   metadata:
     name: sv1placementwatcher
     namespace: {{ .Release.Namespace }}
   spec:
     type: Random
     principal: sv1placementwatcher@{{ .Values.identity.realm | required "values.identity.realm is required!" }}
     secret: placement-watcher-keytabs/client
     account:
       class: e463b4ae-a322-46cc-8976-4ba76838e908
       name: ISA-95 Placement Watcher
       groups:
         # ISA95.Requirement.PlacementWatcher
         - a09d9417-f24d-48ce-8359-a15388135131
   {{- end }}
   ```

   The account class `e463b4ae-a322-46cc-8976-4ba76838e908` is `Auth.Class.CentralService`, and the group is the `ServiceRole` UUID from step 1. Service principals are named `sv1<name>`.

## 6. The Helm chart

### Values

Add a block for the service to `deploy/values.yaml`, with `enabled`, the image name and the settings the service reads. Comment each setting, because the comments are what operators read:

```yaml
placementWatcher:
  # -- Whether or not to run the ISA-95 placement watcher. ...
  enabled: true
  image:
    repository: acs-placement-watcher
  verbosity: "ALL,!service,!token"
  # -- How long to wait for a burst of placement or vocabulary changes
  # to finish before rendering them, in milliseconds.
  debounceMs: 500
  # -- Resource requests and limits for the watcher container.
  resources: {}
```

The image's registry and tag come from `acs.defaultRegistry` and `acs.defaultTag` (or `v` and the chart version when `acs.defaultTag` is empty) unless the block sets `image.registry` or `image.tag`.

### The Deployment

`deploy/templates/placement-watcher/placement-watcher.yaml` is a Deployment, wrapped in `{{- if .Values.placementWatcher.enabled }}`. The parts every central service needs are:

- the `krb5-conf` ConfigMap and the keytab Secret (`placement-watcher-keytabs`) mounted as volumes
- the `amrc-connectivity-stack.wait-for-kdc` init container, which waits until the KDC accepts connections on port 88
- the image from the `amrc-connectivity-stack.image` helper, given the service's values block
- `command: [ "/usr/bin/k5start", "-Uf", "/keytabs/client" ]` with the real command in `args`, so `k5start` gets a Kerberos ticket from the keytab, keeps it renewed, and runs the service with it
- the environment: `VERBOSE`, `KRB5_CONFIG=/config/krb5-conf/krb5.conf`, `DIRECTORY_URL=http://directory.<namespace>.svc.cluster.local`, and the service's own settings

### Extra parts for an HTTP service

A service with an HTTP API needs more chart resources. `deploy/templates/gateway-depot/` has all of them:

- environment for `WebAPI`: `PORT`, `HOSTNAME` (the service's in-cluster host name), `REALM` and `SERVER_KEYTAB`
- startup, readiness and liveness probes from the `amrc-connectivity-stack.service-probes` helper
- a Kubernetes Service in front of the pods
- a second `KerberosKey` for the server principal, `HTTP/<name>.<namespace>.svc.cluster.local`, with `HTTP/<name>.<base URL>` as an additional principal, stored as the `server` key of the service's Secret
- a Traefik `IngressRoute`, if people outside the cluster call the API
- an entry in the `service-urls.yaml` dump in `deploy/templates/service-setup.yaml`, which registers the service's URL with the Directory so other services can find it

## 7. Try the service on a cluster

Push the image to your own registry with `make build`, then point the service's values block at it with `image.registry`, `image.tag` and `image.pullPolicy: Always` on a test installation. After that, `make deploy` in the service's directory builds and pushes a new image, restarts the Deployment named by `k8s.deployment` and follows its logs. [Develop ACS](README.md#step-7-try-your-image-on-a-test-cluster) gives the commands.

## 8. Document the service

Give the service a `README.md` in the shape of the other component READMEs (what it does, its configuration, its interfaces, how to build and test it), and add it to [Components](../reference/components.md).

## Next steps

- [Code style](code-style.md) has the conventions reviewers check.
- [Shared libraries](libraries.md) lists the libraries a service can use.
- [Testing](testing.md) lists the test commands and the CI workflows that run them.
- [CONTRIBUTING.md](../../CONTRIBUTING.md) explains how to open the pull request.

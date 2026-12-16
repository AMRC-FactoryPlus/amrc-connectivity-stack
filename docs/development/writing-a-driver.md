# Writing a driver

A driver adds support for a device protocol to ACS. Before you write one, you need to know the protocol you want to support, and you need to have built and tested a service in this repository, as [Develop ACS](README.md) shows. The steps below build a JavaScript driver in full, then list the steps that every driver needs whatever its language.

The Edge Agent speaks no device protocol itself, so every protocol is a driver. A driver is a small program in its own container. The driver runs beside the Edge Agent in the same Kubernetes pod and talks to the Edge Agent over the Edge Agent's own MQTT broker. [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md) explains how the pieces fit together.

A driver library implements the wire protocol between the driver and the Edge Agent for you. You need the [Edge Agent driver protocol](../reference/edge-driver-protocol.md) only to write a driver without a library.

## How a driver works

A driver library handles the Edge Agent's side of the conversation, and you write a **handler** for the device's side. The handler deals with these ideas:

- Connection configuration: the settings an operator types into the Admin for a connection, such as a host name and port. The Edge Agent passes the settings to the driver as JSON, and the library creates a new handler each time they change.
- Address: a string, in a format your driver defines, that names one value on the device, such as a register number or a tag name. The operator types the address into the device's origin map, and the Edge Agent passes it to the driver unchanged.
- Data packet: what the driver returns for an address, which is a buffer of bytes. The Edge Agent decodes the packet with the device's payload format (for example JSON) and, where the format needs one, the metric's **path** inside the value. A driver that returns JSON is used with the JSON payload format and a path such as `$.value`.
- Polled or pushed: a polled driver reads an address when the Edge Agent asks, at the connection's poll interval. An asynchronous driver sends data whenever the device produces it.
- Status: the handler reports whether it reached the device, as `UP`, `CONN` (cannot connect) or `AUTH` (the device refused the credentials). The library passes the status to the Edge Agent and retries the connection.

## Choose a language

ACS has a driver library for JavaScript, Python and Rust. Every library implements the driver protocol, so choose by the protocol libraries you need and the language you know.

| | JavaScript | Python | Rust |
|---|---|---|---|
| Library | [`lib/js-edge-driver`](../../lib/js-edge-driver/README.md) | [`lib/py-edge-driver`](../../lib/py-edge-driver/README.md) | [`lib/rs-edge-driver`](../../lib/rs-edge-driver/README.md) |
| Polled drivers | Yes | Yes | Yes |
| Asynchronous drivers | Yes | Yes | Yes |
| Writes as raw bytes (`cmd`) | Yes | Yes | Yes |
| Typed writes (needs ACS v7.0.0 or later) | Yes | No | Yes |
| Edge Scout address listing and live values (needs ACS v7.6.0 or later) | Yes | Yes | Yes |
| Drivers in this repository | `edge-test` (the reference), `edge-modbus`, `edge-bacnet` and seven others | None | `edge-test-rs` (the reference), `edge-opcua`, `edge-mqtt` and three others |
| Step-by-step guide | This page | None yet (see [Python drivers](#python-drivers)) | [Writing a Rust driver](rust-drivers.md) |

Typed writes give the handler a value of the metric's Sparkplug type (for example an `Int16` as a number) instead of raw bytes. Edge Scout lets an operator scan a device from the Admin and pick addresses instead of typing them. [Edge Scout for driver authors](edge-scout-for-drivers.md) shows how to support Edge Scout in all three languages.

## Write a JavaScript driver

These steps make a driver called `edge-foo` that reads values from a device with an HTTP interface. Replace `foo` and `Foo` with your protocol's name. You can copy files from the reference driver, [`edge-test`](../../edge-test/README.md).

### 1. Create the directory

Make a directory `edge-foo` at the top of the repository, next to the other `edge-*` drivers:

```text
edge-foo/
  bin/driver.js         the entry point
  lib/handler.js        the handler
  test/                 tests, run with node --test
  package.json
  eslint.config.mjs     copied from edge-test
  Dockerfile            copied from edge-test
  .dockerignore         copied from edge-test
  .gitignore            copied from edge-test
  Makefile
  README.md
```

### 2. Write `package.json`

The driver depends on the library through a `file:` dependency, as every driver in this repository does:

```json
{
    "name": "edge-foo",
    "version": "1.0.0",
    "type": "module",
    "scripts": {
        "test": "node --test test/*.test.js"
    },
    "dependencies": {
        "@amrc-factoryplus/edge-driver": "file:../lib/js-edge-driver"
    },
    "devDependencies": {
        "@eslint/js": "^9.20.0",
        "eslint": "^9.20.1",
        "globals": "^15.14.0"
    }
}
```

Then install the dependencies from the `edge-foo` directory:

```sh
npm install --install-links
```

`--install-links` copies the library into `node_modules`, as the Docker build does. [Shared libraries](libraries.md#using-a-javascript-library-in-a-service) explains the alternative.

### 3. Write the handler

A polled handler is a class with a static `create` method, a `connect` method and a `poll` method. `parseAddr` is optional, but most drivers need it to check addresses before they reach the device.

```js
/*
 * ACS Edge Agent Foo driver
 * Handler for Foo devices
 * Copyright 2026 University of Sheffield
 */

export class FooHandler {
    /* Called with the connection configuration each time it changes.
     * Return undefined if the configuration is not usable. */
    static create (driver, conf) {
        if (typeof conf?.host != "string") return;
        return new this({ driver, conf });
    }

    constructor (opts) {
        this.log = opts.driver.debug.bound("foo");
        this.base = `http://${opts.conf.host}:${opts.conf.port ?? 80}`;
    }

    /* Return "UP", "CONN" or "AUTH". The library calls this again
     * after a delay if it does not return "UP". */
    async connect () {
        try {
            const res = await fetch(this.base);
            return res.ok ? "UP" : "CONN";
        }
        catch (e) {
            this.log("Can't reach %s: %s", this.base, e.message);
            return "CONN";
        }
    }

    /* Check an address without touching the device. Return what poll
     * needs, or undefined if the address is not valid. */
    parseAddr (addr) {
        return /^[a-z0-9_]+$/i.test(addr) ? addr : undefined;
    }

    /* Read one address and return a Buffer, or undefined if the read
     * failed. */
    async poll (spec) {
        const res = await fetch(`${this.base}/values/${spec}`);
        if (!res.ok) return;
        return Buffer.from(await res.text());
    }
}
```

The entry point creates the driver with the handler class and starts it:

```js
/*
 * ACS Edge Agent Foo driver
 * Driver entry point
 * Copyright 2026 University of Sheffield
 */

import { PolledDriver } from "@amrc-factoryplus/edge-driver";

import { FooHandler } from "../lib/handler.js";

const drv = new PolledDriver({
    env:        process.env,
    handler:    FooHandler,
    serial:     true,
});
drv.run();
```

Each poll request from the Edge Agent lists one or more addresses, and the library always reads the addresses in one request one after another. `serial: true` also makes the library handle one poll request at a time, with later requests waiting in a queue. Use `serial: true` for a device that cannot answer several requests at once.

Each poll request times out after 30 seconds. With `serial: true`, the library drops a new request while 20 are already waiting, so keep the poll interval longer than a full round of reads takes.

For a device that pushes data, use `AsyncDriver` instead:

- Give the handler a `subscribe(specs)` method that starts the device sending.
- Call `driver.data(spec, buffer)` when a value arrives.

The library's documentation in [`lib/js-edge-driver/docs/`](../../lib/js-edge-driver/docs/driver.md) covers both classes, writes and the other optional methods.

The library reads these environment variables, which the Edge Agent's chart sets in the driver's container:

| Variable | Meaning |
|---|---|
| `EDGE_MQTT` | The URL of the Edge Agent's driver broker |
| `EDGE_USERNAME` | The driver's name on the broker, which is its connection's driver id |
| `EDGE_PASSWORD` | The driver's password on the broker |
| `VERBOSE` | Which log channels to print, such as `ALL` or `driver,foo` |

Follow the [code style](code-style.md) for the rest of the code.

### 4. Add the Makefile and run the checks

The `Makefile` gives the driver the same `make` targets as the other components:

```make
top=..
include ${top}/mk/acs.init.mk

repo?=edge-foo

eslint= bin lib

include ${mk}/acs.js.mk
```

Run the tests and the linter from the `edge-foo` directory:

```sh
npm test
npx eslint bin lib test
```

To run the tests on pull requests, add `edge-foo` to the `driver` matrix and the `paths` list of `.github/workflows/edge-js-drivers.yaml`. The workflow runs `npm ci --install-links` and `npm test` for each driver in its matrix, so commit the `package-lock.json` that `npm install` wrote.

### 5. Add the Dockerfile

Copy `edge-test/Dockerfile` and `edge-test/.dockerignore` into `edge-foo`. The Dockerfile installs the dependencies in a `node:22-alpine` build stage, with `lib/` passed in as the extra build context `lib`. The build stage also writes the build's revision into `lib/git-version.js`. The Dockerfile then copies the result into a clean `node:22-alpine` image that runs `node bin/driver.js`. If your entry point has a different name, change the last line of the Dockerfile.

To build the image locally from the top of the repository:

```sh
docker buildx build --build-context lib=lib -t edge-foo edge-foo
```

`make build` in `edge-foo` lints the code, then builds the image and pushes it to the registry set in `config.mk`. `make build` refuses to run while the directory has uncommitted changes, unless `git.allow_dirty` is set. [Develop ACS](README.md) explains `config.mk`.

Then carry on with the steps for every driver below.

## Steps for every driver

Whatever the language, a driver needs these changes outside its own directory before an operator can use it. [Writing a Rust driver](rust-drivers.md) gives the same steps with more detail on each.

### Publish the image

`.github/workflows/publish.yml` builds and pushes every image when an ACS release is published. Add the driver's directory name to all three service lists for the Edge Agent and drivers:

- `build-arm-js-amd64` builds the image on amd64 runners.
- `build-arm-js-arm64` builds the image on arm64 runners.
- `build-arm-js-merge` joins the two images into one multi-arch tag, `ghcr.io/amrc-factoryplus/edge-foo:<version>`.

A driver left out of the arm64 or merge list gets no plain version tag. The jobs have "js" in their names, but they build Rust drivers too.

Driver images are versioned with ACS, so a driver change reaches sites in the next ACS release.

### Add the driver definition

The Admin and the Edge Agent learn about a driver from its driver definition in ConfigDB. The service-setup Job loads the driver definitions from [`acs-service-setup/dumps/edge.yaml`](../../acs-service-setup/dumps/edge.yaml) when ACS is installed or upgraded.

1. Give the driver a new UUID in the `Driver` group of `acs-service-setup/lib/uuids.js`.
2. Add the driver to the `Edge.Class.Driver` list near the top of `edge.yaml` with the name the Admin shows, as in `!u ACS.Driver.Foo: { name: "Foo" }`.
3. Add the driver's definition under `Edge.App.DriverDef`, with the keys below. The Modbus entry is a good model. The comment at the top of the `configs` section describes the `presentation` and `scout` keys.

   | Key | Meaning |
   |---|---|
   | `polled` | `true` for a polled driver, one that reads when the Edge Agent sends `poll`. The Admin then asks for a poll interval when an operator creates a connection. |
   | `pollInterval` | `true` for a driver that is not polled but still uses the connection's poll interval, as `edge-opcua` samples its subscriptions at it. The Admin then asks for the interval too. |
   | `presentation` | The title, help text, icon and placeholder for the address and path fields in the Admin. `path: { hidden: true }` hides the path field. |
   | `image.repository` | The image name, such as `edge-foo`. By default the edge cluster pulls it from the same registry, and at the same version tag, as the rest of ACS. |
   | `schema` | A JSON Schema for the connection configuration. The Admin builds the connection form from it, and the handler receives the result. |
   | `scout` | Optional. Settings for Edge Scout, or `false` to hide the Addresses panel for a driver that will never scan. See [the driver definition](edge-scout-for-drivers.md#the-driver-definition). |
   | `hidden` | `true` stops the Admin offering the driver for new connections. |

Set `hidden: true` until the image has been published in a release, so the Admin does not offer a driver whose image does not exist yet.

### Add an image alias in the edge-agent chart (optional)

[`edge-helm-charts/charts/edge-agent/values.yaml`](../../edge-helm-charts/charts/edge-agent/values.yaml) lists short image names under `image`, such as `modbus` for `edge-modbus`. Only drivers that someone deploys by hand through the chart's `drivers` value use these names. Connections made in the Admin use the driver definition's `image` instead.

### Document the driver

Give the driver a `README.md` in the shape of the other driver READMEs, with its connection fields and the address syntax, and add a row to [Drivers](../reference/drivers.md).

## Python drivers

`lib/py-edge-driver` is a port of the JavaScript library, with the same handler interface in Python: `create`, `connect`, `parseAddr` and `poll`, on a `PolledDriver` or an `AsyncDriver`. `lib/py-edge-driver/examples/test_driver.py` is a Python version of the test driver.

No driver in this repository uses the Python library yet, so there is no Dockerfile to copy and no publish route for the library. The library is not on PyPI and needs Python 3.13 or later. A Python driver in this repository would depend on the library by path, in the way `acs-user-admin/pyproject.toml` depends on `lib/py-service-client`. The driver's Dockerfile would copy the library in from the `lib` build context. The Python library has no typed writes, so a handler gets writes as raw bytes through `cmd`.

## Drivers outside this repository

A driver does not have to live in this repository. For a driver outside the repository, the library and the deployment work differently:

- Library: a JavaScript driver can install `@amrc-factoryplus/edge-driver` from npm, but the published versions lag the copy in `lib/js-edge-driver`, as [Published packages](libraries.md#published-packages) explains. A Rust driver depends on the library through git, as [Writing a Rust driver](rust-drivers.md#using-the-library-from-outside-this-repository) explains.
- Deployment: the driver needs either a driver definition in your ConfigDB with its own image, or to run outside the Edge Agent's pod as an **External driver**, which [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md) describes.

## Next steps

- [Driver-supplied configuration UIs](driver-custom-ui.md) explains how a driver can ship its own panel for configuring a metric in the Admin's origin map editor.
- [Testing](testing.md) lists the CI workflows that check drivers.

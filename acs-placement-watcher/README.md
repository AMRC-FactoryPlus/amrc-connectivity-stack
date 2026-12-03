# ISA-95 placement watcher

The placement watcher keeps each device's hierarchy tags in its Edge Agent config in step with the device's ISA-95 placement, so a device publishes on the UNS under the right Enterprise, Site, Area, Work Center and Work Unit. This README is for contributors who change the watcher. Operators should start at [ISA-95 placement](../docs/services/isa95-placement.md), which explains placements, the vocabulary and how a placement becomes hierarchy tags.

| | |
|---|---|
| Type | Central service |
| Status | Stable |
| Language | JavaScript (ES modules) |
| Image | `ghcr.io/amrc-factoryplus/acs-placement-watcher` |
| Helm values key | `placementWatcher` in `deploy/values.yaml` (on by default) |
| Factory+ service | None. The watcher has no HTTP API |

## What the placement watcher does

A device's placement is a ConfigDB entry in the `ISA-95 placement` application that points at a node of the ISA-95 vocabulary. The watcher follows the placement entries, the vocabulary, the members of each ISA-95 level class and the vocabulary nodes' names through ConfigDB change notifications. It renders every placement into hierarchy tags, and when a device's rendering changes it patches only that device's hierarchy tags in its node's Edge Agent config. The [reference](../docs/services/isa95-placement.md#the-placement-watcher) lists what happens on each kind of change.

- It finds the device's entry in the Edge Agent config by its `Instance_UUID` tag, never by name, and skips a device whose entry has no such tag.
- It writes with `If-Match` on the config's ETag. When someone else wrote first, it reads the config again and retries at once. Other errors are retried after 5 seconds. After 5 attempts it logs the failure and gives up on that device until its rendering changes again or the watcher restarts.
- It waits for a burst of changes to finish (`DEBOUNCE_MS`, 500 ms by default) before it renders.
- When it starts, it renders every placement, which repairs anything missed while it was not running.
- When its change feed fails, it exits so Kubernetes restarts it.

The Edge Monitor then sees the changed config and tells the Edge Agent to reload it.

The rendering itself (`render_isa95`, `patch_isa95` and `isa95_vocabulary`) is in `lib/js-service-client/lib/isa95.js`, because the Admin renders placements the same way when someone saves a device.

| File | Does |
|---|---|
| `bin/watcher.js` | Entry point. Reads the environment and starts the watcher |
| `lib/watcher.js` | The change feeds, the renderer and the patch writer |
| `lib/constants.js` | The ISA-95 level classes |

## Configuration

The chart template is `deploy/templates/placement-watcher/placement-watcher.yaml`. It runs one replica with the `Recreate` strategy, so two watchers never write at once. The Helm values are:

| Value | Default | Meaning |
|---|---|---|
| `placementWatcher.enabled` | `true` | Run the watcher. Without it, a placement reaches a device only when someone saves the device in the Admin |
| `placementWatcher.verbosity` | `ALL,!service,!token` | Debug log tags (`VERBOSE`) |
| `placementWatcher.debounceMs` | `500` | Milliseconds to wait for a burst of changes to finish (`DEBOUNCE_MS`) |
| `placementWatcher.resources` | `{}` | Container resource requests and limits |

The chart also sets `DIRECTORY_URL` and `KRB5_CONFIG`. The watcher signs in as `sv1placementwatcher`, from a `KerberosKey` in `deploy/templates/auth/principals/service-clients.yaml`.

## Interfaces

- **ConfigDB, read.** The `ISA-95 placement` and `ISA-95 vocabulary` applications, the members of the ISA-95 level classes, `General information` and `Device information`, and Edge Agent configs.
- **ConfigDB, write.** Edge Agent configs, by patching the hierarchy tags of one device at a time.

Its service role, `ISA-95 placement watcher`, comes from `acs-service-setup/dumps/isa95-placement.yaml`, which grants it only these reads and writes.

## Develop

Read the [contributor tutorial](../docs/development/README.md) for the shared setup first, then install the dependencies with npm 11.6.0 and `--install-links`, as [Testing ACS](../docs/development/testing.md#install-the-dependencies-first) explains:

```sh
npm install -g npm@11.6.0
cd acs-placement-watcher
npm install --install-links
```

`lib/git-version.js` is checked in with the revision `dev`, and the image build overwrites it. To run the watcher against a test install, set `DIRECTORY_URL` and the credentials of an account in the placement watcher role (for example `SERVICE_USERNAME` and `SERVICE_PASSWORD`), then run `npm start`. It writes to Edge Agent configs on that install, so do not point it at an install whose devices matter.

To build and push an image of your change, follow [Build and push a service image](../docs/development/README.md#step-6-build-and-push-a-service-image) with `make -C acs-placement-watcher`. `make` runs ESLint over `bin` and `lib` first. The Makefile sets `k8s.deployment` to `placement-watcher` for `make deploy`.

## Test

```sh
cd acs-placement-watcher
npm test
```

`npm test` runs the Node.js test runner over `test/watcher.test.js`, which drives the watcher with a fake ConfigDB. It covers finding devices by `Instance_UUID`, the `If-Match` retries, vocabulary renames, removed placements and placements that do not render. No CI workflow runs these tests, so run them before you open a pull request.

## Related

- [ISA-95 placement](../docs/services/isa95-placement.md)
- [Data and the UNS](../docs/concepts/data-and-the-uns.md)
- [Edge Monitor](../acs-monitor/README.md), which tells the Edge Agent to reload the patched config

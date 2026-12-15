# Making a release

Every change to the AMRC Connectivity Stack (ACS) reaches a release through the `dev` branch. Maintainers publish release candidates from `dev` and promote an accepted candidate to a full release. Every ACS release tag, a candidate included, publishes the component images, the Java libraries and the Helm chart.

## Branches

| Branch | What goes on it | How it changes |
|---|---|---|
| `dev` | All work, including fixes. The default branch. | Pull requests |
| `feature/xxx` | Work that spans several pull requests and is tested as one. | Pull requests, then merged into `dev` when ready |
| `main` | The latest full release. | Fast-forwarded when a release is promoted |

```mermaid
flowchart LR
    prs[Pull requests] --> dev
    dev -- tag --> rc1[vX.Y.Z-rc.1]
    dev -- fixes, tag --> rc2[vX.Y.Z-rc.2]
    rc2 -- promote --> rel[vX.Y.Z]
    rel -- fast-forward --> main
```

- Release candidates are published from the head of `dev`. A fix for a release candidate is merged into `dev` like any other change. The next release candidate comes from the new head of `dev`, so the candidate includes everything else merged since the last one.
- A full release is tagged on exactly the commit of the release candidate that was accepted. Promoting a release candidate adds no new code.
- `main` is never committed to directly. The `main` branch only moves when a release is promoted, so `main` always points at the latest full release.

## Who can do what

Only the repository's maintainers and admins can publish a release or update `main`, because repository rulesets protect every `v*` tag (full releases and pre-releases alike) and the `main` branch. Nobody can force-push or delete `main`. Everyone else works through pull requests into `dev` or a `feature/` branch, under the review rules in [Contributing](../../CONTRIBUTING.md).

A maintainer makes a release by publishing a GitHub release. Publishing creates the tag and starts the `release.yaml` workflow, which chooses what to publish from the shape of the tag:

| Tag | Example | What is published |
|---|---|---|
| `vX.Y.Z`, with an optional pre-release part | `v7.13.0`, `v7.13.0-rc.1`, `v7.13.1-dev.1` | ACS itself (see [What a release publishes](#what-a-release-publishes)) |
| `js/<library>/vX.Y.Z` | `js/service-client/v2.0.0` | The JavaScript library in `lib/js-<library>`, to npm |
| `rs/<library>/vX.Y.Z` | `rs/edge-driver/v0.1.0` | Nothing. The tag exists so that Rust drivers outside this repository can pin the library with a Git dependency. |

## Normal work

Branch from `dev` and open the pull request against `dev`. Work that spans several pull requests and needs testing as a whole goes on a `feature/xxx` branch first, as [Contributing](../../CONTRIBUTING.md) describes.

## Publishing a release candidate

Replace `vX.Y.Z` with the version you are releasing.

The release notes go on the GitHub release. Before you publish, write them in a Markdown file outside the repository, such as `notes.md`. Cover every user-visible change merged into `dev` since the last full release, with a `###` heading for each, and say what an operator must do before or after upgrading. The "Release notes" section of each pull request's description, which the pull request template asks for, is the starting point. Leave out changes users will not notice.

```sh
git fetch origin
sha=$(git rev-parse origin/dev)
gh release create vX.Y.Z-rc.1 --target "$sha" --prerelease --notes-file notes.md --generate-notes
```

GitHub puts the notes from the file above the list of pull requests it generates.

Pass the commit rather than `--target dev`, so the release candidate is exactly the `dev` you checked, even if a pull request is merged while you are publishing.

To fix something found in a release candidate, merge the fix into `dev` and publish the next release candidate (`vX.Y.Z-rc.2`) the same way. Its notes still cover everything since the last full release, so add the new changes to the same file.

## Promoting a release candidate to a release

```sh
git fetch origin --tags
sha=$(git rev-parse 'vX.Y.Z-rc.2^{commit}')
gh release create vX.Y.Z --target "$sha" --notes-file notes.md --generate-notes
git push origin "$sha:refs/heads/main"
```

Use the notes of the release candidate you are promoting. If you no longer have the file, copy the notes from the top of that candidate's GitHub release, without the generated list of pull requests.

The push to `main` is always a fast-forward, because every release candidate is a commit on `dev` and `dev` is never rewound. If the push is rejected, something has been committed to `main` outside a release. Find out what before you go further, and do not force-push.

Then follow the [Getting started](../getting-started/README.md) pages against the new release, and correct on `dev`, in a pull request, any step whose Admin page, button or field name no longer matches what the release shows. The pull request does not change the release, because the release is the release candidate's commit. Readers get the updated pages from `dev`, which is the repository's default branch.

The notes for v7.20.0 and earlier releases are in [`docs/reference/release-notes.md`](../reference/release-notes.md). That page is not updated for new releases.

## Patch releases

A patch release follows the same path: merge the fix into `dev`, publish `vX.Y.Z-rc.1` with the patch version from the head of `dev`, with its release notes, and promote it as for any other release.

The patch includes everything merged into `dev` since the last release, not only the fix. If those changes include new features, consider making a minor release instead.

## Backing out unstable work

If something merged into `dev` turns out to be unstable, revert it on a branch from `dev` and open a pull request with the revert. For a pull request that was squashed, revert its commit with `git revert <commit>`. For one merged with a merge commit, run `git revert -m 1 <merge-commit>`, which keeps the `dev` side of the merge.

Do not rewind or force-push `dev` or `main`. When the work is ready again, revert the revert.

## Test builds of a branch

To get images from a branch without making a release candidate, publish a pre-release tagged `vX.Y.Z-dev.N` with the branch as its target. Test builds are not releases, so install them only on test clusters.

## What a release publishes

An ACS release tag runs `.github/workflows/publish.yml`, which publishes:

- Images: CI pushes every component image it builds to `ghcr.io/amrc-factoryplus/<component>`, tags the image with the release tag (for example `ghcr.io/amrc-factoryplus/acs-configdb:v7.13.0`), and signs it with cosign. The Edge Agent, the drivers, `acs-edge-sync`, `acs-krb-keys-operator` and `acs-monitor` are built for `linux/amd64` and `linux/arm64`. The other central service images are built for `linux/amd64` only.
- Content tags: every image the chart runs as a long-lived service, and the edge images (`acs-edge`, the `edge-*` drivers, `acs-edge-sync`, `acs-monitor` and `acs-opcua-server-edge`), also get a content tag such as `src-7a979a5a3178`. The two images that only run in the service-setup Job, `acs-service-setup` and `edge-helm-charts`, keep the release tag, because the Job runs on every upgrade anyway. `tools/content-tag.sh` makes it from the git trees of the image's source directories and the digests of its base images. CI adds the tag only when no earlier release added it, and the packaged chart lists these tags by repository in `deploy/content-tags.yaml`. So an upgrade that doesn't change a service renders the same pods for it, and Kubernetes leaves it running. The tags are kept out of the chart values so that `--reuse-values` or a copied values file can't pin an old image. A site that sets `acs.defaultTag` or an image's own `tag` gets that tag instead, and a site that sets `acs.contentTags: false` gets the release tag. Service setup passes the edge images' tags to the `edge-helm-charts` image, which writes them into the edge charts as `content-tags.json`, so an upgrade that doesn't change an Edge Agent or its drivers leaves it running. To give another image a content tag, add it to the list at the top of `tools/content-tag.sh` with every directory its build reads. A Dockerfile that builds `FROM` a variable, such as `${base_version}`, gets the variable's value from `CONTENT_TAG_ARGS`, which `publish.yml` sets to the build args it gives the image builds: keep the two in step. An entry written `SERVICE:name=value` applies to that image only, which is how `acs-ingest` gets the Elixir base version. `tools/content-tag-test.sh` checks the list against the Dockerfiles' `COPY --from=lib` and `--from=spi` lines and `lib` mounts, and the in-tree dependencies in poms, `package.json`, `Cargo.toml` and `mix.exs` files, and checks that every base image can be named with the build args `publish.yml` gives. It does not check the other build settings in `publish.yml`, such as the platforms an image is built for. `deploy/test/content-tags.sh` renders the chart at two versions with the same content tags and checks that every Deployment, StatefulSet and DaemonSet comes out the same, so a pod template that names the chart version fails it.
- Java libraries: `lib/java-base-pom` and `lib/java-service-client` go to GitHub Packages with the release version.
- The Helm chart: the chart in `deploy/` is packaged with the release version, without its leading `v`, as both its chart version and app version. The packaged chart goes on the `release` branch, and the Helm repository at `https://amrc-factoryplus.github.io/amrc-connectivity-stack/build` serves it.

Release candidates and test builds publish the same way, so their charts also appear in the Helm repository. Helm skips pre-release versions unless you pass `--devel` or name the version, so `helm install` and `helm upgrade` without a version only pick up full releases.

A release does not build these images:

- `acs-opensearch` and `acs-openmetadata` patch upstream images and carry the upstream version (`3.8.0-patched` and `2.0.6-patched`). A maintainer builds and pushes them with `make` in their folders when they change.
- The base images (`acs-base-js-build`, `acs-base-js-run`, `acs-base-pg-build`, `acs-base-pg-run`, `acs-base-ex-build` and `acs-base-ex-run`) have their own versions, set by `BASE_JS_VERSION` and `BASE_EX_VERSION` at the top of `publish.yml`. A release builds a base image only when its version is missing from GHCR, so a change to a Dockerfile in `acs-base-images` takes effect only after you raise the version in `publish.yml`.

## Library releases

To release a JavaScript library under `lib/`, publish a GitHub release whose tag names the library, such as `js/service-client/v2.1.0`, with `dev` as its target. The `js-lib.yaml` workflow sets the package version from the tag and publishes the package to npm with npm trusted publishing. Trusted publishing has to be set up for each package on npmjs.com before its first release.

Rust library tags (`rs/<library>/vX.Y.Z`) publish nothing. [Writing a Rust driver](rust-drivers.md) explains how a driver outside this repository uses them.

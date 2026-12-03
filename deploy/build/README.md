# Packaged chart output

This directory is where the release workflow writes the packaged ACS Helm chart. It is for maintainers. If you want to install ACS, you do not need anything from here, because you install the chart from the published Helm repository:

```sh
helm repo add acs https://amrc-factoryplus.github.io/amrc-connectivity-stack/build
helm repo update
```

The chart source is the parent directory, [`deploy/`](../README.md).

## How the Helm repository is built

When a GitHub release is published with a plain `vSEMVER` tag (for example `v7.12.0`), the release workflow runs `.github/workflows/publish.yml`. Tags with a library prefix, such as `js/<lib>/vSEMVER` or `rs/<lib>/vSEMVER`, are library releases and do not build the chart (`.github/workflows/release.yaml`).

The publish workflow then does the following:

1. It packages `deploy/` into this directory with `helm package`, setting both the chart version and the app version to the tag without its leading `v`. The `version` in `deploy/Chart.yaml` is a placeholder that this step overrides.
2. It checks out the `release` branch, adds the new package to its `build/` directory and rebuilds `index.yaml` with `helm repo index --url https://amrc-factoryplus.github.io/amrc-connectivity-stack/build`.
3. It commits the result to the `release` branch, which GitHub Pages serves at the repository URL above.

Release candidates and development builds (for example `7.12.0-rc.1`) go into the same repository. Helm ignores these pre-release versions unless you pass `--devel` or name the version, so `helm install` without `--version` installs the latest full release.

Nothing in this directory is committed apart from this README. The release process as a whole is described in [Releasing](../../docs/development/releasing.md).

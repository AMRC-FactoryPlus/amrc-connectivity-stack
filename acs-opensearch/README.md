# ACS OpenSearch image

`acs-opensearch` builds the OpenSearch image that the optional OpenMetadata deployment uses, with its bundled log4j replaced by a fixed release. The [`acs-openmetadata` README](../acs-openmetadata/README.md) covers the rest of the OpenMetadata deployment.

| | |
|---|---|
| Type | Support image |
| Status | Stable |
| Language | Dockerfile |
| Image | `ghcr.io/amrc-factoryplus/opensearch:3.8.0-patched` |
| Helm values key | `openmetadata-dependencies.opensearch.image` in `deploy/values.yaml` |

## What the OpenSearch image does

OpenSearch is the search index behind OpenMetadata, deployed by the `openmetadata-dependencies` chart when OpenMetadata is on. `deploy/values.yaml` points that chart at this image:

```yaml
openmetadata-dependencies:
  opensearch:
    image:
      repository: ghcr.io/amrc-factoryplus/opensearch
      tag: "3.8.0-patched"
```

The `Dockerfile` starts `FROM opensearchproject/opensearch:3.8.0`, which bundles `log4j-core` and `log4j-api` 2.25.4 in two places. The `Dockerfile` replaces both copies with 2.26.1 from Maven Central:

- `/usr/share/opensearch/lib`, the main OpenSearch classpath
- `/usr/share/opensearch/performance-analyzer-rca/lib`, the classpath of the Performance Analyzer agent

The Performance Analyzer agent runs as a separate JVM and loads its own copy of log4j, through `OPENSEARCH_ADDITIONAL_CLASSPATH_DIRECTORIES` in `performance-analyzer-agent-cli`. Patching the main classpath alone would leave the agent on the old version.

The log4j 2 API does not change between patch releases, so OpenSearch works unchanged. Keep `LOG4J_VERSION` the same as in [`acs-openmetadata/Dockerfile`](../acs-openmetadata/Dockerfile).

The upstream image is built on Amazon Linux 2023, which has neither `curl` nor `wget`, so the `Dockerfile` downloads the jars with `ADD` and a URL. The `opensearch` user does not own `/usr/share/opensearch/lib`, so the `Dockerfile` switches to `root` for the change and back to `opensearch` afterwards.

## Develop

You need `docker buildx` and the [`crane`](https://github.com/google/go-containerregistry) command line tool. CI does not build this image, so build and push it by hand when it changes:

```bash
cd acs-opensearch
make build
```

`make build` (from `mk/acs.docker.mk`) builds and pushes `<registry>/opensearch:3.8.0-patched` for `linux/amd64`, then runs `crane flatten` on the pushed image. Flattening removes the deleted jars from the image rather than hiding them behind a whiteout, as the [`acs-openmetadata` README](../acs-openmetadata/README.md#build-the-ingestion-image) explains. The `Makefile` sets `version=3.8.0` with `=` rather than `?=`, so the tag follows the upstream OpenSearch version, not the ACS release version.

When OpenSearch has a new release:

1. Change the `FROM` tag in the `Dockerfile` and `version` in the `Makefile`.
2. Check which log4j the new image bundles in both folders. If both are already at a fixed version, remove this image and point `openmetadata-dependencies.opensearch.image` back at `opensearchproject/opensearch`.
3. Otherwise build and push the image, and change `openmetadata-dependencies.opensearch.image.tag` to match.

## Test

There are no automated tests. After a change, check that the new image holds only the new log4j jars in both folders. Then install the image on a test cluster with OpenMetadata on, and check that the OpenSearch pod becomes ready and that search works in OpenMetadata.

## Related

- [OpenMetadata](../docs/services/openmetadata.md)

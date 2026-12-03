# Flux system manifest

The `flux-system` directory holds the manifest that installs [Flux](https://fluxcd.io) on an edge cluster. Update the manifest here to change the version of Flux that edge clusters run.

The Flux manifest is not a Helm chart. `flux-system.yaml` is a plain Kubernetes manifest, made by `flux install --export`, because Flux has to be running before an edge cluster can apply any Helm chart. The comment at the top of the file says which Flux version the manifest installs.

The manifest is published to the `shared/helm` repository with the other charts, and ACS then uses the manifest in these places:

- The Cluster Manager reads `flux-system/flux-system.yaml` from `shared/helm` and puts the manifest in the bootstrap script of each new edge cluster. The bootstrap script applies the manifest with `kubectl apply`.
- Each edge cluster's own repository has a Flux Kustomization named `flux-system`, which applies the `./flux-system` path of the `helm-charts` GitRepository every 3 hours. When a new manifest reaches `main` of `shared/helm` in an ACS release, Flux upgrades itself on every edge cluster.

## Update Flux

Install the `flux` CLI of the version you want, then run the script from this directory:

```sh
cd edge-helm-charts/charts/flux-system
./update.sh
```

The script deletes every `.yaml` file in the directory, writes a new `flux-system.yaml` with `flux install --export`, and then runs `git add .` and `git commit -v`, which opens your editor for the commit message. Check the diff before you commit.

A Flux upgrade can change or remove API versions that the ACS templates use. The HelmRelease and GitRepository templates that Edge Sync applies are in `acs-service-setup/dumps/helm.yaml`, and the Flux templates for a cluster's repository are in `acs-service-setup/dumps/clusters.yaml`. Check the templates in both files against the new version.

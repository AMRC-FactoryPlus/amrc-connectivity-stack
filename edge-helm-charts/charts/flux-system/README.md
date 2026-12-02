# Flux system manifests

This is not a Helm chart, this is a plain Kubernetes manifest, to be
applied with `kubectl apply` or via a Flux Kustomization.

We cannot apply Helm charts to an edge cluster until Flux is running.

This folder is frozen at Flux 2.7.5. Edge clusters that haven't been
moved yet still apply it, and the Cluster Manager moves each one to a
`flux-system-v<version>` folder when it takes its first Flux step. See
`docs/architecture/edge-management/platform-manager.md`.

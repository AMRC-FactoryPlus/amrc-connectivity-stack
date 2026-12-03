{{/*
Define the image for a container.
*/}}
{{- define "edge-cluster.image" -}}
{{- $root := index . 0 -}}
{{- $key := index . 1 -}}
{{- $image := $root.Values.image -}}
{{- $spec := merge (get $image $key) $image.default -}}
image: "{{ $spec.registry }}/{{ $spec.repository }}:{{ $spec.tag }}"
imagePullPolicy: {{ $spec.pullPolicy }}
{{- end }}


{{/*
Whether to run system-upgrade-controller. Not when it is turned off, and
not when the cluster already has one installed by something else (a
Rancher-managed cluster, say): two controllers would fight over the same
Plans, and Helm refuses to take over resources it did not create, which
would stop this whole chart upgrading.
*/}}
{{- define "edge-cluster.systemUpgrade" -}}
{{- if .Values.systemUpgrade.enabled -}}
{{- $crd := lookup "apiextensions.k8s.io/v1" "CustomResourceDefinition" "" "plans.upgrade.cattle.io" -}}
{{- if not $crd -}}
true
{{- else if eq (dig "metadata" "annotations" "meta.helm.sh/release-name" "" $crd) .Release.Name -}}
true
{{- end -}}
{{- end -}}
{{- end }}

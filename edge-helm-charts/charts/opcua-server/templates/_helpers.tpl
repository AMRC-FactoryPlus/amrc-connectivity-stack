{{- define "opcua-server.image" -}}
{{- $root := index . 0 -}}
{{- $key := index . 1 -}}
{{- $image := $root.Values.image -}}
{{- $own := deepCopy (get $image $key) -}}
{{- $spec := merge (deepCopy $own) $image.default -}}
{{- $tag := include "opcua-server.tag" (list $root $own $spec) -}}
image: "{{ $spec.registry }}/{{ $spec.repository }}:{{ $tag }}"
imagePullPolicy: {{ $spec.pullPolicy }}
{{- end }}

{{- define "opcua-server.k8sname" }}
    {{- $lc := . | lower }}
    {{- $rp := regexReplaceAllLiteral "[^a-z0-9-]+" $lc "-" }}
    {{- $rp | trimAll "-" }}
{{- end }}

{{/*
The tag for an image. An image with no tag or registry of its own, and
still at the registry and tag the release wrote into image.default,
uses its content tag from content-tags.json if it has one. Service
setup writes that file (see edge-helm-charts/lib/content-tags.js). A
content tag names an image by its sources, so a release that doesn't
change an image keeps its tag and the pod keeps running. An Edge
deployment that pins image.default, or the image's own tag or
registry, keeps its pin. Takes (list $root $own $spec): the image's own
settings, and the settings merged with image.default.
*/}}
{{- define "opcua-server.tag" -}}
    {{- $root := index . 0 }}
    {{- $own := index . 1 }}
    {{- $spec := index . 2 }}
    {{- $release := $root.Files.Get "content-tags.json" | default "{}" | fromJson }}
    {{- $tag := $spec.tag }}
    {{- if and (not $own.tag) (not $own.registry) $release.tag
            (eq (toString $spec.tag) (toString $release.tag))
            (eq (toString $spec.registry) (toString $release.registry)) }}
        {{- $tag = get (default dict $release.tags) (toString $spec.repository) | default $spec.tag }}
    {{- end }}
    {{- $tag }}
{{- end }}

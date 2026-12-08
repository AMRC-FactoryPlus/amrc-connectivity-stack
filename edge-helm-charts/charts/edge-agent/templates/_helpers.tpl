{{- define "edge-agent._image" -}}
image: "{{ .registry }}/{{ .repository }}:{{ .tag }}"
imagePullPolicy: "{{ .pullPolicy }}"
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
{{- define "edge-agent.tag" -}}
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

{{/*
The image for a container: (list $root $image), where $image is a name
from the image list or a full image spec. Defaults come from
image.default. The values are copied, not merged in place, so an image
used twice gets the same tag both times.
*/}}
{{- define "edge-agent.image" }}
    {{- $root := index . 0 }}
    {{- $image := index . 1 }}
    {{- $images := $root.Values.image }}
    {{- $own := $image }}
    {{- if kindIs "string" $image }}
        {{- $own = get $images $image }}
    {{- end }}
    {{- $own = deepCopy (default dict $own) }}
    {{- $spec := merge (deepCopy $own) $images.default }}
    {{- $_ := set $spec "tag" (include "edge-agent.tag" (list $root $own $spec)) }}
    {{- include "edge-agent._image" $spec }}
{{- end }}

{{/* Grr this wretched language is awful */}}
{{- define "edge-agent.k8sname" }}
    {{- $lc := . | lower }}
    {{- $rp := regexReplaceAllLiteral "[^a-z0-9-]+" $lc "-" }}
    {{- $rp | trimAll "-" }}
{{- end }}

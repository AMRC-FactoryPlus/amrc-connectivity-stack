{{- define "acs.image" -}}
{{- $root := index . 0 -}}
{{- $key := index . 1 -}}
{{- $image := $root.Values.image -}}
{{- $spec := merge (get $image $key) $image.default -}}
image: "{{ $spec.registry }}/{{ $spec.repository }}:{{ $spec.tag }}"
imagePullPolicy: {{ $spec.pullPolicy }}
{{- end }}

{{- define "acs.k8sname" }}
{{- .Values.name | lower | replace "_" "-" }}
{{- end }}

{{- define "ntp.chrony-conf" -}}
# Written by the ACS ntp-server chart
{{- range .Values.ntpServers }}
server {{ . }} iburst
{{- end }}
{{- with .Values.follow }}
# Follow this server when the upstream servers are lost
server {{ . }} iburst
{{- end }}
# With no source left, serve this host's clock, so clients stay
# consistent with each other
local stratum 10
driftfile /var/lib/chrony/chrony.drift
makestep 0.1 3
allow all
{{- end }}

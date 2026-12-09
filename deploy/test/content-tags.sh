#!/bin/sh
# ACS chart
# Check that content tags keep every service and the Edge Agents running over an upgrade
# Copyright 2026 University of Sheffield
#
# A released chart lists a content tag for every service image in
# content-tags.yaml (see tools/content-tag.sh). An upgrade to a chart
# with a new version but the same content tags must render the same pod
# specs for every Deployment, StatefulSet and DaemonSet, or Kubernetes
# restarts them: the broker's clients lose their connections, and the
# Directory asks every Sparkplug node to rebirth. This also checks the tag precedence, and that
# the broker rolls with a surge behind a readiness probe, and that
# service setup hands the edge images' content tags to the edge charts.
#
# The chart is rendered without its subcharts, which these templates
# don't use, so no chart repository is needed.

set -eu

here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

cp -R "$here/.." "$tmp/chart"
rm -rf "$tmp/chart/charts" "$tmp/chart/Chart.lock" "$tmp/chart/test"
# Drop the dependencies block, which runs from its key to the next
# top-level key or the end of the file.
awk '/^dependencies:/ { skip = 1; next } skip && /^[^ #-]/ { skip = 0 } !skip' \
    "$tmp/chart/Chart.yaml" > "$tmp/Chart.yaml"
mv "$tmp/Chart.yaml" "$tmp/chart/Chart.yaml"

# The chart as the release build stamps it, and as it is in git.
cp "$tmp/chart/content-tags.yaml" "$tmp/unstamped.yaml"
cp "$tmp/unstamped.yaml" "$tmp/stamped.yaml"
cat >> "$tmp/stamped.yaml" <<'TAGS'
acs-mqtt: src-aaaaaaaaaaaa
acs-identity: src-bbbbbbbbbbbb
acs-krb-keys-operator: src-cccccccccccc
acs-krb-utils: src-dddddddddddd
acs-ingest: src-111111111111
acs-edge: src-eeeeeeeeeeee
edge-modbus: src-ffffffffffff
TAGS
# Every other image in the list gets a tag of its own too, as the
# release build gives them.
"$here/../../tools/content-tag.sh" --images | awk '{ print $1 }' \
    | while read -r image
    do
        grep -q "^$image:" "$tmp/stamped.yaml" \
            || echo "$image: src-$(printf '%s' "$image" | cksum | cut -c1-12 | awk '{ printf "%012d", $1 }')"
    done >> "$tmp/stamped.yaml"
stamped () { cp "$tmp/stamped.yaml" "$tmp/chart/content-tags.yaml"; }
unstamped () { cp "$tmp/unstamped.yaml" "$tmp/chart/content-tags.yaml"; }

# The long-running workloads, from a chart packaged at the given
# version. helm package sets the app version to the release version
# too. Every optional component is turned on, so its pods are checked.
# Jobs are left out: service setup runs on every upgrade anyway.
pods () {
    version="$1"; shift
    sed -i.bak -e "s/^version: .*/version: $version/" \
        -e "s/^appVersion: .*/appVersion: \"$version\"/" "$tmp/chart/Chart.yaml"
    helm template acs "$tmp/chart" -n factory-plus \
        --set acs.baseUrl=example.com \
        --set briefcase.enabled=true \
        --set metadb.enabled=true \
        "$@" \
        | awk '/^---/ { pod = 0 } /^kind: (Deployment|StatefulSet|DaemonSet)[[:space:]]*$/ { pod = 1 } pod'
}

failed=0
ok () { echo "ok $1"; }
fail () { echo "FAIL $1"; failed=1; }
expect () {
    case "$2" in
        *"$3"*) ok "$1" ;;
        *) fail "$1: no $3"; echo "$2" | sed 's/^/  /' | head -40 ;;
    esac
}
reject () {
    case "$2" in
        *"$3"*) fail "$1: found $3" ;;
        *) ok "$1" ;;
    esac
}

stamped
old=$(pods 7.1.0)
new=$(pods 7.2.0)
if [ "$old" = "$new" ]
then
    ok "same content tags render the same pods across chart versions"
else
    fail "pods differ across chart versions with the same content tags"
    echo "$old" > "$tmp/old"; echo "$new" > "$tmp/new"
    diff -u "$tmp/old" "$tmp/new" | sed 's/^/  /'
fi

expect "broker uses its content tag" "$new" 'acs-mqtt:src-aaaaaaaaaaaa"'
expect "KDC uses its content tag" "$new" 'acs-identity:src-bbbbbbbbbbbb"'
expect "operator uses its content tag" "$new" 'acs-krb-keys-operator:src-cccccccccccc"'
expect "wait-for-kdc uses its content tag" "$new" 'acs-krb-utils:src-dddddddddddd"'
expect "acs-ingest uses its content tag" "$new" 'acs-ingest:src-111111111111"'
for image in $(grep -v '^#' "$tmp/stamped.yaml" | awk -F: '{ print $1 }')
do
    case "$image" in acs-edge|acs-edge-sync|acs-opcua-server-edge|edge-*) continue ;; esac
    expect "$image uses its content tag" "$new" "$image:$(awk -v i="$image" -F': ' '$1 == i { print $2 }' "$tmp/stamped.yaml")\""
done
reject "no service pod uses the chart version" "$new" ':v7.2.0"'

# The console shows the installed release from a ConfigMap mounted as a
# directory, which Kubernetes updates without restarting the pod.
admin=$(helm template acs "$tmp/chart" -n factory-plus \
    --set acs.baseUrl=example.com --show-only templates/admin/admin.yaml)
expect "the console's release file names the chart version" "$admin" 'version.json: "{\"version\":\"v7.2.0\"}"'
expect "the console mounts its release file" \
    "$(echo "$admin" | grep -A2 'name: release$' | head -3)" 'mountPath: /usr/share/nginx/html/release'

off=$(pods 7.2.0 --set acs.contentTags=false)
expect "acs.contentTags=false uses the chart version" "$off" 'acs-mqtt:v7.2.0"'
reject "acs.contentTags=false leaves no content tag" "$off" 'src-'

reused=$(pods 7.2.0 --set mqtt.image.contentTag=src-000000000000)
reject "a contentTag in the values is ignored" "$reused" 'src-000000000000'

site=$(pods 7.2.0 --set acs.defaultTag=v9.9.9)
expect "acs.defaultTag beats the content tag" "$site" 'acs-mqtt:v9.9.9"'
reject "acs.defaultTag leaves no content tag" "$site" 'src-'

own=$(pods 7.2.0 --set mqtt.image.tag=v1.2.3)
expect "the image's own tag beats everything" "$own" 'acs-mqtt:v1.2.3"'

unstamped
plain=$(pods 7.2.0)
expect "an unstamped chart uses the chart version" "$plain" 'acs-mqtt:v7.2.0"'
reject "an unstamped chart has no content tag" "$plain" 'src-'

# Service setup hands the edge images' content tags to the edge Helm
# charts it publishes, so upgrades leave Edge Agents running too.
stamped
edge_tags () {
    helm template acs "$tmp/chart" -n factory-plus \
        --set acs.baseUrl=example.com \
        --show-only templates/service-setup.yaml "$@" \
        | awk '/- name: edge-helm-charts/ { p = 1 } p && /- name: split-drivers/ { p = 0 } p' \
        | grep -A1 'name: CONTENT_TAGS' || true
}
edge=$(edge_tags)
expect "service setup passes the edge content tags" "$edge" '\"acs-edge\":\"src-eeeeeeeeeeee\"'
expect "service setup passes the driver content tags" "$edge" '\"edge-modbus\":\"src-ffffffffffff\"'
reject "acs.contentTags=false passes no edge content tags" \
    "$(edge_tags --set acs.contentTags=false)" 'CONTENT_TAGS'
reject "acs.defaultTag passes no edge content tags" \
    "$(edge_tags --set acs.defaultTag=v9.9.9)" 'CONTENT_TAGS'
reject "an edge-helm-charts tag of its own passes no edge content tags" \
    "$(edge_tags --set edgeHelm.image.tag=v9.9.9)" 'CONTENT_TAGS'
unstamped
expect "an unstamped chart passes no edge content tags" "$(edge_tags)" 'value: "{}"'

broker=$(helm template acs "$tmp/chart" -n factory-plus \
    --set acs.baseUrl=example.com --show-only templates/mqtt/mqtt.yaml)
expect "broker surges a new pod" "$broker" 'maxSurge: 1'
expect "broker keeps the old pod until the new one is ready" "$broker" 'maxUnavailable: 0'
expect "broker has a readiness probe on 1883" \
    "$(echo "$broker" | sed -n '/readinessProbe:/,/periodSeconds/p')" 'port: 1883'

exit $failed

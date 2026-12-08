#!/bin/sh
# ACS edge Helm charts
# Check that content tags keep Edge Agents running over an upgrade
# Copyright 2026 University of Sheffield
#
# Every release writes its version into the edge charts' image tags, so
# without content tags every upgrade changes every Edge Agent's pod
# spec and Kubernetes restarts it, losing its data while it is down.
# Service setup now writes the edge images' content tags into the
# charts (lib/content-tags.js). This stamps the charts as the image
# build does, writes the tags with that code, and checks that two
# releases with the same content tags render the same pods, and that an
# Edge deployment's own image settings still win.

set -eu

here=$(cd "$(dirname "$0")" && pwd)
top=$(cd "$here/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

REGISTRY=ghcr.io/amrc-factoryplus
TAGS='{
    "acs-edge": "src-aaaaaaaaaaaa",
    "edge-modbus": "src-bbbbbbbbbbbb",
    "edge-rest": "src-cccccccccccc",
    "acs-edge-sync": "src-dddddddddddd",
    "acs-krb-keys-operator": "src-eeeeeeeeeeee",
    "acs-monitor": "src-ffffffffffff",
    "acs-opcua-server-edge": "src-111111111111"
}'

# Copy the charts and stamp them as the image build does, then write
# the content tags as service setup does. With no tags, write none.
stamp () {
    version="$1" tags="$2"
    rm -rf "$tmp/charts"
    cp -R "$top/charts" "$tmp/charts"
    for c in edge-agent edge-cluster opcua-server
    do
        sed -i.bak -e "s!%%TAG%%!$version!g" \
            -e "s!%%REGISTRY%%!$REGISTRY!g" \
            -e "s!%%PULLPOLICY%%!IfNotPresent!g" \
            "$tmp/charts/$c/values.yaml"
    done
    CHARTS="$tmp/charts" VERSION="$version" TAGS="$tags" REGISTRY="$REGISTRY" \
        node --input-type=module -e "
            import { write_content_tags } from '$top/lib/content-tags.js';
            write_content_tags({
                dir:        process.env.CHARTS,
                registry:   process.env.REGISTRY,
                tag:        process.env.VERSION,
                json:       process.env.TAGS,
                log:        () => {},
            });
        "
}

agent_values="$tmp/agent.yaml"
cat > "$agent_values" <<'VALUES'
name: Agent-One
uuid: 11111111-1111-4111-8111-111111111111
cluster: example-cluster
directory_url: http://directory.example
drivers:
  Serial-Rig:
    image: modbus
  Second-Rig:
    image: modbus
  rest-api:
    image:
      repository: edge-rest
  pinned:
    image:
      repository: edge-sim
      tag: v6.0.0
authGroup:
  edgeAgent: 00000000-0000-4000-8000-0000000000aa
VALUES

agent () {
    helm template t "$tmp/charts/edge-agent" -n edge -f "$agent_values" "$@" \
        --show-only templates/edge-agent.yaml \
        | awk '/^kind: Deployment/ { p = 1 } /^---/ { p = 0 } p'
}
cluster () {
    helm template t "$tmp/charts/edge-cluster" -n edge \
        --set cluster.name=example-cluster \
        --set cluster.uuid=22222222-2222-4222-8222-222222222222 \
        --set cluster.domain=example.com \
        --set cluster.directory=http://directory.example \
        --set krb5.realm=EXAMPLE.COM \
        --set uuid.class.edgeAccount=00000000-0000-4000-8000-0000000000bb \
        --set uuid.group.edgeSync=00000000-0000-4000-8000-0000000000cc \
        --set uuid.group.edgeMonitor=00000000-0000-4000-8000-0000000000dd \
        --show-only templates/edge-sync.yaml \
        --show-only templates/krb-keys.yaml \
        --show-only templates/monitor.yaml "$@" \
        | grep 'image:'
}
opcua () {
    helm template t "$tmp/charts/opcua-server" -n edge \
        --set name=opcua --set uuid=33333333-3333-4333-8333-333333333333 \
        --show-only templates/deployment.yaml "$@"
}

failed=0
ok () { echo "ok $1"; }
fail () { echo "FAIL $1"; failed=1; }
expect () {
    case "$2" in
        *"$3"*) ok "$1" ;;
        *) fail "$1: no $3"; echo "$2" | grep 'image:' | sed 's/^/  /' ;;
    esac
}
reject () {
    case "$2" in
        *"$3"*) fail "$1: found $3"; echo "$2" | grep 'image:' | sed 's/^/  /' ;;
        *) ok "$1" ;;
    esac
}
same () {
    if [ "$2" = "$3" ]
    then
        ok "$1"
    else
        fail "$1"
        echo "$2" > "$tmp/a"; echo "$3" > "$tmp/b"
        diff -u "$tmp/a" "$tmp/b" | sed 's/^/  /'
    fi
}
count () { echo "$2" | grep -c "$1" || true; }

stamp v7.1.0 "$TAGS"
old_agent=$(agent); old_cluster=$(cluster); old_opcua=$(opcua)
stamp v7.2.0 "$TAGS"
new_agent=$(agent); new_cluster=$(cluster); new_opcua=$(opcua)

same "same content tags render the same Edge Agent across releases" "$old_agent" "$new_agent"
same "same content tags render the same edge cluster services across releases" "$old_cluster" "$new_cluster"
same "same content tags render the same OPC UA server across releases" "$old_opcua" "$new_opcua"

expect "the Edge Agent uses its content tag" "$new_agent" "$REGISTRY/acs-edge:src-aaaaaaaaaaaa\""
same "a driver named from the image list uses its content tag, each time" \
    "$(count "edge-modbus:src-bbbbbbbbbbbb" "$new_agent")" 2
expect "a driver given by repository uses its content tag" "$new_agent" "edge-rest:src-cccccccccccc\""
expect "a driver with no content tag uses the release tag" \
    "$(agent --set drivers.udp-in.image.repository=edge-udp)" "edge-udp:v7.2.0\""
expect "a driver with its own tag keeps it" "$new_agent" "edge-sim:v6.0.0\""
expect "Edge Sync uses its content tag" "$new_cluster" "acs-edge-sync:src-dddddddddddd\""
same "every KerberosKey operator container uses its content tag" \
    "$(count "acs-krb-keys-operator:src-eeeeeeeeeeee" "$new_cluster")" \
    "$(count "acs-krb-keys-operator:" "$new_cluster")"
expect "the monitor uses its content tag" "$new_cluster" "acs-monitor:src-ffffffffffff\""
expect "the OPC UA server uses its content tag" "$new_opcua" "acs-opcua-server-edge:src-111111111111\""

pinned=$(agent --set image.default.tag=v6.5.0)
expect "a deployment that pins image.default.tag keeps it" "$pinned" "acs-edge:v6.5.0\""
reject "a deployment that pins image.default.tag gets no content tag" "$pinned" "src-"

mirror=$(agent --set image.default.registry=registry.example/acs)
expect "a deployment that pins image.default.registry keeps the release tag" \
    "$mirror" "registry.example/acs/acs-edge:v7.2.0\""
reject "a deployment that pins image.default.registry gets no content tag" "$mirror" "src-"

own=$(agent --set image.edgeAgent.tag=v1.2.3)
expect "an Edge Agent tag of its own wins" "$own" "acs-edge:v1.2.3\""
expect "an Edge Agent tag of its own leaves the drivers on content tags" \
    "$own" "edge-modbus:src-bbbbbbbbbbbb\""

own_reg=$(agent --set image.edgeAgent.registry=registry.example/acs)
expect "an Edge Agent registry of its own keeps the release tag" \
    "$own_reg" "registry.example/acs/acs-edge:v7.2.0\""

pinned_cluster=$(cluster --set image.default.tag=v6.5.0)
reject "an edge cluster that pins image.default.tag gets no content tag" "$pinned_cluster" "src-"
pinned_opcua=$(opcua --set image.opcua.tag=v6.5.0)
expect "an OPC UA server with its own tag keeps it" "$pinned_opcua" "acs-opcua-server-edge:v6.5.0\""

stamp v7.2.0 ""
plain=$(agent)
expect "charts without content tags use the release tag" "$plain" "acs-edge:v7.2.0\""
reject "charts without content tags have no content tag" "$plain" "src-"
if [ -e "$tmp/charts/edge-agent/content-tags.json" ]
then
    fail "no content tags writes no file"
else
    ok "no content tags writes no file"
fi
stamp v7.1.0 ""
same "charts without content tags still change the Edge Agent every release" \
    "$(count "v7.1.0" "$(agent)")" "$(count "v7.2.0" "$plain")"
reject "charts without content tags differ between releases" "$(agent)" "v7.2.0"

exit $failed

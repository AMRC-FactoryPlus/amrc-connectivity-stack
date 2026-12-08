#!/bin/sh
# ACS chart
# Check when the service-setup Job restarts the MQTT broker
# Copyright 2026 University of Sheffield
#
# A broker restart makes every client reconnect and authenticate at
# once, which costs each of them a minute or more of data. The Job's
# mqtt-acl container fingerprints the permissions the broker gives its
# clients, and restart-mqtt restarts the broker only when that
# fingerprint differs from the one stored on the broker's Deployment.
# This renders the Job, runs the restart-mqtt script against a stand-in
# kubectl, and checks what it did.
#
# The chart is rendered without its subcharts, which service-setup's
# template doesn't use, so no chart repository is needed.

set -eu

here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

cp -R "$here/.." "$tmp/chart"
rm -rf "$tmp/chart/charts" "$tmp/chart/Chart.lock" "$tmp/chart/test"
awk '/^dependencies:/ { skip = 1; next } skip && /^[^ #-]/ { skip = 0 } !skip' \
    "$tmp/chart/Chart.yaml" > "$tmp/Chart.yaml"
mv "$tmp/Chart.yaml" "$tmp/chart/Chart.yaml"

# The restart-mqtt script, rendered with the given values, reading its
# fingerprint from $tmp/mqtt-acl.
script () {
    helm template acs "$tmp/chart" -n factory-plus \
        --set acs.baseUrl=example.com \
        --show-only templates/service-setup.yaml "$@" \
        | awk '
            /- name: restart-mqtt/      { found = 1 }
            found && !body && /- \|$/   { body = 1; next }
            body {
                if (indent == 0) { match($0, /^ */); indent = RLENGTH }
                if ($0 != "" && match($0, /^ */) && RLENGTH < indent) exit
                print substr($0, indent + 1)
            }' \
        | sed "s|/mqtt-acl/|$tmp/mqtt-acl/|g" > "$tmp/restart.sh"
}

# A kubectl that logs its arguments. KUBECTL_ANNOTATION is the stored
# fingerprint; KUBECTL_FAIL names a subcommand that fails.
mkdir "$tmp/bin" "$tmp/mqtt-acl"
cat > "$tmp/bin/kubectl" <<'KUBECTL'
#!/bin/sh
echo "$*" >> "$KUBECTL_LOG"
[ "$1" = "${KUBECTL_FAIL:-}" ] && exit 1
[ "$1" = get ] && printf '%s' "${KUBECTL_ANNOTATION:-}"
exit 0
KUBECTL
chmod +x "$tmp/bin/kubectl"

failed=0
check () {
    if [ "$2" = "$3" ]; then
        echo "ok   $1"
    else
        echo "FAIL $1"
        echo "     want: $(echo "$3" | tr '\n' '|')"
        echo "     got:  $(echo "$2" | tr '\n' '|')"
        failed=1
    fi
}

# Run the script with a stored fingerprint and a new one (empty for no
# file), printing the exit code and the kubectl calls that change things.
run () {
    stored="$1" new="$2"; shift 2
    rm -f "$tmp/mqtt-acl/fingerprint" "$tmp/log"
    [ -n "$new" ] && echo "$new" > "$tmp/mqtt-acl/fingerprint"
    rc=0
    env PATH="$tmp/bin:$PATH" KUBECTL_LOG="$tmp/log" \
        KUBECTL_ANNOTATION="$stored" "$@" \
        sh "$tmp/restart.sh" > "$tmp/out" 2>&1 || rc=$?
    echo "exit $rc"
    grep -E '^(rollout restart|annotate)' "$tmp/log" \
        | sed -e 's/ -n factory-plus//' || true
}

script
check "unchanged permissions leave the broker running" \
    "$(run fp1 fp1)" \
    "exit 0
rollout restart deployment/openid"

check "changed permissions restart the broker and store the fingerprint" \
    "$(run fp1 fp2)" \
    "exit 0
rollout restart deployment/mqtt
annotate --overwrite deployment/mqtt factoryplus.app.amrc.co.uk/mqtt-acl=fp2
rollout restart deployment/openid"

check "the first run restarts the broker and stores the fingerprint" \
    "$(run '' fp1)" \
    "exit 0
rollout restart deployment/mqtt
annotate --overwrite deployment/mqtt factoryplus.app.amrc.co.uk/mqtt-acl=fp1
rollout restart deployment/openid"

check "no fingerprint restarts the broker and stores nothing" \
    "$(run fp1 '')" \
    "exit 0
rollout restart deployment/mqtt
rollout restart deployment/openid"

check "a failure to store the fingerprint does not fail the Job" \
    "$(run fp1 fp2 KUBECTL_FAIL=annotate)" \
    "exit 0
rollout restart deployment/mqtt
annotate --overwrite deployment/mqtt factoryplus.app.amrc.co.uk/mqtt-acl=fp2
rollout restart deployment/openid"

check "a failure to read the stored fingerprint restarts nothing" \
    "$(run fp1 fp2 KUBECTL_FAIL=get)" \
    "exit 1"

script --set openid.enabled=false
check "without OpenID only the broker is considered" \
    "$(run fp1 fp2)" \
    "exit 0
rollout restart deployment/mqtt
annotate --overwrite deployment/mqtt factoryplus.app.amrc.co.uk/mqtt-acl=fp2"

exit $failed

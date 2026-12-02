#!/bin/bash
# ACS Gateway Depot
# Copyright 2026 University of Sheffield AMRC
#
# Builds the depot stick where the Gateway Depot service serves it from,
# so people can download it from the Admin UI. The ACS Helm chart runs
# this as a Job on every install and upgrade. It does nothing if the
# stick already there was built from the same inputs.
#
#   DEPOT_DIR=/depot PUBLIC_URL=https://gateway-depot.<base> stick/bake.sh
#
# Set GATEWAY_CA_FILE to a CA certificate if the service's certificate
# does not come from a public CA. Set UBUNTU_ISO_URL to download Ubuntu
# from a mirror.

set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
. "$root/gateway/versions.env"
arch=amd64
dir="${DEPOT_DIR:?set DEPOT_DIR}"
url="${PUBLIC_URL:?set PUBLIC_URL}"
url="${url%/}"
ca="${GATEWAY_CA_FILE:-}"
[ -z "$ca" ] || [ -f "$ca" ] || { echo "No CA certificate at $ca." >&2; exit 1; }

export DEPOT_CACHE="$dir/cache"
stick="$dir/stick"
name="depot-stick-$arch.iso"
mkdir -p "$DEPOT_CACHE" "$stick"

# What the stick is built from. The service works out the same value to
# tell whether the stick it holds is current.
made_from="$( { printf '%s\n%s\n' "$url" "$UBUNTU_VERSION"
    cat "$root/gateway/agent/agent.py" "$root/stick/build-stick.sh"
    [ -z "$ca" ] || cat "$ca"; } | sha256sum | awk '{print $1}')"

# The stick leaves out Ubuntu's package pool, and the service serves it
# to gateways from the Ubuntu image (lib/mirror.js). This writes down
# where each file of the image's package lists and pool sits in the
# image, so the service can read them without unpacking it.
iso="$DEPOT_CACHE/ubuntu-$UBUNTU_VERSION-live-server-$arch.iso"
mirror_index () {
    local index="$stick/mirror-$arch.json"
    xorriso -indev "$iso" \
        -find /dists -type f -exec report_lba -- \
        -find /pool -type f -exec report_lba -- \
        2>/dev/null | awk -F ' *, *' \
        -v iso="../cache/$(basename "$iso")" -v size="$(stat -c %s "$iso")" '
        /^File data lba:/ {
            if ($1 !~ /: *0$/) { print "A file in the Ubuntu image has more than one extent" > "/dev/stderr"; exit 1 }
            p = $5; gsub(/^'\''\/|'\''$/, "", p)
            if (p ~ /^dists\/[^\/]+\/Release$/) { codename = p; sub(/^dists\//, "", codename); sub(/\/.*/, "", codename) }
            files = files (n++ ? ",\n" : "") sprintf("    \"%s\": [%.0f, %.0f]", p, $2 * 2048, $4)
        }
        END {
            if (!n || codename == "") { print "No package lists in the Ubuntu image" > "/dev/stderr"; exit 1 }
            printf "{\n  \"iso\": \"%s\",\n  \"iso_size\": %s,\n  \"codename\": \"%s\",\n  \"files\": {\n%s\n  }\n}\n", iso, size, codename, files
        }' > "$index.new"
    mv "$index.new" "$index"
}

if [ -f "$stick/$name" ] && grep -qs "\"made_from\": \"$made_from\"" "$stick/$name.json"; then
    [ -f "$iso" ] && mirror_index
    echo "==> The depot stick is already up to date"
    exit 0
fi

date +%s > "$stick/building"
trap 'rm -f "$stick/building" "$stick/$name.new"' EXIT

STICK_ONLY=yes "$root/stick/fetch.sh" "$arch"
mirror_index
"$root/stick/build-stick.sh" -l -u "$url" -a "$arch" -o "$stick/$name.new" ${ca:+-C "$ca"} >/dev/null

size="$(stat -c %s "$stick/$name.new")"
rm -f "$stick/$name.json"
mv "$stick/$name.new" "$stick/$name"
cat > "$stick/$name.json" <<JSON
{
  "arch": "$arch",
  "ubuntu": "$UBUNTU_VERSION",
  "size": $size,
  "built_at": $(date +%s)000,
  "made_from": "$made_from"
}
JSON
echo "==> Built $stick/$name ($size bytes) for $url"

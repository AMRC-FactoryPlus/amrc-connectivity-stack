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
# Set BOOT_URL to the service's plain-HTTP address to also build the
# small stick and the boot files, which download the full stick from
# that address (see build-stick.sh -n). Set GATEWAY_CA_FILE to a CA
# certificate if the service's certificate does not come from a public
# CA. Set UBUNTU_ISO_URL to download Ubuntu
# from a mirror.

set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
. "$root/gateway/versions.env"
arch=amd64
dir="${DEPOT_DIR:?set DEPOT_DIR}"
url="${PUBLIC_URL:?set PUBLIC_URL}"
url="${url%/}"
ca="${GATEWAY_CA_FILE:-}"
boot_url="${BOOT_URL:-}"
boot_url="${boot_url%/}"
[ -z "$ca" ] || [ -f "$ca" ] || { echo "No CA certificate at $ca." >&2; exit 1; }

export DEPOT_CACHE="$dir/cache"
stick="$dir/stick"
name="depot-stick-$arch.iso"
mkdir -p "$DEPOT_CACHE" "$stick"

# What the stick is built from. The service works out the same value to
# tell whether the stick it holds is current.
made_from="$( { printf '%s\n%s\n' "$url" "$UBUNTU_VERSION"
    [ -z "$boot_url" ] || printf 'boot %s\n' "$boot_url"
    cat "$root/gateway/agent/agent.py" "$root/stick/build-stick.sh" "$root/stick/fetch-stick.sh"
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

boot_files=("depot-boot-$arch.iso" "vmlinuz-$arch" "initrd-$arch" "cmdline-$arch")
if [ -z "$boot_url" ]; then
    for file in "${boot_files[@]}"; do rm -f "$stick/$file"; done
fi
if [ -f "$stick/$name" ] && { [ -z "$boot_url" ] || [ -f "$stick/depot-boot-$arch.iso" ]; } && grep -qs "\"made_from\": \"$made_from\"" "$stick/$name.json"; then
    [ -f "$iso" ] && mirror_index
    echo "==> The depot stick is already up to date"
    exit 0
fi

date +%s > "$stick/building"
trap 'rm -rf "$stick/building" "$stick/$name.new" "$stick/boot.new"' EXIT

STICK_ONLY=yes "$root/stick/fetch.sh" "$arch"
mirror_index
"$root/stick/build-stick.sh" -l -u "$url" -a "$arch" -o "$stick/$name.new" ${ca:+-C "$ca"} \
    ${boot_url:+-n "$stick/boot.new" -H "$boot_url"} >/dev/null

size="$(stat -c %s "$stick/$name.new")"
rm -f "$stick/$name.json"
mv "$stick/$name.new" "$stick/$name"
boot=
if [ -n "$boot_url" ]; then
    for file in "${boot_files[@]}"; do mv "$stick/boot.new/$file" "$stick/$file"; done
    boot="
  \"boot_size\": $(stat -c %s "$stick/depot-boot-$arch.iso"),"
fi
cat > "$stick/$name.json" <<JSON
{
  "arch": "$arch",
  "ubuntu": "$UBUNTU_VERSION",
  "size": $size,$boot
  "built_at": $(date +%s)000,
  "made_from": "$made_from"
}
JSON
echo "==> Built $stick/$name ($size bytes) for $url"

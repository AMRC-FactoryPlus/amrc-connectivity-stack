#!/bin/bash
# ACS Gateway Depot
# Copyright 2026 University of Sheffield AMRC
#
# Builds the depot stick: one bootable image that works for every
# gateway. A machine booted from it starts the Ubuntu installer, reports
# its hardware to the Gateway Depot service, and waits. It installs only
# after someone approves it on the service's page, with the settings they
# chose there.
#
#   stick/build-stick.sh -u https://gateway-depot.example.org [options]
#
#   -u URL    address of the Gateway Depot service, as gateways reach it
#   -o FILE   where to write the image (default out/depot-stick-<arch>.iso)
#   -a ARCH   amd64 (default) or arm64
#   -C FILE   CA certificate to trust for the service, if it is not a public one
#   -l        leave out Ubuntu's package pool, so the image fits a 2 GB stick.
#             Gateways then install their packages from the service, which
#             only a service that builds its own stick can serve
#   -t        send the installer to the serial port (for VM tests)
#   -n DIR    also write the boot files to DIR: the installer kernel
#             (vmlinuz-<arch>), an initrd that downloads this image at
#             boot (initrd-<arch>), the kernel options that tell it where
#             from and the image's SHA-512 (cmdline-<arch>), and a small
#             bootable image of the three (depot-boot-<arch>.iso). The
#             service serves them, and this image, under /v1/boot/.
#             A machine started from them
#             downloads the image from the service into memory, checks it
#             and runs it, so the stick written to USB is small and a
#             running machine can start it with stick/boot-from-disk.sh
#   -H URL    the plain-HTTP address the boot files download the image
#             from (default: the -u address with http://). The initramfs
#             has no HTTPS client, and the checksum guards the download
#
# Needs xorriso, and cpio with -n. Run stick/fetch.sh first to download
# Ubuntu.

set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
. "$root/gateway/versions.env"

usage () {
    sed -n '5,/^$/p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

url= out= arch=amd64 ca= serial=no lean=no boot= http=
while getopts "u:o:a:C:ltn:H:h" flag; do
    case "$flag" in
        u) url="${OPTARG%/}" ;;
        o) out="$OPTARG" ;;
        a) arch="$OPTARG" ;;
        C) ca="$OPTARG" ;;
        l) lean=yes ;;
        t) serial=yes ;;
        n) boot="$OPTARG" ;;
        H) http="${OPTARG%/}" ;;
        h) usage ;;
        *) usage 1 ;;
    esac
done
[[ "$url" =~ ^https?://[^/]+ ]] || { echo "Give the service address with -u, starting http:// or https://." >&2; exit 1; }
command -v xorriso >/dev/null || { echo "xorriso is not installed." >&2; exit 1; }
[ -z "$boot" ] || command -v cpio >/dev/null || { echo "cpio is not installed." >&2; exit 1; }
[ -n "$http" ] || http="http://${url#*://}"
[[ "$http" =~ ^http://[^/]+ ]] || { echo "The -H address must start http://." >&2; exit 1; }
iso="${DEPOT_CACHE:-$root/cache}/ubuntu-$UBUNTU_VERSION-live-server-$arch.iso"
[ -f "$iso" ] || { echo "Run stick/fetch.sh $arch first." >&2; exit 1; }
[ -n "$out" ] || { mkdir -p "$root/out"; out="$root/out/depot-stick-$arch.iso"; }

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/fplus-gw" "$stage/nocloud"
cp "$root/gateway/agent/agent.py" "$stage/fplus-gw/agent.py"
printf '{"url": "%s"}\n' "$url" > "$stage/fplus-gw/depot.json"
[ -z "$ca" ] || cp "$ca" "$stage/fplus-gw/ca.pem"

# These settings are a placeholder. The scout runs first, as an early
# command, and replaces them with the real ones once the machine is
# approved. It never returns before that, so the placeholder is never
# used to install anything.
cat > "$stage/nocloud/user-data" <<'USERDATA'
#cloud-config
autoinstall:
  version: 1
  early-commands:
    - python3 /cdrom/fplus-gw/agent.py scout
  identity:
    hostname: fpcgw-new
    username: placeholder
    password: "!"
USERDATA
: > "$stage/nocloud/meta-data"

args='autoinstall ds=nocloud\;s=/cdrom/nocloud/'
if [ "$serial" = yes ]; then
    [ "$arch" = arm64 ] && args="$args console=ttyAMA0" || args="$args console=ttyS0,115200"
fi
cat > "$stage/grub.cfg" <<GRUB
set timeout=5
menuentry "Factory+ Gateway Depot (waits for approval before installing)" {
    set gfxpayload=keep
    linux /casper/vmlinuz $args ---
    initrd /casper/initrd
}
GRUB

# Leave out the second (HWE) kernel, which the menu above never boots.
# With -l, also leave out the package pool, which a Gateway Depot that
# builds its own stick serves to gateways as they install (see
# lib/mirror.js). The package lists stay, because the installer always
# reads them. The installer checks the files against md5sum.txt, so that
# loses the same lines.
xorriso -osirrox on -indev "$iso" -extract /md5sum.txt "$stage/md5sum.txt" \
    -find /casper -type f -name '*hwe*' \
    2> "$stage/xorriso.log" > "$stage/hwe" || { cat "$stage/xorriso.log" >&2; exit 1; }
chmod u+w "$stage/md5sum.txt"
sed -n "s|^'\\(/casper/.*\\)'\$|\\1|p" "$stage/hwe" > "$stage/drop"
grep -q '^/casper/hwe-vmlinuz$' "$stage/drop" \
    || { echo "The Ubuntu image has no HWE kernel where this script expects it." >&2; exit 1; }
[ "$lean" = no ] || echo /pool >> "$stage/drop"
awk 'NR == FNR { drop["." $0] = 1; next }
    { for (d in drop) if ($2 == d || index($2, d "/") == 1) next; print }' \
    "$stage/drop" "$stage/md5sum.txt" > "$stage/md5sum.lean"
drop=(-rm_r)
while read -r file; do drop+=("$file"); done < "$stage/drop"
drop+=(--)

rm -f "$out"
xorriso -indev "$iso" -outdev "$out" -boot_image any replay \
    "${drop[@]}" \
    -map "$stage/md5sum.lean" /md5sum.txt \
    -map "$stage/grub.cfg" /boot/grub/grub.cfg \
    -map "$stage/nocloud" /nocloud \
    -map "$stage/fplus-gw" /fplus-gw \
    2> "$stage/xorriso.log" || { cat "$stage/xorriso.log" >&2; exit 1; }

if [ -n "$boot" ]; then
    mkdir -p "$boot"
    if command -v sha512sum >/dev/null; then sum="$(sha512sum "$out" | awk '{print $1}')"
    else sum="$(shasum -a 512 "$out" | awk '{print $1}')"; fi
    stick_url="$http/v1/boot/depot-stick-$arch.iso"

    # The installer's own initrd, with stick/fetch-stick.sh in place of
    # the script that looks for an image on a disk. The kernel unpacks
    # the archives in order, so the later file wins. The kernel cannot
    # find an archive that starts right after a compressed one, so pad
    # the initrd with zeros, which it skips, to a 512-byte boundary.
    xorriso -osirrox on -indev "$iso" \
        -extract /casper/vmlinuz "$stage/vmlinuz" \
        -extract /casper/initrd "$stage/initrd" \
        2> "$stage/xorriso.log" || { cat "$stage/xorriso.log" >&2; exit 1; }
    mkdir -p "$stage/hook/scripts/casper-premount"
    install -m 755 "$root/stick/fetch-stick.sh" "$stage/hook/scripts/casper-premount/20iso_scan"
    (cd "$stage/hook" && find scripts | LC_ALL=C sort | cpio --quiet -o -H newc -R 0:0) > "$stage/hook.cpio"
    size=$(wc -c < "$stage/initrd")
    { cat "$stage/initrd"
      head -c $(( (512 - size % 512) % 512 )) /dev/zero
      cat "$stage/hook.cpio"; } > "$boot/initrd-$arch"
    cp "$stage/vmlinuz" "$boot/vmlinuz-$arch"

    # panic=60 reboots the machine a minute after the download gives up,
    # which tries again from a USB stick and goes back to the old system
    # after stick/boot-from-disk.sh.
    bootargs="$args fplus-stick=$stick_url fplus-stick-sha512=$sum panic=60"
    printf '%s\n' "$bootargs" > "$boot/cmdline-$arch"
    chmod 644 "$boot/initrd-$arch" "$boot/vmlinuz-$arch" "$boot/cmdline-$arch"

    # The small image boots the same kernel and initrd from USB. It
    # leaves out everything the downloaded image brings.
    cat > "$stage/boot-grub.cfg" <<GRUB
set timeout=5
menuentry "Factory+ Gateway Depot (downloads the installer, then waits for approval)" {
    set gfxpayload=keep
    linux /casper/vmlinuz $bootargs ---
    initrd /casper/initrd
}
GRUB
    xorriso -indev "$iso" -find /casper -type f -not -name vmlinuz -not -name initrd \
        2> "$stage/xorriso.log" > "$stage/casper" || { cat "$stage/xorriso.log" >&2; exit 1; }
    drop=(-rm_r)
    while read -r file; do drop+=("$file"); done \
        < <(sed -n "s|^'\\(/casper/.*\\)'\$|\\1|p" "$stage/casper")
    drop+=(/pool /dists /install /md5sum.txt --)
    rm -f "$boot/depot-boot-$arch.iso"
    xorriso -indev "$iso" -outdev "$boot/depot-boot-$arch.iso" -boot_image any replay \
        "${drop[@]}" \
        -map "$boot/initrd-$arch" /casper/initrd \
        -map "$boot/vmlinuz-$arch" /casper/vmlinuz \
        -map "$stage/boot-grub.cfg" /boot/grub/grub.cfg \
        2> "$stage/xorriso.log" || { cat "$stage/xorriso.log" >&2; exit 1; }
    echo "Boot files:  $boot (the image downloads from $stick_url)"
fi

cat <<DONE

Depot stick: $out
Service:     $url

Write the image to a USB stick. Boot any blank gateway from it with a network
cable plugged in, then approve the gateway on the service's page.
DONE

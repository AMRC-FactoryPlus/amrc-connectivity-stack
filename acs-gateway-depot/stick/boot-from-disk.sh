#!/bin/bash
# ACS Gateway Depot
# Copyright 2026 University of Sheffield AMRC
#
# Starts the depot stick on a machine that already runs Ubuntu, with no
# USB stick and nobody at the machine. Run it on the machine, as root.
# It sets up a boot menu entry that starts the stick from memory, picks
# that entry for the next boot only, and reboots. The machine then shows
# on the Gateway Depot page like one booted from the stick, and installs
# only once someone approves it there.
#
#   stick/boot-from-disk.sh -u https://gateway-depot.example.org
#   stick/boot-from-disk.sh -f depot-stick-amd64.iso
#
#   -u URL    download the stick from this Gateway Depot service
#   -f FILE   use a stick image that is already on the machine
#   -n        set everything up but do not reboot
#
# The stick image goes into the boot files, and the machine loads all of
# it into memory before the installer starts. So the installer needs no
# network to start, and the disk it erases holds nothing it is using.
# The machine needs free memory of at least twice the image's size.
#
# The entry is for one boot. If the installer cannot start, the machine
# reboots after a minute into the system it runs now. Once the scout has
# reported, the machine waits in the installer until it is approved.
#
# Needs curl (with -u), cpio and update-grub, which Ubuntu Server has.

set -euo pipefail

usage () {
    sed -n '5,/^$/p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

url= file= reboot=yes
while getopts "u:f:nh" flag; do
    case "$flag" in
        u) url="${OPTARG%/}" ;;
        f) file="$(readlink -f "$OPTARG")" ;;
        n) reboot=no ;;
        h) usage ;;
        *) usage 1 ;;
    esac
done
if [ -z "$url$file" ] || { [ -n "$url" ] && [ -n "$file" ]; }; then
    echo "Give one of -u or -f." >&2
    exit 1
fi
[ "$(id -u)" = 0 ] || { echo "Run this as root." >&2; exit 1; }
for cmd in cpio update-grub grub-reboot ${url:+curl}; do
    command -v "$cmd" >/dev/null || { echo "$cmd is not installed." >&2; exit 1; }
done

arch="$(dpkg --print-architecture)"
dir=/var/lib/fplus-depot-boot
title="Factory+ Gateway Depot stick"
case "$file" in "$dir"/*) echo "Put the stick image somewhere other than $dir." >&2; exit 1 ;; esac
rm -rf "$dir"
mkdir -p "$dir/cpio" "$dir/iso"
trap 'mountpoint -q "$dir/iso" && umount "$dir/iso"; rm -rf "$dir/cpio" "$dir/iso"' EXIT

iso="$dir/cpio/depot-stick.iso"
if [ -n "$url" ]; then
    echo "==> Downloading the depot stick from $url"
    curl -fS --retry 5 --retry-delay 3 -o "$iso" "$url/v1/payload/depot-stick-$arch.iso"
else
    [ -f "$file" ] || { echo "No stick image at $file." >&2; exit 1; }
    cp "$file" "$iso"
fi

size=$(stat -c %s "$iso")
# The kernel cannot unpack a file of 2 GiB or more from the boot files.
# A stick built with build-stick.sh -l, as the service builds it, is
# smaller than that.
if [ "$size" -ge $(( 2 * 1024 * 1024 * 1024 )) ]; then
    echo "The stick is $(( size >> 20 )) MB. This needs one under 2048 MB, built with build-stick.sh -l." >&2
    exit 1
fi
need=$(( size * 2 + 1024 * 1024 * 1024 ))
total=$(awk '/^MemTotal:/ { print $2 * 1024 }' /proc/meminfo)
if [ "$total" -lt "$need" ]; then
    echo "The machine has $(( total >> 20 )) MB of memory, and the stick needs $(( need >> 20 )) MB." >&2
    exit 1
fi

mount -o loop,ro "$iso" "$dir/iso"
if [ ! -f "$dir/iso/fplus-gw/agent.py" ]; then
    echo "This image is not a depot stick." >&2
    exit 1
fi
cp "$dir/iso/casper/vmlinuz" "$dir/vmlinuz"
cp "$dir/iso/casper/initrd" "$dir/initrd"
# The stick's own boot options, so the entry boots it the way a USB
# stick would. They keep the \; that GRUB needs.
args="$(sed -n 's|^[[:space:]]*linux[[:space:]]\{1,\}/casper/vmlinuz[[:space:]]\{1,\}\(.*\)[[:space:]]\{1,\}---.*$|\1|p' \
    "$dir/iso/boot/grub/grub.cfg" | head -n 1)"
umount "$dir/iso"
if [ -z "$args" ]; then
    echo "Could not read the boot options from the stick." >&2
    exit 1
fi

echo "==> Packing the stick into the boot files"
# The kernel unpacks this archive into memory next to the installer's
# own initrd, and live-media points the installer at the image there.
(cd "$dir/cpio" && echo depot-stick.iso | cpio --quiet -o -H newc > "$dir/stick.cpio")
rm -rf "$dir/cpio"

cat > /etc/grub.d/42_fplus_depot_boot <<GRUB
#!/bin/sh
# Written by the Gateway Depot's stick/boot-from-disk.sh. Delete this
# file and $dir, then run update-grub, to remove the
# "$title" boot menu entry.
set -e
. /usr/share/grub/grub-mkconfig_lib
[ -f "$dir/stick.cpio" ] || exit 0
device="\$(\${grub_probe} --target=device "$dir/vmlinuz")"
path="\$(make_system_path_relative_to_its_root "$dir")"
echo "menuentry '$title' {"
prepare_grub_to_access_device "\$device" | sed 's/^/    /'
# Without a root= option the kernel unpacks the boot files into a
# filesystem capped at half the memory, which a full stick overflows.
# With one it uses a filesystem with no cap. The installer ignores it.
echo "    linux \$path/vmlinuz $args root=/dev/ram0 live-media=/depot-stick.iso panic=60 ---"
echo "    initrd \$path/initrd \$path/stick.cpio"
echo "}"
GRUB
chmod 755 /etc/grub.d/42_fplus_depot_boot
update-grub 2>&1 | sed 's/^/    /'
if ! grep -q "menuentry '$title'" /boot/grub/grub.cfg; then
    echo "update-grub did not add the boot entry." >&2
    exit 1
fi
grub-reboot "$title"

echo "==> The next boot starts the depot stick. Later boots start this system."
if [ "$reboot" = yes ]; then
    echo "==> Rebooting"
    systemctl reboot
fi

#!/bin/bash
# ACS Gateway Depot
# Copyright 2026 University of Sheffield AMRC
#
# Starts the depot stick on a machine that already runs Ubuntu, with no
# USB stick and nobody at the machine. Run it on the machine, as root.
# It sets up a boot menu entry that starts the stick, picks that entry
# for the next boot only, and reboots. The machine then shows on the
# Gateway Depot page like one booted from the stick, and installs only
# once someone approves it there.
#
#   stick/boot-from-disk.sh -u https://gateway-depot.example.org
#
#   -u URL    the Gateway Depot service
#   -n        set everything up but do not reboot
#
# The entry boots the installer's kernel and an initrd of about 80 MB,
# which the service serves over HTTPS. At boot they download the full
# stick from the service over plain HTTP into memory, check it against
# the checksum they carry and start it. The service needs the chart's
# gatewayDepot.stick.bootOverHttp. The machine needs about 4 GB of
# memory, because the full stick, about 1.5 GB, sits in a filesystem
# that may use half of it.
#
# The entry is for one boot. If the download fails, the machine reboots
# into the system it runs now, within about ten minutes. After the
# install the machine reboots into its new system, where a machine
# started from a USB stick powers off. Once the scout
# has reported, the machine waits in the installer until it is approved.
#
# Needs curl and update-grub, which Ubuntu Server has.

set -euo pipefail

usage () {
    sed -n '5,/^$/p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

url= reboot=yes
while getopts "u:nh" flag; do
    case "$flag" in
        u) url="${OPTARG%/}" ;;
        n) reboot=no ;;
        h) usage ;;
        *) usage 1 ;;
    esac
done
[[ "$url" =~ ^https?://[^/]+ ]] || { echo "Give the service address with -u." >&2; exit 1; }
[ "$(id -u)" = 0 ] || { echo "Run this as root." >&2; exit 1; }
for cmd in curl ip update-grub grub-reboot; do
    command -v "$cmd" >/dev/null || { echo "$cmd is not installed." >&2; exit 1; }
done

arch="$(dpkg --print-architecture)"
dir=/var/lib/fplus-depot-boot
title="Factory+ Gateway Depot stick"
rm -rf "$dir"
mkdir -p "$dir"

echo "==> Downloading the boot files from $url"
for file in vmlinuz initrd cmdline; do
    if ! curl -fsS --retry 5 --retry-delay 3 -o "$dir/$file" "$url/v1/boot/$file-$arch"; then
        echo "The service has no boot files. It needs the chart's gatewayDepot.stick.bootOverHttp." >&2
        exit 1
    fi
done
args="$(head -n 1 "$dir/cmdline")"
case "$args" in
    *fplus-stick=http://*fplus-stick-sha512=*) ;;
    *) echo "The boot files do not say where to download the stick from." >&2; exit 1 ;;
esac

# The stick downloads over plain HTTP, so check now that it can.
stick="$(printf '%s\n' "$args" | tr ' ' '\n' | sed -n 's/^fplus-stick=//p')"
if ! curl -fsS -o /dev/null -I "$stick"; then
    echo "Cannot download the stick from $stick. Is port 80 open to the service?" >&2
    exit 1
fi

# The port that reaches the service is tried first at boot.
host="${stick#http://}"; host="${host%%/*}"; host="${host%%:*}"
addr="$(getent ahostsv4 "$host" | awk 'NR == 1 { print $1 }')"
dev="$(ip -4 route get "$addr" 2>/dev/null | sed -n 's/.* dev \([^ ]*\).*/\1/p')"
mac="$([ -n "$dev" ] && cat "/sys/class/net/$dev/address" 2>/dev/null || true)"
[ -z "$mac" ] || args="$args fplus-stick-mac=$mac"
# The scout reports this, so the installer reboots into the new system
# when it finishes, where a gateway from a USB stick powers off.
args="$args fplus-boot-from-disk"

need=$(( 3584 * 1024 * 1024 ))
total=$(awk '/^MemTotal:/ { print $2 * 1024 }' /proc/meminfo)
if [ "$total" -lt "$need" ]; then
    echo "The machine has $(( total >> 20 )) MB of memory, and the installer needs $(( need >> 20 )) MB." >&2
    exit 1
fi

cat > /etc/grub.d/42_fplus_depot_boot <<GRUB
#!/bin/sh
# Written by the Gateway Depot's stick/boot-from-disk.sh. Delete this
# file and $dir, then run update-grub, to remove the
# "$title" boot menu entry.
set -e
. /usr/share/grub/grub-mkconfig_lib
[ -f "$dir/initrd" ] || exit 0
device="\$(\${grub_probe} --target=device "$dir/vmlinuz")"
path="\$(make_system_path_relative_to_its_root "$dir")"
echo "menuentry '$title' {"
prepare_grub_to_access_device "\$device" | sed 's/^/    /'
echo "    linux \$path/vmlinuz $args ---"
echo "    initrd \$path/initrd"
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

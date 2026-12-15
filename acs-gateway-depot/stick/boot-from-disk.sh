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

# A machine network can hand out a second default route that leads
# nowhere, and a connection that leaves that way hangs for two minutes. So
# each call gives up after 10 seconds, and if the default route does not
# reach the service, each port is tried in turn. $via holds the port that
# answered, for every later call.
via=
fetch () {
    curl -fsS --connect-timeout 10 ${via:+--interface "$via"} "$@"
}
ports () {
    ip -4 -o addr show scope global | awk '{ print $2 }' | sort -u
}
reach () {
    fetch -o /dev/null -I "$1" 2>/dev/null && return 0
    for p in $(ports); do
        via="$p"
        fetch -o /dev/null -I "$1" 2>/dev/null && return 0
    done
    via=
    return 1
}

echo "==> Downloading the boot files from $url"
if ! reach "$url/v1/boot/cmdline-$arch"; then
    code="$(curl -sS --connect-timeout 10 -o /dev/null -w '%{http_code}' "$url/v1/boot/cmdline-$arch" 2>/dev/null)"
    case "$code" in
        404) echo "The service has no boot files. It needs the chart's gatewayDepot.stick.bootOverHttp." >&2 ;;
        *)   echo "Cannot reach $url from any port." >&2 ;;
    esac
    exit 1
fi
[ -z "$via" ] || echo "==> The default route does not reach the service, so using $via"
for file in vmlinuz initrd cmdline; do
    if ! fetch --retry 5 --retry-delay 3 -o "$dir/$file" "$url/v1/boot/$file-$arch"; then
        echo "Downloading $file-$arch from $url failed." >&2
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
if ! reach "$stick"; then
    echo "Cannot download the stick from $stick. Is port 80 open to the service?" >&2
    exit 1
fi

# The port the stick downloaded through is tried first at boot. It is the
# port whose address the connection came from, which `ip route get` cannot
# tell when there is more than one default route.
local_ip="$(fetch -o /dev/null -I -w '%{local_ip}' "$stick" 2>/dev/null)"
dev="$(ip -4 -o addr show | awk -v a="$local_ip" '{ split($4, c, "/") } c[1] == a { print $2; exit }')"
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

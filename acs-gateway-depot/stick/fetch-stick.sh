#!/bin/sh
# ACS Gateway Depot
# Copyright 2026 University of Sheffield AMRC
#
# Runs in the Ubuntu installer's initramfs, before the installer looks
# for its live image. build-stick.sh adds it to the depot's boot initrd
# as scripts/casper-premount/20iso_scan, the script Ubuntu runs at this
# point to find an image on a disk, which the depot never uses.
#
# With fplus-stick=URL and fplus-stick-sha512=SUM on the kernel command
# line, it brings up the network, downloads the full depot stick into
# memory, checks it against SUM and points the installer at it. With
# fplus-stick-mac=MAC it tries the port with that address first. The
# stick comes over plain HTTP because the initramfs has no HTTPS client.
# The checksum came from the service over HTTPS, so a swapped image is
# refused. Without fplus-stick it does nothing.

PREREQ=""
prereqs () { echo "$PREREQ"; }
case "$1" in prereqs) prereqs; exit 0 ;; esac

. /scripts/functions

url= sum= mac=
for x in $(cat /proc/cmdline); do
    case "$x" in
        fplus-stick=*)        url="${x#fplus-stick=}" ;;
        fplus-stick-sha512=*) sum="${x#fplus-stick-sha512=}" ;;
        fplus-stick-mac=*)    mac="${x#fplus-stick-mac=}" ;;
    esac
done
[ -n "$url" ] || exit 0
[ -n "$sum" ] || panic "fplus-stick is set but fplus-stick-sha512 is not."

# The network ports, with the one fplus-stick-mac names first.
ports () {
    for dev in /sys/class/net/*; do
        [ -e "$dev/device" ] || continue
        if [ -n "$mac" ] && [ "$(cat "$dev/address")" = "$mac" ]; then
            echo "0 ${dev##*/}"
        else
            echo "1 ${dev##*/}"
        fi
    done | sort | cut -d' ' -f2
}

# A gateway has more than one port, and only some reach the service.
# Each port gets an address from DHCP in turn, until the download
# works. The port is cleared again afterwards, so the installer sets up
# the network as it would after booting from a full stick.
iso=/depot-stick.iso
wait_for_udev 10
round=0
while :; do
    round=$((round + 1))
    for dev in $(ports); do
        ip link set "$dev" up
        log_begin_msg "Asking for an address on $dev"
        dhcpcd -1 -4 -q -t 20 "$dev" >/dev/null 2>&1
        log_end_msg
        if ip -4 addr show dev "$dev" | grep -q inet; then
            # The service is named by hostname. Ubuntu's own network
            # setup writes resolv.conf from the lease, but dhcpcd run
            # directly only writes /run/net-<port>.conf.
            netinfo_to_resolv_conf /etc/resolv.conf "/run/net-$dev.conf"
            log_begin_msg "Downloading the depot stick from $url"
            rm -f "$iso"
            if wget -q -O "$iso" "$url" \
                && [ "$(sha512sum "$iso" | cut -d' ' -f1)" = "$sum" ]
            then
                log_end_msg
                ip addr flush dev "$dev"
                ip route flush dev "$dev"
                ip link set "$dev" down
                rm -f /run/net-*.conf /run/net6-*.conf /etc/resolv.conf
                echo "LIVEMEDIA=$iso" >> /conf/param.conf
                exit 0
            fi
            log_failure_msg "The download failed or the image did not match its checksum"
            rm -f "$iso"
        fi
        ip addr flush dev "$dev"
        ip route flush dev "$dev"
        ip link set "$dev" down
        rm -f "/run/net-$dev.conf" /etc/resolv.conf
    done
    [ "$round" -lt 10 ] || panic "Could not download the depot stick from $url."
    sleep 10
done

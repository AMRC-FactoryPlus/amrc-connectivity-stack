#!/bin/bash
# ACS Gateway Depot
# Copyright 2026 University of Sheffield AMRC
#
# Pins the K3s node IP to the address of one port: the northbound port,
# or the southbound one with NODE_IP_PORT=south. K3s runs this before it
# starts (a systemd drop-in that k3s-setup.sh writes), because the
# address can come from DHCP and change. Without it K3s picks the
# address of the port with the default route, which is the southbound
# port if that port ever has one.

set -euo pipefail
. "$(dirname "$0")/lib.sh"
need_root

drop_in=/etc/rancher/k3s/config.yaml.d/50-fplus-gw-node-ip.yaml

load_config
ENN="$(sed -n 's/^ENN=//p' "$GW_STATE/ports" 2>/dev/null || true)"
ENS="$(sed -n 's/^ENS=//p' "$GW_STATE/ports" 2>/dev/null || true)"
[ -n "$ENN" ] || die "No northbound port in $GW_STATE/ports, so the K3s node IP cannot be set."
port="$(node_ip_port "$NODE_IP_PORT" "$ENN" "$ENS")" \
    || die "NODE_IP_PORT=$NODE_IP_PORT, but this gateway has no southbound port."

addr=
for _ in $(seq 1 60); do
    addr="$(port_ipv4 "$port" | cut -d/ -f1)"
    [ -n "$addr" ] && break
    sleep 1
done
[ -n "$addr" ] || die "The port $port has no address, so K3s cannot start."

new="$(render_node_ip "$addr")"
if [ "$(cat "$drop_in" 2>/dev/null || true)" != "$new" ]; then
    old="$(sed -n 's/^node-ip: //p' "$drop_in" 2>/dev/null || true)"
    [ -z "$old" ] || warn "The node address changed from $old to $addr."
    install -d -m 755 "$(dirname "$drop_in")"
    printf '%s\n' "$new" > "$drop_in"
fi
echo "K3s node IP: $addr ($port)"

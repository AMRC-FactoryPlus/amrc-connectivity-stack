# shellcheck shell=bash
# ACS Gateway Depot
# Copyright 2026 University of Sheffield AMRC
#
# Time servers. Sourced by configure.sh. With NTP_SERVERS set,
# systemd-timesyncd asks those servers. Empty leaves Ubuntu's default
# (ntp.ubuntu.com, plus any server the northbound DHCP hands out).

need_root

ntp_conf=/etc/systemd/timesyncd.conf.d/fplus-gw.conf
ntp_new="$(mktemp)"
for server in $NTP_SERVERS; do
    [[ "$server" =~ ^[A-Za-z0-9.:-]+$ ]] || die "NTP_SERVERS has '$server', which is not a host name or address."
done
render_timesyncd "$NTP_SERVERS" "$GW_CONF" > "$ntp_new"

if [ -s "$ntp_new" ] && ! cmp -s "$ntp_new" "$ntp_conf"; then
    log "Setting the time servers to $NTP_SERVERS"
    install -d -m 755 "$(dirname "$ntp_conf")"
    install -m 644 "$ntp_new" "$ntp_conf"
    ntp_changed=yes
elif [ ! -s "$ntp_new" ] && [ -e "$ntp_conf" ]; then
    log "Going back to the default time servers"
    rm -f "$ntp_conf"
    ntp_changed=yes
fi
rm -f "$ntp_new"

if [ "${ntp_changed:-}" = yes ]; then
    if systemctl cat systemd-timesyncd.service >/dev/null 2>&1; then
        systemctl restart systemd-timesyncd.service
    else
        warn "systemd-timesyncd is not installed, so the time servers in $ntp_conf are not used."
    fi
fi

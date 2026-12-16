# shellcheck shell=bash
# ACS Gateway Depot
# Copyright 2026 University of Sheffield AMRC
#
# The text of the files the configuration steps install. Each function
# prints a file from its arguments and touches nothing, so the tests can
# run them on any machine. Sourced by lib.sh.

# The netplan configuration.
#   render_netplan <north port> <south port or ""> <south address> <south DNS yes|no> <settings file>
render_netplan () {
    local enn="$1" ens="$2" addr="$3" dns="$4" conf="$5" south_dns=false
    [ "$dns" = yes ] && south_dns=true
    cat <<NETPLAN
# Written by fplus-gw-configure. Edit $conf and run start.sh again
# instead of changing this file.
network:
  version: 2
  renderer: networkd
  ethernets:
    $enn:
      dhcp4: true
      critical: true
NETPLAN
    # The southbound DHCP never gives a route. With SOUTH_DNS=yes its DNS
    # servers and search domains are used beside the northbound ones, for
    # machine networks with names of their own.
    if [ -n "$ens" ] && [ "$addr" = dhcp ]; then
        cat <<NETPLAN
    $ens:
      optional: true
      dhcp4: true
      dhcp4-overrides:
        use-routes: false
        use-dns: $south_dns
        use-ntp: false
        use-domains: $south_dns
      dhcp6: false
      accept-ra: false
NETPLAN
    elif [ -n "$ens" ]; then
        cat <<NETPLAN
    $ens:
      optional: true
      dhcp4: false
      dhcp6: false
      accept-ra: false
      addresses:
        - $addr
NETPLAN
    fi
}

# The systemd-timesyncd drop-in, or nothing for Ubuntu's default.
#   render_timesyncd <servers, space separated> <settings file>
render_timesyncd () {
    [ -n "$1" ] || return 0
    cat <<NTP
# Written by fplus-gw-configure. Edit $2 and run start.sh again
# instead of changing this file.
[Time]
NTP=$1
NTP
}

# Check a time of day for the automatic updates: HH:MM, 00:00 to 23:59.
valid_update_time () {
    [[ "$1" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]]
}

# The time the updates are downloaded: 30 minutes before they are
# installed, so the install finds them waiting.
#   update_download_time <HH:MM>
update_download_time () {
    local h=$((10#${1%%:*})) m=$((10#${1##*:})) t
    t=$(( (h * 60 + m + 24 * 60 - 30) % (24 * 60) ))
    printf '%02d:%02d\n' $((t / 60)) $((t % 60))
}

# The systemd drop-in that moves one of apt's daily timers to a time of
# day, in the gateway's own time zone.
#   render_apt_timer <HH:MM>
render_apt_timer () {
    cat <<SYSTEMD
[Timer]
OnCalendar=
OnCalendar=*-*-* $1
Persistent=true
RandomizedDelaySec=2m
SYSTEMD
}

# The kubelet settings every gateway gets. Pods get time to stop when the
# gateway shuts down, so a power-off does not leave volumes or databases
# half written.
render_kubelet () {
    cat <<'KUBELET'
# Written by fplus-gw-configure.
apiVersion: kubelet.config.k8s.io/v1beta1
kind: KubeletConfiguration
shutdownGracePeriod: 5m
shutdownGracePeriodCriticalPods: 2m
KUBELET
}

# The logind setting the kubelet's graceful shutdown needs: logind must
# let the kubelet hold up a shutdown for the whole grace period (5m).
# unattended-upgrades ships /usr/lib/systemd/logind.conf.d/
# unattended-upgrades-logind-maxdelay.conf with 30s, and that file sorts
# after the kubelet's own 99-kubelet.conf, so it wins. A file of the
# same name in /etc/systemd/logind.conf.d replaces it.
render_logind () {
    cat <<'LOGIND'
# Written by fplus-gw-configure. Replaces the unattended-upgrades file of
# the same name, which allows only 30s, because the kubelet needs 5m to
# stop pods when the gateway shuts down.
[Login]
InhibitDelayMaxSec=300
LOGIND
}

# /etc/rancher/k3s/config.yaml.
#   render_k3s_config <create|join> <terminated pod GC threshold or ""> <agent|server>
#
# A gateway that joins as a server (an extra control plane) gets the same
# settings as the gateway that created the cluster, less cluster-init,
# because K3s refuses a server whose critical settings differ from the
# cluster's. The address and token of the cluster it joins come from the
# environment that k3s.sh writes.
render_k3s_config () {
    echo "# Written by fplus-gw-configure."
    echo "kubelet-arg:"
    echo "  - config=/etc/rancher/k3s/kubelet.yaml"
    if [ "$1" = create ]; then
        echo "cluster-init: true"
    elif [ "${3:-agent}" != server ]; then
        return 0
    fi
    cat <<'CONFIG'
disable:
  - traefik
flannel-backend: wireguard-native
secrets-encryption: true
write-kubeconfig-mode: "0644"
CONFIG
    if [ -n "$2" ]; then
        echo "kube-controller-manager-arg:"
        echo "  - terminated-pod-gc-threshold=$2"
    fi
}

# The port K3s takes its node IP from: the northbound port unless
# NODE_IP_PORT=south. Fails if the southbound port is chosen and there
# is none.
#   node_ip_port <north|south> <north port> <south port or "">
node_ip_port () {
    case "$1" in
        north) echo "$2" ;;
        south) [ -n "$3" ] && echo "$3" ;;
        *) return 1 ;;
    esac
}

# Check one extra firewall rule: proto:port[-port][:source CIDR], for
# example udp:123 or tcp:8000-8010:192.0.2.0/24.
valid_fw_rule () {
    [[ "$1" =~ ^(tcp|udp):([0-9]{1,5})(-([0-9]{1,5}))?(:([0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}))?$ ]] || return 1
    local lo="${BASH_REMATCH[2]}" hi="${BASH_REMATCH[4]:-${BASH_REMATCH[2]}}"
    [ "$lo" -ge 1 ] && [ "$hi" -le 65535 ] && [ "$lo" -le "$hi" ]
}

# The nftables lines that let the extra firewall rules in on the
# northbound port.
#   render_fw_rules <rules, space separated>
render_fw_rules () {
    local rule proto ports source
    for rule in $1; do
        IFS=: read -r proto ports source <<< "$rule"
        echo "        ${source:+ip saddr $source }$proto dport $ports accept"
    done
}

# The systemd unit K3s runs as: k3s for a server, k3s-agent for an agent.
#   k3s_unit <create|join> <agent|server>
k3s_unit () {
    if [ "$1" = join ] && [ "${2:-agent}" != server ]; then
        echo k3s-agent
    else
        echo k3s
    fi
}

# The firewall rules, for the northbound port, that let cluster nodes
# reach each other. A single-node gateway needs none. Every node of a
# cluster with more than one needs the kubelet port and the WireGuard
# ports that flannel uses. A control plane in a cluster with more than
# one also needs the etcd client and peer ports, 2379 and 2380, because
# the control planes keep the cluster's datastore between them. The
# Kubernetes API, 6443, is open on every gateway already.
#   render_node_ports <create|join> <MULTI_NODE yes|no> <agent|server>
render_node_ports () {
    [ "$1" = join ] || [ "$2" = yes ] || return 0
    echo 'tcp dport 10250 accept'
    echo '        udp dport { 51820, 51821 } accept'
    if [ "$(k3s_unit "$1" "$3")" = k3s ]; then
        echo '        tcp dport { 2379, 2380 } accept'
    fi
}

# The K3s drop-in for /etc/rancher/k3s/config.yaml.d that pins the node
# IP.
#   render_node_ip <address>
render_node_ip () {
    printf '# Written by fplus-gw node-ip.sh each time K3s starts.\nnode-ip: %s\n' "$1"
}

# The systemd drop-in that runs node-ip.sh before K3s starts.
#   render_node_ip_unit <gateway files directory>
render_node_ip_unit () {
    cat <<UNIT
# Written by fplus-gw-configure.
[Service]
ExecStartPre=$1/sh/node-ip.sh
UNIT
}

#!/bin/bash
# ACS Gateway Depot
# Runs a depot stick in a QEMU virtual machine.
# Copyright 2026 University of Sheffield AMRC
#
# Runs a depot stick in a QEMU virtual machine with two network
# ports, the way a real gateway has them:
#   port 1 (northbound):    QEMU user network with internet access
#                           (or none, with VM_NET=offline)
#   port 2 (southbound): an isolated network, 192.168.1.0/24, with DHCP
#
#   test/vm.sh install <image.iso> [name]   boot the image, install, power off
#   test/vm.sh start [name]                 boot the installed disk in the background
#   test/vm.sh ssh [name] [command]         log in
#   test/vm.sh stop [name]                  power the VM off
#   test/vm.sh addr [name]                  its northbound address (VM_NET=shared)
#
# A VM's name picks its disk, its forwarded ports and its serial number.
# The name amd64 or arm64 (amd64 when there is none) is also the VM's
# CPU. Any other name, such as cp1, is a VM of VM_ARCH (arm64 by
# default). On an Apple Silicon Mac arm64 runs at full speed and amd64 is
# emulated, which is several times slower. SSH, the Kubernetes API and
# the kubelet are forwarded to ports on this machine (the firewall should
# block the kubelet one).

set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
vm="$root/out/vm"
mkdir -p "$vm"
share="$(dirname "$(dirname "$(command -v qemu-img)")")/share/qemu"

valid_name () {
    [[ "$1" =~ ^[a-z][a-z0-9]{0,11}$ ]] || { echo "A VM name is up to 12 lowercase letters and digits." >&2; exit 1; }
}

arch_of () {
    case "$1" in amd64|arm64) echo "$1" ;; *) echo "${VM_ARCH:-arm64}" ;; esac
}

# Each VM gets its own forwarded ports: SSH, the Kubernetes API and the
# kubelet. arm64 uses 2222, 16443 and 10250, and amd64 uses 2322, 16543
# and 10350, as they always have. Other names get ports from a number
# made from the name.
ports_for () {
    case "$1" in
        arm64) echo "2222 16443 10250" ;;
        amd64) echo "2322 16543 10350" ;;
        *)
            local n=$(( 0x$(printf '%s' "$1" | shasum | cut -c1-4) % 90 + 10 ))
            echo "$(( 24000 + n )) $(( 25000 + n )) $(( 26000 + n ))"
            ;;
    esac
}

# The northbound MAC address, also made from the name for other names.
north_mac_of () {
    case "$1" in
        amd64) echo 52:54:00:aa:00:01 ;;
        arm64) echo 52:54:00:aa:00:03 ;;
        *) printf '52:54:00:ab:%s:%s\n' "$(printf '%s' "$1" | shasum | cut -c1-2)" "$(printf '%s' "$1" | shasum | cut -c3-4)" ;;
    esac
}

serial_of () {
    case "$1" in
        amd64) echo "${VM_SERIAL:-VMTEST01}" ;;
        arm64) echo "${VM_SERIAL:-VMTEST02}" ;;
        *) echo "${VM_SERIAL:-VM$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]')}" ;;
    esac
}

# Networking.
#
# Normally each VM has its own private northbound network, with internet
# access through QEMU. That is enough for everything except one gateway
# joining another's cluster, because they cannot reach each other.
#
# With VM_NET=shared every VM shares one northbound network, so gateways
# can form a cluster. The VMs and a router plug into test/switch.py, a
# small switch this script starts. The router is QEMU's user network,
# run on its own: it hands out addresses from 10.0.2.15 in the order VMs
# ask, gives internet access, and reaches this machine at 10.0.2.2. It
# forwards 127.0.0.1:(2400 + n) to SSH and 127.0.0.1:(16600 + n) to the
# Kubernetes API of 10.0.2.n, for n from 15 to 30. The switch notes each
# VM's address, which "addr" and "ssh" use. The router remembers the
# addresses it gave out while it runs, so leave it running for as long
# as the cluster lives: "stop-net" stops it and the switch.
#
# With VM_NET=offline the northbound network has no internet and no DNS,
# the way many gateways are installed. The VM reaches one thing: the
# depot, at http://10.0.2.100, which QEMU forwards to VM_DEPOT
# (host:port on this machine, for example a kubectl port-forward to the
# depot's Service). Build the stick with -u http://10.0.2.100, and run
# the depot with that PUBLIC_URL, because the VM cannot look up its name.
#
# Set VM_SERIAL to give a VM a different serial number, and so a
# different hostname.
#
# The switch's sockets live in VM_NET_DIR, /tmp/fplus-gw-vm-<uid> by
# default, because a Unix socket path must be short (104 bytes on macOS)
# and out/vm may be deep in a checkout.
net="${VM_NET_DIR:-/tmp/fplus-gw-vm-$(id -u)}"

start_net () {
    mkdir -p "$net"
    if ! { [ -f "$net/pid" ] && kill -0 "$(cat "$net/pid")" 2>/dev/null; }; then
        nohup python3 "$root/test/switch.py" "$net" >"$net/switch.log" 2>&1 &
        echo $! > "$net/pid"
        sleep 1
    fi
    if ! { [ -f "$net/router.pid" ] && kill -0 "$(cat "$net/router.pid")" 2>/dev/null; }; then
        local fwd="" n
        for n in $(seq 15 30); do
            fwd="$fwd,hostfwd=tcp:127.0.0.1:$((2400 + n))-10.0.2.$n:22,hostfwd=tcp:127.0.0.1:$((16600 + n))-10.0.2.$n:6443"
        done
        qemu-system-aarch64 -M none -display none -nodefaults \
            -netdev "user,id=u0$fwd" -netdev hubport,id=h1,hubid=0,netdev=u0 \
            -netdev "$(port k0 router)" -netdev hubport,id=h2,hubid=0,netdev=k0 \
            -daemonize -pidfile "$net/router.pid" 2>/dev/null
    fi
}

# A port on the switch, as QEMU options: port <netdev id> <port name>
port () {
    rm -f "$net/$2.sock"
    echo "dgram,id=$1,local.type=unix,local.path=$net/$2.sock,remote.type=unix,remote.path=$net/sw-$2.sock"
}

# The address the switch saw a VM use, on the shared network.
addr_of () {
    cat "$net/addr-$1" 2>/dev/null || true
}

qemu () {
    local name="$1"; shift
    local arch; arch="$(arch_of "$name")"
    local p; read -r -a p <<< "$(ports_for "$name")"
    local mac; mac="$(north_mac_of "$name")"
    local south=(
        -netdev "user,id=s0,restrict=on,net=192.168.1.0/24,dhcpstart=192.168.1.50"
        -device "virtio-net-pci,netdev=s0,mac=52:54:00:aa:00:02"
    )
    local fwd="hostfwd=tcp:127.0.0.1:${p[0]}-:22,hostfwd=tcp:127.0.0.1:${p[1]}-:6443,hostfwd=tcp:127.0.0.1:${p[2]}-:10250"
    local nets
    if [ "${VM_NET:-}" = shared ]; then
        start_net
        nets=(
            -netdev "$(port n0 "$name")"
            -device "virtio-net-pci,netdev=n0,mac=$mac"
            "${south[@]}"
        )
    elif [ "${VM_NET:-}" = offline ]; then
        [[ "${VM_DEPOT:-}" =~ ^[^:]+:[0-9]+$ ]] \
            || { echo "Set VM_DEPOT to the depot's host:port on this machine." >&2; exit 1; }
        nets=(
            -netdev "user,id=n0,restrict=on,$fwd,guestfwd=tcp:10.0.2.100:80-cmd:nc ${VM_DEPOT%:*} ${VM_DEPOT##*:}"
            -device "virtio-net-pci,netdev=n0,mac=$mac"
            "${south[@]}"
        )
    else
        nets=(
            -netdev "user,id=n0,$fwd"
            -device "virtio-net-pci,netdev=n0,mac=$mac"
            "${south[@]}"
        )
    fi
    if [ "$arch" = arm64 ]; then
        [ -f "$vm/vars-$name.fd" ] || dd if=/dev/zero of="$vm/vars-$name.fd" bs=1m count=64 2>/dev/null
        local accel=tcg cpu=max
        [ "$(uname -m)" = arm64 ] && accel=hvf cpu=host
        qemu-system-aarch64 -M virt -accel "$accel" -cpu "$cpu" -smp 4 -m 4096 \
            -drive "if=pflash,format=raw,readonly=on,file=$share/edk2-aarch64-code.fd" \
            -drive "if=pflash,format=raw,file=$vm/vars-$name.fd" \
            -smbios "type=1,serial=$(serial_of "$name")" \
            -drive "if=virtio,format=qcow2,file=$vm/disk-$name.qcow2" \
            "${nets[@]}" -display none "$@"
    else
        [ -f "$vm/vars-$name.fd" ] || cp "$share/edk2-i386-vars.fd" "$vm/vars-$name.fd"
        local accel=tcg,thread=multi cpu=max
        [ "$(uname -m)" = x86_64 ] && accel=hvf cpu=host
        qemu-system-x86_64 -M q35 -accel "$accel" -cpu "$cpu" -smp 8 -m 6144 \
            -drive "if=pflash,format=raw,readonly=on,file=$share/edk2-x86_64-code.fd" \
            -drive "if=pflash,format=raw,file=$vm/vars-$name.fd" \
            -smbios "type=1,serial=$(serial_of "$name")" \
            -drive "if=virtio,format=qcow2,file=$vm/disk-$name.qcow2" \
            "${nets[@]}" -display none "$@"
    fi
}

cmd="${1:-}"; shift || true
case "$cmd" in
    install)
        iso="$1"; name="${2:-amd64}"; valid_name "$name"
        rm -f "$vm/disk-$name.qcow2" "$vm/vars-$name.fd"
        qemu-img create -q -f qcow2 "$vm/disk-$name.qcow2" 20G
        echo "Installing. The serial log is $vm/install-$name.log"
        qemu "$name" -serial "file:$vm/install-$name.log" -no-reboot \
            -device virtio-scsi-pci -drive "if=none,id=cd,media=cdrom,format=raw,readonly=on,file=$iso" \
            -device scsi-cd,drive=cd,bootindex=0
        echo "The VM powered off. Install finished."
        ;;
    start)
        name="${1:-amd64}"; valid_name "$name"
        qemu "$name" -serial "file:$vm/boot-$name.log" -daemonize -pidfile "$vm/pid-$name"
        echo "Started. The serial log is $vm/boot-$name.log"
        ;;
    ssh)
        name=amd64
        if [ $# -gt 0 ] && [[ "$1" =~ ^[a-z][a-z0-9]{0,11}$ ]] && [ -f "$vm/disk-$1.qcow2" ]; then
            name="$1"; shift
        fi
        read -r -a p <<< "$(ports_for "$name")"
        sshport="${p[0]}"
        if [ "${VM_NET:-}" = shared ]; then
            a="$(addr_of "$name")"
            [ -n "$a" ] || { echo "The switch has not seen $name use an address yet." >&2; exit 1; }
            sshport=$(( 2400 + ${a##*.} ))
        fi
        exec ssh -p "$sshport" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
            -o LogLevel=ERROR -i "$vm/id_test" fplus@127.0.0.1 "$@"
        ;;
    addr)
        addr_of "${1:-amd64}"
        ;;
    stop)
        name="${1:-amd64}"
        [ -f "$vm/pid-$name" ] && kill "$(cat "$vm/pid-$name")" 2>/dev/null || true
        rm -f "$vm/pid-$name"
        ;;
    stop-net)
        for f in "$net/router.pid" "$net/pid"; do
            [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null || true
            rm -f "$f"
        done
        ;;
    *)
        sed -n '3,25p' "$0" | sed 's/^# \{0,1\}//'
        exit 1
        ;;
esac

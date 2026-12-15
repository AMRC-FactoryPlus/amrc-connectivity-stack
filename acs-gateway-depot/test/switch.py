#!/usr/bin/env python3
# ACS Gateway Depot
# Copyright 2026 University of Sheffield AMRC
# A small Ethernet switch for the VM tests.
#
# With VM_NET=shared, test/vm.sh puts its VMs and QEMU's built-in router
# on one network. They cannot simply share a hub, because the router
# answers every connection it sees, including ones between the VMs, and
# resets them. A switch learns which port each address is on and sends a
# frame only there, the way a real network switch does.
#
#   test/switch.py <directory>
#
# Each port is a pair of Unix datagram sockets in the directory: QEMU
# listens on <name>.sock, and the switch listens on sw-<name>.sock and
# sends to <name>.sock. The switch adds a port when <name>.sock appears.
# One datagram is one Ethernet frame. When a port other than the router
# sends an IPv4 packet from an address, the switch writes that address
# to addr-<name>, so test/vm.sh can find the VM.

import os
import selectors
import socket
import sys

directory = sys.argv[1]
sel = selectors.DefaultSelector()
ports = {}
where = {}      # MAC address -> port name
addrs = {}      # port name -> IPv4 address last noted


def add_ports():
    for f in os.listdir(directory):
        if not f.endswith(".sock") or f.startswith("sw-"):
            continue
        name = f[:-5]
        if name in ports:
            continue
        path = os.path.join(directory, f"sw-{name}.sock")
        if os.path.exists(path):
            os.unlink(path)
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
        sock.bind(path)
        sock.setblocking(False)
        ports[name] = sock
        sel.register(sock, selectors.EVENT_READ, name)


def send(name, frame):
    try:
        ports[name].sendto(frame, os.path.join(directory, f"{name}.sock"))
    except OSError:
        pass    # that VM is not running, or its queue is full


def note_addr(name, frame):
    if name == "router" or frame[12:14] != b"\x08\x00" or len(frame) < 34:
        return
    addr = ".".join(str(b) for b in frame[26:30])
    if addr == "0.0.0.0" or addrs.get(name) == addr:
        return
    addrs[name] = addr
    with open(os.path.join(directory, f"addr-{name}"), "w") as f:
        f.write(addr + "\n")


while True:
    add_ports()
    for key, _ in sel.select(timeout=1):
        try:
            frame = key.fileobj.recv(65536)
        except OSError:
            continue
        if len(frame) < 14:
            continue
        dst, src = frame[0:6], frame[6:12]
        where[src] = key.data
        note_addr(key.data, frame)
        # A group or broadcast address, or one not seen yet, goes everywhere.
        if dst[0] & 1 or dst not in where:
            for name in ports:
                if name != key.data:
                    send(name, frame)
        elif where[dst] != key.data:
            send(where[dst], frame)

/*
 * ACS Gateway Depot
 * Tests for the files the gateway scripts write: netplan, time servers,
 * update timers and the K3s settings.
 * Copyright 2026 University of Sheffield AMRC
 */

import assert               from "node:assert/strict";
import { execFileSync }     from "node:child_process";
import fs                   from "node:fs";
import os                   from "node:os";
import path                 from "node:path";
import { test }             from "node:test";
import url                  from "node:url";

const render_sh = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)),
    "../gateway/sh/render.sh");

/* Run one render_ function from render.sh in bash. */
function render (fn, ...args) {
    return execFileSync("bash", ["-c", `. "${render_sh}"; ${fn} "$@"`, fn, ...args])
        .toString();
}

/* The lines under one port in a netplan file. */
function port_block (yaml, port) {
    const lines = yaml.split("\n");
    const start = lines.indexOf(`    ${port}:`);
    if (start < 0) return null;
    const rest = lines.slice(start + 1);
    const end = rest.findIndex(l => /^ {0,4}\S/.test(l));
    return rest.slice(0, end < 0 ? undefined : end).join("\n");
}

test("a DHCP southbound port takes no route, DNS or NTP by default", () => {
    const yaml = render("render_netplan", "enp1s0", "enp2s0", "dhcp", "no", "/etc/fplus-gw/gateway.conf");
    assert.match(port_block(yaml, "enp1s0"), /dhcp4: true\n\s+critical: true/);
    const south = port_block(yaml, "enp2s0");
    assert.match(south, /use-routes: false/);
    assert.match(south, /use-dns: false/);
    assert.match(south, /use-domains: false/);
    assert.match(south, /use-ntp: false/);
});

test("with SOUTH_DNS=yes the southbound DHCP gives DNS and search domains, never a route", () => {
    const south = port_block(
        render("render_netplan", "enp1s0", "enp2s0", "dhcp", "yes", "/etc/fplus-gw/gateway.conf"),
        "enp2s0");
    assert.match(south, /use-routes: false/);
    assert.match(south, /use-dns: true/);
    assert.match(south, /use-domains: true/);
    assert.match(south, /use-ntp: false/);
});

test("a fixed southbound address has no DHCP, whatever SOUTH_DNS says", () => {
    const yaml = render("render_netplan", "enp1s0", "enp2s0", "192.168.1.200/24", "yes", "/etc/fplus-gw/gateway.conf");
    const south = port_block(yaml, "enp2s0");
    assert.match(south, /dhcp4: false/);
    assert.match(south, /- 192\.168\.1\.200\/24/);
    assert.doesNotMatch(yaml, /use-dns: true/);
});

test("a gateway with no southbound port has one port in its netplan", () => {
    const yaml = render("render_netplan", "enp1s0", "", "", "no", "/etc/fplus-gw/gateway.conf");
    assert.ok(port_block(yaml, "enp1s0"));
    assert.equal(yaml.match(/^ {4}\S+:$/mg).length, 1);
});

test("time servers go in a timesyncd drop-in, and none means no file", () => {
    assert.match(render("render_timesyncd", "ntp1.example.org 192.0.2.10", "/etc/fplus-gw/gateway.conf"),
        /^\[Time\]\nNTP=ntp1\.example\.org 192\.0\.2\.10$/m);
    assert.equal(render("render_timesyncd", "", "/etc/fplus-gw/gateway.conf"), "");
});

test("every gateway's kubelet waits for pods when the gateway shuts down", () => {
    const kubelet = render("render_kubelet");
    assert.match(kubelet, /^kind: KubeletConfiguration$/m);
    assert.match(kubelet, /^shutdownGracePeriod: 5m$/m);
    assert.match(kubelet, /^shutdownGracePeriodCriticalPods: 2m$/m);
});

test("logind lets the kubelet hold up a shutdown for the whole grace period", () => {
    assert.match(render("render_logind"), /^\[Login\]\nInhibitDelayMaxSec=300$/m);
});

test("a new cluster encrypts secrets, and a joining gateway only gets the kubelet settings", () => {
    const create = render("render_k3s_config", "create", "");
    assert.match(create, /^kubelet-arg:\n {2}- config=\/etc\/rancher\/k3s\/kubelet\.yaml$/m);
    assert.match(create, /^secrets-encryption: true$/m);
    assert.match(create, /^cluster-init: true$/m);
    assert.doesNotMatch(create, /kube-controller-manager-arg/);

    const join = render("render_k3s_config", "join", "500");
    assert.match(join, /config=\/etc\/rancher\/k3s\/kubelet\.yaml/);
    assert.doesNotMatch(join, /secrets-encryption|cluster-init|terminated-pod-gc/);
    assert.equal(render("render_k3s_config", "join", "500", "agent"), join);
});

test("a gateway that joins as a control plane gets the cluster's settings, less cluster-init", () => {
    const create = render("render_k3s_config", "create", "500");
    const server = render("render_k3s_config", "join", "500", "server");
    assert.doesNotMatch(server, /cluster-init/);
    assert.equal(server, create.replace("cluster-init: true\n", ""));
    for (const line of ["flannel-backend: wireguard-native", "secrets-encryption: true",
        "  - traefik", "  - terminated-pod-gc-threshold=500"])
        assert.ok(server.split("\n").includes(line), line);
});

test("K3s runs as k3s on a control plane and k3s-agent on a worker", () => {
    assert.equal(render("k3s_unit", "create", "agent"), "k3s\n");
    assert.equal(render("k3s_unit", "join", "server"), "k3s\n");
    assert.equal(render("k3s_unit", "join", "agent"), "k3s-agent\n");
    assert.equal(render("k3s_unit", "join", ""), "k3s-agent\n");
});

test("only control planes of a cluster with more than one node open etcd's ports", () => {
    const etcd = /tcp dport \{ 2379, 2380 \} accept/, kubelet = /tcp dport 10250 accept/;
    /* A single gateway opens nothing. */
    assert.equal(render("render_node_ports", "create", "no", "agent"), "");
    /* The first gateway, once others join. */
    assert.match(render("render_node_ports", "create", "yes", "agent"), etcd);
    const worker = render("render_node_ports", "join", "no", "agent");
    assert.match(worker, kubelet);
    assert.match(worker, /udp dport \{ 51820, 51821 \} accept/);
    assert.doesNotMatch(worker, etcd);
    assert.match(render("render_node_ports", "join", "no", "server"), etcd);
});

test("the finished pod limit is passed to the controller manager", () => {
    assert.match(render("render_k3s_config", "create", "500"),
        /^kube-controller-manager-arg:\n {2}- terminated-pod-gc-threshold=500$/m);
});

test("K3s finds its node IP before it starts", () => {
    assert.equal(render("render_node_ip", "198.51.100.7"),
        "# Written by fplus-gw node-ip.sh each time K3s starts.\nnode-ip: 198.51.100.7\n");
    assert.match(render("render_node_ip_unit", "/opt/fplus-gw"),
        /^\[Service\]\nExecStartPre=\/opt\/fplus-gw\/sh\/node-ip\.sh$/m);
});

/* Run a render.sh function and say whether it succeeded. */
function ok (fn, ...args) {
    try { render(fn, ...args); return true; }
    catch { return false; }
}

test("K3s takes its node IP from the northbound port unless told otherwise", () => {
    assert.equal(render("node_ip_port", "north", "enp1s0", "enp2s0"), "enp1s0\n");
    assert.equal(render("node_ip_port", "south", "enp1s0", "enp2s0"), "enp2s0\n");
    assert.equal(ok("node_ip_port", "south", "enp1s0", ""), false);
    assert.equal(ok("node_ip_port", "sideways", "enp1s0", "enp2s0"), false);
});

test("extra firewall rules are checked", () => {
    for (const rule of ["udp:123", "tcp:8000-8010", "udp:123:192.0.2.0/24", "tcp:1-65535"])
        assert.equal(ok("valid_fw_rule", rule), true, rule);
    for (const rule of ["icmp:1", "udp:0", "udp:70000", "tcp:9000-8000", "udp:123:banana",
        "udp:123;reboot", "udp:123:192.0.2.0/24:x", "udp"])
        assert.equal(ok("valid_fw_rule", rule), false, rule);
});

test("extra firewall rules become nftables accepts, with the source when given", () => {
    assert.equal(render("render_fw_rules", "udp:123:192.0.2.0/24 tcp:8000-8010"),
        "        ip saddr 192.0.2.0/24 udp dport 123 accept\n"
        + "        tcp dport 8000-8010 accept\n");
    assert.equal(render("render_fw_rules", ""), "");
});

test("update times are checked", () => {
    for (const t of ["00:00", "04:00", "09:59", "23:59"])
        assert.equal(ok("valid_update_time", t), true, t);
    for (const t of ["", "4:00", "24:00", "04:60", "0400", "04:00:00", "04:00;reboot", " 04:00"])
        assert.equal(ok("valid_update_time", t), false, t);
});

test("updates download half an hour before they install, round midnight too", () => {
    assert.equal(render("update_download_time", "04:00"), "03:30\n");
    assert.equal(render("update_download_time", "04:45"), "04:15\n");
    assert.equal(render("update_download_time", "08:09"), "07:39\n");
    assert.equal(render("update_download_time", "00:10"), "23:40\n");
    assert.equal(render("update_download_time", "00:30"), "00:00\n");
});

test("each apt timer runs daily at its time, and catches up after a power cut", () => {
    assert.equal(render("render_apt_timer", "04:30"),
        "[Timer]\nOnCalendar=\nOnCalendar=*-*-* 04:30\nPersistent=true\nRandomizedDelaySec=2m\n");
});

/* Load a gateway.conf with lib.sh's load_config, and print one
 * setting, or fail as load_config does. */
function load (conf, name) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conf-test-"));
    const file = path.join(dir, "gateway.conf");
    fs.writeFileSync(file, conf);
    const lib = path.join(path.dirname(render_sh), "lib.sh");
    return execFileSync("bash", ["-c", `. "$1"; load_config; printf '%s' "\${!2}"`, "sh", lib, name],
        { env: { ...process.env, GW_CONF: file }, stdio: ["ignore", "pipe", "pipe"] }).toString();
}

test("the settings file may leave the update time empty, but not give a bad one", () => {
    assert.equal(load("", "UPDATE_TIME"), "");
    assert.equal(load("UPDATE_TIME='05:30'\n", "UPDATE_TIME"), "05:30");
    assert.throws(() => load("UPDATE_TIME='5:30pm'\n", "UPDATE_TIME"), /UPDATE_TIME must be/);
});

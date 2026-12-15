/*
 * ACS Gateway Depot
 * Tests for the files the gateway scripts write: netplan, time servers
 * and the K3s settings.
 * Copyright 2026 University of Sheffield AMRC
 */

import assert               from "node:assert/strict";
import { execFileSync }     from "node:child_process";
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

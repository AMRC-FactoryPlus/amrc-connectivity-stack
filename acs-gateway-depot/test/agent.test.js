/*
 * ACS Gateway Depot
 * Tests for how the depot stick pins the installer's network to the
 * northbound port.
 * Copyright 2026 University of Sheffield AMRC
 */

import assert           from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs               from "node:fs";
import os               from "node:os";
import path             from "node:path";
import { test }         from "node:test";
import url              from "node:url";

const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const agent_dir = path.join(root, "gateway/agent");

/* Call one function of agent.py with JSON arguments. */
function call (fn, ...args) {
    const script = `import json, sys; sys.path.insert(0, ${JSON.stringify(agent_dir)}); `
        + `import agent; print(json.dumps(agent.${fn}(*json.loads(sys.argv[1]))))`;
    return JSON.parse(execFileSync("python3", ["-c", script, JSON.stringify(args)]));
}

/* Run pin_network from stick/fetch-stick.sh against a fake sysfs. */
function pin_from_hook (north, ports) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pin-test-"));
    const net = path.join(dir, "net");
    for (const [name, mac, physical] of ports) {
        fs.mkdirSync(path.join(net, name), { recursive: true });
        fs.writeFileSync(path.join(net, name, "address"), `${mac}\n`);
        if (physical) fs.mkdirSync(path.join(net, name, "device"));
    }
    const hook = fs.readFileSync(path.join(root, "stick/fetch-stick.sh"), "utf8");
    const fn = hook.match(/^pin_network \(\) \{\n[\s\S]*?\n\}\n/m)[0];
    execFileSync("sh", ["-c", `${fn}\npin_network "$1"`, "sh", north],
        { env: { ...process.env, SYSNET: net, RUNDIR: path.join(dir, "run") } });
    return {
        netplan:    fs.readFileSync(path.join(dir, "run/netplan/00-fplus-north.yaml"), "utf8"),
        north:      fs.readFileSync(path.join(dir, "run/fplus-north-mac"), "utf8").trim(),
    };
}

const NORTH = "34:73:5a:ff:bd:9a";
const SOUTH = "34:73:5a:ff:bd:9b";
const PORTS = [
    ["eno1", NORTH, true],
    ["enp3s0", SOUTH, true],
    ["lo", "00:00:00:00:00:00", false],
];

test("the live system takes DHCP on the northbound port only", () => {
    const { netplan, north } = pin_from_hook(NORTH, PORTS);
    assert.equal(north, NORTH);

    const lines = netplan.split("\n");
    assert.deepEqual(lines.filter(l => l.includes("dhcp4: true")),
        [`    fplus-north: {match: {macaddress: "${NORTH}"}, dhcp4: true, dhcp6: false}`]);
    assert.ok(lines.includes(`    fplus-off0: {match: {macaddress: "${SOUTH}"}, optional: true,`
        + " dhcp4: false, dhcp6: false, accept-ra: false, link-local: []}"));

    /* The live system's own wildcard entries match no port, so no port
     * matches two entries. */
    assert.ok(lines.includes('    zz-all-en: {match: {name: "fplus-none-en*"}, dhcp4: false}'));
    assert.ok(lines.includes('    zz-all-eth: {match: {name: "fplus-none-eth*"}, dhcp4: false}'));
    assert.ok(!netplan.includes("00:00:00:00:00:00"));
});

test("a gateway booted from a USB stick gets the same pin from the scout", () => {
    const { netplan } = pin_from_hook(NORTH, PORTS);
    assert.equal(call("pinned_netplan", NORTH, [NORTH, SOUTH]), netplan);
});

test("every other port is switched off, however many there are", () => {
    const third = "00:e0:4c:68:00:01";
    const yaml = call("pinned_netplan", SOUTH, [NORTH, SOUTH, third]);
    assert.match(yaml, new RegExp(`fplus-north: \\{match: \\{macaddress: "${SOUTH}"\\}, dhcp4: true`));
    assert.match(yaml, new RegExp(`fplus-off0: \\{match: \\{macaddress: "${NORTH}"\\}.*dhcp4: false`));
    assert.match(yaml, new RegExp(`fplus-off1: \\{match: \\{macaddress: "${third}"\\}.*dhcp4: false`));
});

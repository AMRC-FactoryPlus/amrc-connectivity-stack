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

const STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ /;

/* Run some Python against agent.py with its log in a temporary file,
 * and give the log. */
function with_log (code) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "log-test-"));
    const log = path.join(dir, "fplus-gw.log");
    const script = `import os, sys; sys.path.insert(0, ${JSON.stringify(agent_dir)}); `
        + `import agent; agent.LOG = ${JSON.stringify(log)}\n${code}`;
    const out = execFileSync("python3", ["-c", script]).toString();
    return { log: fs.readFileSync(log, "utf8"), out };
}

test("the agent's own log lines start with the UTC time", () => {
    const before = Date.now() - 1000;
    const { log } = with_log('agent.gw_log("Loaded 2 sealing keys")');
    assert.match(log, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ fplus-gw: Loaded 2 sealing keys\n$/);
    assert.ok(Date.parse(log.split(" ")[0]) >= before);
});

test("each line of a command's output is stamped as it is written", () => {
    const { log, out } = with_log(
        'print(agent.run_logged(["/bin/sh", "-c", "echo one; echo two >&2; printf three; exit 3"],'
        + ' dict(os.environ), 60))');
    assert.equal(out.trim(), "3");
    const lines = log.split("\n");
    assert.deepEqual(lines.map(l => l.replace(STAMP, "")), ["one", "two", "three", ""]);
    assert.ok(lines.slice(0, 3).every(l => STAMP.test(l)));
});

test("a command that runs out of time is killed", () => {
    const { out } = with_log(
        'print(agent.run_logged(["/bin/sh", "-c", "echo started; sleep 30; echo late"], dict(os.environ), 0.2))');
    assert.equal(out.trim(), "None");
});

test("the setup scripts stamp each line they write to the gateway log", () => {
    const lib = path.join(root, "gateway/sh/lib.sh");
    const out = execFileSync("bash", ["-c", `. "$1"; printf 'a\\n\\nlast' | stamp_lines`, "sh", lib])
        .toString();
    const lines = out.split("\n");
    assert.equal(lines.length, 4);
    assert.ok(lines.slice(0, 3).every(l => STAMP.test(l)));
    assert.deepEqual(lines.map(l => l.replace(STAMP, "")), ["a", "", "last", ""]);
});

test("the agent takes an update time from a job, and refuses a bad one before it writes anything", () => {
    assert.deepEqual(call("update_time_conf", { update_time: "05:30" }), { UPDATE_TIME: "05:30" });
    assert.deepEqual(call("update_time_conf", { update_time: "" }), { UPDATE_TIME: "" });
    /* A job from an older service leaves the setting alone. */
    assert.deepEqual(call("update_time_conf", { type: "onboard" }), {});
    for (const bad of ["5:30", "25:00", "05:30\n", "05:30\nK3S_MODE=join", "05:30'"])
        assert.throws(() => call("update_time_conf", { update_time: bad }), /must be HH:MM/, bad);
});

test("the agent reads a setting from gateway.conf as the depot and set_conf write it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conf-test-"));
    fs.writeFileSync(path.join(dir, "gateway.conf"),
        "# Written by the Gateway Depot.\nROLE='gateway'\nUPDATE_TIME='05:30'\nNTP_SERVERS='a b'\n");
    const script = `import json, sys; sys.path.insert(0, ${JSON.stringify(agent_dir)}); `
        + `import agent; agent.ETC = ${JSON.stringify(dir)}; `
        + `print(json.dumps([agent.conf_value("UPDATE_TIME"), agent.conf_value("NTP_SERVERS"), agent.conf_value("MISSING")]))`;
    assert.deepEqual(JSON.parse(execFileSync("python3", ["-c", script])), ["05:30", "a b", ""]);
});

/* Run a remove-node job through Job, with kubectl replaced by a fake
 * that records its calls and fails with the given exit code. */
function remove_node_job (node, kubectl_rc = 0) {
    const { log, out } = with_log(`
import json
calls = []
class Done:
    def __init__(self, rc): self.returncode, self.stderr = rc, "refused"
def fake_kubectl(args, stdin=None, timeout=120):
    calls.append(args)
    return Done(${kubectl_rc})
agent.kubectl = fake_kubectl
job = agent.Job({"id": "j1", "type": "remove-node", "node": ${JSON.stringify(node)}}, None)
job.run()
print(json.dumps({"result": job.result, "calls": calls}))
`);
    return { log, ...JSON.parse(out) };
}

test("a remove-node job removes the node and its K3s node password", () => {
    const { result, calls, log } = remove_node_job("fpcgw-old1");
    assert.deepEqual(result, { id: "j1", ok: true, result: {} });
    assert.deepEqual(calls, [
        ["delete", "node", "fpcgw-old1", "--ignore-not-found", "--wait=true"],
        ["-n", "kube-system", "delete", "secret", "fpcgw-old1.node-password.k3s",
            "--ignore-not-found"],
    ]);
    assert.match(log, /Removed fpcgw-old1 from the cluster for its replacement/);
});

test("a remove-node job refuses a name that is not a node name", () => {
    const { result, calls } = remove_node_job("bad name; rm -rf /");
    assert.equal(result.ok, false);
    assert.match(result.error, /That is not a node name/);
    assert.deepEqual(calls, []);
});

test("a remove-node job reports kubectl failing", () => {
    const { result } = remove_node_job("fpcgw-old1", 1);
    assert.equal(result.ok, false);
    assert.match(result.error, /Could not remove fpcgw-old1: refused/);
});

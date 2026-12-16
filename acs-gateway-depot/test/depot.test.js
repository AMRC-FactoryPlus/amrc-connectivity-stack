/*
 * ACS Gateway Depot
 * Tests for the gateway lifecycle, with the ConfigDB and the Cluster
 * Manager replaced by fakes.
 * Copyright 2026 University of Sheffield AMRC
 */

import assert       from "node:assert/strict";
import crypto       from "node:crypto";
import { test }     from "node:test";
import timers       from "node:timers/promises";

import { gateway_conf } from "../lib/autoinstall.js";
import { App, State }   from "../lib/constants.js";
import { Depot, firewall_rules, free_update_time, k3s_options, server_list,
    stamp_lines, update_time }
    from "../lib/depot.js";
import { DepotError }   from "../lib/errors.js";
import { Store }        from "../lib/store.js";

const debug = { bound: () => () => {} };

class FakeConfigDB {
    constructor () { this.configs = new Map(); this.objects = new Set(); }
    key (app, obj) { return `${app}/${obj}`; }
    async list_configs (app) {
        return [...this.configs.keys()]
            .filter(k => k.startsWith(`${app}/`)).map(k => k.split("/")[1]);
    }
    async get_config (app, obj) { return this.configs.get(this.key(app, obj)); }
    async put_config (app, obj, json) {
        this.configs.set(this.key(app, obj), structuredClone(json));
    }
    async delete_config (app, obj) { this.configs.delete(this.key(app, obj)); }
    async create_object () {
        const uuid = crypto.randomUUID();
        this.objects.add(uuid);
        return uuid;
    }
    async delete_object (uuid) { this.objects.delete(uuid); }
}

class FakeClusters {
    constructor () { this.calls = []; this.hosts = new Map(); }
    async list () {
        return [...this.hosts].map(([uuid, hosts]) =>
            ({ uuid, name: uuid, reported: hosts.length > 0, hosts }));
    }
    async create (name) {
        this.calls.push(["create", name]);
        const uuid = `cluster-${name}`;
        this.hosts.set(uuid, []);
        return { uuid, name };
    }
    async enrol (uuid) {
        this.calls.push(["enrol", uuid]);
        return { token: `token-for-${uuid}`, bootstrap: `http://cm/${uuid}/bootstrap` };
    }
    async unenrol (uuid) { this.calls.push(["unenrol", uuid]); }
    /* Clusters the depot did not build: uuid -> { name, hosts }. */
    async hosts_of (uuid) {
        const ext = this.external?.get(uuid);
        return ext ? structuredClone({ uuid, ...ext }) : null;
    }
    add_external (uuid, name, hosts) {
        this.external ??= new Map();
        this.external.set(uuid, { name, hosts: hosts.map(h => ({
            reported: true, ready: true, control_plane: false, deployments: 1, ...h })) });
        this.hosts.set(uuid, hosts.map(h => h.hostname));
    }
}

const payload = {
    versions:       { K3S_VERSION: "v1.34.13+k3s1" },
    archive_sha:    "a".repeat(64),
    k3s_for:        arch => {
        if (arch != "amd64") throw new DepotError(409, "no binary");
        return { sha: "b".repeat(64), file: "/nonexistent" };
    },
};

const defaults = {
    registry_mirror: "", apt_mirror: "", apt_mirror_key: "", apt_mirror_key_sha256: "",
    apt_mirror_origin: "", admin_user: "fplus",
    locale: "en_GB.UTF-8", keyboard: "gb", timezone: "Europe/London",
    ntp_servers: ["ntp.example.org"],
};

async function setup (cdb = new FakeConfigDB()) {
    const fplus = { ConfigDB: cdb, debug };
    const store = await new Store({ fplus }).init();
    const clusters = new FakeClusters();
    const depot = new Depot({
        fplus, store, clusters, payload, defaults,
        public_url: "https://depot.example", has_ca: false, poll: 5,
    }).init();
    return { cdb, store, clusters, depot };
}

function machine (serial = "SERIAL1") {
    return {
        id:         crypto.randomUUID(),
        secret:     crypto.randomBytes(48).toString("base64url"),
        inventory:  {
            serial, vendor: "V", model: "M", arch: "amd64",
            memory: 8e9, cpus: 4,
            nics: [
                { name: "enp1s0", mac: "00:00:00:00:00:01", link: true, ipv4: "10.0.0.5/24" },
                { name: "enp2s0", mac: "00:00:00:00:00:02", link: false, ipv4: "" },
            ],
            disks: [{ path: "/dev/sda", size: 256e9, model: "D", transport: "sata" }],
        },
    };
}

const SETTINGS = {
    north_mac: "00:00:00:00:00:01", south_mac: "00:00:00:00:00:02",
    south_addr: "192.168.1.200/24", disk: "/dev/sda", admin_user: "fplus",
};

/* Take a machine from blank to ready: scout, approve, install, boot. */
async function ready (depot, m, extra = {}) {
    depot.scout(m, "10.0.0.5");
    const approved = await depot.approve(m.id, { ...SETTINGS, ...extra }, "alice@R");
    depot.scout(m, "10.0.0.5");
    depot.checkin(m.id, { secret: m.secret, phase: "installed" }, "10.0.0.5");
    depot.checkin(m.id, report(m, "ready"), "10.0.0.9");
    return approved;
}

function report (m, phase, more = {}) {
    return {
        secret: m.secret, phase,
        report: {
            hostname: `fpcgw-${m.inventory.serial.toLowerCase()}`,
            north: "enp1s0", south: "enp2s0", k3s: "", update_time: "04:00",
            nics: [
                { name: "enp1s0", mac: "00:00:00:00:00:01", link: true, ipv4: "198.51.100.7/24" },
                { name: "enp2s0", mac: "00:00:00:00:00:02", link: true, ipv4: "192.168.1.200/24" },
            ],
        },
        ...more,
    };
}

/* Act as the gateway's agent: collect the next job. */
function collect (depot, m, more = {}) {
    return depot.checkin(m.id, report(m, "ready", more), "10.0.0.9").job;
}

async function until (fn) {
    for (let i = 0; i < 400; i++) {
        if (fn()) return;
        await timers.setTimeout(5);
    }
    assert.fail("condition was not met in time");
}

test("a machine that has not been approved is not written to the ConfigDB", async () => {
    const { cdb, depot } = await setup();
    const m = machine();

    assert.deepEqual(depot.scout(m, "10.0.0.5"), { state: State.Pending });
    assert.equal(cdb.objects.size, 0);
    assert.equal(cdb.configs.size, 0);
    assert.equal(depot.list()[0].inventory.serial, "SERIAL1");
});

test("a scout with the wrong secret is refused", async () => {
    const { depot } = await setup();
    const m = machine();
    depot.scout(m, "10.0.0.5");

    assert.throws(() => depot.scout({ ...m, secret: "x".repeat(64) }, "10.0.0.6"),
        e => e instanceof DepotError && e.status == 403);
});

test("approval is validated before anything is written", async () => {
    const { cdb, depot } = await setup();
    const m = machine();
    depot.scout(m, "10.0.0.5");

    const bad = [
        { ...SETTINGS, north_mac: "ff:ff:ff:ff:ff:ff" },
        { ...SETTINGS, south_mac: SETTINGS.north_mac },
        { ...SETTINGS, south_addr: "banana" },
        { ...SETTINGS, disk: "/dev/nope" },
        { ...SETTINGS, admin_user: "Root User" },
        { ...SETTINGS, ssh_keys: "not a key" },
        { ...SETTINGS, ntp_servers: "ntp.example.org; rm -rf /" },
        { ...SETTINGS, south_mac: "", south_addr: "", node_ip_port: "south" },
        { ...SETTINGS, firewall_rules: [{ proto: "icmp", port: "1" }] },
        { ...SETTINGS, firewall_rules: [{ proto: "udp", port: "123; reboot" }] },
        { ...SETTINGS, firewall_rules: [{ proto: "tcp", port: "9000-8000" }] },
        { ...SETTINGS, firewall_rules: [{ proto: "udp", port: "123", source: "192.0.2.0/33" }] },
        { ...SETTINGS, firewall_rules: "udp 123" },
        { ...SETTINGS, ntp_servers: Array.from({ length: 9 }, (_, i) => `ntp${i}.example.org`) },
    ];
    for (const body of bad) {
        await assert.rejects(depot.approve(m.id, body, "alice@R"),
            e => e instanceof DepotError && e.status == 400);
    }
    assert.equal(cdb.objects.size, 0);
});

test("approval puts the gateway on record and hands its settings to it once", async () => {
    const { cdb, depot } = await setup();
    const m = machine();
    depot.scout(m, "10.0.0.5");

    const rv = await depot.approve(m.id, SETTINGS, "alice@R");
    assert.equal(rv.admin_user, "fplus");
    assert.equal(rv.password.length, 16);
    assert.equal(rv.gateway.state, State.Approved);
    assert.equal(rv.gateway.secret_hash, undefined);
    assert.equal(rv.gateway.password_hash, undefined);

    const uuid = rv.gateway.uuid;
    assert.ok(cdb.objects.has(uuid));
    const pub = await cdb.get_config(App.Gateway, uuid);
    assert.equal(pub.scout_id, m.id);
    assert.equal(pub.approved_by, "alice@R");
    assert.equal(pub.secret_hash, undefined);
    const priv = await cdb.get_config(App.Private, uuid);
    assert.ok(priv.secret_hash && priv.password_hash);
    assert.ok(!JSON.stringify([...cdb.configs.values()]).includes(rv.password));

    const answer = depot.scout(m, "10.0.0.5");
    assert.equal(answer.state, "approved");
    const ai = answer.autoinstall.autoinstall;
    assert.equal(ai.identity.username, "fplus");
    assert.equal(ai.storage.layout.match.path, "/dev/sda");
    assert.equal(ai.locale, "en_GB.UTF-8");
    assert.ok(ai["late-commands"].some(c => c.includes(`gateway-${"a".repeat(64)}.tar.gz`)));
    assert.equal(depot.list()[0].state, State.Installing);
});

test("the installer takes DHCP and routes on the northbound port only", async () => {
    const { depot } = await setup();
    const m = machine();
    m.inventory.nics.push({ name: "enp3s0", mac: "00:00:00:00:00:03", link: true, ipv4: "172.31.2.200/16" });
    depot.scout(m, "10.0.0.5");
    await depot.approve(m.id, { ...SETTINGS, south_addr: "dhcp" }, "alice@R");
    const { network } = depot.scout(m, "10.0.0.5").autoinstall.autoinstall;

    assert.equal(network.version, 2);
    const ports = Object.values(network.ethernets);
    const north = ports.filter(p => p.dhcp4);
    assert.deepEqual(north, [{ match: { macaddress: "00:00:00:00:00:01" }, dhcp4: true, dhcp6: false }]);

    /* Every other port, the southbound one included, is down for the
     * install, so it cannot add a route. */
    const others = ports.filter(p => !p.dhcp4);
    assert.deepEqual(others.map(p => p.match.macaddress).sort(),
        ["00:00:00:00:00:02", "00:00:00:00:00:03"]);
    for (const p of others) {
        assert.equal(p.optional, true);
        assert.equal(p.dhcp6, false);
        assert.equal(p["accept-ra"], false);
        assert.deepEqual(p["link-local"], []);
        assert.equal(p.addresses, undefined);
    }
});

test("the installer's progress reports show as the install step and log", async () => {
    const { cdb, depot } = await setup();
    const m = machine();
    depot.scout(m, "10.0.0.5");
    await depot.approve(m.id, SETTINGS, "alice@R");
    const ai = depot.scout(m, "10.0.0.5").autoinstall.autoinstall;

    assert.equal(ai.reporting.builtin.type, "print");
    const url = new URL(ai.reporting.depot.endpoint);
    assert.equal(url.origin, "https://depot.example");
    const [, , , id, , token] = url.pathname.split("/");
    assert.equal(id, m.id);

    const ev = (event_type, name, description, more = {}) =>
        ({ event_type, name, description, origin: "curtin", timestamp: 1797409014.27, ...more });
    depot.progress(id, token, ev("start", "subiquity/Install/install/curtin_install", "installing system"));
    depot.progress(id, token, ev("start", "subiquity/Meta/status_GET", "status"));
    depot.progress(id, token, ev("finish", "subiquity/Install/install/postinstall/x", "configuring cloud-init", { result: "FAIL" }));

    const gw = depot.list()[0];
    assert.equal(gw.install_step, "installing system");
    /* Each line carries the installer's own time for the event. */
    assert.match(gw.log, /^2026-12-16T08:16:54Z {5}start: installing system\n/);
    assert.match(gw.log, /\n2026-12-16T08:16:54Z {7}finish: configuring cloud-init \(FAIL\)\n/);
    assert.doesNotMatch(gw.log, /status/);
    assert.equal(gw.progress_hash, undefined);

    assert.throws(() => depot.progress(id, "wrong", ev("start", "a/b", "c")),
        e => e.status == 403);
    assert.ok(!JSON.stringify([...cdb.configs.values()]).includes("installing system"));

    /* Once it has installed, late reports change nothing. */
    depot.checkin(m.id, { secret: m.secret, phase: "installed" }, "10.0.0.5");
    depot.progress(id, token, ev("start", "subiquity/Install/x", "late"));
    assert.equal(depot.list()[0].install_step, "installing system");
});

test("an installer event with no usable time takes the time it arrived", async () => {
    const { depot } = await setup();
    const m = machine();
    depot.scout(m, "10.0.0.5");
    await depot.approve(m.id, SETTINGS, "alice@R");
    const ai = depot.scout(m, "10.0.0.5").autoinstall.autoinstall;
    const [, , , id, , token] = new URL(ai.reporting.depot.endpoint).pathname.split("/");

    const before = Date.now() - 1000;
    for (const timestamp of [undefined, "soon", 1e300])
        depot.progress(id, token, { event_type: "start", name: "a/b", description: "step", timestamp });

    const lines = depot.list()[0].log.trim().split("\n");
    assert.equal(lines.length, 3);
    for (const line of lines) {
        const [when] = line.split(" ");
        assert.ok(Date.parse(when) >= before, line);
    }
});

test("gateway log lines keep the agent's times, and lines with none take the time they arrived", async () => {
    const { depot } = await setup();
    const m = machine();
    depot.scout(m, "10.0.0.5");
    await depot.approve(m.id, SETTINGS, "alice@R");
    depot.scout(m, "10.0.0.5");

    const send = log => depot.checkin(m.id, { secret: m.secret, log }, "10.0.0.5");
    send("2026-12-16T08:16:54Z ==> Installing packages\n");
    /* An agent from before the times were added. */
    send("==> Opening the firewall\nhalf a li");
    send("ne\n\n2026-12-16T08:17:30Z fplus-gw: done\n");

    const lines = depot.list()[0].log.split("\n");
    assert.equal(lines[0], "2026-12-16T08:16:54Z ==> Installing packages");
    assert.match(lines[1], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ ==> Opening the firewall$/);
    /* A line split across two check-ins is stamped once. */
    assert.match(lines[2], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ half a line$/);
    assert.equal(lines[3], "");
    assert.equal(lines[4], "2026-12-16T08:17:30Z fplus-gw: done");
    assert.equal(lines[5], "");
});

test("stamping leaves stamped lines, blank lines and a carried-on line alone", () => {
    const ms = Date.parse("2026-12-16T09:00:00.750Z");
    assert.equal(stamp_lines("a\n\n2026-12-16T08:00:00Z b\n", ms),
        "2026-12-16T09:00:00Z a\n\n2026-12-16T08:00:00Z b\n");
    assert.equal(stamp_lines("rest of a line\nnext", ms, false),
        "rest of a line\n2026-12-16T09:00:00Z next");
    assert.equal(stamp_lines("", ms), "");
});

test("a failed install sends the end of its journal before it reports", async () => {
    const { cdb, depot } = await setup();
    const m = machine();
    depot.scout(m, "10.0.0.5");
    await depot.approve(m.id, SETTINGS, "alice@R");
    const ai = depot.scout(m, "10.0.0.5").autoinstall.autoinstall;

    /* The upload comes first, so the depot still takes it, and a failed
     * upload does not stop the failure being reported. */
    const [upload, report] = ai["error-commands"];
    assert.match(upload, /^journalctl -b .* \| curl .*--data-binary @- https:\/\/depot\.example\/v1\/box\/.*\/install-journal\/\S+ \|\| true$/);
    assert.match(report, /agent\.py report install-failed/);

    const [, id, token] = upload.match(/\/v1\/box\/([^/]+)\/install-journal\/(\S+)/);
    assert.equal(id, m.id);

    assert.throws(() => depot.install_journal(id, "wrong", "x"), e => e.status == 403);

    depot.install_journal(id, token,
        "E: Failed to fetch Packages.xz\x1b[0m\r\n"
        + "password: $6$abc$defghij\n"
        + `endpoint: /install-journal/${token}\n`);
    depot.checkin(m.id, { secret: m.secret, phase: "install-failed" }, "10.0.0.5");

    const gw = depot.list()[0];
    assert.equal(gw.state, State.Failed);
    assert.match(gw.install_journal, /^E: Failed to fetch Packages\.xz\[0m\n/);
    assert.match(gw.install_journal, /password: <hash>\n/);
    assert.ok(!gw.install_journal.includes(token));
    assert.ok(!JSON.stringify([...cdb.configs.values()]).includes("Failed to fetch"));

    /* A gateway that installed does not take a journal. */
    const n = machine("serial2");
    depot.scout(n, "10.0.0.6");
    await depot.approve(n.id, SETTINGS, "alice@R");
    const up2 = depot.scout(n, "10.0.0.6").autoinstall.autoinstall["error-commands"][0];
    const token2 = up2.match(/install-journal\/(\S+)/)[1];
    depot.checkin(n.id, { secret: n.secret, phase: "installed" }, "10.0.0.6");
    depot.install_journal(n.id, token2, "late");
    assert.equal(depot.list().find(b => b.id == n.id).install_journal, undefined);
});

test("a gateway is reloaded from the ConfigDB after a restart", async () => {
    const first = await setup();
    const m = machine();
    await ready(first.depot, m);
    await first.store.queue.get(m.id);

    const second = await setup(first.cdb);
    const box = second.depot.list()[0];
    assert.equal(box.id, m.id);
    assert.equal(box.state, State.Ready);
    assert.equal(box.report.hostname, "fpcgw-serial1");
    /* Its secret still works. */
    second.depot.checkin(m.id, report(m, "ready"), "10.0.0.9");
});

test("onboarding creates a cluster, enrols it and hands the gateway a token once", async () => {
    const { clusters, depot } = await setup();
    const m = machine();
    await ready(depot, m);

    const rv = await depot.onboard(m.id, { mode: "create", cluster_name: "Cell01" }, "alice@R");
    assert.equal(rv.gateway.state, State.Onboarding);

    let job;
    await until(() => (job = collect(depot, m)));
    assert.equal(job.type, "onboard");
    assert.equal(job.mode, "create");
    assert.equal(job.token, "token-for-cluster-Cell01");
    assert.equal(job.bootstrap_url, "http://cm/cluster-Cell01/bootstrap");
    /* It is handed over once. */
    assert.equal(collect(depot, m, { busy: true }), undefined);

    clusters.hosts.set("cluster-Cell01", ["fpcgw-serial1"]);
    depot.checkin(m.id, report(m, "onboarded", { job_done: { id: job.id, ok: true } }), "10.0.0.9");
    await until(() => depot.list()[0].onboard.reported);

    const box = depot.list()[0];
    assert.equal(box.state, State.Onboarded);
    assert.equal(box.onboard.cluster.name, "Cell01");
    assert.deepEqual(clusters.calls.map(c => c[0]), ["create", "enrol", "unenrol"]);
});

test("a failed job fails the gateway, revokes the token, and a retry reuses the cluster", async () => {
    const { clusters, depot } = await setup();
    const m = machine();
    await ready(depot, m);
    await depot.onboard(m.id, { mode: "create", cluster_name: "Cell01" }, "alice@R");

    let job;
    await until(() => (job = collect(depot, m)));
    depot.checkin(m.id, report(m, "ready",
        { job_done: { id: job.id, ok: false, error: "The Factory+ bootstrap failed. See the log." } }), "10.0.0.9");
    await until(() => depot.list()[0].state == State.Failed);
    assert.equal(depot.list()[0].onboard.error, "The Factory+ bootstrap failed. See the log.");
    assert.ok(clusters.calls.some(c => c[0] == "unenrol"));

    await depot.onboard(m.id, { mode: "create", cluster_name: "Cell01" }, "alice@R");
    assert.equal(clusters.calls.filter(c => c[0] == "create").length, 1);
});

test("a gateway that drops its job is failed, not left onboarding for ever", async (t) => {
    const { depot } = await setup();
    const m = machine();
    await ready(depot, m);
    await depot.onboard(m.id, { mode: "create", cluster_name: "Cell01" }, "alice@R");
    await until(() => collect(depot, m));

    /* 46 seconds later it calls in, idle, with nothing to report. */
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 46000 });
    collect(depot, m);
    t.mock.timers.reset();
    await until(() => depot.list()[0].state == State.Failed);
    assert.match(depot.list()[0].onboard.error, /stopped working on the job/);
});

test("joining asks the first gateway for a token and passes it on", async () => {
    const { clusters, depot } = await setup();
    const first = machine("FIRST"), second = machine("SECOND");
    await ready(depot, first);
    await depot.onboard(first.id, { mode: "create", cluster_name: "Cell" }, "alice@R");
    let job;
    await until(() => (job = collect(depot, first)));
    clusters.hosts.set("cluster-Cell", ["fpcgw-first"]);
    depot.checkin(first.id, report(first, "onboarded", { job_done: { id: job.id, ok: true } }), "198.51.100.7");
    await until(() => depot.get(first.id).onboard.reported);

    await ready(depot, second);
    await depot.onboard(second.id, { mode: "join", server: first.id }, "alice@R");

    let token_job;
    await until(() => (token_job = depot.checkin(first.id, report(first, "onboarded"), "198.51.100.7").job));
    assert.equal(token_job.type, "join-token");
    depot.checkin(first.id, report(first, "onboarded",
        { job_done: { id: token_job.id, ok: true, result: { token: "K10::join" } } }), "198.51.100.7");

    let join_job;
    await until(() => (join_job = collect(depot, second)));
    assert.equal(join_job.mode, "join");
    assert.equal(join_job.k3s_token, "K10::join");
    /* The first gateway's northbound address. */
    assert.equal(join_job.k3s_url, "https://198.51.100.7:6443");
    /* Joining needs no enrolment token: the cluster is already enrolled. */
    assert.equal(clusters.calls.filter(c => c[0] == "enrol").length, 1);
});

test("a replacement keeps the hostname, takes over the cluster and retires the old gateway", async () => {
    const { clusters, depot } = await setup();
    const old = machine("OLD"), fresh = machine("NEW");
    await ready(depot, old);
    await depot.onboard(old.id, { mode: "create", cluster_name: "Cell" }, "alice@R");
    let job;
    await until(() => (job = collect(depot, old)));
    clusters.hosts.set("cluster-Cell", ["fpcgw-old"]);
    depot.checkin(old.id, report(old, "onboarded", { job_done: { id: job.id, ok: true } }), "198.51.100.7");
    await until(() => depot.get(old.id).onboard.reported);

    depot.scout(fresh, "10.0.0.5");
    const approved = await depot.approve(fresh.id, { ...SETTINGS, replaces: old.id }, "bob@R");
    assert.equal(approved.gateway.settings.hostname, "fpcgw-old");
    const conf = depot.scout(fresh, "10.0.0.5").autoinstall.autoinstall["late-commands"]
        .map(c => /^echo (\S+) \| base64 -d/.exec(c)?.[1]).filter(Boolean)
        .map(b => Buffer.from(b, "base64").toString()).join("\n");
    assert.match(conf, /GW_HOSTNAME='fpcgw-old'/);

    depot.checkin(fresh.id, { secret: fresh.secret, phase: "installed" }, "10.0.0.5");
    depot.checkin(fresh.id, report(fresh, "ready"), "198.51.100.7");
    /* No cluster name: it takes over the old gateway's cluster. */
    await depot.onboard(fresh.id, { mode: "create" }, "bob@R");
    await until(() => (job = collect(depot, fresh)));
    assert.equal(job.token, "token-for-cluster-Cell");
    depot.checkin(fresh.id, report(fresh, "onboarded", { job_done: { id: job.id, ok: true } }), "198.51.100.7");
    await until(() => depot.get(old.id).state == State.Replaced);

    assert.equal(depot.get(old.id).replaced_by, fresh.id);
    assert.equal(depot.get(fresh.id).replaces, old.id);
    assert.equal(clusters.calls.filter(c => c[0] == "create").length, 1);
    /* A gateway can only be replaced once. */
    const third = machine("THIRD");
    depot.scout(third, "10.0.0.5");
    await assert.rejects(depot.approve(third.id, { ...SETTINGS, replaces: old.id }, "bob@R"),
        e => e instanceof DepotError && e.status == 409);
});

test("gateway.conf carries the apt mirror key as one line of base64", () => {
    const key = "-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nmDMEZ\n-----END PGP PUBLIC KEY BLOCK-----\n";
    const conf = gateway_conf({ north_mac: "00:11:22:33:44:55", apt_mirror_key: key });
    const line = conf.split("\n").find(l => l.startsWith("APT_MIRROR_KEY="));
    const value = line.slice("APT_MIRROR_KEY=".length).replace(/^'|'$/g, "");
    assert.match(value, /^[A-Za-z0-9+/=]+$/);
    assert.equal(Buffer.from(value, "base64").toString(), key);

    const none = gateway_conf({ north_mac: "00:11:22:33:44:55" });
    assert.match(none, /^APT_MIRROR_KEY=(''|)$/m);
});

/* A sealing key as kubectl prints it. Not a real key: the depot only
 * checks the shape. */
function sealing_key_json (n = 1) {
    const b64 = t => Buffer.from(t).toString("base64");
    return JSON.stringify({ apiVersion: "v1", kind: "List", items:
        Array.from({ length: n }, (_, i) => ({
            apiVersion: "v1", kind: "Secret", type: "kubernetes.io/tls",
            metadata: { name: `sealed-secrets-key${i}`, namespace: "sealed-secrets",
                managedFields: [{ manager: "controller" }] },
            data: {
                "tls.crt": b64("-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n"),
                "tls.key": b64("-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----\n"),
            },
        })) });
}

function external_cell (clusters) {
    clusters.add_external("ext-cell", "Cell_7", [
        { hostname: "fpcgw-lead", control_plane: true },
        { hostname: "fpcgw-w1" },
        { hostname: "fpcgw-gone", reported: false, ready: false },
    ]);
}

test("a gateway takes over the control plane of a cluster the depot did not build, with its sealing keys", async () => {
    const { clusters, depot } = await setup();
    external_cell(clusters);
    const lead = machine("LEADNEW");

    const approved = await ready(depot, lead,
        { takes_over: { cluster: "ext-cell", host: "fpcgw-lead" } });
    assert.equal(approved.gateway.settings.hostname, "fpcgw-lead");
    assert.deepEqual(depot.get(lead.id).takes_over,
        { cluster: { uuid: "ext-cell", name: "Cell_7" }, host: "fpcgw-lead", control_plane: true });

    /* No cluster name: it takes over the cluster of the host. */
    await depot.onboard(lead.id, { mode: "create", sealing_key: sealing_key_json(2) }, "alice@R");
    let job;
    await until(() => (job = collect(depot, lead)));
    assert.equal(job.token, "token-for-ext-cell");
    assert.deepEqual(job.sealing_keys.map(k => k.name), ["sealed-secrets-key0", "sealed-secrets-key1"]);
    assert.deepEqual(Object.keys(job.sealing_keys[0]).sort(), ["crt", "key", "name"]);
    /* The keys are not on the gateway's record. */
    assert.doesNotMatch(JSON.stringify(depot.get(lead.id)), /PRIVATE|tls\.key|"key"/);
    assert.equal(depot.get(lead.id).onboard.sealing_keys, 2);

    const done = report(lead, "onboarded", { job_done: { id: job.id, ok: true } });
    done.report.hostname = "fpcgw-lead";
    depot.checkin(lead.id, done, "198.51.100.7");
    await until(() => depot.get(lead.id).onboard.reported);
    assert.equal(depot.get(lead.id).onboard.cluster.uuid, "ext-cell");
    assert.equal(clusters.calls.filter(c => c[0] == "create").length, 0);

    /* The cluster now counts as built by the depot, so others can join it. */
    const listed = (await depot.list_clusters()).find(c => c.uuid == "ext-cell");
    assert.equal(listed.gateway, lead.id);
    const hosts = await depot.cluster_hosts("ext-cell");
    assert.equal(hosts.hosts.find(h => h.hostname == "fpcgw-lead").gateway, lead.id);
});

test("a gateway that takes the place of a worker must join that cluster", async () => {
    const { clusters, depot } = await setup();
    external_cell(clusters);
    const lead = machine("LEADNEW"), worker = machine("W1NEW"), other = machine("OTHER");

    await ready(depot, lead, { takes_over: { cluster: "ext-cell", host: "fpcgw-lead" } });
    await depot.onboard(lead.id, { mode: "create" }, "alice@R");
    let job;
    await until(() => (job = collect(depot, lead)));
    assert.equal(job.sealing_keys, undefined);
    const done = report(lead, "onboarded", { job_done: { id: job.id, ok: true } });
    done.report.hostname = "fpcgw-lead";
    depot.checkin(lead.id, done, "198.51.100.7");
    await until(() => depot.get(lead.id).onboard.reported);

    /* A host the cluster no longer reports, but a deployment is pinned to. */
    await ready(depot, worker, { takes_over: { cluster: "ext-cell", host: "fpcgw-gone" } });
    assert.equal(depot.get(worker.id).settings.hostname, "fpcgw-gone");
    await assert.rejects(depot.onboard(worker.id, { mode: "create" }, "alice@R"),
        e => e.status == 409 && /was a worker in Cell_7/.test(e.message));

    /* Not the control plane of some other cluster. */
    await ready(depot, other);
    await depot.onboard(other.id, { mode: "create", cluster_name: "Elsewhere" }, "alice@R");
    await until(() => (job = collect(depot, other)));
    clusters.hosts.set("cluster-Elsewhere", ["fpcgw-other"]);
    depot.checkin(other.id, report(other, "onboarded", { job_done: { id: job.id, ok: true } }), "198.51.100.8");
    await until(() => depot.get(other.id).onboard.reported);
    await assert.rejects(depot.onboard(worker.id, { mode: "join", server: other.id }, "alice@R"),
        e => e.status == 409 && /must join that cluster/.test(e.message));

    await depot.onboard(worker.id, { mode: "join", server: lead.id }, "alice@R");
    let token_job;
    await until(() => (token_job = depot.checkin(lead.id, done, "198.51.100.7").job));
    assert.equal(token_job.type, "join-token");
});

test("approving a takeover checks the host", async () => {
    const { clusters, depot } = await setup();
    external_cell(clusters);
    const a = machine("A"), b = machine("B");
    depot.scout(a, "10.0.0.5");
    depot.scout(b, "10.0.0.6");

    await assert.rejects(depot.approve(a.id,
        { ...SETTINGS, takes_over: { cluster: "nope", host: "fpcgw-lead" } }, "alice@R"),
        e => e.status == 400);
    await assert.rejects(depot.approve(a.id,
        { ...SETTINGS, takes_over: { cluster: "ext-cell", host: "fpcgw-nobody" } }, "alice@R"),
        e => e.status == 400 && /no host called fpcgw-nobody/.test(e.message));
    await assert.rejects(depot.approve(a.id,
        { ...SETTINGS, replaces: "x", takes_over: { cluster: "ext-cell", host: "fpcgw-lead" } }, "alice@R"),
        e => e.status == 400);

    const kept = await depot.approve(a.id,
        { ...SETTINGS, takes_over: { cluster: "ext-cell", host: "fpcgw-w1" }, keep_hostname: false }, "alice@R");
    assert.equal(kept.gateway.settings.hostname, undefined);
    await assert.rejects(depot.approve(b.id,
        { ...SETTINGS, takes_over: { cluster: "ext-cell", host: "fpcgw-w1" } }, "alice@R"),
        e => e.status == 409 && /already taking the place/.test(e.message));
    assert.equal((await depot.cluster_hosts("ext-cell")).hosts
        .find(h => h.hostname == "fpcgw-w1").taken_by, a.id);
});

test("sealing keys are checked, and only go to a gateway that takes over a cluster", async () => {
    const { clusters, depot } = await setup();
    external_cell(clusters);
    const fresh = machine("FRESH"), lead = machine("LEAD");
    await ready(depot, fresh);
    await assert.rejects(depot.onboard(fresh.id,
        { mode: "create", cluster_name: "New", sealing_key: sealing_key_json() }, "alice@R"),
        e => e.status == 400 && /only for a gateway that takes over/.test(e.message));

    await ready(depot, lead, { takes_over: { cluster: "ext-cell", host: "fpcgw-lead" } });
    await assert.rejects(depot.onboard(lead.id, { mode: "create", sealing_key: "apiVersion: v1" }, "alice@R"),
        e => e.status == 400 && /not JSON/.test(e.message));
    const no_key = JSON.parse(sealing_key_json());
    delete no_key.items[0].data["tls.key"];
    await assert.rejects(depot.onboard(lead.id,
        { mode: "create", sealing_key: JSON.stringify(no_key) }, "alice@R"),
        e => e.status == 400 && /certificate and a private key/.test(e.message));
    /* Nothing started. */
    assert.equal(depot.get(lead.id).state, State.Ready);
});

/* The gateway.conf an approved gateway collects with its settings. */
function conf_of (depot, m) {
    return depot.scout(m, "10.0.0.5").autoinstall.autoinstall["late-commands"]
        .map(c => /^echo (\S+) \| base64 -d > \/target\/etc\/fplus-gw\/gateway\.conf/.exec(c)?.[1])
        .filter(Boolean)
        .map(b => Buffer.from(b, "base64").toString()).join("\n");
}

test("a DHCP southbound port can give DNS, and nothing else can", async () => {
    const { depot } = await setup();
    const cases = [
        [{ south_addr: "dhcp" }, "no"],
        [{ south_addr: "dhcp", south_dns: true }, "yes"],
        [{ south_dns: true }, "no"],
        [{ south_mac: "", south_addr: "", south_dns: true }, "no"],
    ];
    for (const [i, [extra, want]] of cases.entries()) {
        const m = machine(`DNS${i}`);
        depot.scout(m, "10.0.0.5");
        const rv = await depot.approve(m.id, { ...SETTINGS, ...extra }, "alice@R");
        assert.equal(rv.gateway.settings.south_dns, want == "yes");
        assert.match(conf_of(depot, m), new RegExp(`^SOUTH_DNS='${want}'$`, "m"));
    }
});

test("a gateway takes the depot's time servers unless it is given its own", async () => {
    const { depot } = await setup();
    assert.deepEqual(depot.settings().defaults.ntp_servers, ["ntp.example.org"]);

    const a = machine("NTPA");
    depot.scout(a, "10.0.0.5");
    const rv = await depot.approve(a.id, SETTINGS, "alice@R");
    assert.deepEqual(rv.gateway.settings.ntp_servers, ["ntp.example.org"]);
    assert.match(conf_of(depot, a), /^NTP_SERVERS='ntp\.example\.org'$/m);

    const b = machine("NTPB");
    depot.scout(b, "10.0.0.5");
    const own = await depot.approve(b.id,
        { ...SETTINGS, ntp_servers: "192.0.2.10, time.example.net\n" }, "alice@R");
    assert.deepEqual(own.gateway.settings.ntp_servers, ["192.0.2.10", "time.example.net"]);
    assert.match(conf_of(depot, b), /^NTP_SERVERS='192\.0\.2\.10 time\.example\.net'$/m);
});

test("with no time servers anywhere, gateway.conf leaves Ubuntu's default", () => {
    const conf = gateway_conf({ north_mac: "00:11:22:33:44:55" });
    assert.match(conf, /^NTP_SERVERS=''$/m);
    assert.match(conf, /^SOUTH_DNS='no'$/m);
});

test("time servers can be given as text or as a list", () => {
    assert.deepEqual(server_list(" a.example  b.example,c.example\n"), ["a.example", "b.example", "c.example"]);
    assert.deepEqual(server_list(["a.example", " "]), ["a.example"]);
    assert.deepEqual(server_list(undefined), []);
});

test("a new cluster's K3s settings go to the gateway that creates it", async () => {
    const { depot } = await setup();
    const m = machine();
    await ready(depot, m);

    await assert.rejects(
        depot.onboard(m.id, { mode: "create", cluster_name: "Cell01", terminated_pod_gc_threshold: "lots" }, "alice@R"),
        e => e instanceof DepotError && e.status == 400);
    assert.equal(depot.get(m.id).state, State.Ready);

    await depot.onboard(m.id,
        { mode: "create", cluster_name: "Cell01", terminated_pod_gc_threshold: "500" }, "alice@R");
    let job;
    await until(() => (job = collect(depot, m)));
    assert.deepEqual(job.k3s, { terminated_pod_gc_threshold: 500 });
    assert.deepEqual(depot.get(m.id).onboard.k3s, { terminated_pod_gc_threshold: 500 });
});

test("K3s settings left empty keep the K3s defaults", () => {
    assert.deepEqual(k3s_options({}), {});
    assert.deepEqual(k3s_options({ terminated_pod_gc_threshold: "" }), {});
    assert.throws(() => k3s_options({ terminated_pod_gc_threshold: "0" }), e => e.status == 400);
    assert.throws(() => k3s_options({ terminated_pod_gc_threshold: "12.5" }), e => e.status == 400);
});

test("the gateway's default route count reaches the Admin UI", async () => {
    const { depot } = await setup();
    const m = machine();
    await ready(depot, m);
    const r = report(m, "ready");
    r.report.default_routes = 2;
    depot.checkin(m.id, r, "10.0.0.9");
    assert.equal(depot.list()[0].report.default_routes, 2);
});

test("K3s takes its node address from the northbound port unless the southbound one is chosen", async () => {
    const { depot } = await setup();
    const a = machine("NIPA");
    depot.scout(a, "10.0.0.5");
    const rv = await depot.approve(a.id, SETTINGS, "alice@R");
    assert.equal(rv.gateway.settings.node_ip_port, "north");
    assert.match(conf_of(depot, a), /^NODE_IP_PORT='north'$/m);

    const b = machine("NIPB");
    depot.scout(b, "10.0.0.5");
    await depot.approve(b.id, { ...SETTINGS, node_ip_port: "south" }, "alice@R");
    assert.match(conf_of(depot, b), /^NODE_IP_PORT='south'$/m);
});

test("extra firewall rules for the northbound port reach gateway.conf", async () => {
    const { depot } = await setup();
    const m = machine("FW");
    depot.scout(m, "10.0.0.5");
    const rv = await depot.approve(m.id, { ...SETTINGS, firewall_rules: [
        { proto: "UDP", port: "123", source: "192.0.2.0/24" },
        { proto: "tcp", port: " 8000-8010 " },
    ] }, "alice@R");
    assert.deepEqual(rv.gateway.settings.firewall_rules, [
        { proto: "udp", port: "123", source: "192.0.2.0/24" },
        { proto: "tcp", port: "8000-8010", source: "" },
    ]);
    assert.match(conf_of(depot, m), /^FIREWALL_RULES='udp:123:192\.0\.2\.0\/24 tcp:8000-8010'$/m);
    assert.deepEqual(firewall_rules(undefined), []);
});

/* ---- clusters with more than one control plane ---- */

/* Onboard a gateway that creates a cluster, as far as Factory+ seeing it. */
async function create_cluster (depot, clusters, m, name = "Cell", extra = {}) {
    await ready(depot, m);
    await depot.onboard(m.id, { mode: "create", cluster_name: name, ...extra }, "alice@R");
    let job;
    await until(() => (job = collect(depot, m)));
    clusters.hosts.set(`cluster-${name}`, [`fpcgw-${m.inventory.serial.toLowerCase()}`]);
    depot.checkin(m.id, report(m, "onboarded", { job_done: { id: job.id, ok: true } }), "198.51.100.7");
    await until(() => depot.get(m.id).onboard.reported);
    return job;
}

/* Answer the jobs a gateway in service is given, until it is given one
 * of this type, and return it unanswered. */
async function job_for (depot, m, type) {
    let job;
    await until(() => (job = depot.checkin(m.id, report(m, "onboarded"), "198.51.100.7").job));
    assert.equal(job.type, type);
    return job;
}

function answer (depot, m, job, result = {}) {
    depot.checkin(m.id, report(m, "onboarded",
        { job_done: { id: job.id, ok: true, result } }), "198.51.100.7");
}

/* Join a ready gateway to a cluster through one of its control planes,
 * answering both gateways' jobs. Returns the joiner's onboard job. */
async function join (depot, m, server, body = {}) {
    await depot.onboard(m.id, { mode: "join", server: server.id, ...body }, "alice@R");
    const token_job = await job_for(depot, server, "join-token");
    answer(depot, server, token_job, { token: "K10::join" });
    let job;
    await until(() => (job = collect(depot, m)));
    depot.checkin(m.id, report(m, "onboarded", { job_done: { id: job.id, ok: true } }), "198.51.100.7");
    await until(() => depot.get(m.id).state == State.Onboarded);
    return { job, token_job };
}

test("a gateway joins as a control plane with the K3s settings the cluster was created with", async () => {
    const { clusters, depot } = await setup();
    const lead = machine("LEAD"), cp2 = machine("CP2");
    await create_cluster(depot, clusters, lead, "Cell", { terminated_pod_gc_threshold: "500" });

    let [cell] = await depot.list_clusters();
    assert.equal(cell.gateway, lead.id);
    assert.equal(cell.control_planes, 1);
    assert.equal(cell.etcd, true);

    await ready(depot, cp2);
    const { job, token_job } = await join(depot, cp2, lead, { role: "control-plane" });
    assert.equal(token_job.role, "control-plane");
    assert.equal(job.mode, "join");
    assert.equal(job.role, "control-plane");
    assert.equal(job.k3s_url, "https://198.51.100.7:6443");
    assert.deepEqual(job.k3s, { terminated_pod_gc_threshold: 500 });
    assert.equal(depot.get(cp2.id).onboard.role, "control-plane");
    assert.deepEqual(depot.get(cp2.id).onboard.k3s, { terminated_pod_gc_threshold: 500 });

    [cell] = await depot.list_clusters();
    assert.equal(cell.control_planes, 2);
    /* Joining needs no enrolment token. */
    assert.equal(clusters.calls.filter(c => c[0] == "enrol").length, 1);
});

test("a gateway joins as a worker unless asked otherwise, through any control plane", async () => {
    const { clusters, depot } = await setup();
    const lead = machine("LEAD"), cp2 = machine("CP2"), w = machine("W1");
    await create_cluster(depot, clusters, lead);
    await ready(depot, cp2);
    await join(depot, cp2, lead, { role: "control-plane" });

    await ready(depot, w);
    const { job, token_job } = await join(depot, w, cp2);
    assert.equal(token_job.role, "worker");
    assert.equal(job.role, "worker");
    assert.equal(job.k3s, undefined);
    assert.equal(depot.get(w.id).onboard.role, "worker");
    assert.equal(depot.get(w.id).onboard.cluster.uuid, "cluster-Cell");

    /* A worker makes no join tokens. */
    const late = machine("LATE");
    await ready(depot, late);
    await assert.rejects(depot.onboard(late.id, { mode: "join", server: w.id }, "alice@R"),
        e => e.status == 409 && /control plane/.test(e.message));
    const [cell] = await depot.list_clusters();
    assert.equal(cell.control_planes, 2);
});

test("only a cluster the depot created takes a gateway as a control plane", async () => {
    const { clusters, depot } = await setup();
    const lead = machine("LEAD"), m = machine("M");
    await create_cluster(depot, clusters, lead);
    await ready(depot, m);

    await assert.rejects(depot.onboard(m.id, { mode: "join", role: "control-plane",
        k3s_url: "https://203.0.113.9:6443", k3s_token: "K10::x" }, "alice@R"),
        e => e.status == 409 && /Gateway Depot created/.test(e.message));
    await assert.rejects(depot.onboard(m.id, { mode: "join", server: lead.id, role: "boss" }, "alice@R"),
        e => e.status == 400);
    assert.equal(depot.get(m.id).state, State.Ready);
});

test("a new gateway is sent to a control plane that is in contact", async () => {
    const { clusters, depot } = await setup();
    const lead = machine("LEAD"), cp2 = machine("CP2");
    await create_cluster(depot, clusters, lead);
    await ready(depot, cp2);
    await join(depot, cp2, lead, { role: "control-plane" });

    depot.get(lead.id).last_seen = 0;
    const [cell] = await depot.list_clusters();
    assert.equal(cell.gateway, cp2.id);
});

test("a replacement for one of three control planes rejoins the cluster through another", async () => {
    const { clusters, depot } = await setup();
    const lead = machine("LEAD"), cp2 = machine("CP2"), cp3 = machine("CP3"), fresh = machine("NEW");
    await create_cluster(depot, clusters, lead, "Cell", { terminated_pod_gc_threshold: "500" });
    for (const m of [cp2, cp3]) {
        await ready(depot, m);
        await join(depot, m, lead, { role: "control-plane" });
    }
    /* cp3's disk dies. */
    depot.get(cp3.id).last_seen = 0;

    depot.scout(fresh, "10.0.0.5");
    const approved = await depot.approve(fresh.id, { ...SETTINGS, replaces: cp3.id }, "bob@R");
    assert.equal(approved.gateway.settings.hostname, "fpcgw-cp3");
    depot.checkin(fresh.id, { secret: fresh.secret, phase: "installed" }, "10.0.0.5");
    depot.checkin(fresh.id, report(fresh, "ready"), "198.51.100.8");
    const view = depot.list().find(b => b.id == fresh.id);
    assert.equal(view.rejoin_via, "fpcgw-lead");

    /* The sealing keys are still in the cluster. */
    await assert.rejects(depot.onboard(fresh.id, { mode: "create", sealing_key: sealing_key_json() }, "bob@R"),
        e => e.status == 400 && /still has its sealing keys/.test(e.message));

    await depot.onboard(fresh.id, { mode: "create" }, "bob@R");
    const remove = await job_for(depot, lead, "remove-node");
    assert.equal(remove.node, "fpcgw-cp3");
    /* Not until the old node is gone. */
    assert.equal(collect(depot, fresh), undefined);
    answer(depot, lead, remove);
    const token_job = await job_for(depot, lead, "join-token");
    assert.equal(token_job.role, "control-plane");
    answer(depot, lead, token_job, { token: "K10::join" });
    let job;
    await until(() => (job = collect(depot, fresh)));
    assert.equal(job.mode, "join");
    assert.equal(job.role, "control-plane");
    assert.deepEqual(job.k3s, { terminated_pod_gc_threshold: 500 });
    depot.checkin(fresh.id, report(fresh, "onboarded", { job_done: { id: job.id, ok: true } }), "198.51.100.8");
    await until(() => depot.get(cp3.id).state == State.Replaced);

    assert.equal(depot.get(cp3.id).replaced_by, fresh.id);
    assert.equal(depot.get(fresh.id).onboard.role, "control-plane");
    assert.equal(depot.get(fresh.id).onboard.cluster.uuid, "cluster-Cell");
    /* No new cluster and no new enrolment. */
    assert.equal(clusters.calls.filter(c => c[0] == "create").length, 1);
    assert.equal(clusters.calls.filter(c => c[0] == "enrol").length, 1);
    const [cell] = await depot.list_clusters();
    assert.equal(cell.control_planes, 3);
});

test("a replacement creates the cluster again when no other control plane is in contact", async () => {
    const { clusters, depot } = await setup();
    const lead = machine("LEAD"), cp2 = machine("CP2"), fresh = machine("NEW");
    await create_cluster(depot, clusters, lead);
    await ready(depot, cp2);
    await join(depot, cp2, lead, { role: "control-plane" });
    depot.get(lead.id).last_seen = 0;
    depot.get(cp2.id).last_seen = 0;

    depot.scout(fresh, "10.0.0.5");
    await depot.approve(fresh.id, { ...SETTINGS, replaces: cp2.id }, "bob@R");
    depot.checkin(fresh.id, { secret: fresh.secret, phase: "installed" }, "10.0.0.5");
    depot.checkin(fresh.id, report(fresh, "ready"), "198.51.100.8");
    assert.equal(depot.list().find(b => b.id == fresh.id).rejoin_via, undefined);

    await depot.onboard(fresh.id, { mode: "create" }, "bob@R");
    let job;
    await until(() => (job = collect(depot, fresh)));
    assert.equal(job.mode, "create");
    assert.equal(job.token, "token-for-cluster-Cell");
});

test("a worker cannot be chosen as the gateway a new one replaces", async () => {
    const { clusters, depot } = await setup();
    const lead = machine("LEAD"), w = machine("W1"), fresh = machine("NEW");
    await create_cluster(depot, clusters, lead);
    await ready(depot, w);
    await join(depot, w, lead);
    depot.scout(fresh, "10.0.0.5");
    await assert.rejects(depot.approve(fresh.id, { ...SETTINGS, replaces: w.id }, "bob@R"),
        e => e.status == 409 && /control plane/.test(e.message));
});

test("the cluster's host list marks a gateway that joined as a control plane", async () => {
    const { clusters, depot } = await setup();
    clusters.add_external("ext-cell", "Cell_7", [
        { hostname: "fpcgw-lead", control_plane: true },
        /* Not reporting as a control plane yet. */
        { hostname: "fpcgw-cp2" },
        { hostname: "fpcgw-w1" },
    ]);
    const lead = machine("LEAD"), cp2 = machine("CP2"), w1 = machine("W1");
    await ready(depot, lead, { takes_over: { cluster: "ext-cell", host: "fpcgw-lead" } });
    await depot.onboard(lead.id, { mode: "create" }, "alice@R");
    let job;
    await until(() => (job = collect(depot, lead)));
    depot.checkin(lead.id, report(lead, "onboarded", { job_done: { id: job.id, ok: true } }), "198.51.100.7");
    await until(() => depot.get(lead.id).onboard.reported);
    await ready(depot, cp2);
    await join(depot, cp2, lead, { role: "control-plane" });
    await ready(depot, w1);
    await join(depot, w1, lead);

    const { hosts } = await depot.cluster_hosts("ext-cell");
    const role = Object.fromEntries(hosts.map(h => [h.hostname, h.control_plane]));
    assert.deepEqual(role, { "fpcgw-lead": true, "fpcgw-cp2": true, "fpcgw-w1": false });
});

/* ---- update times ---- */

test("an update time is a time of day, and empty means none was given", () => {
    assert.equal(update_time(""), "");
    assert.equal(update_time(undefined), "");
    assert.equal(update_time(" 04:30 "), "04:30");
    assert.equal(update_time("4:30"), "04:30");
    assert.equal(update_time("23:59"), "23:59");
    for (const bad of ["24:00", "04:60", "0430", "4", "04:30:00", "noon", "04:3", "-1:00"])
        assert.throws(() => update_time(bad), e => e.status == 400, bad);
});

test("a control plane's update time is at least half an hour from the others", () => {
    assert.equal(free_update_time([]), "04:00");
    assert.equal(free_update_time(["04:00"]), "04:30");
    assert.equal(free_update_time(["04:00", "04:30"]), "05:00");
    /* A time someone typed blocks the half hour either side of it. */
    assert.equal(free_update_time(["04:00", "04:50"]), "05:30");
    /* The time it has already is kept if it is clear. */
    assert.equal(free_update_time(["04:00"], "02:15"), "02:15");
    assert.equal(free_update_time(["04:00"], "04:20"), "04:30");
    /* The clock wraps round midnight. */
    assert.equal(free_update_time(["23:50"], "00:10"), "04:00");
});

test("a gateway that creates a cluster installs updates at 04:00", async () => {
    const { depot } = await setup();
    const m = machine();
    await ready(depot, m);
    /* Nothing goes in gateway.conf until onboarding, so the setup
     * scripts use 04:00. */
    assert.match(gateway_conf(depot.get(m.id).settings), /^UPDATE_TIME=''$/m);
    await depot.onboard(m.id, { mode: "create", cluster_name: "Cell" }, "alice@R");
    let job;
    await until(() => (job = collect(depot, m)));
    assert.equal(job.update_time, "04:00");
    assert.equal(depot.get(m.id).settings.update_time, "04:00");
});

test("each control plane that joins a cluster takes the next clear update time", async () => {
    const { clusters, depot } = await setup();
    const lead = machine("LEAD"), cp2 = machine("CP2"), cp3 = machine("CP3"), w = machine("W1");
    await create_cluster(depot, clusters, lead);

    let [cell] = await depot.list_clusters();
    assert.equal(cell.update_time, "04:30");

    await ready(depot, cp2);
    let { job } = await join(depot, cp2, lead, { role: "control-plane" });
    assert.equal(job.update_time, "04:30");
    await ready(depot, cp3);
    ({ job } = await join(depot, cp3, lead, { role: "control-plane" }));
    assert.equal(job.update_time, "05:00");
    [cell] = await depot.list_clusters();
    assert.equal(cell.update_time, "05:30");

    /* A worker does not hold etcd's quorum, so it keeps 04:00. */
    await ready(depot, w);
    ({ job } = await join(depot, w, lead));
    assert.equal(job.update_time, "04:00");
    assert.equal(depot.get(w.id).settings.update_time, "04:00");
});

test("an update time given at onboarding wins, and a bad one is refused before anything starts", async () => {
    const { clusters, depot } = await setup();
    const lead = machine("LEAD"), cp2 = machine("CP2");
    await create_cluster(depot, clusters, lead);
    await ready(depot, cp2);

    await assert.rejects(depot.onboard(cp2.id,
        { mode: "join", server: lead.id, role: "control-plane", update_time: "25:00" }, "alice@R"),
        e => e.status == 400 && /update time/.test(e.message));
    assert.equal(depot.get(cp2.id).state, State.Ready);

    const { job } = await join(depot, cp2, lead, { role: "control-plane", update_time: "02:00" });
    assert.equal(job.update_time, "02:00");
    assert.equal(depot.get(cp2.id).settings.update_time, "02:00");
});

test("a replacement takes the update time of the gateway it replaces", async () => {
    const { clusters, depot } = await setup();
    const lead = machine("LEAD"), cp2 = machine("CP2"), cp3 = machine("CP3"), fresh = machine("NEW");
    await create_cluster(depot, clusters, lead);
    for (const m of [cp2, cp3]) {
        await ready(depot, m);
        await join(depot, m, lead, { role: "control-plane" });
    }
    assert.equal(depot.get(cp3.id).settings.update_time, "05:00");
    depot.get(cp3.id).last_seen = 0;

    depot.scout(fresh, "10.0.0.5");
    const approved = await depot.approve(fresh.id, { ...SETTINGS, replaces: cp3.id }, "bob@R");
    assert.equal(approved.gateway.settings.update_time, "05:00");
    assert.match(conf_of(depot, fresh), /^UPDATE_TIME='05:00'$/m);
    depot.checkin(fresh.id, { secret: fresh.secret, phase: "installed" }, "10.0.0.5");
    depot.checkin(fresh.id, report(fresh, "ready"), "198.51.100.8");

    await depot.onboard(fresh.id, { mode: "create" }, "bob@R");
    answer(depot, lead, await job_for(depot, lead, "remove-node"));
    answer(depot, lead, await job_for(depot, lead, "join-token"), { token: "K10::join" });
    let job;
    await until(() => (job = collect(depot, fresh)));
    /* The old gateway's turn is free again, so the new one keeps it. */
    assert.equal(job.update_time, "05:00");
});

test("an installed gateway's update time is moved by a job, and kept only once it has moved", async () => {
    const { clusters, depot } = await setup();
    const m = machine();
    await create_cluster(depot, clusters, m);

    assert.throws(() => depot.set_update_time(m.id, { update_time: "" }, "bob@R"),
        e => e.status == 400);
    assert.throws(() => depot.set_update_time(m.id, { update_time: "4pm" }, "bob@R"),
        e => e.status == 400);

    const rv = depot.set_update_time(m.id, { update_time: "02:30" }, "bob@R");
    assert.deepEqual(rv.gateway.update_change.to, "02:30");
    assert.equal(depot.get(m.id).settings.update_time, "04:00");
    /* One move at a time. */
    assert.throws(() => depot.set_update_time(m.id, { update_time: "03:00" }, "bob@R"),
        e => e.status == 409);

    const job = await job_for(depot, m, "update-time");
    assert.equal(job.update_time, "02:30");
    answer(depot, m, job, { update_time: "02:30" });
    await until(() => !depot.get(m.id).update_change);
    assert.equal(depot.get(m.id).settings.update_time, "02:30");
});

test("a failed move keeps the old time and can be tried again", async () => {
    const { clusters, depot } = await setup();
    const m = machine();
    await create_cluster(depot, clusters, m);
    depot.set_update_time(m.id, { update_time: "02:30" }, "bob@R");
    const job = await job_for(depot, m, "update-time");
    depot.checkin(m.id, report(m, "onboarded", { job_done: { id: job.id, ok: false,
        error: "Moving the update time failed. See the log." } }), "198.51.100.7");
    await until(() => depot.get(m.id).update_change?.error);
    assert.match(depot.get(m.id).update_change.error, /See the log/);
    assert.equal(depot.get(m.id).settings.update_time, "04:00");

    depot.set_update_time(m.id, { update_time: "02:30" }, "bob@R");
    assert.equal(depot.get(m.id).update_change.error, undefined);
});

/* A check-in from an agent installed before update times existed,
 * which reports none. */
function old_report (m, phase, more = {}) {
    const r = report(m, phase, more);
    delete r.report.update_time;
    return r;
}

test("a gateway installed before update times counts as 04:00, and its time cannot be moved", async () => {
    const { clusters, depot } = await setup();
    const lead = machine("LEAD"), old = machine("OLD");
    await create_cluster(depot, clusters, lead);

    /* It was installed and is ready, with an old agent. */
    depot.scout(old, "10.0.0.5");
    await depot.approve(old.id, SETTINGS, "alice@R");
    depot.scout(old, "10.0.0.5");
    depot.checkin(old.id, { secret: old.secret, phase: "installed" }, "10.0.0.5");
    depot.checkin(old.id, old_report(old, "ready"), "10.0.0.9");

    /* It would ignore a time, so asking for one is refused. */
    await assert.rejects(depot.onboard(old.id,
        { mode: "join", server: lead.id, role: "control-plane", update_time: "04:30" }, "alice@R"),
        e => e.status == 409 && /installed before/.test(e.message));
    assert.throws(() => depot.set_update_time(old.id, { update_time: "04:30" }, "bob@R"),
        e => e.status == 409 && /installed before/.test(e.message));

    /* Onboarded without one, it is on record at the 04:00 it uses. */
    await depot.onboard(old.id, { mode: "join", server: lead.id, role: "control-plane" }, "alice@R");
    answer(depot, lead, await job_for(depot, lead, "join-token"), { token: "K10::join" });
    let job;
    await until(() => (job = depot.checkin(old.id, old_report(old, "ready"), "10.0.0.9").job));
    depot.checkin(old.id, old_report(old, "onboarded", { job_done: { id: job.id, ok: true } }), "10.0.0.9");
    await until(() => depot.get(old.id).state == State.Onboarded);
    assert.equal(depot.get(old.id).settings.update_time, "04:00");

    /* So the next control plane keeps clear of both. */
    const [cell] = await depot.list_clusters();
    assert.equal(cell.update_time, "04:30");
});

test("an agent that cannot move the update time is reported as too old", async () => {
    const { clusters, depot } = await setup();
    const m = machine();
    await create_cluster(depot, clusters, m);
    depot.set_update_time(m.id, { update_time: "02:30" }, "bob@R");
    const job = await job_for(depot, m, "update-time");
    depot.checkin(m.id, report(m, "onboarded", { job_done: { id: job.id, ok: false,
        error: "This gateway does not know the job type update-time." } }), "198.51.100.7");
    await until(() => depot.get(m.id).update_change?.error);
    assert.match(depot.get(m.id).update_change.error, /installed before/);
});

test("a gateway moving its update time is not onboarded until the move ends", async () => {
    const { depot } = await setup();
    const m = machine();
    await ready(depot, m);
    depot.set_update_time(m.id, { update_time: "02:30" }, "bob@R");
    await assert.rejects(depot.onboard(m.id, { mode: "create", cluster_name: "Cell" }, "alice@R"),
        e => e.status == 409 && /being changed/.test(e.message));
    const job = collect(depot, m);
    assert.equal(job.type, "update-time");
    depot.checkin(m.id, report(m, "ready", { job_done: { id: job.id, ok: true } }), "10.0.0.9");
    await until(() => !depot.get(m.id).update_change);
    await depot.onboard(m.id, { mode: "create", cluster_name: "Cell" }, "alice@R");
    let onboard;
    await until(() => (onboard = collect(depot, m)));
    /* It keeps the time it was moved to. */
    assert.equal(onboard.update_time, "02:30");
});

test("an update time can be changed before the install, but not while the gateway is away", async () => {
    const { depot } = await setup();
    const m = machine();
    depot.scout(m, "10.0.0.5");
    assert.throws(() => depot.set_update_time(m.id, { update_time: "02:30" }, "bob@R"),
        e => e.status == 409);
    await depot.approve(m.id, SETTINGS, "alice@R");
    depot.set_update_time(m.id, { update_time: "02:30" }, "bob@R");
    assert.match(conf_of(depot, m), /^UPDATE_TIME='02:30'$/m);

    depot.checkin(m.id, { secret: m.secret, phase: "installed" }, "10.0.0.5");
    depot.checkin(m.id, report(m, "ready"), "10.0.0.9");
    depot.get(m.id).last_seen = 0;
    assert.throws(() => depot.set_update_time(m.id, { update_time: "03:00" }, "bob@R"),
        e => e.status == 409 && /not in contact/.test(e.message));
});

test("a move the service was making when it restarted is marked failed", async () => {
    const { cdb, clusters, depot, store } = await setup();
    const m = machine();
    await create_cluster(depot, clusters, m);
    depot.set_update_time(m.id, { update_time: "02:30" }, "bob@R");
    await store.queue.get(m.id);

    const second = await setup(cdb);
    assert.match(second.depot.get(m.id).update_change.error, /restarted/);
});

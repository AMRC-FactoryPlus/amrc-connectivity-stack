/*
 * ACS Cluster Manager
 * Tests for the k3s steps
 * Copyright 2026 University of Sheffield AMRC
 */

import assert           from "node:assert/strict";
import fs               from "node:fs";
import { describe, test } from "node:test";

import yaml             from "yaml";

import { K3S_LADDER, compare_k3s, parse_k3s } from "../lib/k3s-ladder.js";
import { K3sSteps, PLAN_DIR, PLAN_FILE, next_step, render_plans }
    from "../lib/k3s-steps.js";

const debug = { bound: () => () => {} };

const host = (hostname, version, opts = {}) => ({
    hostname, k8s_version: version, ready: true, control_plane: false,
    ...opts,
});
const server = (hostname, version, opts = {}) =>
    host(hostname, version, { control_plane: true, ...opts });

const PIN = K3S_LADDER.at(-1).version;

describe("the ladder", () => {
    const steps = K3S_LADDER.map(s => parse_k3s(s.version));

    test("is k3s versions, one per minor version, in order", () => {
        assert.ok(steps.every(Boolean));
        for (let i = 1; i < steps.length; i++) {
            assert.equal(steps[i].major, steps[i - 1].major);
            assert.equal(steps[i].minor, steps[i - 1].minor + 1);
        }
    });

    test("never goes back to an earlier build month", () => {
        for (let i = 1; i < K3S_LADDER.length; i++)
            assert.ok(K3S_LADDER[i].built >= K3S_LADDER[i - 1].built,
                `${K3S_LADDER[i].version} is built before the step below it`);
    });

    test("ends at the version Gateway Depot installs", () => {
        const env = new URL("../../acs-gateway-depot/gateway/versions.env",
            import.meta.url);
        if (!fs.existsSync(env)) return;
        const depot = /^K3S_VERSION="([^"]+)"/m.exec(
            fs.readFileSync(env, "utf-8"))[1];
        assert.equal(PIN, depot);
    });
});

describe("parse_k3s", () => {
    test("reads k3s versions and nothing else", () => {
        assert.deepEqual(parse_k3s("v1.33.13+k3s2"),
            { version: "v1.33.13+k3s2", major: 1, minor: 33, patch: 13, build: 2 });
        assert.equal(parse_k3s("v1.30.4"), null);
        assert.equal(parse_k3s("v1.30.4+rke2r1"), null);
        assert.equal(parse_k3s(undefined), null);
    });

    test("compares by version, then by k3s build", () => {
        const v = s => parse_k3s(s);
        assert.ok(compare_k3s(v("v1.33.13+k3s1"), v("v1.33.13+k3s2")) < 0);
        assert.ok(compare_k3s(v("v1.33.9+k3s1"), v("v1.33.13+k3s1")) < 0);
        assert.ok(compare_k3s(v("v1.34.1+k3s1"), v("v1.33.13+k3s2")) > 0);
    });
});

describe("next_step", () => {
    test("moves a single-node cluster up one minor version", () => {
        assert.deepEqual(next_step([server("gw", "v1.32.13+k3s1")]), {
            state: "step", version: "v1.33.13+k3s2",
            servers: ["gw"], agents: [],
        });
    });

    test("moves an older patch to the pin's patch", () => {
        const step = next_step([server("gw", "v1.34.1+k3s1")]);
        assert.equal(step.version, PIN);
    });

    test("is done at the pin, and leaves newer clusters alone", () => {
        assert.equal(next_step([server("gw", PIN)]).state, "done");
        assert.equal(next_step([server("gw", "v1.35.1+k3s1")]).state, "done");
    });

    test("moves an old agent under a newer control plane, and nothing else", () => {
        /* The node that broke a site in November: a gateway on 1.28
         * joined to a 1.35 control plane. */
        assert.deepEqual(next_step([
            server("cp", "v1.35.1+k3s1"),
            host("gw", "v1.28.4+k3s2"),
        ]), {
            state: "step", version: "v1.29.15+k3s1",
            servers: [], agents: ["gw"],
        });
    });

    test("moves the oldest hosts first", () => {
        assert.deepEqual(next_step([
            server("cp", "v1.32.13+k3s1"),
            host("a", "v1.32.13+k3s1"),
            host("b", "v1.33.13+k3s2"),
        ]), {
            state: "step", version: "v1.33.13+k3s2",
            servers: ["cp"], agents: ["a"],
        });
    });

    test("waits while any host is not Ready", () => {
        const step = next_step([
            server("cp", "v1.32.13+k3s1"),
            host("a", "v1.32.13+k3s1", { ready: false }),
        ]);
        assert.equal(step.state, "waiting");
        assert.match(step.reason, /a is not Ready/);
    });

    test("does nothing for a cluster that is not all k3s", () => {
        const step = next_step([server("cp", "v1.32.4+rke2r1")]);
        assert.equal(step.state, "unsupported");
    });

    test("is blocked below the bottom of the ladder", () => {
        const step = next_step([server("gw", "v1.26.9+k3s1")]);
        assert.equal(step.state, "blocked");
    });

    test("knows nothing until the cluster reports its hosts", () => {
        assert.equal(next_step(undefined).state, "unknown");
        assert.equal(next_step([]).state, "unknown");
    });
});

describe("render_plans", () => {
    const docs = text => yaml.parseAllDocuments(text).map(d => d.toJS());

    test("upgrades the named hosts to an exact version", () => {
        const [p] = docs(render_plans({
            version: "v1.33.13+k3s2", servers: ["gw"], agents: [] }));
        assert.equal(p.kind, "Plan");
        assert.equal(p.metadata.namespace, "system-upgrade");
        assert.equal(p.spec.version, "v1.33.13+k3s2");
        assert.equal(p.spec.concurrency, 1);
        assert.deepEqual(p.spec.nodeSelector.matchExpressions[0].values, ["gw"]);
        assert.equal(p.spec.channel, undefined);
    });

    test("makes agents wait for the control plane", () => {
        const [s, a] = docs(render_plans({
            version: "v1.33.13+k3s2", servers: ["cp"], agents: ["a", "b"] }));
        assert.equal(s.metadata.name, "k3s-server");
        assert.equal(a.metadata.name, "k3s-agent");
        assert.deepEqual(a.spec.prepare.args, ["prepare", "k3s-server"]);
        assert.deepEqual(a.spec.nodeSelector.matchExpressions[0].values, ["a", "b"]);
    });

    test("doesn't make agents wait when no control-plane host moves", () => {
        const [a] = docs(render_plans({
            version: "v1.29.15+k3s1", servers: [], agents: ["gw"] }));
        assert.equal(a.metadata.name, "k3s-agent");
        assert.equal(a.spec.prepare, undefined);
    });
});

class FakeCheckout {
    constructor (repo) { this.repo = repo; }
    async read_file (...p) { return this.repo.files.get(p.join("/")); }
    async write_file (p, text) { this.pending.set(p, text); }
    async unlink_file (...p) { this.pending.set(p.join("/"), undefined); }
    async push (...msg) {
        for (const [p, t] of this.pending)
            t === undefined ? this.repo.files.delete(p) : this.repo.files.set(p, t);
        this.repo.pushes.push(msg);
    }
    async dispose () {}
}

function steps_with_repo () {
    const repo = { files: new Map(), pushes: [], clones: 0 };
    const steps = new K3sSteps({
        fplus: { debug, ConfigDB: {} },
        clone: async () => {
            repo.clones++;
            const co = new FakeCheckout(repo);
            co.pending = new Map();
            return co;
        },
    });
    return { repo, steps };
}

const PATH = [...PLAN_DIR, PLAN_FILE].join("/");

describe("K3sSteps", () => {
    test("writes the next step into the cluster's repo once", async () => {
        const { repo, steps } = steps_with_repo();
        const status = { upgrade_controller: true, hosts: [server("gw", "v1.32.13+k3s1")] };

        await steps.check("c1", status);
        assert.match(repo.files.get(PATH), /version: v1.33.13\+k3s2/);
        assert.equal(repo.pushes.length, 1);

        await steps.check("c1", status);
        assert.equal(repo.clones, 1, "no clone when nothing has changed");
        assert.equal(repo.pushes.length, 1);
    });

    test("moves on when the hosts report the new version", async () => {
        const { repo, steps } = steps_with_repo();
        await steps.check("c1", { upgrade_controller: true, hosts: [server("gw", "v1.32.13+k3s1")] });
        await steps.check("c1", { upgrade_controller: true, hosts: [server("gw", "v1.33.13+k3s2")] });
        assert.match(repo.files.get(PATH), /version: v1.34.13\+k3s1/);
    });

    test("removes the Plans once the cluster is on the pin", async () => {
        const { repo, steps } = steps_with_repo();
        await steps.check("c1", { upgrade_controller: true, hosts: [server("gw", "v1.33.13+k3s2")] });
        await steps.check("c1", { upgrade_controller: true, hosts: [server("gw", PIN)] });
        assert.equal(repo.files.has(PATH), false);
    });

    test("leaves the repo alone while waiting", async () => {
        const { repo, steps } = steps_with_repo();
        await steps.check("c1", { upgrade_controller: true, hosts: [server("gw", "v1.32.13+k3s1")] });
        await steps.check("c1", { upgrade_controller: true, hosts: [
            server("gw", "v1.32.13+k3s1", { ready: false })] });
        assert.match(repo.files.get(PATH), /v1.33.13\+k3s2/);
        assert.equal(repo.clones, 1);
    });

    test("writes no Plans where the cluster has no upgrade controller", async () => {
        const { repo, steps } = steps_with_repo();
        const hosts = [server("gw", "v1.32.13+k3s1")];
        await steps.check("c1", { hosts });
        assert.equal(repo.files.has(PATH), false);
        assert.equal(repo.pushes.length, 0);

        /* And takes them out if the controller has gone, or Flux
         * would stop applying the cluster's repo. */
        await steps.check("c2", { upgrade_controller: true, hosts });
        assert.equal(repo.files.has(PATH), true);
        await steps.check("c2", { upgrade_controller: false, hosts });
        assert.equal(repo.files.has(PATH), false);
    });

    test("only acts on clusters set to follow, and not on hold", async () => {
        const { repo, steps } = steps_with_repo();
        const hosts = [server("gw", "v1.32.13+k3s1")];
        const settings = new Map([
            ["off", { k3s: "off" }],
            ["none", {}],
            ["held", { k3s: "follow", hold: true }],
            ["on", { k3s: "follow" }],
        ]);
        const status = new Map([...settings.keys()].map(u => [u, { hosts }]));
        const seen = [];
        steps.check = async uuid => seen.push(uuid);
        await steps.check_all(settings, status);
        assert.deepEqual(seen, ["on"]);
        assert.equal(repo.clones, 0);
    });
});

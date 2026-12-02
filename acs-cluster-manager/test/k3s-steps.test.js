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
import { K3sSteps, PLAN_DIR, PLAN_FILE, next_step, plan_estate,
    pull_result, render_plans, upgrade_image } from "../lib/k3s-steps.js";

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

    test("puts the maintenance window in the Plans", () => {
        const window = { days: ["sat", "sun"], startTime: "22:00",
            endTime: "04:00", timeZone: "Europe/London" };
        const [p] = docs(render_plans({
            version: "v1.33.13+k3s2", servers: ["gw"], agents: [], window }));
        assert.deepEqual(p.spec.window, window);
        const [q] = docs(render_plans({
            version: "v1.33.13+k3s2", servers: ["gw"], agents: [] }));
        assert.equal(q.spec.window, undefined);
    });

    test("doesn't make agents wait when no control-plane host moves", () => {
        const [a] = docs(render_plans({
            version: "v1.29.15+k3s1", servers: [], agents: ["gw"] }));
        assert.equal(a.metadata.name, "k3s-agent");
        assert.equal(a.spec.prepare, undefined);
    });
});

const OLD = "v1.32.13+k3s1";
const NEXT = "v1.33.13+k3s2";
const ok_pull = (hosts, version = NEXT) => ({ version,
    hosts: Object.fromEntries(hosts.map(h => [h, { state: "ok" }])) });
const gw = (version = OLD, more = {}) => ({
    upgrade_controller: true, hosts: [server("gw", version)], ...more });

describe("pull_result", () => {
    const step = { version: NEXT, servers: ["cp"], agents: ["a"] };

    test("is ok once every moving host has pulled this version", () => {
        assert.deepEqual(pull_result(ok_pull(["cp", "a"]), step), { ok: true });
        assert.deepEqual(pull_result(ok_pull(["cp"]), step), {});
    });

    test("ignores results for another version", () => {
        assert.deepEqual(pull_result(ok_pull(["cp", "a"], OLD), step), {});
    });

    test("says which host failed and why", () => {
        const pull = ok_pull(["cp"]);
        pull.hosts.a = { state: "failed", reason: "ErrImagePull" };
        const r = pull_result(pull, step);
        assert.ok(r.failed);
        assert.match(r.reason, /a can't pull.*ErrImagePull/);
    });
});

describe("plan_estate", () => {
    const plan = (settings, status, opts) => plan_estate(
        new Map(Object.entries(settings)), new Map(Object.entries(status)), opts);

    test("leaves clusters alone unless they follow", () => {
        const out = plan({ off: { k3s: "off" } }, { off: gw(), none: gw() });
        for (const c of ["off", "none"]) {
            assert.equal(out.get(c).state.state, "off");
            assert.equal(out.get(c).want, undefined);
            assert.equal(out.get(c).state.pin, PIN);
        }
    });

    test("tests the images before writing a step", () => {
        const out = plan({ c: { k3s: "follow" } }, { c: gw() });
        const { state, want } = out.get("c");
        assert.equal(state.state, "pulling");
        assert.deepEqual(state.images, [upgrade_image(NEXT)]);
        assert.equal(upgrade_image(NEXT), "rancher/k3s-upgrade:v1.33.13-k3s2");
        assert.equal(want, undefined);
    });

    test("writes the step once the hosts have pulled", () => {
        const out = plan({ c: { k3s: "follow" } },
            { c: gw(OLD, { pull: ok_pull(["gw"]) }) });
        assert.equal(out.get("c").state.state, "upgrading");
        assert.match(out.get("c").want, /version: v1.33.13\+k3s2/);
    });

    test("stops at a failed pull", () => {
        const pull = { version: NEXT, hosts: { gw: { state: "failed", reason: "no route" } } };
        const out = plan({ c: { k3s: "follow" } }, { c: gw(OLD, { pull }) });
        assert.equal(out.get("c").state.state, "pull-failed");
        assert.match(out.get("c").state.reason, /no route/);
        assert.equal(out.get("c").want, undefined);
    });

    test("holds new steps", () => {
        const out = plan({ c: { k3s: "follow", hold: true } },
            { c: gw(OLD, { pull: ok_pull(["gw"]) }) });
        assert.equal(out.get("c").state.state, "held");
        assert.equal(out.get("c").want, undefined);
    });

    test("removes Plans when done or with no controller", () => {
        const out = plan({ d: { k3s: "follow" }, n: { k3s: "follow" } },
            { d: gw(PIN), n: gw(OLD, { upgrade_controller: false }) });
        assert.equal(out.get("d").state.state, "done");
        assert.equal(out.get("d").want, null);
        assert.equal(out.get("n").state.state, "no-controller");
        assert.equal(out.get("n").want, null);
    });

    test("puts the window in the Plans", () => {
        const window = { days: ["sat"], start: "22:00", end: "04:00" };
        const out = plan({ c: { k3s: "follow", window } },
            { c: gw(OLD, { pull: ok_pull(["gw"]) }) });
        assert.match(out.get("c").want, /startTime: 22:00/);
        assert.match(out.get("c").want, /timeZone: UTC/);
    });

    describe("rings", () => {
        const settings = {
            canary: { k3s: "follow", ring: 0 },
            site:   { k3s: "follow", ring: 1 },
        };
        const pulled = { pull: ok_pull(["gw"]) };

        test("a higher ring waits for lower rings to reach the step", () => {
            const out = plan(settings,
                { canary: gw(OLD, pulled), site: gw(OLD, pulled) });
            assert.equal(out.get("canary").state.state, "upgrading");
            assert.equal(out.get("site").state.state, "ring");
            assert.deepEqual(out.get("site").state.waiting_for, ["canary"]);
            assert.equal(out.get("site").want, undefined);
        });

        test("and goes once they have", () => {
            const out = plan(settings,
                { canary: gw(NEXT), site: gw(OLD, pulled) });
            assert.equal(out.get("site").state.state, "upgrading");
        });

        test("a held lower ring stops the rollout; an off one doesn't", () => {
            const held = { ...settings, canary: { ...settings.canary, hold: true } };
            let out = plan(held, { canary: gw(OLD), site: gw(OLD, pulled) });
            assert.equal(out.get("site").state.state, "ring");

            const off = { ...settings, canary: { k3s: "off", ring: 0 } };
            out = plan(off, { canary: gw(OLD), site: gw(OLD, pulled) });
            assert.equal(out.get("site").state.state, "upgrading");
        });

        test("a step already written carries on", () => {
            const step = { version: NEXT, servers: ["gw"], agents: [] };
            const written = new Map([["site", render_plans(step)]]);
            const out = plan(settings,
                { canary: gw(OLD), site: gw(OLD) }, { written });
            assert.equal(out.get("site").state.state, "upgrading");
            assert.equal(out.get("site").want, written.get("site"));
        });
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
    const states = new Map();
    const steps = new K3sSteps({
        fplus: { debug, ConfigDB: {
            put_config: async (app, uuid, conf) => states.set(uuid, conf),
        } },
        now: () => new Date("2026-12-02T12:00:00Z"),
        clone: async () => {
            repo.clones++;
            const co = new FakeCheckout(repo);
            co.pending = new Map();
            return co;
        },
    });
    const check = async (status, settings = { c1: { k3s: "follow" } }) => {
        const st = new Map(Object.entries(status));
        await steps.check_all(new Map(Object.entries(settings)), st, states);
    };
    return { repo, steps, states, check };
}

const PATH = [...PLAN_DIR, PLAN_FILE].join("/");
const pulled = (version = OLD, next = NEXT) =>
    gw(version, { pull: ok_pull(["gw"], next) });

describe("K3sSteps", () => {
    test("writes the next step into the cluster's repo once", async () => {
        const { repo, check } = steps_with_repo();
        await check({ c1: pulled() });
        assert.match(repo.files.get(PATH), /version: v1.33.13\+k3s2/);
        assert.equal(repo.pushes.length, 1);

        await check({ c1: pulled() });
        assert.equal(repo.clones, 1, "no clone when nothing has changed");
        assert.equal(repo.pushes.length, 1);
    });

    test("moves on when the hosts report the new version", async () => {
        const { repo, check } = steps_with_repo();
        await check({ c1: pulled() });
        await check({ c1: pulled(NEXT, PIN) });
        assert.match(repo.files.get(PATH), /version: v1.34.13\+k3s1/);
    });

    test("removes the Plans once the cluster is on the pin", async () => {
        const { repo, check } = steps_with_repo();
        await check({ c1: pulled(NEXT, PIN) });
        await check({ c1: gw(PIN) });
        assert.equal(repo.files.has(PATH), false);
    });

    test("leaves the repo alone while waiting", async () => {
        const { repo, check } = steps_with_repo();
        await check({ c1: pulled() });
        await check({ c1: { upgrade_controller: true,
            hosts: [server("gw", OLD, { ready: false })] } });
        assert.match(repo.files.get(PATH), /v1.33.13\+k3s2/);
        assert.equal(repo.clones, 1);
    });

    test("takes the Plans out if the controller has gone", async () => {
        /* Or Flux would stop applying the cluster's repo. */
        const { repo, check } = steps_with_repo();
        await check({ c1: pulled() });
        assert.equal(repo.files.has(PATH), true);
        await check({ c1: gw(OLD, { upgrade_controller: false }) });
        assert.equal(repo.files.has(PATH), false);
    });

    test("publishes each cluster's state, keeping since while it stays", async () => {
        const { states, check } = steps_with_repo();
        await check({ c1: gw() });
        const first = states.get("c1").k3s;
        assert.equal(first.state, "pulling");
        assert.equal(first.since, "2026-12-02T12:00:00.000Z");

        states.set("c1", { k3s: { ...first, since: "earlier" } });
        await check({ c1: gw() });
        assert.equal(states.get("c1").k3s.since, "earlier");

        await check({ c1: pulled() });
        assert.equal(states.get("c1").k3s.state, "upgrading");
        assert.equal(states.get("c1").k3s.since, "2026-12-02T12:00:00.000Z");
    });

    test("does not touch the repo of a cluster that doesn't follow", async () => {
        const { repo, states, check } = steps_with_repo();
        await check({ c1: pulled() }, { c1: { k3s: "off" } });
        assert.equal(repo.clones, 0);
        assert.equal(states.get("c1").k3s.state, "off");
    });
});

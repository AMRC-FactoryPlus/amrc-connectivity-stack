/*
 * ACS Cluster Manager
 * Tests for the k3s and Flux step planner
 * Copyright 2026 University of Sheffield AMRC
 */

import assert           from "node:assert/strict";
import fs               from "node:fs";
import { describe, test } from "node:test";

import yaml             from "yaml";

import { Ladder, flux_folder, image_source, parse_flux, parse_k3s }
    from "../lib/ladder.js";
import { FLUX_VERIFY, migrate_job_name, path_to_pin, plan_cluster,
    plan_estate, render_migrate, render_plans, settings_of }
    from "../lib/platform-plan.js";
import { DEFAULT_WINDOW, window_open } from "../lib/window.js";

const LADDER_FILE = new URL(
    "../../edge-helm-charts/charts/platform/ladder.yaml", import.meta.url);
const ladder = Ladder.parse(fs.readFileSync(LADDER_FILE, "utf8"));

/* 10:00 UTC on a Wednesday: inside the default window. */
const NOW = new Date("2026-12-02T10:00:00Z");
const ago = ms => new Date(NOW - ms).toISOString();

const host = (hostname, version, opts = {}) => ({
    hostname, k8s_version: version, ready: true, control_plane: false,
    ...opts,
});
const server = (hostname, version, opts = {}) =>
    host(hostname, version, { control_plane: true, ...opts });

const flux_report = (version, more = {}) => ({
    version,
    controllers: { "source-controller": `v${version}`,
        "kustomize-controller": `v${version}` },
    ready: true,
    ...more,
});

/* A one-node cluster on k3s `k` and Flux `f`, reporting just now. */
function cluster (k, f, more = {}) {
    return {
        uuid:       more.uuid ?? "c1",
        settings:   more.settings ?? {},
        status: {
            hosts:      more.hosts ?? [server("gw", k)],
            upgrade_controller: true,
            flux:       flux_report(f),
            reported:   NOW.toISOString(),
            ...more.status,
        },
        state:      more.state ?? {},
        folder:     more.folder ?? flux_folder(f),
        bare:       more.bare ?? false,
        repo_check: more.repo_check ?? null,
    };
}

const plan = (c, opts = {}) => plan_cluster(c, ladder, { now: NOW, ...opts });

/* Run the planner again with the state it produced, as the runner
 * does each time round. */
const again = (c, prev, more = {}) => plan({ ...c, ...more,
    state: prev.state, status: { ...c.status, ...more.status } });

describe("the ladder", () => {
    test("is read from the edge charts' ladder file", () => {
        assert.equal(ladder.pin.k3s, ladder.k3s.at(-1).version);
        assert.equal(ladder.pin.flux, ladder.flux.at(-1).version);
    });

    test("refuses a file whose pin isn't its last entries", () => {
        const doc = yaml.parse(fs.readFileSync(LADDER_FILE, "utf8"));
        doc.pin.flux = "2.8.8";
        assert.throws(() => new Ladder(doc), /pin/);
    });

    test("steps k3s at most one minor version", () => {
        assert.equal(ladder.next_k3s(parse_k3s("v1.28.4+k3s1")).version,
            "v1.29.15+k3s1");
        assert.equal(ladder.next_k3s(parse_k3s("v1.34.2+k3s1")).version,
            "v1.35.10+k3s1");
        assert.equal(ladder.next_k3s(parse_k3s(ladder.pin.k3s)), null);
    });

    test("rewrites images through the platform image source", () => {
        const reg = { "docker.io": "mirror.example/hub",
            "ghcr.io": "mirror.example/ghcr/" };
        assert.equal(image_source("rancher/k3s-upgrade:v1", reg),
            "mirror.example/hub/rancher/k3s-upgrade:v1");
        assert.equal(image_source("docker.io/rancher/kubectl:v1", reg),
            "mirror.example/hub/rancher/kubectl:v1");
        assert.equal(image_source("ghcr.io/fluxcd/flux-cli:v2.8.8", reg),
            "mirror.example/ghcr/fluxcd/flux-cli:v2.8.8");
        assert.equal(image_source("quay.io/x/y:1", reg), "quay.io/x/y:1");
        assert.equal(image_source("rancher/k3s-upgrade:v1"),
            "rancher/k3s-upgrade:v1");
    });
});

describe("path_to_pin", () => {
    const ids = (k, f) => path_to_pin(ladder, parse_k3s(k), parse_flux(f))
        .map(s => s.id);

    test("moves Flux first, and only to a version k3s can run", () => {
        assert.deepEqual(ids("v1.32.13+k3s1", "2.7.5"), [
            "k3s-v1.33.13+k3s2", "flux-2.8.8", "k3s-v1.34.13+k3s1",
            "flux-2.9.6", "k3s-v1.35.10+k3s1"]);
        assert.deepEqual(ids("v1.34.13+k3s1", "2.7.5"), [
            "flux-2.8.8", "flux-2.9.6", "k3s-v1.35.10+k3s1"]);
    });

    test("takes an old gateway up k3s before Flux can move", () => {
        const p = ids("v1.28.4+k3s1", "2.7.5");
        assert.deepEqual(p.slice(0, 5), ["k3s-v1.29.15+k3s1",
            "k3s-v1.30.14+k3s2", "k3s-v1.31.14+k3s1", "k3s-v1.32.13+k3s1",
            "k3s-v1.33.13+k3s2"]);
        assert.equal(p.at(-1), "k3s-v1.35.10+k3s1");
    });

    test("is empty on the pin", () => {
        assert.deepEqual(ids(ladder.pin.k3s, ladder.pin.flux), []);
    });
});

describe("settings", () => {
    test("default to following in ring main inside the default window", () => {
        assert.deepEqual(settings_of({}), { mode: "follow", ring: "main",
            window: DEFAULT_WINDOW, hold: null, approved: null, resumed: null });
        assert.equal(settings_of({ window: "any" }).window, null);
    });

    test("the default window avoids the 04:00 reboot", () => {
        const at = t => window_open(DEFAULT_WINDOW, new Date(`2026-12-02T${t}Z`));
        assert.equal(at("03:29:00"), true);
        assert.equal(at("03:30:00"), false);
        assert.equal(at("04:00:00"), false);
        assert.equal(at("05:00:00"), true);
        assert.equal(at("23:59:00"), true);
    });

    test("a window honours its days and time zone", () => {
        const w = { days: ["sat", "sun"], start: "08:00", end: "18:00",
            timezone: "Europe/London" };
        assert.equal(window_open(w, new Date("2026-12-05T09:00:00Z")), true);
        assert.equal(window_open(w, new Date("2026-12-02T09:00:00Z")), false);
        /* 08:30 in New York is 13:30 UTC. */
        const ny = { ...w, days: ["wed"], timezone: "America/New_York" };
        assert.equal(window_open(ny, new Date("2026-12-02T13:30:00Z")), true);
        assert.equal(window_open(ny, new Date("2026-12-02T12:30:00Z")), false);
    });
});

describe("what a cluster can't do", () => {
    test("off is left alone", () => {
        const r = plan(cluster("v1.33.13+k3s2", "2.7.5",
            { settings: { mode: "off" } }));
        assert.equal(r.state.status, "off");
        assert.deepEqual(r.actions, []);
    });

    test("no nodes reported", () => {
        const r = plan(cluster("x", "2.7.5", { hosts: [] }));
        assert.equal(r.state.status, "blocked");
        assert.equal(r.state.reason, "no-report");
    });

    test("a node that isn't k3s is only reported", () => {
        const r = plan(cluster("x", "2.7.5", {
            hosts: [server("cp", "v1.34.3"), host("a", "v1.34.13+k3s1")] }));
        assert.equal(r.state.status, "reported-only");
        assert.match(r.state.detail, /cp runs v1\.34\.3/);
    });

    test("a cluster past the pin is left as it is", () => {
        const r = plan(cluster("v1.36.5+k3s1", "2.7.5"));
        assert.equal(r.state.status, "reported-only");
        assert.match(r.state.detail, /k3s v1\.36\.5\+k3s1, newer than/);
        assert.deepEqual(r.actions, []);
        assert.equal(plan(cluster("v1.35.10+k3s1", "2.10.0")).state.status,
            "reported-only");
    });

    test("a cluster whose Flux ACS didn't install is only reported", () => {
        const r = plan(cluster("v1.33.5+k3s1", "2.7.5",
            { bare: true, folder: null }));
        assert.equal(r.state.status, "reported-only");
        assert.match(r.state.detail, /doesn't manage Flux/);
        assert.deepEqual(r.actions, []);
    });

    test("an agent too far behind its control plane needs reinstalling", () => {
        const r = plan(cluster("x", "2.7.5", { hosts: [
            server("cp", "v1.34.13+k3s1"), host("old", "v1.28.4+k3s1")] }));
        assert.equal(r.state.status, "reinstall");
        assert.match(r.state.detail, /old/);
    });

    test("below the floor of either ladder", () => {
        assert.equal(plan(cluster("v1.27.9+k3s1", "2.7.5")).state.status,
            "below-floor");
        assert.equal(plan(cluster("v1.33.13+k3s2", "2.6.3",
            { folder: "flux-system-v2.6.3" })).state.status, "below-floor");
    });

    test("on the pin, it removes any Plans", () => {
        const r = plan(cluster(ladder.pin.k3s, ladder.pin.flux));
        assert.equal(r.state.status, "on-pin");
        assert.deepEqual(r.actions, [{ do: "plans", text: null }]);
        assert.deepEqual(r.state.current, { k3s: [ladder.pin.k3s],
            flux: ladder.pin.flux });
    });
});

describe("before a step starts", () => {
    const c = (more = {}) => cluster("v1.34.13+k3s1", "2.9.6", more);

    test("a hold stops it", () => {
        const r = plan(c({ settings: { hold: { reason: "Line trial" } } }));
        assert.equal(r.state.status, "held");
        /* The next step is shown, but not started. */
        assert.equal(r.state.step.phase, "waiting");
        assert.equal(again(c(), r).state.step.phase, "pull");
    });

    test("a held cluster on the pin shows as held", () => {
        const r = plan(cluster("v1.35.10+k3s1", "2.9.6",
            { settings: { hold: { reason: "Line trial" } } }));
        assert.equal(r.state.status, "held");
        assert.equal(r.state.step, undefined);
    });

    test("a stale report stops it", () => {
        const r = plan(c({ status: { reported: ago(31 * 60 * 1000) } }));
        assert.equal(r.state.reason, "no-report");
    });

    test("a node that isn't Ready stops it", () => {
        const r = plan(c({ hosts: [server("gw", "v1.34.13+k3s1", { ready: false })] }));
        assert.equal(r.state.reason, "node-not-ready");
    });

    test("k3s needs system-upgrade-controller", () => {
        const r = plan(c({ status: { upgrade_controller: false } }));
        assert.equal(r.state.reason, "no-controller");
    });

    test("it waits for the window", () => {
        const r = plan(c({ settings: { window: { days: ["sat"],
            start: "01:00", end: "02:00", timezone: "UTC" } } }));
        assert.equal(r.state.status, "waiting-window");
    });

    test("approve mode waits for that step to be approved", () => {
        const r = plan(c({ settings: { mode: "approve" } }));
        assert.equal(r.state.status, "waiting-approval");
        assert.equal(r.state.step.id, `k3s-${ladder.pin.k3s}`);
        assert.equal(r.state.step.phase, "waiting");

        const ok = plan(c({ settings: { mode: "approve", approved: {
            step: `k3s-${ladder.pin.k3s}`, by: "someone" } } }));
        assert.equal(ok.state.status, "stepping");
        assert.equal(ok.state.step.by, "someone");
    });
});

describe("rings", () => {
    const clusters = [
        cluster("v1.34.13+k3s1", "2.9.6", { uuid: "canary",
            settings: { ring: "canary", hold: { reason: "r" } } }),
        cluster("v1.34.13+k3s1", "2.9.6", { uuid: "early",
            settings: { ring: "early" } }),
        cluster("v1.34.13+k3s1", "2.9.6", { uuid: "main" }),
    ];

    test("a later ring waits for earlier rings, held ones included", () => {
        const out = plan_estate(clusters, ladder, { now: NOW });
        assert.equal(out.get("canary").state.status, "held");
        const early = out.get("early").state;
        assert.equal(early.status, "waiting-ring");
        assert.deepEqual(early.waiting_for, ["canary"]);
        assert.deepEqual(out.get("main").state.waiting_for.sort(),
            ["canary", "early"]);
    });

    test("a cluster set to off doesn't hold up the rings", () => {
        const off = clusters.map(c => c.uuid == "canary"
            ? { ...c, settings: { ring: "canary", mode: "off" } } : c);
        const out = plan_estate(off, ladder, { now: NOW });
        assert.equal(out.get("early").state.status, "stepping");
    });
});

describe("a k3s step", () => {
    const c = cluster("v1.34.13+k3s1", "2.9.6", { hosts: [
        server("cp", "v1.34.13+k3s1"), host("a", "v1.34.13+k3s1")] });
    const to = ladder.pin.k3s;

    test("tests the pull, then writes Plans, then finishes", () => {
        const r1 = plan(c);
        assert.equal(r1.state.status, "stepping");
        assert.equal(r1.state.step.phase, "pull");
        assert.deepEqual(r1.state.step.servers, ["cp"]);
        assert.deepEqual(r1.state.step.agents, ["a"]);
        assert.deepEqual(r1.state.step.images, ladder.k3s_images(to));
        assert.deepEqual(r1.actions, []);
        assert.equal(r1.state.pull, undefined);

        const pulled = { version: to,
            hosts: { cp: { state: "ok" }, a: { state: "ok" } } };
        const r2 = again(c, r1, { status: { pull: pulled } });
        assert.equal(r2.state.step.phase, "plans");
        assert.deepEqual(r2.state.pull, pulled);
        assert.equal(r2.actions[0].do, "plans");
        const plans = yaml.parseAllDocuments(r2.actions[0].text).map(d => d.toJS());
        assert.deepEqual(plans.map(p => p.metadata.name), ["k3s-server", "k3s-agent"]);
        assert.equal(plans[0].spec.version, to);
        assert.equal(plans[0].spec.window.startTime, "05:00");

        const r3 = again(c, r2, { status: { pull: pulled,
            hosts: [server("cp", to), host("a", "v1.34.13+k3s1")] } });
        assert.equal(r3.state.step.phase, "verify");

        const r4 = again(c, r3, { status: { pull: pulled,
            hosts: [server("cp", to), host("a", to)] } });
        assert.equal(r4.state.status, "on-pin");
        assert.equal(r4.state.step, undefined);
        assert.equal(r4.state.history[0].id, `k3s-${to}`);
        assert.equal(r4.state.history[0].result, "done");
        assert.deepEqual(r4.state.path.map(p => p.state), ["done"]);
    });

    test("blocks on a host that can't pull, with the registry's error", () => {
        const r1 = plan(c);
        const r2 = again(c, r1, { status: { pull: { version: to, hosts: {
            cp: { state: "ok" },
            a: { state: "failed", reason: "dial tcp: no route to host" } } } } });
        assert.equal(r2.state.status, "blocked");
        assert.equal(r2.state.reason, "image-pull");
        assert.match(r2.state.detail, /^a can't pull/);
        assert.equal(r2.state.error, "dial tcp: no route to host");
        assert.deepEqual(r2.actions, []);
    });

    test("a failing upgrade blocks until someone resumes", () => {
        const pulled = { version: to,
            hosts: { cp: { state: "ok" }, a: { state: "ok" } } };
        const r1 = again(c, plan(c), { status: { pull: pulled } });
        const failing = { pull: pulled, upgrade: { failing: [
            { node: "cp", reason: "BackoffLimitExceeded" }] } };
        const r2 = again(c, r1, { status: failing });
        assert.equal(r2.state.reason, "step-failed");
        assert.equal(r2.state.error, "BackoffLimitExceeded");

        /* Fixed on the cluster, but still blocked. */
        const r3 = again(c, r2, { status: { pull: pulled, upgrade: { failing: [] } } });
        assert.equal(r3.state.reason, "step-failed");

        const r4 = again(c, r3, { status: { pull: pulled },
            settings: { resumed: { by: "x", at: NOW.toISOString() } } });
        assert.equal(r4.state.status, "stepping");
        assert.equal(r4.state.failed, undefined);
    });

    test("a hold stops a pull but not a step under way", () => {
        const held = { hold: { reason: "r" } };
        const r1 = plan(c);
        assert.equal(again(c, r1, { settings: held }).state.status, "held");

        const pulled = { version: to,
            hosts: { cp: { state: "ok" }, a: { state: "ok" } } };
        const r2 = again(c, r1, { status: { pull: pulled } });
        const r3 = again(c, r2, { status: { pull: pulled }, settings: held });
        assert.equal(r3.state.status, "stepping");
        assert.equal(r3.actions[0].do, "plans");
    });
});

describe("a Flux step", () => {
    const c = cluster("v1.34.13+k3s1", "2.8.8");
    const migrated = { version: "2.8.8",
        controllers: { a: "v2.8.8", b: "v2.8.8" }, ready: true,
        stored: { "kustomizations.kustomize.toolkit.fluxcd.io": ["v1"] },
        migrate: { name: "flux-migrate-2-8-8", state: "done" } };

    test("checks the repo, migrates, switches, then verifies", () => {
        const r1 = plan(c);
        assert.equal(r1.state.step.id, "flux-2.9.6");
        assert.equal(r1.state.step.phase, "check");
        assert.deepEqual(r1.actions.map(a => a.do), ["check"]);

        const r2 = again(c, r1, { repo_check: { id: "flux-2.9.6", ok: true } });
        assert.equal(r2.state.step.phase, "migrate");
        const docs = yaml.parseAllDocuments(r2.actions[0].text).map(d => d.toJS());
        const job = docs.find(d => d.kind == "Job");
        assert.equal(job.metadata.name, migrate_job_name(r2.state.step));
        assert.equal(job.spec.template.spec.containers[0].image,
            "ghcr.io/fluxcd/flux-cli:v2.8.8");

        const r3 = again(c, r2, { status: { flux: migrated } });
        assert.equal(r3.state.step.phase, "verify");
        assert.deepEqual(r3.actions, [{ do: "switch", folder: "flux-system-v2.9.6" }]);
        assert.equal(r3.state.flux.folder, "flux-system-v2.9.6");
        assert.equal(r3.state.step.back, "flux-system-v2.8.8");

        const r4 = again(c, r3, { folder: "flux-system-v2.9.6",
            status: { flux: { ...migrated, version: "2.9.6",
                controllers: { a: "v2.9.6", b: "v2.9.6" } } } });
        assert.equal(r4.state.history[0].id, "flux-2.9.6");
        assert.equal(r4.state.flux.folder, "flux-system-v2.9.6");
        /* Next comes k3s. */
        assert.equal(r4.state.step.kind, "k3s");
    });

    test("doesn't switch until every CRD has one stored version", () => {
        const r2 = again(c, plan(c), { repo_check: { id: "flux-2.9.6", ok: true } });
        const r3 = again(c, r2, { status: { flux: { ...migrated,
            stored: { "x.fluxcd.io": ["v1beta2", "v1"] } } } });
        assert.equal(r3.state.step.phase, "migrate");
    });

    test("blocks on a repo that uses an API the new Flux removes", () => {
        const r2 = again(c, plan(c), { repo_check: { id: "flux-2.9.6",
            ok: false, file: "by-hand/alert.yaml",
            api: "notification.toolkit.fluxcd.io/v1beta2" } });
        assert.equal(r2.state.reason, "repo-check");
        assert.match(r2.state.detail, /by-hand\/alert\.yaml uses notification/);
    });

    test("goes back to the old folder if the new Flux isn't ready", () => {
        const r2 = again(c, plan(c), { repo_check: { id: "flux-2.9.6", ok: true } });
        const r3 = again(c, r2, { status: { flux: migrated } });
        const later = new Date(NOW.getTime() + FLUX_VERIFY + 60000);
        const r4 = plan_cluster({ ...c, folder: "flux-system-v2.9.6",
            state: r3.state, status: { ...c.status, reported: later.toISOString(),
                flux: { ...migrated, ready: false, message: "CRD error" } } },
            ladder, { now: later });
        assert.deepEqual(r4.actions, [{ do: "rollback", folder: "flux-system-v2.8.8" }]);
        assert.equal(r4.state.reason, "step-failed");
        assert.equal(r4.state.error, "CRD error");
        assert.equal(r4.state.history[0].result, "failed");
        assert.equal(r4.state.flux.folder, "flux-system-v2.8.8");
    });

    test("a cluster on the old shared folder moves to a versioned one", () => {
        const old = cluster("v1.34.13+k3s1", "2.7.5", { folder: "flux-system" });
        const r2 = again(old, plan(old), { repo_check: { id: "flux-2.8.8", ok: true } });
        const r3 = again(old, r2, { status: { flux: { ...migrated, version: "2.7.5",
            controllers: { a: "v2.7.5" },
            migrate: { name: "flux-migrate-2-7-5", state: "done" } } } });
        assert.deepEqual(r3.actions, [{ do: "switch", folder: "flux-system-v2.8.8" }]);
        assert.equal(r3.state.step.back, "flux-system");
    });
});

describe("rendering", () => {
    test("Plans for servers only tolerate every taint", () => {
        const text = render_plans({ to: "v1.35.10+k3s1", servers: ["gw"], agents: [] });
        const [p] = yaml.parseAllDocuments(text).map(d => d.toJS());
        assert.deepEqual(p.spec.tolerations, [{ operator: "Exists" }]);
        assert.equal(p.spec.window, undefined);
    });

    test("the migrate Job runs flux migrate as cluster-admin", () => {
        const text = render_migrate({ from: "2.7.5", to: "2.8.8" });
        const docs = yaml.parseAllDocuments(text).map(d => d.toJS());
        assert.deepEqual(docs.map(d => d.kind),
            ["ServiceAccount", "ClusterRoleBinding", "Job"]);
        assert.equal(docs[1].roleRef.name, "cluster-admin");
        assert.deepEqual(docs[2].spec.template.spec.containers[0].command,
            ["flux", "migrate"]);
    });
});

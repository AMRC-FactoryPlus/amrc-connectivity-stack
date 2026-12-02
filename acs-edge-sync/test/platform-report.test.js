/*
 * Factory+ / AMRC Connectivity Stack (ACS) Edge Sync Op
 * Tests for the Flux and k3s upgrade report
 * Copyright 2026 University of Sheffield AMRC
 */

import assert           from "node:assert/strict";
import { describe, test } from "node:test";

import { PlatformReport, failing_upgrades, flux_report, job_state }
    from "../lib/platform-report.js";

const deploy = (name, version) => ({ metadata: { name,
    labels: { "app.kubernetes.io/version": version } } });
const crd = (name, stored) => ({ metadata: { name },
    status: { storedVersions: stored } });
const job = (name, status, more = {}) => ({
    metadata: { name, creationTimestamp: more.created ?? "2026-12-02T10:00:00Z",
        labels: more.labels ?? {} },
    status,
});
const failed_cond = message => ({ conditions: [
    { type: "Failed", status: "True", message }] });

describe("flux_report", () => {
    test("gives the oldest controller's version and every stored version", () => {
        const r = flux_report({
            deployments: [deploy("source-controller", "v2.8.8"),
                deploy("helm-controller", "v2.7.5"), deploy("x", "")],
            crds: [crd("kustomizations.kustomize.toolkit.fluxcd.io", ["v1beta2", "v1"])],
            kustomization: { status: { conditions: [
                { type: "Ready", status: "False", message: "apply failed" }] } },
            jobs: [],
        });
        assert.equal(r.version, "2.7.5");
        assert.deepEqual(r.controllers, { "source-controller": "v2.8.8",
            "helm-controller": "v2.7.5" });
        assert.deepEqual(r.stored, {
            "kustomizations.kustomize.toolkit.fluxcd.io": ["v1beta2", "v1"] });
        assert.equal(r.ready, false);
        assert.equal(r.message, "apply failed");
        assert.equal(r.migrate, null);
    });

    test("reports the newest migrate Job", () => {
        const r = flux_report({ deployments: [], crds: [], kustomization: null,
            jobs: [
                job("flux-migrate-2-7-5", { succeeded: 1 }, { created: "2026-12-01T00:00:00Z" }),
                job("flux-migrate-2-8-8", {}, { created: "2026-12-02T00:00:00Z" }),
            ] });
        assert.deepEqual(r.migrate, { name: "flux-migrate-2-8-8", state: "running" });
        assert.equal(r.ready, null);
        assert.equal(r.version, null);
    });
});

describe("job_state", () => {
    test("is done, failed or running", () => {
        assert.equal(job_state(job("j", { succeeded: 1 })).state, "done");
        assert.deepEqual(job_state(job("j", failed_cond("BackoffLimitExceeded"))),
            { name: "j", state: "failed", reason: "BackoffLimitExceeded" });
        assert.equal(job_state(job("j", { active: 1 })).state, "running");
    });
});

describe("failing_upgrades", () => {
    test("names the node of each failing upgrade Job", () => {
        const node = n => ({ labels: { "upgrade.cattle.io/node": n } });
        const r = failing_upgrades([
            job("a", failed_cond("image refused"), node("gw1")),
            job("b", { failed: 2 }, node("gw2")),
            job("c", { failed: 1 }, node("gw3")),
            job("d", { failed: 3, succeeded: 1 }, node("gw4")),
        ]);
        assert.deepEqual(r, [
            { node: "gw1", reason: "image refused" },
            { node: "gw2", reason: "2 attempts failed" },
        ]);
    });
});

function setup () {
    const sent = [];
    const patched = [];
    let now = new Date("2026-12-02T10:00:00Z");
    const list = items => async () => ({ items });
    const r = new PlatformReport({
        fplus: { debug: { log: () => {} } },
        cluster: "c1", namespace: "fplus-edge", upgrade_namespace: "system-upgrade",
        status: { patch: async d => sent.push(d) },
        now: () => now,
        apps: { listNamespacedDeployment: list([deploy("source-controller", "v2.9.6")]) },
        ext: { listCustomResourceDefinition: list([]) },
        batch: { listNamespacedJob: list([]) },
        custom: {
            getNamespacedCustomObject: async () => null,
            patchNamespacedCustomObject: async o => patched.push(o),
        },
    });
    return { r, sent, patched, tick: ms => now = new Date(now.getTime() + ms) };
}

describe("PlatformReport", () => {
    test("reports on change, and as a heartbeat every 5 minutes", async () => {
        const { r, sent, tick } = setup();
        assert.equal(await r.report(), true);
        assert.equal(sent[0].flux.version, "2.9.6");
        assert.deepEqual(sent[0].upgrade, { failing: [] });
        assert.equal(sent[0].reported, "2026-12-02T10:00:00.000Z");

        tick(60000);
        assert.equal(await r.report(), false);
        tick(5 * 60000);
        assert.equal(await r.report(), true);
        assert.equal(sent.length, 2);
    });

    test("asks Flux to reconcile once a Flux step switches", async () => {
        const { r, patched } = setup();
        const { Subject, firstValueFrom } = await import("rxjs");
        const states = new Subject();
        r.fplus.ConfigDB = { watch_config: () => states };
        const got = firstValueFrom(r.switches());
        states.next({ step: { kind: "flux", id: "flux-2.9.6", phase: "migrate" } });
        states.next({ step: { kind: "flux", id: "flux-2.9.6", phase: "verify" } });
        assert.equal(await got, "flux-2.9.6");

        await r.reconcile("flux-2.9.6");
        assert.deepEqual(patched.map(p => [p.plural, p.name, p.namespace]), [
            ["gitrepositories", "self-link", "fplus-edge"],
            ["kustomizations", "self-link", "fplus-edge"],
            ["kustomizations", "flux-system", "fplus-edge"],
        ]);
        assert.ok(patched[0].body.metadata.annotations["reconcile.fluxcd.io/requestedAt"]);
        assert.ok(r.reconciled.has("flux-2.9.6"));
    });
});

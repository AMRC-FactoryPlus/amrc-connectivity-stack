/*
 * ACS Cluster Manager
 * Tests for the central cluster report and the ACS release check
 * Copyright 2026 University of Sheffield AMRC
 */

import assert           from "node:assert/strict";
import fs               from "node:fs";
import { describe, test } from "node:test";

import yaml             from "yaml";

import { Ladder }       from "../lib/ladder.js";
import { ACS_CHART, KUBE_ANNOTATION, PIN_ANNOTATION, ReleaseCheck,
    distribution, newest_release, parse_pin, parse_range }
    from "../lib/release-check.js";

const ladder = Ladder.parse(fs.readFileSync(new URL(
    "../../edge-helm-charts/charts/platform/ladder.yaml", import.meta.url), "utf8"));
const NOW = new Date("2026-12-02T10:00:00Z");

const entry = (version, pin, kube) => ({ version, annotations: {
    ...(pin ? { [PIN_ANNOTATION]: pin } : {}),
    ...(kube ? { [KUBE_ANNOTATION]: kube } : {}),
} });
const INDEX = { entries: { [ACS_CHART]: [
    entry("8.0.0", "k3s=v1.35.10+k3s1,flux=2.9.6", "1.33-1.36"),
    entry("8.1.0", "k3s=v1.36.4+k3s1,flux=2.10.1", "1.34-1.37"),
    entry("8.2.0-rc.1"),
    entry("7.9.0"),
] } };

function kube (opts = {}) {
    return {
        version: async () => opts.version ?? "v1.35.1+k3s1",
        flux: async () => opts.flux ?? [
            { name: "source-controller", version: "v2.7.5" },
            { name: "helm-controller", version: "v2.7.5" }],
        helmreleases: async () => opts.hrs ?? [],
        helmrepository: async () => opts.repo ?? null,
    };
}

function check (opts = {}) {
    const fetched = [];
    const rc = new ReleaseCheck({
        fplus:      { debug: { bound: () => () => {} } },
        running:    opts.running ?? "8.0.0",
        release:    { name: "acs", namespace: "factory-plus" },
        releases_url: "https://charts.example/acs",
        kube:       kube(opts),
        now:        () => NOW,
        fetch:      async url => {
            fetched.push(String(url));
            if (opts.offline) throw new Error("ENOTFOUND");
            return { ok: true, text: async () => yaml.stringify(opts.index ?? INDEX) };
        },
    });
    return { rc, fetched };
}

describe("annotations", () => {
    test("read the edge pin and Kubernetes range", () => {
        assert.deepEqual(parse_pin("k3s=v1.35.10+k3s1, flux=2.9.6"),
            { k3s: "v1.35.10+k3s1", flux: "2.9.6" });
        assert.equal(parse_pin("k3s=v1"), null);
        assert.deepEqual(parse_range("1.33-1.36"), ["1.33", "1.36"]);
        assert.equal(parse_range("bad"), null);
    });

    test("the chart says what this release needs", () => {
        const chart = yaml.parse(fs.readFileSync(new URL(
            "../../deploy/Chart.yaml", import.meta.url), "utf8"));
        assert.deepEqual(parse_pin(chart.annotations[PIN_ANNOTATION]), ladder.pin);
        assert.deepEqual(parse_range(chart.annotations[KUBE_ANNOTATION]),
            ladder.central.range);
    });
});

describe("newest_release", () => {
    test("skips pre-releases unless we run one", () => {
        assert.equal(newest_release(INDEX, "8.0.0").version, "8.1.0");
        assert.equal(newest_release(INDEX, "8.1.0-rc.2").version, "8.2.0-rc.1");
        assert.deepEqual(newest_release(INDEX, "8.0.0").pin,
            { k3s: "v1.36.4+k3s1", flux: "2.10.1" });
    });
});

describe("distribution", () => {
    test("comes from the version string", () => {
        assert.equal(distribution("v1.35.1+k3s1"), "k3s");
        assert.equal(distribution("v1.33.5-eks-113cf36"), "eks");
        assert.equal(distribution("v1.34.2"), "kubernetes");
    });
});

describe("ReleaseCheck", () => {
    const clusters = [
        { status: { flux: { stored: { a: ["v1"] } } }, state: { status: "on-pin" } },
        { status: { flux: { stored: { a: ["v1beta2", "v1"] } } },
            state: { status: "blocked" } },
        { status: {}, state: { status: "off" } },
    ];

    test("gives the helm change for a plain Helm install", async () => {
        const { rc, fetched } = check();
        await rc.check();
        assert.deepEqual(fetched, ["https://charts.example/acs/index.yaml"]);
        const { release, central } = rc.view(ladder, clusters);
        assert.equal(release.newest, "8.1.0");
        assert.deepEqual(release.next, { k3s: "v1.36.4+k3s1", flux: "2.10.1",
            kubernetes: ["1.34", "1.37"] });
        assert.deepEqual(release.change, { kind: "helm", release: "acs",
            namespace: "factory-plus", chart: ACS_CHART,
            repo: "https://charts.example/acs", to: "8.1.0" });
        assert.deepEqual(release.checks.map(c => [c.id, c.ok]), [
            ["edges-on-pin", false], ["no-stuck-steps", false],
            ["flux-migrated", false], ["central-kubernetes", true]]);
        assert.deepEqual(central.kubernetes,
            { version: "v1.35.1+k3s1", distribution: "k3s" });
        assert.deepEqual(central.flux, { installed: true, version: "2.7.5" });
        assert.equal(central.acs_by_flux, null);
    });

    test("reads releases from the HelmRepository Flux deploys ACS from", async () => {
        const { rc, fetched } = check({
            hrs: [{ metadata: { name: "acs", namespace: "factory-plus" },
                spec: { chart: { spec: { chart: ACS_CHART,
                    sourceRef: { kind: "HelmRepository", name: "acs-charts",
                        namespace: "flux-system" } } } } }],
            repo: { spec: { url: "https://mirror.example/acs/" } },
        });
        await rc.check();
        assert.deepEqual(fetched, ["https://mirror.example/acs/index.yaml"]);
        const { release, central } = rc.view(ladder, []);
        assert.deepEqual(release.change, { kind: "flux", name: "acs",
            namespace: "factory-plus", from: "8.0.0", to: "8.1.0" });
        assert.deepEqual(central.acs_by_flux, { name: "acs", namespace: "factory-plus" });
    });

    test("says when the release list can't be read", async () => {
        const { rc } = check({ offline: true });
        await rc.check();
        const { release } = rc.view(ladder, []);
        assert.equal(release.newest, null);
        assert.match(release.error, /ENOTFOUND/);
        assert.equal(release.change, undefined);
    });

    test("is up to date when nothing newer is out", async () => {
        const { rc } = check({ running: "8.1.0" });
        await rc.check();
        const { release } = rc.view(ladder, []);
        assert.equal(release.next, null);
        assert.equal(release.change, undefined);
    });

    test("warns before the central Kubernetes ends support", async () => {
        const { rc } = check({ version: "v1.34.2" });
        await rc.check();
        const { central } = rc.view(ladder, []);
        assert.match(central.warnings[0], /Kubernetes 1\.34 ended support/);
    });
});

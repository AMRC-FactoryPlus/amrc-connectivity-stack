/*
 * ACS Cluster Manager
 * The central cluster's Kubernetes and Flux, and the next ACS release
 * Copyright 2026 University of Sheffield AMRC
 */

import k8s      from "@kubernetes/client-node";
import yaml     from "yaml";

import { kube_minor } from "./ladder.js";

/* The name of the ACS chart in a chart repo's index. */
export const ACS_CHART = "amrc-connectivity-stack";
/* The chart annotations that say what each release needs. */
export const PIN_ANNOTATION = "factoryplus.app.amrc.co.uk/edge-pin";
export const KUBE_ANNOTATION = "factoryplus.app.amrc.co.uk/kubernetes";

const RECHECK = 60 * 60 * 1000;
/* Warn about the central cluster's Kubernetes this long before its
 * end of support. */
const WARN_BEFORE = 90 * 24 * 60 * 60 * 1000;

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/;

export function parse_semver (v) {
    const m = SEMVER.exec(v ?? "");
    if (!m) return null;
    return { version: v, nums: m.slice(1, 4).map(Number), pre: m[4] ?? null };
}

export function compare_semver (a, b) {
    for (let i = 0; i < 3; i++)
        if (a.nums[i] != b.nums[i]) return a.nums[i] - b.nums[i];
    if (a.pre == b.pre) return 0;
    if (!a.pre) return 1;
    if (!b.pre) return -1;
    return a.pre.localeCompare(b.pre, "en", { numeric: true });
}

/* Read an edge-pin annotation: "k3s=v1.35.10+k3s1,flux=2.9.6". */
export function parse_pin (text) {
    if (!text) return null;
    const out = {};
    for (const part of text.split(",")) {
        const [k, v] = part.split("=").map(s => s.trim());
        if (k && v) out[k] = v;
    }
    return out.k3s && out.flux ? out : null;
}

/* Read a Kubernetes range annotation: "1.33-1.36". */
export function parse_range (text) {
    const m = /^(1\.\d+)\s*-\s*(1\.\d+)$/.exec(text?.trim() ?? "");
    return m ? [m[1], m[2]] : null;
}

/* The distribution a Kubernetes version string comes from. */
export function distribution (git_version) {
    const v = git_version ?? "";
    if (v.includes("+k3s")) return "k3s";
    if (v.includes("+rke2")) return "rke2";
    if (v.includes("-eks-")) return "eks";
    if (v.includes("-gke.")) return "gke";
    return "kubernetes";
}

/* The newest release in a chart index, and what it needs. Releases
 * with a pre-release tag count only when we run one ourselves. */
export function newest_release (index, running) {
    const run = parse_semver(running);
    const entries = (index?.entries?.[ACS_CHART] ?? [])
        .map(e => ({ e, v: parse_semver(e.version) }))
        .filter(x => x.v && (!x.v.pre || run?.pre));
    entries.sort((a, b) => compare_semver(b.v, a.v));
    const top = entries[0]?.e;
    if (!top) return null;
    return {
        version:    top.version,
        pin:        parse_pin(top.annotations?.[PIN_ANNOTATION]),
        kubernetes: parse_range(top.annotations?.[KUBE_ANNOTATION]),
    };
}

/* The readiness checks before moving to the next release. */
export function readiness (opts) {
    const { clusters, central, next } = opts;
    const following = clusters.filter(c => c.state?.status
        && !["off", "reported-only"].includes(c.state.status));
    const off_pin = following.filter(c => c.state.status != "on-pin");
    const stuck = following.filter(c =>
        ["blocked", "held", "below-floor", "reinstall"].includes(c.state.status));
    const unmigrated = clusters.filter(c => {
        const stored = c.status?.flux?.stored;
        return stored && Object.values(stored).some(v => v?.length > 1);
    });
    const count = (n, what) => `${n} edge cluster${n == 1 ? "" : "s"} ${what}`;

    const checks = [
        { id: "edges-on-pin", ok: !off_pin.length,
            detail: off_pin.length
                ? count(off_pin.length, "not yet on this release's pin.")
                : "Every edge cluster is on this release's pin." },
        { id: "no-stuck-steps", ok: !stuck.length,
            detail: stuck.length
                ? count(stuck.length, "blocked or held.")
                : "No edge cluster is blocked or held." },
        { id: "flux-migrated", ok: !unmigrated.length,
            detail: unmigrated.length
                ? count(unmigrated.length, "with Flux objects stored at more than one API version.")
                : "Every edge cluster's Flux objects are migrated." },
    ];

    const minor = kube_minor(central?.kubernetes?.version?.replace(/^v/, "") ?? "");
    if (next?.kubernetes && Number.isFinite(minor)) {
        const [lo, hi] = next.kubernetes.map(kube_minor);
        const ok = minor >= lo && minor <= hi;
        checks.push({ id: "central-kubernetes", ok,
            detail: ok
                ? `The central cluster's Kubernetes 1.${minor} is supported by the next release.`
                : `The next release supports central Kubernetes ${next.kubernetes[0]} `
                    + `to ${next.kubernetes[1]}, and this cluster runs 1.${minor}.` });
    }
    else
        checks.push({ id: "central-kubernetes", ok: null,
            detail: "The next release doesn't say which central Kubernetes versions it supports." });
    return checks;
}

/* Reads the central cluster's Kubernetes and Flux from its API. */
export class KubeReader {
    constructor () {
        const kc = this.kc = new k8s.KubeConfig();
        kc.loadFromCluster();
        this.version_api = kc.makeApiClient(k8s.VersionApi);
        this.apps = kc.makeApiClient(k8s.AppsV1Api);
        this.custom = kc.makeApiClient(k8s.CustomObjectsApi);
    }

    async version () {
        const res = await this.version_api.getCode();
        return res.body.gitVersion;
    }

    /* The version of each Flux controller in flux-system. */
    async flux () {
        const res = await this.apps.listNamespacedDeployment("flux-system",
            undefined, undefined, undefined, undefined,
            "app.kubernetes.io/part-of=flux");
        return res.body.items.map(d => ({
            name:       d.metadata.name,
            version:    d.metadata.labels?.["app.kubernetes.io/version"],
        }));
    }

    async helmreleases () {
        const res = await this.custom.listClusterCustomObject(
            "helm.toolkit.fluxcd.io", "v2", "helmreleases");
        return res.body.items;
    }

    async helmrepository (namespace, name) {
        const res = await this.custom.getNamespacedCustomObject(
            "source.toolkit.fluxcd.io", "v1", namespace,
            "helmrepositories", name);
        return res.body;
    }
}

/* Reports the central cluster's Kubernetes and Flux, and checks for
 * the next ACS release. ACS doesn't install the central cluster's
 * Kubernetes or Flux, so it only reports them. */
export class ReleaseCheck {
    constructor (opts) {
        this.fplus      = opts.fplus;
        this.running    = opts.running;
        this.release    = opts.release;     /* { name, namespace } */
        this.releases_url = opts.releases_url;
        this.kube       = opts.kube;
        this.fetch      = opts.fetch ?? globalThis.fetch;
        this.recheck    = opts.recheck ?? RECHECK;
        this.now        = opts.now ?? (() => new Date());

        this.log = this.fplus.debug.bound("release");
        this.central = null;
        this.next = null;
        this.checked = null;
        this.error = null;
    }

    run () {
        const tick = () => this.check()
            .catch(e => this.log("Release check failed: %s", e));
        tick();
        this.timer = setInterval(tick, this.recheck);
    }

    async check () {
        this.central = await this.read_central();
        const url = await this.index_url();
        try {
            const res = await this.fetch(new URL("index.yaml", url.replace(/\/?$/, "/")));
            if (!res.ok) throw new Error(`${res.status} from ${url}`);
            const index = yaml.parse(await res.text());
            this.next = newest_release(index, this.running);
            this.error = this.next ? null : `${url} has no ACS releases.`;
        }
        catch (e) {
            this.next = null;
            this.error = `Can't read the release list at ${url}: ${e.message}`;
        }
        this.checked = this.now().toISOString();
    }

    async read_central () {
        const kube = this.kube;
        const out = { kubernetes: null, flux: { installed: false },
            acs_by_flux: null, warnings: [] };
        if (!kube) return out;

        try {
            const version = await kube.version();
            out.kubernetes = { version, distribution: distribution(version) };
        }
        catch (e) { this.log("Can't read the central Kubernetes version: %s", e); }

        try {
            const ctrls = await kube.flux();
            const versions = [...new Set(ctrls.map(c => c.version).filter(Boolean))];
            out.flux = ctrls.length
                ? { installed: true, version: versions.sort().at(0)?.replace(/^v/, "") ?? null }
                : { installed: false };
        }
        catch (e) { this.log("Can't read the central Flux: %s", e); }

        try {
            const hr = (await kube.helmreleases()).find(h =>
                h.spec?.chart?.spec?.chart == ACS_CHART
                || h.spec?.releaseName == this.release?.name);
            if (hr) out.acs_by_flux = {
                name:       hr.metadata.name,
                namespace:  hr.metadata.namespace,
                source:     hr.spec?.chart?.spec?.sourceRef,
            };
        }
        catch (e) {
            /* No Flux on the central cluster, or no HelmRelease API. */
        }
        return out;
    }

    /* The chart repo ACS was installed from: the HelmRepository Flux
     * deploys it from, or the configured URL. */
    async index_url () {
        const src = this.central?.acs_by_flux?.source;
        if (src?.kind == "HelmRepository" && this.kube) {
            const repo = await this.kube.helmrepository(
                src.namespace ?? this.central.acs_by_flux.namespace, src.name)
                .catch(() => null);
            if (repo?.spec?.url && repo.spec.type != "oci")
                return repo.spec.url;
        }
        return this.releases_url;
    }

    /* The view for the Platform Manager page. `ladder` gives this
     * release's pin, `clusters` the estate. */
    view (ladder, clusters) {
        const central = this.central ?? { kubernetes: null,
            flux: { installed: false }, acs_by_flux: null };
        const warnings = [];
        const minor = kube_minor(central.kubernetes?.version?.replace(/^v/, "") ?? "");
        if (ladder && Number.isFinite(minor)) {
            const eos = ladder.end_of_support(minor);
            const left = eos ? Date.parse(eos) - this.now() : null;
            if (left != null && left < WARN_BEFORE)
                warnings.push(`Kubernetes 1.${minor} ${left < 0 ? "ended" : "ends"} `
                    + `support on ${eos}. Upgrade the central cluster.`);
            if (minor < ladder.central.min || minor > ladder.central.max)
                warnings.push(`This release supports central Kubernetes `
                    + `${ladder.central.range.join(" to ")}, and this cluster runs 1.${minor}.`);
        }

        const next = this.next;
        const newer = next && parse_semver(this.running)
            && compare_semver(parse_semver(next.version), parse_semver(this.running)) > 0;
        const release = {
            running:    this.running,
            newest:     next?.version ?? null,
            checked:    this.checked,
            ...(this.error ? { error: this.error } : {}),
            next:       newer ? { ...next.pin, kubernetes: next.kubernetes } : null,
            checks:     readiness({ clusters, central, next: newer ? next : null }),
        };
        if (newer) {
            const f = central.acs_by_flux;
            release.change = f
                ? { kind: "flux", name: f.name, namespace: f.namespace,
                    from: this.running, to: next.version }
                : { kind: "helm", release: this.release?.name,
                    namespace: this.release?.namespace, chart: ACS_CHART,
                    repo: this.releases_url, to: next.version };
        }

        const { source: _s, ...acs_by_flux } = central.acs_by_flux ?? {};
        return {
            release,
            central: {
                kubernetes: central.kubernetes,
                flux:       central.flux,
                acs_by_flux: central.acs_by_flux ? acs_by_flux : null,
                warnings,
            },
        };
    }
}

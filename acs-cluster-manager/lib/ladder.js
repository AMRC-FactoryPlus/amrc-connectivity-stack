/*
 * ACS Cluster Manager
 * The k3s and Flux versions this release moves edge clusters through
 * Copyright 2026 University of Sheffield AMRC
 */

import yaml     from "yaml";

/* Where the ladder is in the helm charts repo. The edge charts image
 * publishes it with the charts, so it always matches the edge charts
 * this release deploys. */
export const LADDER_PATH = "platform/ladder.yaml";

/* The folder of Flux manifests edge clusters applied before there was
 * a folder per Flux version. It is frozen at this version. */
export const SHARED_FOLDER = "flux-system";
export const SHARED_FOLDER_VERSION = "2.7.5";

const K3S_VERSION = /^v(\d+)\.(\d+)\.(\d+)\+k3s(\d+)$/;
const FLUX_VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;

/* Parse a k3s version, as a kubelet reports it. Returns null for
 * anything that is not k3s. */
export function parse_k3s (version) {
    const m = K3S_VERSION.exec(version ?? "");
    if (!m) return null;
    const [major, minor, patch, build] = m.slice(1).map(Number);
    return { version, major, minor, patch, build };
}

/* Compare two parsed k3s versions: negative if a is older than b. */
export function compare_k3s (a, b) {
    return a.major - b.major || a.minor - b.minor
        || a.patch - b.patch || a.build - b.build;
}

/* Parse a Flux version, with or without a leading v. */
export function parse_flux (version) {
    const m = FLUX_VERSION.exec(version ?? "");
    if (!m) return null;
    const [major, minor, patch] = m.slice(1).map(Number);
    return { version: `${major}.${minor}.${patch}`, major, minor, patch };
}

export function compare_flux (a, b) {
    return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

/* The minor version of a Kubernetes version string like "1.34". */
export const kube_minor = v => Number(String(v).split(".")[1]);

/* The folder of Flux manifests for a Flux version. */
export const flux_folder = version => `flux-system-v${version}`;

/* The Flux version a folder holds, or null if it isn't one of ours. */
export function folder_version (folder) {
    const f = folder?.replace(/^\.\//, "").replace(/\/$/, "");
    if (f == SHARED_FOLDER) return SHARED_FOLDER_VERSION;
    return parse_flux(/^flux-system-v(.*)$/.exec(f ?? "")?.[1])?.version
        ?? null;
}

/* The k3s upgrade image's tag for a k3s version. */
export const k3s_tag = version => version.replace("+", "-");

/* Rewrite an image's registry through the platform image source
 * setting: a map from a public registry ("docker.io", "ghcr.io") to
 * where this site pulls it from instead. */
export function image_source (image, registries = {}) {
    const [first, ...rest] = image.split("/");
    const registry = /[.:]/.test(first) || first == "localhost"
        ? first : "docker.io";
    const name = registry == first ? rest.join("/") : image;
    const to = registries[registry];
    return to ? `${to.replace(/\/$/, "")}/${name}` : image;
}

/* A ladder file, parsed and checked enough that the planner can rely
 * on it. The full checks are the edge charts' build test. */
export class Ladder {
    constructor (doc, opts = {}) {
        this.doc = doc;
        this.registries = opts.registries ?? {};

        this.k3s = doc.k3s.map(e => ({ ...e, v: parse_k3s(e.version) }));
        this.flux = doc.flux.map(e => ({
            ...e,
            v:      parse_flux(e.version),
            min:    kube_minor(e.kubernetes[0]),
            max:    kube_minor(e.kubernetes[1]),
        }));
        if (this.k3s.some(e => !e.v) || this.flux.some(e => !e.v))
            throw new Error("The ladder has a version that isn't valid");

        this.pin = {
            k3s:    this.k3s.at(-1).version,
            flux:   this.flux.at(-1).version,
        };
        if (doc.pin?.k3s != this.pin.k3s || doc.pin?.flux != this.pin.flux)
            throw new Error("The ladder's pin isn't its last entries");

        this.kubernetes = doc.kubernetes ?? {};
        this.central = {
            min:    kube_minor(doc.central?.kubernetes?.[0] ?? "1.0"),
            max:    kube_minor(doc.central?.kubernetes?.[1] ?? "1.999"),
            range:  doc.central?.kubernetes ?? null,
        };
    }

    static parse (text, opts) {
        return new Ladder(yaml.parse(text), opts);
    }

    /* The next k3s version for a node on `v`: as far as one minor
     * version up, from 1.28.4 straight to 1.29, not through the newest
     * 1.28 first. Null if it's on the pin or newer, or below the floor. */
    next_k3s (v) {
        return this.k3s.findLast(e => compare_k3s(e.v, v) > 0
            && e.v.major == v.major && e.v.minor <= v.minor + 1) ?? null;
    }

    /* The next Flux version from `v`, one minor version up at most. */
    next_flux (v) {
        return this.flux.findLast(e => compare_flux(e.v, v) > 0
            && e.v.major == v.major && e.v.minor <= v.minor + 1) ?? null;
    }

    /* The ladder entry for a Flux version's minor, for its supported
     * Kubernetes range. */
    flux_entry (v) {
        return this.flux.find(e => e.v.major == v.major
            && e.v.minor == v.minor) ?? null;
    }

    k3s_below_floor (v) {
        const first = this.k3s[0].v;
        return v.major < first.major
            || (v.major == first.major && v.minor < first.minor);
    }

    flux_below_floor (v) {
        const first = this.flux[0].v;
        return v.major < first.major
            || (v.major == first.major && v.minor < first.minor);
    }

    /* The images a k3s step pulls on every node that moves. */
    k3s_images (version) {
        return [
            this.image(`${this.doc.images.k3s_upgrade}:${k3s_tag(version)}`),
            this.image(this.doc.images.kubectl.replace(/@sha256:.*$/, "")),
        ];
    }

    /* The image system-upgrade-controller adds a k3s version tag to. */
    get upgrade_image () {
        return this.image(this.doc.images.k3s_upgrade);
    }

    flux_cli (version) {
        return this.image(`${this.doc.images.flux_cli}:v${version}`);
    }

    image (ref) {
        return image_source(ref, this.registries);
    }

    /* The upstream end of support for a Kubernetes minor version. */
    end_of_support (minor) {
        return this.kubernetes[`1.${minor}`] ?? null;
    }
}

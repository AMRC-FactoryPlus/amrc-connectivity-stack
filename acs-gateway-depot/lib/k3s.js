/*
 * ACS Gateway Depot
 * Which k3s version a gateway installs.
 * Copyright 2026 University of Sheffield AMRC
 */

import { DepotError }   from "./errors.js";

/* The parts of a k3s version such as v1.35.10+k3s1, as numbers, or
 * null if it isn't one. */
export function parse_k3s (version) {
    const m = /^v(\d+)\.(\d+)\.(\d+)\+k3s(\d+)$/.exec(String(version ?? "").trim());
    return m ? m.slice(1).map(Number) : null;
}

/* Negative, zero or positive, as a is older than, the same as or newer
 * than b. Both must parse. */
export function compare_k3s (a, b) {
    const x = parse_k3s(a), y = parse_k3s(b);
    for (let i = 0; i < 4; i++)
        if (x[i] != y[i]) return x[i] - y[i];
    return 0;
}

/* The k3s versions this Gateway Depot carries, newest first: the
 * release pin, and the ladder entry before it if versions.env has one. */
export function k3s_versions (versions) {
    return [versions.K3S_VERSION, versions.K3S_PREVIOUS].filter(Boolean);
}

/* The k3s version a gateway installs to join a cluster whose control
 * plane runs `control`. A kubelet must not be newer than its API server,
 * and the Platform Manager moves clusters along the ladder, so the
 * gateway joins at the control plane's own version. We carry the pin
 * and the entry before it, and refuse anything else. */
export function join_version (control, versions) {
    const carried = k3s_versions(versions);
    const pin = versions.K3S_VERSION;
    control = String(control ?? "").trim();

    if (!parse_k3s(control))
        throw new DepotError(409, control
            ? `The cluster's control plane runs ${control}, which is not a k3s version. The Gateway Depot can only join k3s clusters.`
            : "The Gateway Depot could not find out which k3s version the cluster's control plane runs.");

    if (carried.includes(control)) return control;

    const can = carried.join(" or ");
    if (compare_k3s(control, pin) > 0)
        throw new DepotError(409,
            `The cluster's control plane runs k3s ${control}, which is newer than this Gateway Depot's k3s ${pin}. Upgrade ACS first, so the Gateway Depot carries k3s ${control}.`);
    throw new DepotError(409,
        `Upgrade this cluster first. Its control plane runs k3s ${control}, and the Gateway Depot can only join a gateway at k3s ${can}.`);
}

/*
 * ACS Cluster Manager
 * The k3s versions this release moves edge clusters through
 * Copyright 2026 University of Sheffield AMRC
 */

/* The last entry is this release's pin: the k3s version every edge
 * cluster is moved to. The others are the steps on the way, one per
 * minor version, because Kubernetes only upgrades one minor version at
 * a time. A cluster below the first entry is below the floor and gets
 * no steps.
 *
 * Each entry is the newest k3s build of its minor version at the time
 * of the release. k3s refuses to upgrade to a build from an earlier
 * month than the one it is running, so the build dates must never go
 * backwards down the list. The test checks this.
 *
 * The pin matches Gateway Depot's K3S_VERSION, so a new gateway joins
 * at the version every other edge cluster is moved to. */
export const K3S_LADDER = [
    { version: "v1.28.15+k3s1", built: "2024-10" },
    { version: "v1.29.15+k3s1", built: "2025-03" },
    { version: "v1.30.14+k3s2", built: "2025-07" },
    { version: "v1.31.14+k3s1", built: "2025-11" },
    { version: "v1.32.13+k3s1", built: "2026-03" },
    { version: "v1.33.13+k3s2", built: "2026-08" },
    { version: "v1.34.13+k3s1", built: "2026-11" },
];

const K3S_VERSION = /^v(\d+)\.(\d+)\.(\d+)\+k3s(\d+)$/;

/* Parse a k3s version, as a kubelet reports it. Returns null for
 * anything that is not k3s. */
export function parse_k3s (version) {
    const m = K3S_VERSION.exec(version ?? "");
    if (!m) return null;
    const [major, minor, patch, build] = m.slice(1).map(Number);
    return { version, major, minor, patch, build };
}

/* Compare two parsed versions: negative if a is older than b. */
export function compare_k3s (a, b) {
    return a.major - b.major || a.minor - b.minor
        || a.patch - b.patch || a.build - b.build;
}

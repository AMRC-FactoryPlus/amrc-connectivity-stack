/*
 * ACS Cluster Manager
 * Decide the next k3s or Flux step for every edge cluster
 * Copyright 2026 University of Sheffield AMRC
 */

import yaml     from "yaml";

import { compare_flux, compare_k3s, flux_folder, folder_version,
    parse_flux, parse_k3s } from "./ladder.js";
import { plan_window, window_of, window_open } from "./window.js";

export const RINGS = ["canary", "early", "main"];
export const MODES = ["follow", "approve", "off"];

/* A report older than this blocks new steps. edge-sync reports at
 * least every 5 minutes. */
export const STALE_REPORT = 30 * 60 * 1000;
/* How long the flux-system Kustomization may fail after a switch
 * before we point it back at the old folder. */
export const FLUX_VERIFY = 15 * 60 * 1000;
/* How many finished steps a cluster's state keeps. */
export const HISTORY = 20;
/* An agent node this many minor versions behind its control plane
 * can't be upgraded in place. */
export const AGENT_SKEW = 3;

export const MIGRATE_JOB = "flux-migrate";

/* A cluster's settings, with the defaults filled in. */
export function settings_of (conf = {}) {
    return {
        mode:       MODES.includes(conf.mode) ? conf.mode : "follow",
        ring:       RINGS.includes(conf.ring) ? conf.ring : "main",
        window:     window_of(conf.window),
        hold:       conf.hold ?? null,
        approved:   conf.approved ?? null,
        resumed:    conf.resumed ?? null,
    };
}

/* The cluster's nodes, from what edge-sync reports. */
function nodes_of (hosts) {
    return (hosts ?? []).map(h => ({
        host:   h.hostname,
        server: !!h.control_plane,
        ready:  h.ready === true,
        v:      parse_k3s(h.k8s_version),
        raw:    h.k8s_version,
    }));
}

const oldest = nodes => nodes.map(n => n.v).sort(compare_k3s)[0];

/* The Flux version a cluster runs: what edge-sync reports, or the
 * version of the folder its flux-system Kustomization applies. */
export function flux_version (st, folder) {
    return parse_flux(st?.flux?.version)
        ?? parse_flux(folder_version(folder));
}

/* Every step from a cluster's versions to the pin, in order. Each
 * step moves Flux or k3s, never both, and only to a version the other
 * supports. Flux goes first when both could move, because it restarts
 * no nodes. */
export function path_to_pin (ladder, k3s, flux) {
    const path = [];
    let k = k3s, f = flux;
    for (let i = 0; i < 50; i++) {
        const fnext = ladder.next_flux(f);
        const knext = ladder.next_k3s(k);
        if (fnext && k.minor >= fnext.min && k.minor <= fnext.max) {
            path.push({ id: `flux-${fnext.version}`, kind: "flux",
                from: f.version, to: fnext.version });
            f = fnext.v;
            continue;
        }
        const fentry = ladder.flux_entry(f);
        if (knext && (!fentry || knext.v.minor <= fentry.max)) {
            path.push({ id: `k3s-${knext.version}`, kind: "k3s",
                from: k.version, to: knext.version });
            k = knext.v;
            continue;
        }
        if (fnext || knext)
            path.push({ id: "no-path", kind: fnext ? "flux" : "k3s",
                from: (fnext ? f : k).version,
                to: (fnext ?? knext).version, stuck: true });
        break;
    }
    return path;
}

/* The Plans that move `servers` then `agents` to a k3s version. */
export function render_plans (step, opts = {}) {
    const image = opts.image ?? "rancher/k3s-upgrade";
    const window = plan_window(opts.window);
    const plan = (name, hosts, extra) => ({
        apiVersion: "upgrade.cattle.io/v1",
        kind:       "Plan",
        metadata:   { name, namespace: "system-upgrade" },
        spec: {
            version:            step.to,
            concurrency:        1,
            cordon:             true,
            serviceAccountName: "system-upgrade",
            nodeSelector: {
                matchExpressions: [{
                    key:        "kubernetes.io/hostname",
                    operator:   "In",
                    values:     hosts,
                }],
            },
            ...(window ? { window } : {}),
            ...extra,
            upgrade:    { image },
        },
    });

    const docs = [];
    if (step.servers.length)
        docs.push(plan("k3s-server", step.servers, {
            /* A single-node cluster's only node is a control-plane
             * node, whatever taints it has. */
            tolerations: [{ operator: "Exists" }],
        }));
    if (step.agents.length)
        docs.push(plan("k3s-agent", step.agents, step.servers.length
            /* Wait for the servers to finish first. */
            ? { prepare: { image, args: ["prepare", "k3s-server"] } }
            : {}));

    const head = "# Written by the ACS Cluster Manager to upgrade k3s to "
        + `${step.to}.\n# Changes made here will be overwritten.\n`;
    return head + docs.map(d => yaml.stringify(d, { directives: true }))
        .join("...\n");
}

/* The Job that runs `flux migrate` with the cluster's current Flux, so
 * every Flux object is stored at the API versions the next Flux
 * serves. */
export function render_migrate (step, opts = {}) {
    const image = opts.image ?? `ghcr.io/fluxcd/flux-cli:v${step.from}`;
    const ns = "flux-system";
    const docs = [
        { apiVersion: "v1", kind: "ServiceAccount",
            metadata: { name: MIGRATE_JOB, namespace: ns } },
        { apiVersion: "rbac.authorization.k8s.io/v1",
            kind: "ClusterRoleBinding",
            metadata: { name: MIGRATE_JOB },
            roleRef: { apiGroup: "rbac.authorization.k8s.io",
                kind: "ClusterRole", name: "cluster-admin" },
            subjects: [{ kind: "ServiceAccount", name: MIGRATE_JOB,
                namespace: ns }] },
        { apiVersion: "batch/v1", kind: "Job",
            metadata: { name: migrate_job_name(step), namespace: ns,
                labels: { "app.kubernetes.io/name": MIGRATE_JOB } },
            spec: {
                backoffLimit: 3,
                template: { spec: {
                    serviceAccountName: MIGRATE_JOB,
                    restartPolicy: "Never",
                    containers: [{
                        name:       "migrate",
                        image,
                        command:    ["flux", "migrate"],
                    }],
                } },
            } },
    ];
    const head = "# Written by the ACS Cluster Manager to migrate Flux's "
        + `stored objects before Flux ${step.to}.\n`
        + "# It is removed when Flux moves.\n";
    return head + docs.map(d => yaml.stringify(d, { directives: true }))
        .join("...\n");
}

export const migrate_job_name = step =>
    `${MIGRATE_JOB}-${step.from.replaceAll(".", "-")}`;

/* Whether every Flux CRD has one stored version, which is what
 * `flux migrate` leaves behind. */
const migrated = stored => stored && Object.keys(stored).length
    && Object.values(stored).every(v => v?.length == 1);

/* Whether edge-sync's pull test passed on every node that moves. */
export function pull_result (pull, step) {
    if (pull?.version != step.to) return {};
    const hosts = [...step.servers, ...step.agents];
    const results = hosts.map(h => [h, pull.hosts?.[h]]);
    const failed = results.find(([, r]) => r?.state == "failed");
    if (failed)
        return { failed: true, host: failed[0],
            error: failed[1].reason ?? "no reason given" };
    if (results.every(([, r]) => r?.state == "ok"))
        return { ok: true };
    return {};
}

/* Whether a step has reached its target. */
function reached (step, nodes, st) {
    if (step.kind == "k3s") {
        const to = parse_k3s(step.to);
        const moving = new Set([...step.servers, ...step.agents]);
        return nodes.filter(n => moving.has(n.host))
            .every(n => n.v && compare_k3s(n.v, to) >= 0);
    }
    const ctrl = Object.values(st?.flux?.controllers ?? {});
    const to = parse_flux(step.to);
    return ctrl.length > 0
        && ctrl.every(v => parse_flux(v) && compare_flux(parse_flux(v), to) >= 0);
}

/* What a cluster has done, read from its inputs, before we decide
 * anything. */
export function cluster_facts (c, ladder, now) {
    const conf = settings_of(c.settings);
    const nodes = nodes_of(c.status?.hosts);
    const folder = c.folder ?? c.state?.flux?.folder ?? null;
    const flux = flux_version(c.status, folder);
    const k3s = nodes.length && nodes.every(n => n.v) ? oldest(nodes) : null;
    const reported = Date.parse(c.status?.reported ?? "");
    return {
        conf, nodes, folder, flux, k3s,
        stale: !(now - reported < STALE_REPORT),
    };
}

/* Decide one cluster's state and the repo changes it needs.
 *
 * `c` is { uuid, settings, status, state, folder, bare, repo_check }:
 * its platform settings, edge-sync's report, the platform state we
 * last wrote, the folder its flux-system Kustomization applies (from
 * its repo), whether its repo has no flux-system Kustomization at all,
 * and the result of the repo check for its current Flux
 * step, if one has run.
 *
 * `estate` is a function giving the clusters a step must wait for.
 *
 * Returns { state, actions }. `state` is the new platform state
 * without `since`. `actions` are the changes to make to the cluster's
 * repo: { do: "plans", text } (null text removes the file),
 * { do: "check", step }, { do: "migrate", text },
 * { do: "switch", folder } and { do: "rollback", folder }. */
export function plan_cluster (c, ladder, opts = {}) {
    const now = opts.now ?? new Date();
    const estate = opts.estate ?? (() => []);
    const f = cluster_facts(c, ladder, now);
    const { conf, nodes } = f;
    const prev = c.state ?? {};
    const actions = [];

    const history = [...(prev.history ?? [])];
    /* A step only shown as next, not yet started, isn't carried over. */
    let step = prev.step?.phase == "waiting" ? null : prev.step ?? null;
    let failed = prev.failed ?? null;
    let folder = f.folder;

    const finish = (result, by) => {
        history.unshift({ id: step.id, kind: step.kind, from: step.from,
            to: step.to, started: step.started, finished: now.toISOString(),
            result, by: step.by ?? "follow" });
        history.length = Math.min(history.length, HISTORY);
        step = null;
    };

    /* edge-sync's pull test for a k3s step, for the Admin UI. */
    const pull_of = s => s?.kind == "k3s" && c.status?.pull?.version == s.to
        ? c.status.pull : null;

    const current = {
        k3s:    [...new Set(nodes.map(n => n.raw))].sort(),
        flux:   f.flux?.version ?? null,
    };
    const view = (status, extra = {}) => {
        const { next: shown, ...more } = extra;
        const path = [
            ...history.filter(h => h.result == "done").reverse()
                .map(h => ({ id: h.id, kind: h.kind, to: h.to, state: "done" })),
        ];
        if (f.k3s && f.flux) {
            const ahead = path_to_pin(ladder, f.k3s, f.flux)
                .filter(s => !s.stuck);
            ahead.forEach((s, i) => path.push({ id: s.id, kind: s.kind,
                to: s.to, state: i == 0 ? "current" : "next" }));
        }
        return {
            state: {
                status, ...more,
                pin:        ladder.pin,
                current,
                flux:       { folder },
                ...(step ? { step }
                    : shown ? { step: { ...shown, phase: "waiting" } } : {}),
                ...(pull_of(step ?? shown) ? { pull: pull_of(step ?? shown) } : {}),
                ...(failed ? { failed } : {}),
                path, history,
            },
            actions,
        };
    };

    if (conf.mode == "off") return view("off");
    /* A bare cluster, such as a central cluster that also runs edge
     * deployments, has Flux and k3s that ACS didn't install. */
    if (c.bare) return view("reported-only", {
        detail: "ACS doesn't manage Flux on this cluster, so it only reports its versions." });
    if (!nodes.length) return view("blocked", { reason: "no-report",
        detail: "edge-sync hasn't reported this cluster's nodes." });

    const not_k3s = nodes.find(n => !n.v || !n.host);
    if (not_k3s) return view("reported-only", {
        detail: `${not_k3s.host ?? "A node"} runs ${not_k3s.raw ?? "an unknown version"}, not k3s.` });

    const servers = nodes.filter(n => n.server);
    if (servers.length) {
        const cp = Math.min(...servers.map(n => n.v.minor));
        const behind = nodes.find(n => !n.server && cp - n.v.minor > AGENT_SKEW);
        if (behind) return view("reinstall", {
            detail: `${behind.host} runs k3s ${behind.raw}, more than `
                + `${AGENT_SKEW} minor versions behind its control plane. `
                + "Reinstall it at the control plane's version." });
    }

    if (!f.flux) return view("blocked", { reason: "no-report",
        detail: "edge-sync hasn't reported this cluster's Flux version." });
    if (ladder.k3s_below_floor(f.k3s) || ladder.flux_below_floor(f.flux))
        return view("below-floor", {
            detail: `This cluster runs k3s ${f.k3s.version} and Flux `
                + `${f.flux.version}. This release can move clusters from `
                + `k3s ${ladder.k3s[0].version} and Flux `
                + `${ladder.flux[0].version}.` });

    /* ACS never moves k3s or Flux down, so a cluster already past
     * the pin is left as it is. */
    const past = compare_k3s(f.k3s, parse_k3s(ladder.pin.k3s)) > 0
        ? `k3s ${f.k3s.version}` : compare_flux(f.flux, parse_flux(ladder.pin.flux)) > 0
        ? `Flux ${f.flux.version}` : null;
    if (past) return view("reported-only", {
        detail: `This cluster runs ${past}, newer than this release's `
            + `k3s ${ladder.pin.k3s} and Flux ${ladder.pin.flux}, so ACS `
            + "leaves it as it is." });

    /* A failed step stays failed until someone holds and resumes the
     * cluster. */
    if (failed) {
        const resumed = conf.resumed?.at && conf.resumed.at >= failed.at;
        if (!conf.hold && !resumed)
            return view("blocked", { reason: "step-failed",
                detail: failed.detail, error: failed.error });
        failed = null;
    }

    /* Finish a step that has got there. */
    if (step && reached(step, nodes, c.status)) {
        if (step.kind == "flux") folder = flux_folder(step.to);
        finish("done");
    }

    const path = path_to_pin(ladder, f.k3s, f.flux);
    const next = path[0];

    /* A step not yet under way is dropped if it's no longer next, for
     * example after an ACS upgrade changed the ladder. */
    if (step && !started(step) && step.id != next?.id) step = null;

    if (!step && !next) {
        if (c.status?.upgrade_controller) actions.push({ do: "plans", text: null });
        /* Show the hold, so someone can see it and resume. */
        if (conf.hold) return view("held", {
            detail: "On the pin. No new step starts until someone resumes it." });
        return view("on-pin");
    }
    if (!step && next.stuck)
        return view("blocked", { reason: "no-path",
            detail: `No version of k3s or Flux in this release can move `
                + `this cluster from k3s ${f.k3s.version} and Flux `
                + `${f.flux.version}.` });

    const outer = view;
    if (step) return continue_step(step);
    return start_step(next);

    function started (s) {
        return s.kind == "k3s" ? s.phase != "pull" : s.phase != "check";
    }

    function start_step (s) {
        const view = (status, more = {}) => outer(status, { next: s, ...more });
        if (conf.hold) return view("held");
        if (f.stale) return view("blocked", { reason: "no-report",
            detail: "edge-sync hasn't reported for over 30 minutes." });
        const must_be_ready = s.kind == "k3s" ? nodes : servers;
        const down = must_be_ready.find(n => !n.ready);
        if (down) return view("blocked", { reason: "node-not-ready",
            detail: `${down.host} is not Ready.` });
        if (s.kind == "k3s" && c.status?.upgrade_controller !== true)
            return view("blocked", { reason: "no-controller",
                detail: "system-upgrade-controller isn't running on this "
                    + "cluster, so it can't upgrade k3s." });
        if (!window_open(conf.window, now)) return view("waiting-window");

        const waiting_for = estate(conf.ring, s);
        if (waiting_for.length)
            return view("waiting-ring", { reason: "waiting-ring",
                detail: `Waiting for ${waiting_for.length} cluster(s) in `
                    + `earlier rings to reach ${s.kind} ${s.to}.`,
                waiting_for });

        let by = "follow";
        if (conf.mode == "approve") {
            if (conf.approved?.step != s.id)
                return view("waiting-approval");
            by = conf.approved.by ?? "approve";
        }

        step = { ...s, by, started: now.toISOString() };
        if (s.kind == "k3s") {
            const moving = nodes.filter(n => compare_k3s(n.v, parse_k3s(s.to)) < 0);
            step.servers = moving.filter(n => n.server).map(n => n.host);
            step.agents = moving.filter(n => !n.server).map(n => n.host);
            step.images = ladder.k3s_images(s.to);
            step.phase = "pull";
        }
        else {
            step.phase = "check";
            actions.push({ do: "check", step });
        }
        return view("stepping");
    }

    function continue_step (s) {
        return s.kind == "k3s" ? k3s_step(s) : flux_step(s);
    }

    function k3s_step (s) {
        if (s.phase == "pull") {
            if (conf.hold) return view("held");
            const pulled = pull_result(c.status?.pull, s);
            if (pulled.failed)
                return view("blocked", { reason: "image-pull",
                    detail: `${pulled.host} can't pull the k3s upgrade images.`,
                    error: pulled.error });
            if (!pulled.ok) return view("stepping");
            step = s = { ...s, phase: "plans" };
        }

        actions.push({ do: "plans", text: render_plans(s,
            { image: ladder.upgrade_image, window: conf.window }) });

        const failing = c.status?.upgrade?.failing ?? [];
        if (failing.length) {
            const f0 = failing[0];
            failed = { id: s.id, at: now.toISOString(),
                detail: `The k3s upgrade on ${f0.node} is failing.`,
                error: f0.reason };
            return view("blocked", { reason: "step-failed",
                detail: failed.detail, error: failed.error });
        }

        const moving = new Set([...s.servers, ...s.agents]);
        const to = parse_k3s(s.to);
        if (nodes.some(n => moving.has(n.host) && compare_k3s(n.v, to) >= 0))
            step = { ...s, phase: "verify" };
        return view("stepping");
    }

    function flux_step (s) {
        const fl = c.status?.flux ?? {};

        if (s.phase == "check") {
            if (conf.hold) return view("held");
            const rc = c.repo_check?.id == s.id ? c.repo_check : null;
            if (!rc || rc.stale) actions.push({ do: "check", step: s });
            if (!rc) return view("stepping");
            if (!rc.ok)
                return view("blocked", { reason: "repo-check",
                    detail: `${rc.file} uses ${rc.api}, which Flux ${s.to} `
                        + "no longer serves. Change it to a current API version.",
                    error: rc.error });
            step = s = { ...s, phase: "migrate" };
        }

        const job = migrate_job_name(s);
        if (s.phase == "migrate") {
            const m = fl.migrate?.name == job ? fl.migrate : null;
            if (m?.state != "done" || !migrated(fl.stored))
                actions.push({ do: "migrate", text: render_migrate(s,
                    { image: ladder.flux_cli(s.from) }) });
            if (m?.state == "failed") {
                failed = { id: s.id, at: now.toISOString(),
                    detail: `flux migrate failed before the move to Flux ${s.to}.`,
                    error: m.reason };
                return view("blocked", { reason: "step-failed",
                    detail: failed.detail, error: failed.error });
            }
            if (m?.state != "done" || !migrated(fl.stored))
                return view("stepping");

            step = s = { ...s, phase: "switch", switched: now.toISOString() };
        }

        const to = flux_folder(s.to);
        if (s.phase == "switch" || s.phase == "verify") {
            const back = s.back ?? folder ?? flux_folder(s.from);
            if (now - Date.parse(s.switched) > FLUX_VERIFY && fl.ready === false) {
                actions.push({ do: "rollback", folder: back });
                folder = back;
                failed = { id: s.id, at: now.toISOString(),
                    detail: `Flux ${s.to} wasn't working 15 minutes after the `
                        + `move, so the cluster is back on Flux ${s.from}.`,
                    error: fl.message };
                finish("failed");
                return view("blocked", { reason: "step-failed",
                    detail: failed.detail, error: failed.error });
            }
            if (folder != to) {
                actions.push({ do: "switch", folder: to });
                s = { ...s, back: folder ?? back };
                folder = to;
            }
            step = { ...s, phase: "verify" };
        }
        return view("stepping");
    }
}

/* Plan every cluster at once, because a cluster's ring depends on the
 * clusters in the rings before it.
 *
 * `clusters` is an array of { uuid, settings, status, state, folder,
 * repo_check }. Returns a Map from UUID to { state, actions }. */
export function plan_estate (clusters, ladder, opts = {}) {
    const now = opts.now ?? new Date();
    const facts = new Map(clusters.map(c =>
        [c.uuid, cluster_facts(c, ladder, now)]));

    /* The clusters a step must wait for: those in earlier rings which
     * aren't off and haven't reached the step's version. Held clusters
     * count, so holding the canary holds the rollout. */
    const estate = (ring, step) => {
        const r = RINGS.indexOf(ring);
        return [...facts].filter(([, f]) => {
            if (f.conf.mode == "off" || RINGS.indexOf(f.conf.ring) >= r)
                return false;
            if (step.kind == "k3s")
                return f.k3s && compare_k3s(f.k3s, parse_k3s(step.to)) < 0;
            return f.flux && compare_flux(f.flux, parse_flux(step.to)) < 0;
        }).map(([u]) => u);
    };

    return new Map(clusters.map(c =>
        [c.uuid, plan_cluster(c, ladder, { now, estate })]));
}

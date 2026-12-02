/*
 * ACS Cluster Manager
 * Move each edge cluster's k3s up to this release's version
 * Copyright 2026 University of Sheffield AMRC
 */

import rx       from "rxjs";
import yaml     from "yaml";

import { Checkout }     from "./checkout.js";
import { K3S_LADDER, compare_k3s, parse_k3s } from "./k3s-ladder.js";
import { Edge }         from "./uuids.js";

/* Where the Plans go in a cluster's repo. Not edo/cluster, which is
 * rewritten whenever the cluster's Flux setup changes. */
export const PLAN_DIR = ["edo", "platform"];
export const PLAN_FILE = "k3s-upgrade.yaml";

/* The image system-upgrade-controller runs to replace k3s. The Plan
 * names it without a tag; the controller adds the version, with the
 * `+` made a `-`. */
export const UPGRADE_IMAGE = "rancher/k3s-upgrade";

/* How often we look at every cluster again, as well as when its
 * settings or its reported status change. */
const RECHECK = 5 * 60 * 1000;

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export function upgrade_image (version) {
    return `${UPGRADE_IMAGE}:${version.replace("+", "-")}`;
}

/* The oldest k3s version on a cluster's hosts, or null if any host is
 * not k3s or none have reported. */
export function oldest_k3s (hosts) {
    if (!hosts?.length) return null;
    const vs = hosts.map(h => parse_k3s(h.k8s_version));
    if (vs.some(v => !v)) return null;
    return vs.sort(compare_k3s)[0];
}

/* Work out the next k3s step for a cluster from the hosts edge-sync
 * reports for it. Returns an object with a `state`:
 *
 * - "step": move `servers` and `agents` (hostnames) to `version`.
 * - "done": every host is on the pin or newer.
 * - "waiting": a host is not Ready, so we don't move anything yet.
 * - "unsupported": a host is not running k3s.
 * - "blocked": we can't step, and `reason` says why.
 * - "unknown": the cluster has reported no hosts.
 *
 * The steps never move a host down, and never more than one minor
 * version at a time. The oldest hosts go first, and only the hosts
 * older than the step's version move. Control-plane hosts go before
 * agents (the agents' Plan waits for the servers' Plan), so a kubelet
 * is never newer than its API server. */
export function next_step (hosts, ladder = K3S_LADDER) {
    if (!hosts?.length) return { state: "unknown" };

    const nodes = hosts.map(h => ({
        host:   h.hostname,
        server: !!h.control_plane,
        ready:  h.ready === true,
        v:      parse_k3s(h.k8s_version),
    }));
    const odd = nodes.find(n => !n.v || !n.host);
    if (odd)
        return { state: "unsupported",
            reason: `${odd.host ?? "A host"} is not running k3s` };

    const steps = ladder.map(s => parse_k3s(s.version));
    const pin = steps.at(-1);
    const behind = nodes.filter(n => compare_k3s(n.v, pin) < 0);
    if (!behind.length) return { state: "done", version: pin.version };

    const not_ready = nodes.find(n => !n.ready);
    if (not_ready)
        return { state: "waiting",
            reason: `${not_ready.host} is not Ready` };

    const oldest = behind.map(n => n.v).sort(compare_k3s)[0];
    /* As far as one minor version up: from 1.28.4 straight to 1.29,
     * not through the newest 1.28 first. */
    const next = steps.findLast(s => compare_k3s(s, oldest) > 0
        && s.major == oldest.major && s.minor <= oldest.minor + 1);
    if (!next)
        return { state: "blocked",
            reason: `k3s ${oldest.version} is too old to upgrade from here` };

    const moving = behind.filter(n => compare_k3s(n.v, next) < 0);
    return {
        state:      "step",
        version:    next.version,
        servers:    moving.filter(n => n.server).map(n => n.host),
        agents:     moving.filter(n => !n.server).map(n => n.host),
    };
}

/* The Plan's window, from a cluster's maintenance window setting. The
 * controller starts no upgrade Job outside it. */
export function plan_window (window) {
    if (!window) return undefined;
    return {
        days:       window.days,
        startTime:  window.start,
        endTime:    window.end,
        timeZone:   window.timezone ?? "UTC",
    };
}

function plan (name, step, hosts, extra) {
    return {
        apiVersion: "upgrade.cattle.io/v1",
        kind:       "Plan",
        metadata:   { name, namespace: "system-upgrade" },
        spec: {
            version:            step.version,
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
            ...(step.window ? { window: step.window } : {}),
            ...extra,
            upgrade:    { image: UPGRADE_IMAGE },
        },
    };
}

/* The Plans for a step, as the file to put in the cluster's repo.
 * system-upgrade-controller on the cluster runs them. */
export function render_plans (step) {
    const docs = [];
    if (step.servers.length)
        docs.push(plan("k3s-server", step, step.servers, {
            /* A single-node cluster's only node is a control-plane
             * node, whatever taints it has. */
            tolerations: [{ operator: "Exists" }],
        }));
    if (step.agents.length)
        docs.push(plan("k3s-agent", step, step.agents, step.servers.length
            /* Wait for the servers to finish first. */
            ? { prepare: {
                    image:  UPGRADE_IMAGE,
                    args:   ["prepare", "k3s-server"],
                } }
            : {}));

    const head = "# Written by the ACS Cluster Manager to upgrade k3s to "
        + `${step.version}.\n# Changes made here will be overwritten.\n`;
    return head + docs.map(d => yaml.stringify(d, { directives: true }))
        .join("...\n");
}

/* Whether a cluster's edge-sync has pulled the step's images on every
 * host that moves. Returns { ok } or { failed, reason } or {}. */
export function pull_result (pull, step) {
    if (pull?.version != step.version) return {};
    const hosts = [...step.servers, ...step.agents];
    const results = hosts.map(h => [h, pull.hosts?.[h]]);
    const failed = results.find(([, r]) => r?.state == "failed");
    if (failed)
        return { failed: true,
            reason: `${failed[0]} can't pull the upgrade images: `
                + (failed[1].reason ?? "no reason given") };
    if (results.every(([, r]) => r?.state == "ok"))
        return { ok: true };
    return {};
}

/* Decide what to do with every edge cluster, from all their settings
 * and statuses at once, because a cluster's ring depends on the
 * clusters in the rings below it.
 *
 * Returns a Map from cluster UUID to `{ state, want }`. `state` is the
 * k3s part of the cluster's Platform state entry, without `since`.
 * `want` is the text of the Plans file the cluster's repo should have,
 * null for no file, or undefined to leave the repo as it is.
 *
 * `written` is a Map of what we last wrote into each repo, so a step
 * already started carries on even if the pull results or a lower ring
 * have since changed. */
export function plan_estate (settings, status, opts = {}) {
    const ladder = opts.ladder ?? K3S_LADDER;
    const written = opts.written ?? new Map();
    const pin = ladder.at(-1).version;

    const clusters = new Map();
    for (const [uuid, st] of status) {
        const conf = settings.get(uuid) ?? {};
        clusters.set(uuid, {
            conf, st,
            follow:     conf.k3s == "follow",
            ring:       conf.ring ?? 0,
            controller: st?.upgrade_controller === true,
            oldest:     oldest_k3s(st?.hosts),
        });
    }

    /* The clusters a step in `ring` to `version` must wait for: those
     * in lower rings which follow, run the controller, and are k3s but
     * not yet on the version. Held clusters count, so holding the
     * first ring stops the rollout; clusters set to off don't. */
    const blockers = (ring, version) => {
        const v = parse_k3s(version);
        return [...clusters].filter(([, c]) => c.follow && c.controller
                && c.ring < ring && c.oldest
                && compare_k3s(c.oldest, v) < 0)
            .map(([u]) => u);
    };

    const out = new Map();
    for (const [uuid, c] of clusters) {
        const step = c.controller
            ? next_step(c.st?.hosts, ladder)
            : { state: "no-controller" };
        const view = (state, more = {}) => ({ state, pin, ...more });

        if (!c.follow) {
            out.set(uuid, { state: view("off") });
            continue;
        }
        if (step.state == "no-controller" || step.state == "done") {
            out.set(uuid, { state: view(step.state), want: null });
            continue;
        }
        if (c.conf.hold) {
            out.set(uuid, { state: view("held") });
            continue;
        }
        if (step.state != "step") {
            out.set(uuid, { state: view(step.state,
                step.reason ? { reason: step.reason } : {}) });
            continue;
        }

        const window = plan_window(c.conf.window);
        const plans = render_plans({ ...step, window });
        const detail = {
            version:    step.version,
            servers:    step.servers,
            agents:     step.agents,
            images:     [upgrade_image(step.version)],
        };

        /* A step already under way carries on. */
        if (written.get(uuid) === plans) {
            out.set(uuid, { state: view("upgrading", detail), want: plans });
            continue;
        }

        const waiting_for = blockers(c.ring, step.version);
        if (waiting_for.length) {
            out.set(uuid, { state: view("ring", { ...detail,
                reason: `waiting for ${waiting_for.length} cluster(s) in `
                    + `lower rings to reach ${step.version}`,
                waiting_for }) });
            continue;
        }

        const pulled = pull_result(c.st?.pull, step);
        if (pulled.ok)
            out.set(uuid, { state: view("upgrading", detail), want: plans });
        else if (pulled.failed)
            out.set(uuid, { state: view("pull-failed",
                { ...detail, reason: pulled.reason }) });
        else
            out.set(uuid, { state: view("pulling", detail) });
    }
    return out;
}

const same_state = (a, b) => {
    if (!a || !b) return false;
    const { since: _a, ...x } = a;
    const { since: _b, ...y } = b;
    return JSON.stringify(x) == JSON.stringify(y);
};

/* Keeps each edge cluster's k3s moving up to the pin, for clusters
 * whose platform settings say to follow the release. A cluster with
 * no settings, or `k3s: "off"`, is left alone. `hold` stops new steps
 * but leaves a step already written in place, because a Plan half way
 * through is safer finished than removed.
 *
 * Every cluster that reports a status gets a Platform state entry, so
 * the Admin UI can show the whole estate and edge-sync knows which
 * images to test. */
export class K3sSteps {
    constructor (opts) {
        this.fplus      = opts.fplus;
        this.ladder     = opts.ladder ?? K3S_LADDER;
        this.recheck    = opts.recheck ?? RECHECK;
        this.clone      = opts.clone ?? (o => Checkout.clone(o));
        this.now        = opts.now ?? (() => new Date());

        this.log = this.fplus.debug.bound("k3s");
        this.cdb = this.fplus.ConfigDB;
        /* What we last left in each cluster's repo: the file's text,
         * or null for no file. Saves cloning a repo to find nothing
         * has changed. */
        this.written = new Map();
        /* The settings, statuses and states we last saw, for the
         * Admin UI's view of the whole estate. */
        this.latest = { settings: new Map(), status: new Map(),
            states: new Map() };
    }

    run () {
        const { App } = Edge;
        const settings = this.cdb.search_app(App.Platform);
        const status = this.cdb.search_app(App.EdgeStatus);
        const states = this.cdb.search_app(App.PlatformState);
        const ticks = rx.timer(0, this.recheck);

        this.subscription = rx.combineLatest(
            [settings, status, states, ticks],
        ).pipe(
            rx.debounceTime(2000),
            rx.exhaustMap(([s, st, ps]) =>
                rx.from(this.check_all(s, st, ps))),
        ).subscribe();
    }

    async check_all (settings, status, states = new Map()) {
        this.latest = { settings, status, states };
        const plan = plan_estate(settings, status, {
            ladder: this.ladder, written: this.written });

        for (const [uuid, { state, want }] of plan) {
            if (want !== undefined)
                await this.apply(uuid, want, state)
                    .catch(e => this.log("k3s step for %s failed: %s", uuid, e));
            await this.publish(uuid, state, states.get(uuid)?.k3s)
                .catch(e => this.log("k3s state for %s failed: %s", uuid, e));
        }
    }

    async publish (uuid, state, have) {
        if (same_state(state, have)) return;
        if (state.state != have?.state || state.version != have?.version)
            this.log("k3s on %s: %s%s", uuid, state.state,
                state.reason ? ` (${state.reason})` : "");
        const since = state.state == have?.state && have?.since
            ? have.since : this.now().toISOString();
        await this.cdb.put_config(Edge.App.PlatformState, uuid,
            { k3s: { ...state, since } });
    }

    /* Bring one cluster's repo into line: `want` is the Plans file's
     * text, or null for no file. */
    async apply (uuid, want, state) {
        if (this.written.has(uuid) && this.written.get(uuid) === want)
            return;

        const co = await this.clone({ fplus: this.fplus, uuid });
        try {
            const have = await co.read_file(...PLAN_DIR, PLAN_FILE) ?? null;
            if (have === want) {
                this.written.set(uuid, want);
                await co.dispose();
                return;
            }
            if (want == null && state.state == "done") {
                this.log("k3s on %s is at %s; removing its Plans",
                    uuid, state.pin);
                await co.unlink_file(...PLAN_DIR, PLAN_FILE);
                await co.push("k3s is at %s; remove the upgrade Plans.",
                    state.pin);
            }
            else if (want == null) {
                /* Flux rejects everything in a cluster's repo if one
                 * file is a Plan and the cluster doesn't know what a
                 * Plan is. */
                this.log("%s has no upgrade controller; removing its Plans",
                    uuid);
                await co.unlink_file(...PLAN_DIR, PLAN_FILE);
                await co.push("Remove the k3s upgrade Plans: this cluster "
                    + "has no system-upgrade-controller.");
            }
            else {
                const hosts = [...state.servers, ...state.agents].join(", ");
                this.log("Upgrading k3s on %s to %s: %s",
                    uuid, state.version, hosts);
                await co.write_file([...PLAN_DIR, PLAN_FILE].join("/"), want);
                await co.push("Upgrade k3s to %s on %s.", state.version, hosts);
            }
            this.written.set(uuid, want);
        }
        catch (e) {
            await co.dispose();
            throw e;
        }
    }
}

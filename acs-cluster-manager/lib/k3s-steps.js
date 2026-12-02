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

/* How often we look at every cluster again, as well as when its
 * settings or its reported status change. */
const RECHECK = 5 * 60 * 1000;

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
            ...extra,
            upgrade:    { image: "rancher/k3s-upgrade" },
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
                    image:  "rancher/k3s-upgrade",
                    args:   ["prepare", "k3s-server"],
                } }
            : {}));

    const head = "# Written by the ACS Cluster Manager to upgrade k3s to "
        + `${step.version}.\n# Changes made here will be overwritten.\n`;
    return head + docs.map(d => yaml.stringify(d, { directives: true }))
        .join("...\n");
}

/* Writes each edge cluster's next k3s step into its repo, for clusters
 * whose platform settings say to follow the release. A cluster with
 * no settings, or `k3s: "off"`, is left alone. `hold` stops new steps
 * but leaves a step already written in place, because a Plan half way
 * through is safer finished than removed. */
export class K3sSteps {
    constructor (opts) {
        this.fplus      = opts.fplus;
        this.ladder     = opts.ladder ?? K3S_LADDER;
        this.recheck    = opts.recheck ?? RECHECK;
        this.clone      = opts.clone ?? (o => Checkout.clone(o));

        this.log = this.fplus.debug.bound("k3s");
        this.cdb = this.fplus.ConfigDB;
        /* What we last left in each cluster's repo: the file's text,
         * or null for no file. Saves cloning a repo to find nothing
         * has changed. */
        this.written = new Map();
    }

    run () {
        const settings = this.cdb.search_app(Edge.App.Platform);
        const status = this.cdb.search_app(Edge.App.EdgeStatus);
        const ticks = rx.timer(0, this.recheck);

        this.subscription = rx.combineLatest([settings, status, ticks]).pipe(
            rx.debounceTime(2000),
            rx.exhaustMap(([s, st]) => rx.from(this.check_all(s, st))),
        ).subscribe();
    }

    async check_all (settings, status) {
        for (const [uuid, conf] of settings) {
            if (conf?.k3s != "follow" || conf.hold) continue;
            await this.check(uuid, status.get(uuid))
                .catch(e => this.log("k3s step for %s failed: %s", uuid, e));
        }
    }

    /* Bring one cluster's repo into line with its next step. */
    async check (uuid, status) {
        /* Flux rejects everything in a cluster's repo if one file is a
         * Plan and the cluster doesn't know what a Plan is. So write
         * Plans only where edge-sync says the cluster runs the
         * controller, and take them out anywhere else. */
        const step = status?.upgrade_controller === true
            ? next_step(status.hosts, this.ladder)
            : { state: "no-controller" };

        let want;
        if (step.state == "step")
            want = render_plans(step);
        else if (step.state == "done" || step.state == "no-controller")
            want = null;
        else {
            /* Waiting, blocked or unknown: leave whatever is there. */
            if (step.reason)
                this.log("Not stepping k3s on %s: %s", uuid, step.reason);
            return step;
        }

        if (this.written.has(uuid) && this.written.get(uuid) === want)
            return step;

        const co = await this.clone({ fplus: this.fplus, uuid });
        try {
            const have = await co.read_file(...PLAN_DIR, PLAN_FILE) ?? null;
            if (have === want) {
                this.written.set(uuid, want);
                await co.dispose();
                return step;
            }
            if (want == null && step.state == "done") {
                this.log("k3s on %s is at %s; removing its Plans",
                    uuid, step.version);
                await co.unlink_file(...PLAN_DIR, PLAN_FILE);
                await co.push("k3s is at %s; remove the upgrade Plans.",
                    step.version);
            }
            else if (want == null) {
                this.log("%s has no upgrade controller; removing its Plans",
                    uuid);
                await co.unlink_file(...PLAN_DIR, PLAN_FILE);
                await co.push("Remove the k3s upgrade Plans: this cluster "
                    + "has no system-upgrade-controller.");
            }
            else {
                const hosts = [...step.servers, ...step.agents].join(", ");
                this.log("Upgrading k3s on %s to %s: %s",
                    uuid, step.version, hosts);
                await co.write_file([...PLAN_DIR, PLAN_FILE].join("/"), want);
                await co.push("Upgrade k3s to %s on %s.", step.version, hosts);
            }
            this.written.set(uuid, want);
        }
        catch (e) {
            await co.dispose();
            throw e;
        }
        return step;
    }
}

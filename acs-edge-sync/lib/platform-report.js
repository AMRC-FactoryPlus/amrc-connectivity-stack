/*
 * Factory+ / AMRC Connectivity Stack (ACS) Edge Sync Op
 * Report this cluster's Flux and k3s upgrades to the Cluster Manager
 * Copyright 2026 University of Sheffield AMRC
 */

import * as k8s         from "@kubernetes/client-node";
import rx               from "rxjs";

import { Edge }         from "./uuids.js";

const FLUX_NS = "flux-system";
const FLUX_PART_OF = "app.kubernetes.io/part-of=flux";
const VERSION_LABEL = "app.kubernetes.io/version";
const MIGRATE_LABEL = "app.kubernetes.io/name=flux-migrate";
const NODE_LABEL = "upgrade.cattle.io/node";
const PLAN_LABEL = "upgrade.cattle.io/plan";

/* How often we look, and how often we report even if nothing changed,
 * so the Cluster Manager knows we're still here. */
const POLL = 30 * 1000;
const HEARTBEAT = 5 * 60 * 1000;

const parse_version = v => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v ?? "");
    return m ? m.slice(1).map(Number) : null;
};
const older = (a, b) => {
    const [x, y] = [parse_version(a), parse_version(b)];
    for (let i = 0; i < 3; i++) if (x[i] != y[i]) return x[i] < y[i];
    return false;
};

const condition = (obj, type) =>
    obj?.status?.conditions?.find(c => c.type == type);

/* The Flux part of the report, from the cluster's Flux objects. */
export function flux_report ({ deployments, crds, kustomization, jobs }) {
    const controllers = Object.fromEntries(deployments
        .map(d => [d.metadata.name, d.metadata.labels?.[VERSION_LABEL]])
        .filter(([, v]) => parse_version(v)));
    const versions = Object.values(controllers);
    const oldest = versions.reduce((a, v) => !a || older(v, a) ? v : a, null);

    const ready = condition(kustomization, "Ready");
    const job = [...jobs].sort((a, b) =>
        (b.metadata.creationTimestamp ?? "").localeCompare(
            a.metadata.creationTimestamp ?? ""))[0];

    return {
        version:    oldest?.replace(/^v/, "") ?? null,
        controllers,
        stored:     Object.fromEntries(crds.map(c =>
            [c.metadata.name, c.status?.storedVersions ?? []])),
        ready:      ready ? ready.status == "True" : null,
        message:    ready?.message ?? null,
        migrate:    job ? job_state(job) : null,
    };
}

/* Where a Job has got to. */
export function job_state (job) {
    const name = job.metadata.name;
    if (job.status?.succeeded > 0) return { name, state: "done" };
    const failed = condition(job, "Failed");
    if (failed?.status == "True")
        return { name, state: "failed",
            reason: failed.message ?? failed.reason ?? "Job failed" };
    return { name, state: "running" };
}

/* The k3s upgrade Jobs that are failing, with their nodes. The
 * controller retries them and leaves the node cordoned. */
export function failing_upgrades (jobs) {
    return jobs.filter(j => {
        if (j.status?.succeeded > 0) return false;
        return condition(j, "Failed")?.status == "True"
            || (j.status?.failed ?? 0) >= 2;
    }).map(j => ({
        node:   j.metadata.labels?.[NODE_LABEL] ?? j.metadata.name,
        reason: condition(j, "Failed")?.message
            ?? `${j.status?.failed} attempts failed`,
    }));
}

export class PlatformReport {
    constructor (opts) {
        this.fplus      = opts.fplus;
        this.cluster    = opts.cluster;
        this.status     = opts.status;
        /* The namespace the cluster's own Flux objects are in. */
        this.namespace  = opts.namespace;
        this.upgrade_ns = opts.upgrade_namespace;
        this.poll       = opts.poll ?? POLL;
        this.heartbeat  = opts.heartbeat ?? HEARTBEAT;
        this.now        = opts.now ?? (() => new Date());
        this.watch_retry = opts.watch_retry ?? 30000;

        const kc = opts.kubeconfig;
        this.apps   = opts.apps ?? kc.makeApiClient(k8s.AppsV1Api);
        this.batch  = opts.batch ?? kc.makeApiClient(k8s.BatchV1Api);
        this.ext    = opts.ext ?? kc.makeApiClient(k8s.ApiextensionsV1Api);
        this.custom = opts.custom ?? kc.makeApiClient(k8s.CustomObjectsApi);

        this.log = this.fplus.debug.log.bind(this.fplus.debug, "platform");
        this.sent = null;
        this.sent_at = 0;
        this.reconciled = new Set();
    }

    async init () { return this; }

    run () {
        rx.timer(0, this.poll).pipe(
            rx.exhaustMap(() => rx.from(this.report()
                .catch(e => this.log("Platform report failed: %s", e)))),
        ).subscribe();

        this.switches().pipe(
            rx.concatMap(id => rx.from(this.reconcile(id)
                .catch(e => this.log("Reconcile failed: %s", e)))),
        ).subscribe();
    }

    async read () {
        const list = (p, def = []) => p.then(r => r.items).catch(e => {
            this.log("Can't read %s", e.message ?? e);
            return def;
        });
        const [deployments, crds, jobs, upgrades, kustomization] =
            await Promise.all([
                list(this.apps.listNamespacedDeployment({ namespace: FLUX_NS,
                    labelSelector: FLUX_PART_OF })),
                list(this.ext.listCustomResourceDefinition({
                    labelSelector: FLUX_PART_OF })),
                list(this.batch.listNamespacedJob({ namespace: FLUX_NS,
                    labelSelector: MIGRATE_LABEL })),
                this.upgrade_ns
                    ? list(this.batch.listNamespacedJob({
                        namespace: this.upgrade_ns, labelSelector: PLAN_LABEL }))
                    : [],
                this.custom.getNamespacedCustomObject({
                    group: "kustomize.toolkit.fluxcd.io", version: "v1",
                    namespace: this.namespace, plural: "kustomizations",
                    name: "flux-system" }).catch(() => null),
            ]);
        return {
            flux:       flux_report({ deployments, crds, kustomization, jobs }),
            upgrade:    { failing: failing_upgrades(upgrades) },
        };
    }

    /* Send the report when it changes, and at least every heartbeat. */
    async report () {
        const data = await this.read();
        const text = JSON.stringify(data);
        const now = this.now();
        if (text == this.sent && now - this.sent_at < this.heartbeat)
            return false;
        await this.status.patch({ ...data, reported: now.toISOString() });
        if (text != this.sent)
            this.log("Flux %s; %d failing upgrade(s)", data.flux.version,
                data.upgrade.failing.length);
        this.sent = text;
        this.sent_at = now.getTime();
        return true;
    }

    /* The Flux steps the Cluster Manager has switched, by id. */
    switches () {
        return rx.defer(() => this.fplus.ConfigDB
            .watch_config(Edge.App.PlatformState, this.cluster))
            .pipe(
                rx.retry({ delay: e => {
                    this.log("Can't watch platform state: %s", e.message);
                    return rx.timer(this.watch_retry);
                } }),
                rx.map(st => st?.step),
                rx.filter(s => s?.kind == "flux" && s.phase == "verify"),
                rx.map(s => s.id),
                rx.filter(id => !this.reconciled.has(id)),
                rx.distinctUntilChanged());
    }

    /* Ask Flux to pick up the switch now. self-link would see the new
     * flux-system path within 3 minutes, but flux-system itself waits
     * up to 3 hours. */
    async reconcile (id) {
        this.reconciled.add(id);
        const at = this.now().toISOString();
        const annotate = (group, plural, name) =>
            this.custom.patchNamespacedCustomObject({
                group, version: "v1", namespace: this.namespace, plural, name,
                body: { metadata: { annotations: {
                    "reconcile.fluxcd.io/requestedAt": at } } },
            }, k8s.setHeaderOptions("Content-Type",
                k8s.PatchStrategy.MergePatch));

        this.log("Asking Flux to reconcile for %s", id);
        await annotate("source.toolkit.fluxcd.io", "gitrepositories", "self-link");
        await annotate("kustomize.toolkit.fluxcd.io", "kustomizations", "self-link");
        await annotate("kustomize.toolkit.fluxcd.io", "kustomizations", "flux-system");
    }
}

/*
 * Factory+ / AMRC Connectivity Stack (ACS) Edge Deployment operator
 * Cluster handling
 * Copyright 2023 AMRC
 */

import crypto from "crypto";
import process from "process";
import stream from "stream";
import timers from "timers/promises";

import Imm      from "immutable";
import JMP      from "json-merge-patch";
import rx       from "rxjs";
import Template from "json-templates";

import * as rxx         from "@amrc-factoryplus/rx-util";
import { UUIDs, ServiceError } from "@amrc-factoryplus/service-client";

import { Update, Delete }       from "./actions.js";
import { Checkout }             from "./checkout.js";
import { Edge }                 from "./uuids.js";

/* How often we read every cluster's config from scratch, as well as
 * following change notifications. The notifications can stop arriving
 * on a connection that stays open, and without this a new or deleted
 * cluster would then wait for our next restart. */
const RECHECK = 5 * 60 * 1000;

/* Two Maps of cluster configs, compared by value. */
function same_clusters (a, b) {
    if (a === b) return true;
    if (!a || !b || a.size != b.size) return false;
    return a.every((conf, uuid) =>
        b.has(uuid) && JSON.stringify(conf) == JSON.stringify(b.get(uuid)));
}

export class Clusters {
    constructor (opts) {
        this.fplus      = opts.fplus;
        this.enrolment  = opts.enrolment;
        this.krbkeys    = opts.krbkeys;
        this.realm      = opts.realm;
        this.domain     = opts.external_domain;
        this.org_prefix = opts.org_prefix;

        this.log        = this.fplus.debug.bound("edge");
        this.cdb        = this.fplus.ConfigDB;
        this.recheck    = opts.recheck ?? RECHECK;
    }

    async init () {
        const { cdb } = this;

        await this._init_config(cdb);

        const { App, Resource } = Edge;

        /* XXX We should track changes here, and update the cluster. */
        this.template = {
            flux:       await this.config_template(App.Flux),
            helm:       await this.config_template(App.K8sTemplate, Resource.HelmRelease),
            bootstrap:  await this.config_template(App.Bootstrap),
        };

        /* [uuid, patch] requesting status updates */
        this.status_updates = new rx.Subject();

        const clusters = this._init_clusters(cdb);

        this.status = this._init_status(cdb);
        this.status_patches = this._init_status_patches(cdb);
        this.cluster_updates = this._init_cluster_updates(clusters);

        return this;
    }

    async config_template (app, obj) {
        const { cdb } = this;
        const conf = await cdb.get_config(app, obj ?? app);
        return Template(conf);
    }

    /* XXX This is very crude and could be done much better now. */
    async _init_config (cdb) {
        /* Exit and restart when service-setup runs */
        cdb.search_app(UUIDs.App.ServiceConfig)
            .pipe(rx.skip(1))
            .subscribe(() => process.exit(0));

        /* We read the templates once, in init. An upgrade loads new
         * templates after we have started, so restart to pick them up.
         * Without this we go on serving the old bootstrap script. */
        for (const app of [Edge.App.Flux, Edge.App.Bootstrap]) {
            cdb.search_app(app)
                .pipe(rx.skip(1))
                .subscribe(() => {
                    this.log("Template %s changed, restarting", app);
                    process.exit(0);
                });
        }

        this.config = await cdb.get_config(
            UUIDs.App.ServiceConfig, Edge.Service.EdgeDeployment)
            .catch(() => null);

        /* If we have no SS config, wait 2 minutes and then exit */
        if (!this.config) {
            this.log("No SS config, restarting in 2 minutes...");
            await timers.setTimeout(2*60*1000);
            this.log("Restarting to reload SS config");
            process.exit(0);
        }
    }

    flux_system () {
        return Checkout.fetch_file({
            fplus:  this.fplus,
            uuid:   this.config.repo.helm.uuid,
            path:   "flux-system/flux-system.yaml",
        });
    }

    /* Obs of Map(uuid, config) of every cluster's config. Follows
     * change notifications, and reads the whole app every `recheck`
     * ms in case they have stopped. Emits only when something has
     * changed. */
    _init_clusters (cdb) {
        const app = Edge.App.Cluster;
        const read_all = async () => {
            const uuids = await cdb.list_configs(app);
            const confs = await Promise.all(
                uuids.map(uuid => cdb.get_config(app, uuid)));
            return Imm.Map(uuids.map((uuid, i) => [uuid, confs[i]]))
                .filter(conf => conf != null);
        };
        const rechecks = rx.timer(this.recheck, this.recheck).pipe(
            rx.exhaustMap(() => rx.from(read_all()).pipe(
                rx.catchError(e => {
                    this.log("Cluster recheck failed: %s", e);
                    return rx.EMPTY;
                }))));

        return rx.merge(cdb.search_app(app), rechecks).pipe(
            rx.distinctUntilChanged(same_clusters),
            rx.share());
    }

    /* Obs of Map(uuid, status) tracking current cluster status */
    _init_status (cdb) {
        const app = Edge.App.Status;

            /* Start by fetching objects with status entries */
        return rx.defer(() => cdb.list_configs(app)).pipe(
            /* Flatten the array into the sequence */
            rx.mergeAll(),
            /* Fetch the status records */
            rx.mergeMap(uuid => cdb.get_config(app, uuid)
                .then(config => [uuid, config])),
            /* Collect into a Map */
            rx.toArray(),
            rx.map(sts => Imm.Seq(sts).fromEntrySeq().toMap()),
            /* Make sure we get a result */
            rx.retry({ delay: 10000 }),

            /* Process updates */
            rx.mergeMap(initial => this.status_updates.pipe(
                rx.scan((status, update) => {
                    const [uuid, patch] = update;
                    if (patch == null)
                        return status.delete(uuid);
                    const st = status.get(uuid, {});
                    return status.set(uuid, JMP.apply(st, patch));
                }, initial),
                rx.startWith(initial),
            )),

            /* Cache latest result */
            rx.shareReplay(1),
        );
    }

    /* Push status updates to the ConfigDB */
    _init_status_patches (cdb) {
        const app = Edge.App.Status;

        return this.status_updates.pipe(
            /* It is important these happen in the right order */
            rx.concatMap(([uuid, patch]) => {
                /* Patch the ConfigDB entry */
                /* The entry may be gone already: a cluster delete
                 * and our own Delete action can both remove it. */
                const task = patch == null
                    ? cdb.delete_config(app, uuid).catch(e => {
                        if (e instanceof ServiceError && e.status == 404)
                            return;
                        throw e;
                    })
                    : cdb.patch_config(app, uuid, "merge", patch);
                /* Make sure we succeed before trying the next */
                return rx.from(task).pipe(rx.retry({ delay: 5000 }));
            }),
        );
    }

    _init_cluster_updates (clusters) {
        return clusters.pipe(
            rx.withLatestFrom(this.status),
            rx.mergeMap(([clusters, status]) => {
                /* We check all clusters for updates when anything
                 * changes. This will be a quick do-nothing check most
                 * of the time but it is all local information. */
                const updated = clusters.keySeq();
                const deleted = status.keySeq()
                    .filter(cl => !clusters.has(cl));

                const expand = (seq, Type) => seq
                    .map(uuid => new Type(this, uuid, 
                        clusters.get(uuid), status.get(uuid, {})));
                return rx.merge(
                    expand(updated, Update),
                    expand(deleted, Delete),
                );
            }),
            /* We must serialise the actions for each cluster, and
             * abandon retries if a new action is required. */
            /* XXX We could improve retry behaviour by splitting out the
             * steps taken by each action and running them under Rx
             * rather than under an async function. Then we could retry
             * each step individually rather than the whole action. */
            rx.groupBy(act => act.uuid, {
                /* Attach retry logic to each action */
                element:    act => rxx.rx(
                    rx.defer(() => act.apply()),
                    rxx.retryBackoff(10000,
                        e => this.log("Cluster update failed: %s", e))),
                /* Switch through the actions and close the group when
                 * we have nothing left to do. The switch will emit
                 * the first time we get a successful completion. */
                duration:   acts => acts.pipe(rx.switchAll()),
            }),
        );
    }

    async run () {
        /* Wait for the initial status fetch */
        await rx.firstValueFrom(this.status);
        /* Push status updates to the ConfigDB */
        this.status_patches.subscribe();
        this.cluster_updates.subscribe();
    }

    /* Take a cluster apart now, as our Delete action does when its
     * config goes, without waiting to be told the config has gone.
     * Resolves when the setup status is gone. Does nothing for a
     * cluster with no status. */
    async remove (uuid) {
        const status = await this.cluster_status(uuid);
        if (!Object.keys(status).length) return;
        await new Delete(this, uuid, undefined, structuredClone(status))
            .apply();
        /* Delete.apply queues the status removal; wait for it. */
        await rx.firstValueFrom(this.status.pipe(
            rx.filter(st => !st.has(uuid))));
    }

    async cluster_status (uuid) {
        const st = await rx.firstValueFrom(this.status);
        return st.get(uuid, {});
    }

    /* Issue an enrolment token for a cluster which is ready to be
     * bootstrapped. Returns null if the cluster is not ready. */
    async enrol (uuid) {
        const status = await this.cluster_status(uuid);
        if (!status.ready) return null;

        return this.enrolment.issue(status.spec.name);
    }

    /* Revoke a cluster's enrolment token. Returns false if we don't
     * know the cluster. */
    async unenrol (uuid) {
        const status = await this.cluster_status(uuid);
        if (!status.spec?.name) return false;

        await this.enrolment.revoke(status.spec.name);
        return true;
    }

    async bootstrap (uuid) {
        const status = await this.cluster_status(uuid);
        const flux = await this.flux_system();
        if (!status.ready || !flux) return null;

        const { namespace, name }           = status.spec;
        const { krbkeys, realm, domain }    = this;
        /* We pull values from the edge-cluster Helm chart values. This
         * means we need to stay in sync with that Helm chart. */
        const bootstrap = this.template.bootstrap({
            name, namespace,
            domain, realm, krbkeys,
            files:      "@@@@@",
        });
        this.log("Generated bootstrap for %s", uuid);

        bootstrap.files["flux-system.yaml"] = flux;
        bootstrap.files["self-link.yaml"] = status.self_link;
        bootstrap.files["edge-cluster.yaml"] = await this.edge_cluster(uuid);

        const marker = crypto.randomBytes(15).toString("base64url");
        const files = Object.entries(bootstrap.files)
            .map(([n, f]) => `cat >${n} <<'${marker}'\n${f}\n${marker}`)
            .join("\n");
        return bootstrap.wrapper.replace("@@@@@", files);
    }

    /* The manifests from the cluster's own repo that install the edge
     * cluster Helm chart. The repo can hold objects of kinds the chart
     * defines, such as SealedSecrets. On a new Kubernetes cluster the
     * self-link Kustomization applies none of the repo until those
     * kinds exist, and the chart that defines them is in the repo, so
     * the bootstrap script applies these first. A repo without them
     * gives an empty file. */
    async edge_cluster (uuid) {
        const co = await Checkout.clone({ fplus: this.fplus, uuid });
        try {
            const files = await Promise.all(
                ["helm-charts.yaml", "edge-cluster.yaml"]
                    .map(f => co.read_file("edo", "cluster", f)));
            return files.filter(f => f).join("\n---\n");
        }
        finally {
            await co.dispose();
        }
    }

}

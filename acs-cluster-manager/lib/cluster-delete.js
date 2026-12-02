/*
 * ACS Cluster Manager
 * Delete an edge cluster and everything that belongs to it.
 * Copyright 2026 University of Sheffield AMRC
 */

import { UUIDs, ServiceError } from "@amrc-factoryplus/service-client";

import { NodeDelete }   from "./node-delete.js";
import { Edge, Git }    from "./uuids.js";

const { App, Class } = UUIDs;

function svc_catch (...codes) {
    return err => {
        if (err instanceof ServiceError && codes.includes(err.status))
            return;
        throw err;
    };
}

/* The Kerberos accounts an edge cluster runs as. We make flux and
 * krbkeys when the cluster is set up, and record them in its status.
 * The edge krbkeys makes sync and monitor from the edge-cluster chart,
 * and we find those by their principal. */
const OWN_ACCOUNTS = ["flux", "krbkeys"];
const EDGE_ACCOUNTS = ["sync", "monitor"];

/* An edge cluster is spread across several services:
 *
 * - The Admin UI or the Gateway Depot creates the ConfigDB object, its
 *   Info and its EdgeClusterConfig.
 * - The cluster operator in this service (clusters.js, actions.js)
 *   sets it up from the config: the op1flux and op1krbkeys accounts,
 *   their grants and Kerberos identities, the Git repo config, the
 *   Sparkplug group, and the setup status. Its Delete action removes
 *   these again; we run that action ourselves rather than wait for the
 *   operator to notice the config has gone.
 * - Enrolment makes op1enrol/<name> and the KDC principals of the two
 *   accounts.
 * - On the edge, krbkeys makes the op1sync and op1monitor accounts and
 *   principals, edge-sync reports the hosts in EdgeClusterStatus, and
 *   the cluster's nodes and other deployments live here too.
 * - The Git service keeps the repo, with its sealed secrets, on disk.
 *
 * We only delete a cluster which is offline. A running cluster would
 * go on trying to use accounts we had removed, and its krbkeys would
 * try to put back what we had deleted. So the edge does none of the
 * work and we do all of it here. Every step tolerates having been done
 * already, so a delete that stopped part way can be run again. */
export class ClusterDelete {
    constructor (opts) {
        this.fplus      = opts.fplus;
        this.clusters   = opts.clusters;
        this.enrolment  = opts.enrolment;
        this.realm      = opts.realm;

        /* The cluster is offline, so its krbkeys will not remove a
         * node's account; do it at once. The cluster's repo goes as a
         * whole, so leave the nodes' secrets in it. */
        this.node_delete = opts.node_delete ?? new NodeDelete({
            ...opts, wait: 0, secrets: false,
        });

        this.log = this.fplus.debug.bound("cluster-delete");
        /* The deletes we have run since we started, by cluster:
         * { state, step, error }. A delete that succeeds removes the
         * cluster, so only running and failed ones are kept. They are
         * not saved: after a restart a failed delete is offered again
         * as a plain Delete. */
        this.jobs = new Map();
    }

    /* What deleting a cluster would remove. Returns null if the object
     * is not an edge cluster.
     *
     * Read the ConfigDB without its cache, as the delete works from
     * this plan. */
    async plan (cluster) {
        const cdb = this.fplus.ConfigDB;
        const fresh = { cache: "no-cache" };
        const get = (app, obj) => cdb.get_config(app, obj, fresh);
        const search = (app, query) => cdb.search({ app, query, ...fresh });

        const reg = await get(App.Registration, cluster);
        if (reg?.class != Edge.Class.Cluster) return null;

        const config = await get(Edge.App.Cluster, cluster);
        const status = await this.clusters.cluster_status(cluster);
        const info = await get(App.Info, cluster);
        /* The principals are named from the config name, which can
         * differ from Info. A delete that stopped after removing the
         * config has already done everything that needs the name. */
        const name = status?.spec?.name ?? config?.name;

        const in_cluster = await search(App.EdgeAgentDeployment, { cluster });
        const deployed = await Promise.all(in_cluster.map(async uuid => ({
            uuid,
            name:   (await get(App.Info, uuid))?.name ?? uuid,
            node:   (await get(App.Registration, uuid))?.class == Class.EdgeAgent,
        })));
        const nodes = deployed.filter(d => d.node)
            .map(({ uuid, name }) => ({ uuid, name }));
        const deployments = deployed.filter(d => !d.node)
            .map(({ uuid, name }) => ({ uuid, name }));

        const accounts = {};
        for (const acc of OWN_ACCOUNTS)
            accounts[acc] = status?.[acc]?.uuid ?? null;
        for (const acc of EDGE_ACCOUNTS)
            accounts[acc] = name
                ? await this.find_account(this.principal(acc, name))
                : null;

        const online = await this.online_devices(
            [accounts.monitor, ...nodes.map(n => n.uuid)]);

        return {
            cluster,
            name:       info?.name ?? name ?? cluster,
            principal_name: name ?? null,
            configured: !!config,
            set_up:     !!status?.spec,
            online,
            nodes, deployments, accounts,
        };
    }

    principal (account, name) {
        return `op1${account}/${name}@${this.realm}`;
    }

    async find_account (principal) {
        return await this.fplus.Auth.resolve_identity("kerberos", principal)
            .catch(e => { svc_catch(403, 404)(e); return null; })
            ?? null;
    }

    /* Which of these Sparkplug nodes the Directory says are online.
     * The cluster's monitor publishes as long as the cluster runs, and
     * so do its edge agents. */
    async online_devices (uuids) {
        const dir = this.fplus.Directory;
        const online = [];
        for (const uuid of uuids) {
            if (!uuid) continue;
            const info = await dir.get_device_info(uuid)
                .catch(e => { svc_catch(403, 404)(e); return null; });
            if (info?.online) online.push(uuid);
        }
        return online;
    }

    /* The delete of this cluster that is running or has failed, if
     * any: { state: "running" | "failed", step, error }. */
    job (cluster) {
        return this.jobs.get(cluster) ?? null;
    }

    /* Record which step a delete has reached, for the Admin UI. */
    step (cluster, step) {
        this.log("Delete %s: %s", cluster, step);
        this.jobs.set(cluster, { state: "running", step, error: null });
    }

    /* Start deleting a cluster. Returns at once; the work goes on in
     * the background, and `job` says how it is going. */
    start (plan, who) {
        const { cluster } = plan;
        if (this.job(cluster)?.state == "running") return;
        this.log("%s asked to delete cluster %s (%s)",
            who, plan.name, cluster);
        this.step(cluster, "Starting");
        this.run(plan)
            .then(() => {
                this.jobs.delete(cluster);
                this.log("Deleted cluster %s (%s)", plan.name, cluster);
            })
            .catch(e => {
                const step = this.job(cluster)?.step;
                this.jobs.set(cluster, {
                    state: "failed", step, error: e.message ?? String(e),
                });
                this.log("Deleting cluster %s failed at %s: %s",
                    cluster, step, e);
            });
    }

    async run (plan) {
        const { cluster } = plan;
        const cdb = this.fplus.ConfigDB;
        const name = plan.principal_name;

        /* Stop anyone joining the cluster while we take it apart. */
        this.step(cluster, "Revoking enrolment");
        if (name) await this.enrolment.revoke(name);

        /* The nodes and deployments go first, while the cluster still
         * says which they are. */
        this.step(cluster, "Removing nodes and deployments");
        for (const { uuid } of plan.nodes) {
            const node = await this.node_delete.plan(cluster, uuid);
            if (!node) continue;
            this.log("Removing node %s", uuid);
            await this.node_delete.run(node);
        }
        for (const { uuid } of plan.deployments)
            await this.remove_deployment(uuid);

        /* Everything that needs the cluster's name goes before its
         * config. */
        this.step(cluster, "Removing accounts");
        for (const acc of EDGE_ACCOUNTS)
            await this.remove_account(acc, plan.accounts[acc]);
        if (name) await this.enrolment.delete_cluster_principals(name);

        this.step(cluster, "Removing configuration");
        await this.remove_config(plan);

        this.step(cluster, "Removing repository");
        await this.remove_repo(cluster);

        this.step(cluster, "Removing permissions");
        await this.remove_grants(cluster);

        this.step(cluster, "Removing cluster");
        await cdb.delete_object(cluster).catch(svc_catch(404));
    }

    /* A deployment which is not a node: a UNS bridge, say. Removing
     * its deployment entry would make edge-sync remove the HelmRelease,
     * but the cluster is offline, so the object goes too. */
    async remove_deployment (uuid) {
        const cdb = this.fplus.ConfigDB;
        this.log("Removing deployment %s", uuid);
        await cdb.delete_config(App.EdgeAgentDeployment, uuid)
            .catch(svc_catch(404));
        await this.remove_grants(uuid);
        await cdb.delete_object(uuid).catch(svc_catch(404));
    }

    /* Remove the flux and krbkeys accounts, then the cluster's config,
     * then run the cluster operator's Delete action, which removes the
     * repo config, the Sparkplug group and the setup status.
     *
     * The setup status is the only record of which accounts are the
     * cluster's, so they go first: a delete that stops here and is run
     * again still finds them. Once the config has gone the operator may
     * run its Delete action at any time and clear the status.
     *
     * We run the action here rather than wait for the operator to see
     * the config go: its change notifications can stop arriving, and
     * then a delete would wait for nothing. Every step of the action
     * tolerates having been done already. A cluster that was never set
     * up has no status and there is nothing to run. */
    async remove_config (plan) {
        const { cluster } = plan;
        const cdb = this.fplus.ConfigDB;

        for (const acc of OWN_ACCOUNTS)
            await this.remove_account(acc, plan.accounts[acc]);

        this.log("Removing the config of %s", cluster);
        await cdb.delete_config(Edge.App.Cluster, cluster)
            .catch(svc_catch(404));

        await this.clusters.remove(cluster);

        /* A cluster with no status can still have these. */
        await cdb.delete_config(UUIDs.App.SparkplugAddress, cluster)
            .catch(svc_catch(404));
        await cdb.delete_config(Git.App.Config, cluster)
            .catch(svc_catch(404));
    }

    /* One of the cluster's Kerberos accounts: its grants, identity,
     * Sparkplug address and object. The cluster operator has done most
     * of this for flux and krbkeys, but only marks their objects
     * deleted. */
    async remove_account (account, uuid) {
        if (!uuid) return;
        const { Auth, ConfigDB } = this.fplus;

        this.log("Removing %s account %s", account, uuid);
        await this.remove_grants(uuid);
        await Auth.delete_identity(uuid, "kerberos")
            .catch(svc_catch(404));
        await ConfigDB.delete_config(App.SparkplugAddress, uuid)
            .catch(svc_catch(404));
        await ConfigDB.delete_object(uuid).catch(svc_catch(404));
    }

    /* The repo's files, sealed secrets with them. The cluster operator
     * removed the repo config, which stops the Git service serving it,
     * but the files stay on disk until we ask. */
    async remove_repo (cluster) {
        const [st] = await this.fplus.Git.fetch({
            method:     "DELETE",
            url:        `v1/storage/${cluster}`,
        });
        if (st == 204 || st == 404) return;
        /* This message is shown on the cluster's page. */
        throw new Error(st
            ? `The Git service refused to remove the repository (${st})`
            : "The Git service did not answer");
    }

    /* Grants for the object, or on it. This service may not be allowed
     * to see or remove some of them, and that must not stop the
     * delete. */
    async remove_grants (uuid) {
        const auth = this.fplus.Auth;
        const find = pattern => auth.find_grants(pattern)
            .catch(e => { svc_catch(403)(e); return []; });
        const grants = [
            ...await find({ principal: uuid }),
            ...await find({ target: uuid }),
        ];
        for (const grant of new Set(grants)) {
            this.log("Removing grant %s", grant);
            await auth.delete_grant(grant).catch(svc_catch(403, 404));
        }
    }
}

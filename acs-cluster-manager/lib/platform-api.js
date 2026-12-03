/*
 * ACS Cluster Manager
 * Edge cluster status from edge-sync, and platform settings
 * Copyright 2026 University of Sheffield AMRC
 */

import { ServiceError } from "@amrc-factoryplus/service-client";

import { Edge } from "./uuids.js";

/* The parts of a cluster's status edge-sync may write. */
const STATUS_KEYS = new Set(["hosts", "upgrade_controller", "kubeseal_cert",
    "pull", "flux", "upgrade", "reported"]);

/* The platform settings a client may replace with PUT. Hold, resume
 * and approve have their own routes, which say who did them. ConfigDB
 * checks the values against the app's schema. */
const SETTINGS_KEYS = new Set(["mode", "ring", "window"]);

const plain_object = v => v != null && typeof v == "object" && !Array.isArray(v);

export class PlatformAPI {
    constructor (opts) {
        this.fplus      = opts.fplus;
        this.clusters   = opts.clusters;
        this.realm      = opts.realm;
        this.steps      = opts.steps;
        this.release    = opts.release;

        this.log = this.fplus.debug.bound("platform");
        this.cdb = this.fplus.ConfigDB;
        /* Each cluster's sync account, by principal name. An account
         * can be remade when a cluster is rebuilt, so a mismatch looks
         * it up again. */
        this.sync_accounts = new Map();
    }

    async lookup_sync (name) {
        const upn = `op1sync/${name}@${this.realm}`;
        const uuid = await this.fplus.Auth.resolve_identity("kerberos", upn)
            .catch(e => { ServiceError.check(403, 404)(e); return null; });
        if (uuid) this.sync_accounts.set(name, uuid);
        else this.sync_accounts.delete(name);
        return uuid;
    }

    /* Whether a principal is the cluster's own edge-sync account.
     * ConfigDB can only grant writes per app, so it can't stop one
     * cluster writing another's status; this check does. */
    async is_cluster_sync (principal, cluster) {
        const status = await this.clusters.cluster_status(cluster);
        const name = status?.spec?.name;
        if (!name) return false;

        const who = await this.fplus.Auth.resolve_principal(principal)
            .catch(() => null);
        if (!who) return false;

        if (this.sync_accounts.get(name) == who) return true;
        return await this.lookup_sync(name) == who;
    }

    /* Edge-sync sends its cluster's status here as a merge patch. */
    async edge_status (req, res) {
        const { cluster } = req.params;
        if (!await this.is_cluster_sync(req.auth, cluster)) {
            this.log("Refusing status for %s from %s", cluster, req.auth);
            return res.status(403).end();
        }

        const patch = req.body;
        if (!plain_object(patch)
                || !Object.keys(patch).every(k => STATUS_KEYS.has(k)))
            return res.status(422).end();

        const app = Edge.App.EdgeStatus;
        await this.cdb.patch_config(app, cluster, "merge", patch)
            .catch(e => {
                ServiceError.check(404)(e);
                return this.cdb.put_config(app, cluster, patch);
            });
        return res.status(204).end();
    }

    can_manage (principal, cluster) {
        return this.fplus.Auth.check_acl(
            principal, Edge.Perm.ManagePlatform, cluster, true);
    }

    /* A cluster's platform settings and state, and whether the client
     * may change the settings. Anyone with Manage clusters or Manage
     * edge cluster platform on the cluster may ask. */
    async get_platform (req, res) {
        const { cluster } = req.params;
        const manage = await this.can_manage(req.auth, cluster);
        const view = manage || await this.fplus.Auth.check_acl(
            req.auth, Edge.Perm.Clusters, cluster, true);
        if (!view) return res.status(403).end();

        const get = app => this.cdb.get_config(app, cluster,
            { cache: "no-cache" });
        const [settings, state] = await Promise.all([
            get(Edge.App.Platform), get(Edge.App.PlatformState)]);
        return res.status(200).json({
            settings:   settings ?? {},
            state:      state ?? {},
            manage,
        });
    }

    /* Every cluster the client may see, with its hosts' versions, its
     * settings and its state, and this release's pin, the next ACS
     * release and the central cluster, for the Platform Manager page.
     * A client sees a cluster if it has Manage clusters or Manage edge
     * cluster platform on it. */
    async list_platform (req, res) {
        const { settings, status, states } = this.steps?.latest ?? {};
        const ladder = this.steps?.ladder;
        const check = perm => uuid => this.fplus.Auth.check_acl(
            req.auth, perm, uuid, true);
        const manage = check(Edge.Perm.ManagePlatform);
        const view = check(Edge.Perm.Clusters);

        const clusters = [];
        const all = [];
        for (const [uuid, st] of status ?? []) {
            const state = states?.get(uuid) ?? {};
            all.push({ uuid, status: st, state });
            const may_manage = await manage(uuid);
            if (!may_manage && !await view(uuid)) continue;
            clusters.push({
                uuid,
                hosts:      (st?.hosts ?? []).map(h => ({
                    hostname:       h.hostname,
                    k8s_version:    h.k8s_version,
                    control_plane:  h.control_plane,
                    ready:          h.ready,
                })),
                flux:       { version: st?.flux?.version ?? null },
                upgrade_controller: st?.upgrade_controller === true,
                settings:   settings?.get(uuid) ?? {},
                state,
                manage:     may_manage,
                reported:   st?.reported ?? null,
            });
        }

        const { release, central } = this.release?.view(ladder, all)
            ?? { release: null, central: null };
        return res.status(200).json({
            pin:    ladder ? { ...ladder.pin, release: this.release?.running ?? null }
                : null,
            release, central, clusters,
        });
    }

    async settings_of (cluster) {
        return await this.cdb.get_config(Edge.App.Platform, cluster,
            { cache: "no-cache" }) ?? {};
    }

    async write_settings (req, res, cluster, settings) {
        const status = await this.clusters.cluster_status(cluster);
        if (!status?.spec) return res.status(404).end();
        try {
            await this.cdb.put_config(Edge.App.Platform, cluster, settings);
        }
        catch (e) {
            /* ConfigDB refuses settings that don't fit the schema. */
            ServiceError.check(400, 422)(e);
            return res.status(422).end();
        }
        return res.status(204).end();
    }

    /* Replace a cluster's mode, ring and window. A hold, an approval
     * and a resume stay as they are. */
    async put_platform (req, res) {
        const { cluster } = req.params;
        if (!await this.can_manage(req.auth, cluster))
            return res.status(403).end();

        const body = req.body;
        if (!plain_object(body)
                || !Object.keys(body).every(k => SETTINGS_KEYS.has(k)))
            return res.status(422).end();

        const { mode: _m, ring: _r, window: _w, ...keep } =
            await this.settings_of(cluster);
        this.log("%s set %s's platform settings to %o", req.auth, cluster, body);
        return this.write_settings(req, res, cluster, { ...keep, ...body });
    }

    /* Stop new steps on a cluster. A step already under way finishes. */
    async hold (req, res) {
        const { cluster } = req.params;
        if (!await this.can_manage(req.auth, cluster))
            return res.status(403).end();
        const reason = req.body?.reason;
        if (typeof reason != "string" || !reason.trim())
            return res.status(422).end();

        const settings = await this.settings_of(cluster);
        this.log("%s held %s: %s", req.auth, cluster, reason);
        return this.write_settings(req, res, cluster, { ...settings,
            hold: { reason: reason.trim(), by: req.auth,
                at: new Date().toISOString() } });
    }

    /* Clear a hold, and a failed step, so the cluster carries on. */
    async resume (req, res) {
        const { cluster } = req.params;
        if (!await this.can_manage(req.auth, cluster))
            return res.status(403).end();

        const { hold: _h, ...settings } = await this.settings_of(cluster);
        this.log("%s resumed %s", req.auth, cluster);
        return this.write_settings(req, res, cluster, { ...settings,
            resumed: { by: req.auth, at: new Date().toISOString() } });
    }

    /* Approve the step a cluster in approve mode is waiting for. */
    async approve (req, res) {
        const { cluster } = req.params;
        if (!await this.can_manage(req.auth, cluster))
            return res.status(403).end();
        const step = req.body?.step;
        if (typeof step != "string") return res.status(422).end();

        const state = await this.cdb.get_config(Edge.App.PlatformState,
            cluster, { cache: "no-cache" });
        if (state?.status != "waiting-approval" || state.step?.id != step)
            return res.status(409).end();

        const settings = await this.settings_of(cluster);
        this.log("%s approved %s on %s", req.auth, step, cluster);
        return this.write_settings(req, res, cluster, { ...settings,
            approved: { step, by: req.auth, at: new Date().toISOString() } });
    }
}

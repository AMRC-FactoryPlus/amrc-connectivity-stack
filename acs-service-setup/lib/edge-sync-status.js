/*
 * ACS service setup
 * Stop edge-sync writing cluster status directly
 * Copyright 2026 University of Sheffield AMRC
 */

import { ServiceError, UUIDs } from "@amrc-factoryplus/service-client";

import { Clusters } from "./uuids.js";

/* Edge-sync used to write its cluster's status straight to ConfigDB.
 * ConfigDB grants writes per app, not per object, so that grant let
 * any cluster's edge-sync write every cluster's status, including the
 * kubeseal certificate other clusters' secrets are sealed with and the
 * hosts the Cluster Manager upgrades from. Edge-sync now sends its
 * status through the Cluster Manager, which checks it comes from the
 * cluster's own sync account. The dumps no longer make the grant, but
 * they don't remove grants, so remove it here. Safe to repeat. */
export async function remove_edge_sync_status_write (fplus, local) {
    const role = local?.Role?.EdgeSync;
    if (!role) return;

    const auth = fplus.Auth;
    const log = fplus.debug.bound("fixup");

    const grants = await auth.find_grants({
        principal:  role,
        permission: UUIDs.Permission.ConfigDB.WriteConfig,
        target:     Clusters.App.EdgeStatus,
    }) ?? [];
    for (const g of grants) {
        log("Deleting edge-sync's direct status write grant %s", g);
        await auth.delete_grant(g).catch(ServiceError.check(404));
    }
}

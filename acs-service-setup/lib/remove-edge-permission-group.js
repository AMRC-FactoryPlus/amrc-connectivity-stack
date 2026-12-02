/*
 * ACS service setup
 * Remove the unused Edge-managed permissions group
 * Copyright 2026 University of Sheffield AMRC
 */

import { ServiceError } from "@amrc-factoryplus/service-client";

import { Edge } from "./uuids.js";

/* The Edge-managed permissions group was made for permissions edge
 * clusters would manage, but nothing ever used it: it has no members,
 * so a grant of it grants nothing. edge.yaml no longer creates it,
 * and clusters.yaml no longer grants ManageACL on it. Remove every
 * grant of it or on it, empty it in case a site filled it, and delete
 * it. Deleting the object does not remove Auth grants, so they
 * go first. Every step is safe to repeat, and does nothing once the
 * group has gone. */
export async function remove_edge_permission_group (fplus) {
    const auth = fplus.Auth;
    const cdb = fplus.ConfigDB;
    const log = fplus.debug.bound("fixup");
    const group = Edge.Group.EdgePermission;

    const grants = [
        ...await auth.find_grants({ permission: group }) ?? [],
        ...await auth.find_grants({ target: group }) ?? [],
    ];
    for (const g of new Set(grants)) {
        log("Deleting Edge-managed permissions grant %s", g);
        await auth.delete_grant(g).catch(ServiceError.check(404));
    }

    const members = await cdb.class_direct_members(group)
        .catch(ServiceError.check(404));
    if (members == undefined) return;
    for (const m of members) {
        log("Removing %s from Edge-managed permissions", m);
        await cdb.class_remove_member(group, m);
    }
    const subs = await cdb.class_direct_subclasses(group)
        .catch(ServiceError.check(404)) ?? [];
    for (const c of subs) {
        log("Removing subclass %s from Edge-managed permissions", c);
        await cdb.class_remove_subclass(group, c);
    }

    log("Deleting the Edge-managed permissions group");
    await cdb.delete_object(group).catch(ServiceError.check(404));
}

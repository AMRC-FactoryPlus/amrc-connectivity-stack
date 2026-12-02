/*
 * ACS Cluster Manager
 * Tests for the cluster operator's Delete action
 * Copyright 2026 University of Sheffield AMRC
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { UUIDs, ServiceError } from "@amrc-factoryplus/service-client";

import { Delete } from "../lib/actions.js";

const CLUSTER = "c0000000-0000-4000-8000-000000000001";
const FLUX = "f0000000-0000-4000-8000-000000000001";
const KRBKEYS = "f0000000-0000-4000-8000-000000000002";
const FLUX_GROUP = "e0000000-0000-4000-8000-000000000001";
const KK_GROUP = "e0000000-0000-4000-8000-000000000002";

/* `gone` lists the accounts a cluster delete has already removed.
 * ConfigDB refuses to change the memberships of an object which no
 * longer exists, as it does for real. */
function world (gone = []) {
    const objects = new Set([FLUX, KRBKEYS].filter(u => !gone.includes(u)));
    const calls = [];
    const updates = [];
    const fplus = {
        debug: { bound: () => () => {} },
        Auth: {
            find_grants: async () => [],
            delete_grant: async () => {},
            delete_identity: async uuid => calls.push(["identity", uuid]),
        },
        ConfigDB: {
            get_config: async (app, obj) =>
                app == UUIDs.App.Registration && objects.has(obj)
                    ? { uuid: obj } : undefined,
            class_remove_member: async (klass, obj) => {
                if (!objects.has(obj))
                    throw new ServiceError(null, "Removing member failed", 403);
                calls.push(["member", obj]);
            },
            mark_object_deleted: async obj => calls.push(["deleted", obj]),
            delete_config: async () => {},
        },
    };
    const op = {
        fplus,
        config: { group: {
            flux: { uuid: FLUX_GROUP }, krbkeys: { uuid: KK_GROUP },
        } },
        status_updates: { next: u => updates.push(u) },
    };
    const status = { spec: { name: "line1" },
        flux: { uuid: FLUX, done: true }, krbkeys: { uuid: KRBKEYS, done: true } };
    return { action: new Delete(op, CLUSTER, undefined, status), calls, updates };
}

describe("the Delete action", () => {
    test("removes the cluster's accounts", async () => {
        const { action, calls, updates } = world();
        await action.apply();
        assert.deepEqual(calls.filter(c => c[0] == "member").map(c => c[1]),
            [FLUX, KRBKEYS]);
        assert.deepEqual(updates.at(-1), [CLUSTER, null]);
    });

    test("skips accounts a cluster delete has already removed", async () => {
        const { action, calls, updates } = world([FLUX, KRBKEYS]);
        await action.apply();
        assert.deepEqual(calls, []);
        assert.deepEqual(updates.at(-1), [CLUSTER, null],
            "the status still goes");
    });
});

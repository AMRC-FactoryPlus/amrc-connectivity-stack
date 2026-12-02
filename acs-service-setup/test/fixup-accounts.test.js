/*
 * ACS service setup
 * Tests for resetting the owners of edge accounts
 * Copyright 2026 University of Sheffield AMRC
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { ServiceError } from "@amrc-factoryplus/service-client";

import { FixupAccounts } from "../lib/fixups.js";
import { Auth, Clusters } from "../lib/uuids.js";

const CLMGR = "c1000000-0000-4000-8000-000000000001";
const FLUX_ROLE = "f1000000-0000-4000-8000-000000000001";
const KK_ROLE = "f2000000-0000-4000-8000-000000000001";
const KK = "a1000000-0000-4000-8000-000000000001";
const SYNC = "a2000000-0000-4000-8000-000000000001";
/* A krbkeys account a cluster delete left behind without its
 * identity. */
const LOST = "a3000000-0000-4000-8000-000000000001";

function fakes () {
    const identities = new Map([
        [KK, "op1krbkeys/line1@REALM"],
        [SYNC, "op1sync/line1@REALM"],
    ]);
    const classes = new Map([
        [Clusters.Requirement.ServiceAccount, [CLMGR]],
        [Auth.Class.EdgeService, [KK, SYNC, LOST]],
        [FLUX_ROLE, []],
        [KK_ROLE, [KK, LOST]],
    ]);
    const owners = new Map();
    const fplus = {
        debug: { bound: () => () => {} },
        Auth: {
            get_identity: async (uuid, kind) => {
                assert.equal(kind, "kerberos");
                if (!identities.has(uuid))
                    throw new ServiceError(null, "not found", 404);
                return identities.get(uuid);
            },
        },
        ConfigDB: {
            class_members: async c => classes.get(c) ?? [],
            patch_config: async (app, obj, type, { owner }) =>
                owners.set(obj, owner),
        },
    };
    const local = { Role: { EdgeFlux: FLUX_ROLE, EdgeKrbkeys: KK_ROLE } };
    return { fixup: new FixupAccounts(fplus, local), owners };
}

describe("edge account owners", () => {
    test("gives each account its owner", async () => {
        const { fixup, owners } = fakes();
        await fixup.edge_accounts();
        assert.equal(owners.get(KK), CLMGR);
        assert.equal(owners.get(SYNC), KK);
    });

    test("does not stop at an account with no identity", async () => {
        const { fixup, owners } = fakes();
        await fixup.edge_accounts();
        assert.equal(owners.get(LOST), CLMGR,
            "the Cluster Manager still owns it, as it did");
    });
});

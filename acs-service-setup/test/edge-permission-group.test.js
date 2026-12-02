/*
 * ACS service setup
 * Tests for removing the Edge-managed permissions group
 * Copyright 2026 University of Sheffield AMRC
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { ServiceError } from "@amrc-factoryplus/service-client";

import { DumpLoader } from "../lib/dumps.js";
import { remove_edge_permission_group } from "../lib/remove-edge-permission-group.js";
import { Edge } from "../lib/uuids.js";

const GROUP = Edge.Group.EdgePermission;
const PERM = "5f2c9a1e-8b7d-4c3a-9e6f-1a2b3c4d5e6f";
const SUB = "8d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f4a";
const OTHER = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const not_found = () => new ServiceError(null, "not found", 404);

/* Just the Auth and ConfigDB calls the fixup makes. `exists` false is
 * a cluster where the group has already gone: ConfigDB answers 404. */
function fakes ({ exists = true } = {}) {
    const grants = new Map([
        /* A grant of the group, and a grant on it, as clusters.yaml
         * made for Edge krbkeys. */
        ["g1", { principal: OTHER, permission: GROUP, target: OTHER }],
        ["g2", { principal: OTHER, permission: PERM, target: GROUP }],
        ["g3", { principal: OTHER, permission: PERM, target: OTHER }],
    ]);
    const members = new Set(exists ? [PERM] : []);
    const subs = new Set(exists ? [SUB] : []);
    const calls = [];
    let present = exists;

    const fplus = {
        debug: { bound: () => () => {} },
        Auth: {
            find_grants: async pattern => [...grants]
                .filter(([, g]) => Object.entries(pattern)
                    .every(([k, v]) => g[k] == v))
                .map(([id]) => id),
            delete_grant: async id => {
                calls.push(["delete_grant", id]);
                grants.delete(id);
            },
        },
        ConfigDB: {
            class_direct_members: async k => {
                if (!present) throw not_found();
                return [...members];
            },
            class_direct_subclasses: async k => {
                if (!present) throw not_found();
                return [...subs];
            },
            class_remove_member: async (k, m) => {
                calls.push(["remove_member", k, m]);
                members.delete(m);
            },
            class_remove_subclass: async (k, c) => {
                calls.push(["remove_subclass", k, c]);
                subs.delete(c);
            },
            /* Like ConfigDB, refuse to delete a class with members or
             * subclasses. */
            delete_object: async o => {
                if (!present) throw not_found();
                if (members.size || subs.size)
                    throw new ServiceError(null, "in use", 409);
                calls.push(["delete_object", o]);
                present = false;
            },
        },
    };
    return { fplus, grants, calls };
}

describe("remove_edge_permission_group", () => {
    test("removes grants of and on the group, empties it and deletes it", async () => {
        const { fplus, grants, calls } = fakes();
        await remove_edge_permission_group(fplus);

        assert.deepEqual([...grants.keys()], ["g3"]);
        assert.deepEqual(calls, [
            ["delete_grant", "g1"],
            ["delete_grant", "g2"],
            ["remove_member", GROUP, PERM],
            ["remove_subclass", GROUP, SUB],
            ["delete_object", GROUP],
        ]);
    });

    test("a second run does nothing", async () => {
        const { fplus, calls } = fakes();
        await remove_edge_permission_group(fplus);
        calls.length = 0;
        await remove_edge_permission_group(fplus);

        assert.deepEqual(calls, []);
    });

    test("a cluster where the group has gone keeps only its other grants", async () => {
        const { fplus, grants, calls } = fakes({ exists: false });
        await remove_edge_permission_group(fplus);

        assert.deepEqual([...grants.keys()], ["g3"]);
        assert.deepEqual(calls, [
            ["delete_grant", "g1"],
            ["delete_grant", "g2"],
        ]);
    });
});

describe("dumps", () => {
    /* helm.yaml reads the site's settings; any value will do here. */
    const acs_config = new Proxy({}, { has: () => true, get: () => "x" });
    const loader = new DumpLoader({
        dumps: [], acs_config, local: s => s, log: () => {},
    });
    const dir = new URL("../dumps/", import.meta.url);
    const files = fs.readdirSync(dir).filter(f => f.endsWith(".yaml"));
    const docs = f => loader
        .parse_yaml(fs.readFileSync(new URL(f, dir), "utf8"), f);

    /* The fixup runs before the late dumps load, so a dump that still
     * named the group would bring it back. */
    test("no dump creates the group or grants of or on it", () => {
        const naming = files.filter(f => docs(f).some(d =>
            JSON.stringify(d).includes(GROUP)));
        assert.deepEqual(naming, []);
    });
});

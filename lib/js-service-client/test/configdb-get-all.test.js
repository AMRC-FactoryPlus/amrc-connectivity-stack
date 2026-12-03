/*
 * Factory+ NodeJS Utilities
 * Tests for ConfigDB.get_all_configs
 * Copyright 2026 University of Sheffield AMRC
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { ConfigDB } from "../lib/service/configdb.js";

const APP = "11111111-1111-1111-1111-111111111111";
const OBJ = "22222222-2222-2222-2222-222222222222";

/* A ConfigDB whose fetch answers `status` with `json`. */
function harness (status, json) {
    const cdb = Object.create(ConfigDB.prototype);
    cdb.service = "configdb";
    cdb.fetch = async () => [status, json];
    return cdb;
}

test("get_all_configs returns undefined for an app that does not exist", async () => {
    const cdb = harness(404);
    assert.equal(await cdb.get_all_configs(APP), undefined);
});

test("get_all_configs returns a Map of the app's configs", async () => {
    const cdb = harness(200, [OBJ]);
    cdb.get_config = async () => ({ a: 1 });
    const all = await cdb.get_all_configs(APP);
    assert.deepEqual(all, new Map([[OBJ, { a: 1 }]]));
});
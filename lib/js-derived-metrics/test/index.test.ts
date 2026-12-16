/*
 * ACS Derived Metrics
 * Tests of the library's public interface
 * Copyright 2026 University of Sheffield
 */

import test from "node:test";
import assert from "node:assert/strict";

import * as lib from "../lib/index.js";

test("the engine version is 1", () => {
    assert.equal(lib.ENGINE_VERSION, 1);
});

/*
 * ACS Gateway Depot
 * Tests for which paths gateways may call without credentials.
 * Copyright 2026 University of Sheffield AMRC
 */

import assert           from "node:assert/strict";
import { createRequire } from "node:module";
import { test }         from "node:test";

import { PUBLIC }       from "../lib/routes.js";

/* The same matcher, from the same copy, as service-api's auth check. */
const require = createRequire(import.meta.resolve("@amrc-factoryplus/service-api"));
const { pathToRegexp } = require("path-to-regexp");
const rx = pathToRegexp(PUBLIC);
const is_public = p => rx.test(p);

test("gateways reach the scout, payload and boot paths without credentials", () => {
    for (const p of ["/v1/box/scout", "/v1/payload/k3s-amd64",
            "/v1/payload/depot-stick-amd64.iso",
            "/v1/boot/depot-stick-amd64.iso", "/v1/boot/vmlinuz-amd64",
            "/v1/boot/initrd-amd64", "/v1/boot/cmdline-amd64"])
        assert.ok(is_public(p), p);
});

test("the person routes need credentials", () => {
    for (const p of ["/v1/gateway", "/v1/stick", "/v1/settings",
            "/v1/gateway/abc/approve", "/v1/gateway/abc/update-time", "/v1/cluster"])
        assert.ok(!is_public(p), p);
});

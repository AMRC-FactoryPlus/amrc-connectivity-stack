/*
 * ACS service setup
 * Tests for the MQTT broker permission fingerprint
 * Copyright 2026 University of Sheffield AMRC
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import os from "os";
import path from "path";

import {
    acl_fingerprint, mqtt_acl_fingerprint, write_mqtt_acl_fingerprint,
} from "../lib/mqtt-acl.js";
import { MQTT } from "../lib/uuids.js";

const ReadNode = "046d6603-fa62-4208-9400-65d61f8b1ec4";
const Other = "11111111-1111-4111-8111-111111111111";
const Node1 = "22222222-2222-4222-8222-222222222222";
const Node2 = "33333333-3333-4333-8333-333333333333";
const Edge = "44444444-4444-4444-8444-444444444444";

const templates = () => new Map([
    [ReadNode, { "spBv1.0/%g/+/%n": "READ", "spBv1.0/%g/+/%n/#": "READ" }],
]);
const acls = () => new Map([
    [Edge, [
        { principal: Edge, permission: ReadNode, target: Node1 },
        { principal: Edge, permission: Other, target: Node1 },
    ]],
    [Node2, []],
]);

test("the same permissions give the same fingerprint", () => {
    assert.equal(acl_fingerprint(templates(), acls()),
        acl_fingerprint(templates(), acls()));
});

test("the order of principals, entries and template keys does not matter", () => {
    const t = new Map([
        [ReadNode, { "spBv1.0/%g/+/%n/#": "READ", "spBv1.0/%g/+/%n": "READ" }],
    ]);
    const a = new Map([
        [Node2, []],
        [Edge, [...acls().get(Edge)].reverse()],
    ]);
    assert.equal(acl_fingerprint(t, a), acl_fingerprint(templates(), acls()));
});

test("permissions without an MQTT template are ignored", () => {
    const a = acls();
    a.get(Edge).push({ principal: Edge, permission: Other, target: Node2 });
    a.set(Node1, [{ principal: Node1, permission: Other, target: Node1 }]);
    assert.equal(acl_fingerprint(templates(), a),
        acl_fingerprint(templates(), acls()));
});

test("a new MQTT grant changes the fingerprint", () => {
    const a = acls();
    a.get(Edge).push({ principal: Edge, permission: ReadNode, target: Node2 });
    assert.notEqual(acl_fingerprint(templates(), a),
        acl_fingerprint(templates(), acls()));
});

test("moving a grant to another principal changes the fingerprint", () => {
    const a = new Map([
        [Edge, [{ principal: Edge, permission: Other, target: Node1 }]],
        [Node2, [{ principal: Node2, permission: ReadNode, target: Node1 }]],
    ]);
    assert.notEqual(acl_fingerprint(templates(), a),
        acl_fingerprint(templates(), acls()));
});

test("a changed template changes the fingerprint", () => {
    const t = templates();
    t.set(ReadNode, { "spBv1.0/%g/+/%n": "READWRITE" });
    assert.notEqual(acl_fingerprint(t, acls()),
        acl_fingerprint(templates(), acls()));
});

test("a new template for a granted permission changes the fingerprint", () => {
    const t = templates();
    t.set(Other, { "spBv1.0/%g/NCMD/%n": "WRITE" });
    assert.notEqual(acl_fingerprint(t, acls()),
        acl_fingerprint(templates(), acls()));
});

/* A service setup stand-in with the two service calls the step makes. */
function fake_ss (opts = {}) {
    const calls = [];
    const ss = {
        log: () => {},
        fplus: {
            ConfigDB: {
                get_all_configs: async app => {
                    calls.push(["configs", app]);
                    return opts.templates === undefined
                        ? templates() : opts.templates;
                },
            },
            Auth: {
                list_principals: async () => [...acls().keys()],
                fetch_auth_acl: async (type, p) => {
                    calls.push(["acl", type, p]);
                    if (opts.fail) throw new Error("Auth down");
                    if (opts.missing == p)
                        throw Object.assign(
                            new Error(`Failed to read ACL for ${p}`),
                            { status: 404 });
                    return acls().get(p);
                },
            },
        },
    };
    return { ss, calls };
}

test("the step reads the templates and every principal's ACL", async () => {
    const { ss, calls } = fake_ss();
    const fp = await mqtt_acl_fingerprint(ss);

    assert.equal(fp, acl_fingerprint(templates(), acls()));
    assert.deepEqual(calls, [
        ["configs", MQTT.App.PermTemplate],
        ["acl", "uuid", Edge],
        ["acl", "uuid", Node2],
    ]);
});

test("the step writes the fingerprint to the file", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mqtt-acl-"));
    const file = path.join(dir, "fp");
    const { ss } = fake_ss();

    await write_mqtt_acl_fingerprint(ss, file);

    assert.equal(await fs.readFile(file, "utf8"),
        acl_fingerprint(templates(), acls()) + "\n");
});

test("a failure writes no file, so the broker is restarted", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mqtt-acl-"));
    const file = path.join(dir, "fp");

    for (const opts of [{ fail: true }, { templates: null }]) {
        const { ss } = fake_ss(opts);
        await write_mqtt_acl_fingerprint(ss, file);
        await assert.rejects(fs.access(file));
    }
});

test("a principal Auth holds no ACL for counts as an empty ACL", async () => {
    /* Node2's ACL is already empty, so a 404 for it changes nothing. */
    const { ss } = fake_ss({ missing: Node2 });
    assert.equal(await mqtt_acl_fingerprint(ss),
        acl_fingerprint(templates(), acls()));
});

test("any other Auth error still writes no file", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mqtt-acl-"));
    const file = path.join(dir, "fp");
    const { ss } = fake_ss({ fail: true, missing: Node2 });

    await write_mqtt_acl_fingerprint(ss, file);
    await assert.rejects(fs.access(file));
});

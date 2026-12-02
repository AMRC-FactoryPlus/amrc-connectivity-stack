/*
 * ACS Gateway Depot
 * Tests for choosing the k3s version a gateway installs, and for the
 * K3s binaries the service carries.
 * Copyright 2026 University of Sheffield AMRC
 */

import assert       from "node:assert/strict";
import crypto       from "node:crypto";
import fs           from "node:fs";
import os           from "node:os";
import path         from "node:path";
import { test }     from "node:test";

import { DepotError }   from "../lib/errors.js";
import { compare_k3s, join_version, parse_k3s }
    from "../lib/k3s.js";
import { Payload }      from "../lib/payload.js";

const debug = { bound: () => () => {} };
const PIN = "v1.35.10+k3s1";
const PREVIOUS = "v1.34.13+k3s1";
const VERSIONS = { K3S_VERSION: PIN, K3S_PREVIOUS: PREVIOUS };

const refused = pattern => e => e instanceof DepotError && e.status == 409
    && pattern.test(e.message);

test("k3s versions parse and compare by their numbers", () => {
    assert.deepEqual(parse_k3s(PIN), [1, 35, 10, 1]);
    assert.equal(parse_k3s("v1.35.10"), null);
    assert.equal(parse_k3s("v1.35.10+rke2r1"), null);
    assert.equal(parse_k3s(undefined), null);
    assert.ok(compare_k3s(PREVIOUS, PIN) < 0);
    assert.ok(compare_k3s("v1.35.9+k3s1", PIN) < 0);
    assert.ok(compare_k3s("v1.35.10+k3s2", PIN) > 0);
    assert.equal(compare_k3s(PIN, PIN), 0);
});

test("a gateway joins at the pin when the control plane runs the pin", () => {
    assert.equal(join_version(PIN, VERSIONS), PIN);
    assert.equal(join_version(` ${PIN}\n`, VERSIONS), PIN);
});

test("a gateway joins at the previous ladder entry when the control plane runs it", () => {
    assert.equal(join_version(PREVIOUS, VERSIONS), PREVIOUS);
});

test("a control plane on any other version is refused with the versions involved", () => {
    for (const old of ["v1.33.9+k3s1", "v1.34.12+k3s1", "v1.35.9+k3s1"]) {
        assert.throws(() => join_version(old, VERSIONS),
            refused(new RegExp(`^Upgrade this cluster first\\. Its control plane runs k3s ${old.replace(/[.+]/g, "\\$&")}, and the Gateway Depot can only join a gateway at k3s v1\\.35\\.10\\+k3s1 or v1\\.34\\.13\\+k3s1\\.$`)));
    }
    assert.throws(() => join_version("v1.36.1+k3s1", VERSIONS),
        refused(/newer than this Gateway Depot's k3s v1\.35\.10\+k3s1\. Upgrade ACS first/));
});

test("a control plane that is not k3s, or does not say, is refused", () => {
    assert.throws(() => join_version("v1.35.10", VERSIONS), refused(/not a k3s version/));
    assert.throws(() => join_version("", VERSIONS), refused(/could not find out/));
    assert.throws(() => join_version(undefined, VERSIONS), refused(/could not find out/));
});

test("without a previous entry only the pin is joined", () => {
    assert.equal(join_version(PIN, { K3S_VERSION: PIN }), PIN);
    assert.throws(() => join_version(PREVIOUS, { K3S_VERSION: PIN }),
        refused(/can only join a gateway at k3s v1\.35\.10\+k3s1\.$/));
});

/* A gateway directory and K3s folder with made-up binaries, and a
 * versions.env holding their checksums. */
function payload_dir (binaries, sums = {}) {
    const top = fs.mkdtempSync(path.join(os.tmpdir(), "depot-k3s-"));
    const gateway_dir = path.join(top, "gateway");
    const k3s_dir = path.join(top, "k3s");
    for (const item of ["sh", "agent", "units"])
        fs.mkdirSync(path.join(gateway_dir, item), { recursive: true });
    fs.writeFileSync(path.join(gateway_dir, "start.sh"), "#!/bin/sh\n");

    const env = [];
    for (const [version, prefix] of [[PIN, "K3S_SHA256"], [PREVIOUS, "K3S_PREVIOUS_SHA256"]]) {
        const content = `k3s ${version}`;
        const sha = crypto.createHash("sha256").update(content).digest("hex");
        env.push(`${prefix}_amd64="${sums[version] ?? sha}"`);
        if (!binaries.includes(version)) continue;
        fs.mkdirSync(path.join(k3s_dir, version), { recursive: true });
        fs.writeFileSync(path.join(k3s_dir, version, "k3s-amd64"), content);
    }
    fs.writeFileSync(path.join(gateway_dir, "versions.env"),
        `K3S_VERSION="${PIN}"\nK3S_PREVIOUS="${PREVIOUS}"\n${env.join("\n")}\n`);
    return { gateway_dir, k3s_dir };
}

test("the service carries the pin and the previous K3s, each checked", () => {
    const payload = new Payload({ fplus: { debug }, ...payload_dir([PIN, PREVIOUS]) }).init();

    assert.equal(payload.k3s_for("amd64").version, PIN);
    assert.equal(payload.k3s_for("amd64", PREVIOUS).version, PREVIOUS);
    assert.match(payload.k3s_for("amd64", PREVIOUS).file, /v1\.34\.13\+k3s1\/k3s-amd64$/);
    assert.deepEqual(payload.k3s_list("amd64").map(k => k.version), [PIN, PREVIOUS]);
    assert.deepEqual(payload.k3s_list("arm64"), []);
    assert.throws(() => payload.k3s_for("amd64", "v1.33.9+k3s1"),
        refused(/no K3s v1\.33\.9\+k3s1 binary for amd64/));
    assert.throws(() => payload.k3s_for("arm64"), refused(/for arm64 gateways/));
});

test("a K3s binary that does not match versions.env stops the service", () => {
    const dirs = payload_dir([PIN, PREVIOUS], { [PREVIOUS]: "0".repeat(64) });
    assert.throws(() => new Payload({ fplus: { debug }, ...dirs }).init(),
        /does not match the checksum/);
});

test("a missing previous binary leaves only the pin", () => {
    const payload = new Payload({ fplus: { debug }, ...payload_dir([PIN]) }).init();
    assert.deepEqual(payload.k3s_list("amd64").map(k => k.version), [PIN]);
    assert.throws(() => payload.k3s_for("amd64", PREVIOUS), refused(/no K3s v1\.34\.13\+k3s1/));
});

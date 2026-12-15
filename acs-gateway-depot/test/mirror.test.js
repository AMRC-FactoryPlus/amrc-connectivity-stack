/*
 * ACS Gateway Depot
 * Tests for serving the Ubuntu packages the depot stick leaves out, and
 * for the installer settings that use them.
 * Copyright 2026 University of Sheffield AMRC
 */

import assert       from "node:assert/strict";
import fs           from "node:fs";
import os           from "node:os";
import path         from "node:path";
import { test }     from "node:test";

import { build_autoinstall }    from "../lib/autoinstall.js";
import { DepotError }           from "../lib/errors.js";
import { Mirror }               from "../lib/mirror.js";

const debug = { bound: () => () => {} };

/* A depot volume with an "image" and an index of two files in it, laid
 * out the way stick/bake.sh writes them. */
function setup () {
    const top = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-test-"));
    const stick = path.join(top, "stick");
    fs.mkdirSync(stick);
    fs.mkdirSync(path.join(top, "cache"));
    const iso = path.join(top, "cache", "ubuntu.iso");
    fs.writeFileSync(iso, "....RELEASE....PACKAGE...");
    const index = (more = {}) => fs.writeFileSync(
        path.join(stick, "mirror-amd64.json"), JSON.stringify({
            iso:        "../cache/ubuntu.iso",
            iso_size:   25,
            codename:   "noble",
            files:      {
                "dists/noble/Release":              [4, 7],
                "pool/main/o/openssh/server.deb":   [15, 7],
            },
            ...more,
        }));
    index();
    return { iso, index, mirror: new Mirror({ fplus: { debug }, dir: stick }) };
}

function read ({ iso, start, size }) {
    return fs.readFileSync(iso).subarray(start, start + size).toString();
}

test("a file is found where the index says it sits in the image", () => {
    const { mirror } = setup();
    assert.deepEqual(mirror.for_arch("amd64"), { codename: "noble" });
    assert.equal(read(mirror.file("amd64", "dists/noble/Release")), "RELEASE");
    assert.equal(read(mirror.file("amd64", "pool/main/o/openssh/server.deb")), "PACKAGE");
});

test("only files in the index are served", () => {
    const { mirror } = setup();
    for (const rel of ["dists/noble/InRelease", "../cache/ubuntu.iso", "__proto__", "toString"])
        assert.throws(() => mirror.file("amd64", rel), DepotError);
});

test("there is no mirror for an architecture with no index, or with no volume", () => {
    const { mirror } = setup();
    assert.equal(mirror.for_arch("arm64"), null);
    assert.equal(mirror.for_arch("../amd64"), null);
    assert.throws(() => mirror.file("arm64", "dists/noble/Release"), DepotError);
    assert.equal(new Mirror({ fplus: { debug } }).for_arch("amd64"), null);
});

test("an index made from a different image is not used", () => {
    const { iso, mirror } = setup();
    fs.appendFileSync(iso, "more");
    assert.equal(mirror.for_arch("amd64"), null);
});

test("a new index is read when it changes", () => {
    const { index, mirror } = setup();
    assert.equal(mirror.for_arch("amd64").codename, "noble");
    /* Make sure the file's modified time moves on. */
    const later = new Date(Date.now() + 5000);
    index({ codename: "resolute" });
    fs.utimesSync(path.join(mirror.dir, "mirror-amd64.json"), later, later);
    assert.equal(mirror.for_arch("amd64").codename, "resolute");
});

function autoinstall (arch, mirror, settings = {}, inventory = {}) {
    return build_autoinstall({
        box:        { id: "box1", password_hash: "$6$x", inventory: { arch, ...inventory } },
        settings:   { admin_user: "fplus", disk: "/dev/sda", ...settings },
        payload:    { archive_sha: "a".repeat(64), k3s_for: () => ({ sha: "b".repeat(64) }) },
        public_url: "https://depot.example",
        mirror,
    }).autoinstall;
}

test("with a mirror the installer takes its packages from us, then gets Ubuntu's sources back", () => {
    const ai = autoinstall("amd64", { codename: "noble" });
    assert.deepEqual(ai.apt["mirror-selection"].primary,
        [{ uri: "https://depot.example/v1/payload/ubuntu/amd64", arches: ["amd64"] }]);
    assert.deepEqual(ai.apt.disable_suites, ["updates", "backports", "security"]);
    assert.equal(ai.apt.fallback, "abort");
    assert.equal(ai.apt.conf, undefined);
    assert.equal(ai.kernel.package, "linux-generic");

    const write = ai["late-commands"].find(c => c.endsWith("/target/etc/apt/sources.list.d/ubuntu.sources"));
    const sources = Buffer.from(write.split(" ")[1], "base64").toString();
    assert.match(sources, /^URIs: http:\/\/archive\.ubuntu\.com\/ubuntu\/$/m);
    assert.match(sources, /^Suites: noble noble-updates noble-backports$/m);
    assert.match(sources, /^URIs: http:\/\/security\.ubuntu\.com\/ubuntu\/$/m);
    assert.match(sources, /^Suites: noble-security$/m);
});

test("with a private CA, apt skips the certificate check for us during the install only", () => {
    const ai = autoinstall("amd64", { codename: "noble" }, { has_ca: true });
    assert.equal(ai.apt.conf, 'Acquire::https::depot.example::Verify-Peer "false";\n');
    assert.ok(ai["late-commands"].includes("rm -f /target/etc/apt/apt.conf.d/94curtin-config"));
});

test("without a mirror the installer uses the packages on the stick", () => {
    const ai = autoinstall("arm64", null);
    assert.deepEqual(ai.apt, { fallback: "offline-install" });
    assert.ok(!ai["late-commands"].some(c => c.includes("ubuntu.sources")));
});

test("a gateway from a USB stick powers off after the install", () => {
    assert.equal(autoinstall("amd64", null).shutdown, "poweroff");
});

test("a gateway started from its own disk reboots after the install", () => {
    assert.equal(autoinstall("amd64", null, {}, { boot_from_disk: true }).shutdown, "reboot");
});

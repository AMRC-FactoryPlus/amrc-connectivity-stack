/*
 * ACS Gateway Depot
 * The files a gateway downloads while it installs: the setup scripts as
 * one archive, and the K3s binaries for its CPU: the release pin, and
 * the version before it for joining a cluster that has not moved yet.
 * Copyright 2026 University of Sheffield AMRC
 */

import crypto               from "node:crypto";
import fs                   from "node:fs";
import os                   from "node:os";
import path                 from "node:path";

import { DepotError }       from "./errors.js";
import { k3s_versions }     from "./k3s.js";
import { tar_gz }           from "./tar.js";

/* What goes in the archive, relative to the gateway directory. */
const CONTENTS = ["start.sh", "sh", "versions.env", "agent", "units"];

function sha256_file (file) {
    const hash = crypto.createHash("sha256");
    hash.update(fs.readFileSync(file));
    return hash.digest("hex");
}

export class Payload {
    constructor (opts) {
        this.gateway_dir = opts.gateway_dir;
        this.k3s_dir = opts.k3s_dir;
        this.log = opts.fplus.debug.bound("payload");
        /* "version arch" -> { version, file, sha } */
        this.k3s = new Map();
    }

    init () {
        for (const item of CONTENTS) {
            if (!fs.existsSync(path.join(this.gateway_dir, item)))
                throw new Error(`Gateway files are incomplete: ${item} is missing from ${this.gateway_dir}`);
        }
        /* The archive is built the same way every time, so a restart
         * gives it the same checksum, and a gateway that was told that
         * checksum before the restart can still fetch it. */
        const archive = tar_gz(this.gateway_dir, CONTENTS);
        this.archive_sha = crypto.createHash("sha256").update(archive).digest("hex");
        this.archive_file = path.join(os.tmpdir(), `gateway-${this.archive_sha}.tar.gz`);
        fs.writeFileSync(this.archive_file, archive);

        this.versions = Object.fromEntries(
            fs.readFileSync(path.join(this.gateway_dir, "versions.env"), "utf8")
                .split("\n")
                .map(l => /^([A-Za-z0-9_]+)="?([^"]*)"?$/.exec(l))
                .filter(Boolean)
                .map(m => [m[1], m[2]]));

        /* Each version's binaries are in a folder named after it. */
        for (const version of k3s_versions(this.versions)) {
            for (const arch of ["amd64", "arm64"]) {
                const file = path.join(this.k3s_dir, version, `k3s-${arch}`);
                if (!fs.existsSync(file)) continue;
                const sha = sha256_file(file);
                if (sha != this.k3s_sha(version, arch))
                    throw new Error(`${file} does not match the checksum in versions.env`);
                this.k3s.set(`${version} ${arch}`, { version, file, sha });
            }
        }
        this.log("Payload ready: scripts %s, K3s %s",
            this.archive_sha.slice(0, 12),
            [...this.k3s.keys()].join(", ") || "none");
        return this;
    }

    archive_path (sha) {
        if (sha != this.archive_sha)
            throw new DepotError(404, "That archive is from an older version of this service. Start the install again.");
        return this.archive_file;
    }

    /* The checksum versions.env gives for a K3s binary. */
    k3s_sha (version, arch) {
        const prefix = version == this.versions.K3S_VERSION ? "K3S_SHA256"
            : version == this.versions.K3S_PREVIOUS ? "K3S_PREVIOUS_SHA256"
            : null;
        return prefix && this.versions[`${prefix}_${arch}`];
    }

    /* The K3s binary for one CPU, at the release pin unless a version
     * is given. */
    k3s_for (arch, version = this.versions.K3S_VERSION) {
        const k3s = this.k3s.get(`${version} ${arch}`);
        if (!k3s) throw new DepotError(409, `This service has no K3s ${version} binary for ${arch} gateways.`);
        return k3s;
    }

    /* Every K3s binary we have for one CPU, the pin first. */
    k3s_list (arch) {
        return k3s_versions(this.versions)
            .map(v => this.k3s.get(`${v} ${arch}`))
            .filter(Boolean);
    }
}

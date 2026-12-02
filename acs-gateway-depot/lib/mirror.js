/*
 * ACS Gateway Depot
 * Serves the Ubuntu image's packages to gateways while they install.
 *
 * The depot stick leaves out the Ubuntu image's package pool, so it fits
 * on a small USB stick. A gateway installs those packages from us
 * instead, as its package mirror. stick/bake.sh keeps the Ubuntu image
 * and writes an index of where each file in its dists/ and pool/
 * directories sits inside it, so we read the files straight out of the
 * image. apt checks them against the image's signed package lists, as
 * it would on any mirror.
 * Copyright 2026 University of Sheffield AMRC
 */

import fs                   from "node:fs";
import path                 from "node:path";

import { DepotError }       from "./errors.js";

export class Mirror {
    constructor (opts) {
        this.dir = opts.dir;
        this.log = opts.fplus.debug.bound("mirror");
        this.cache = new Map();     /* arch -> { mtime, index } */
    }

    /* The index for an architecture, or null if we cannot serve one.
     * bake.sh rewrites the index when the Ubuntu image changes, so read
     * it again when its file changes. */
    index (arch) {
        if (!this.dir || !/^[a-z0-9]+$/.test(arch)) return null;
        const file = path.join(this.dir, `mirror-${arch}.json`);
        let mtime;
        try { mtime = fs.statSync(file).mtimeMs; }
        catch { return null; }

        const hit = this.cache.get(arch);
        if (hit?.mtime == mtime) return hit.index;

        let index;
        try {
            index = JSON.parse(fs.readFileSync(file, "utf8"));
            index.iso = path.resolve(this.dir, index.iso);
            /* The image must still be the one the index was made from. */
            if (fs.statSync(index.iso).size != index.iso_size) {
                this.log("The Ubuntu image for %s has changed since its index was made", arch);
                index = null;
            }
        }
        catch (e) {
            this.log("Cannot read the package mirror index for %s: %s", arch, e.message);
            index = null;
        }
        this.cache.set(arch, { mtime, index });
        return index;
    }

    /* What the installer settings need to know about the mirror for
     * this architecture, or null if there is none. */
    for_arch (arch) {
        const index = this.index(arch);
        return index ? { codename: index.codename } : null;
    }

    /* Where a file sits inside the Ubuntu image. */
    file (arch, rel) {
        const index = this.index(arch);
        if (!index || !Object.hasOwn(index.files, rel))
            throw new DepotError(404, "This service has no such Ubuntu package file.");
        const [start, size] = index.files[rel];
        return { iso: index.iso, start, size };
    }
}

/*
 * AMRC Connectivity Stack Edge Helm charts
 * Write the edge images' content tags into the charts
 * Copyright 2026 University of Sheffield
 */

import fs       from "fs";
import path     from "path";

/* The charts whose values.yaml names ACS images at the release's
 * registry and tag. Keep this in step with the sed in the Dockerfile
 * and with each chart's image helper, which reads the file. */
export const CHARTS = ["edge-agent", "edge-cluster", "opcua-server"];

export const FILE = "content-tags.json";

const REPOSITORY = /^[a-z0-9][a-z0-9._-]*$/;
const TAG = /^src-[0-9a-f]{12}$/;

/** Parse the CONTENT_TAGS that service setup passes: a JSON object
 * from image repository to content tag. Anything that isn't one is
 * logged and dropped, so a bad entry leaves that image on the release
 * tag rather than naming an image that doesn't exist.
 * @returns an object from repository to tag, maybe empty
 */
export function parse_content_tags (json, log) {
    if (!json) return {};

    let tags;
    try {
        tags = JSON.parse(json);
    }
    catch (e) {
        log("Ignoring content tags that aren't JSON: %s", e.message);
        return {};
    }
    if (tags == null || typeof tags != "object" || Array.isArray(tags)) {
        log("Ignoring content tags that aren't an object: %o", tags);
        return {};
    }

    const ok = Object.entries(tags)
        .filter(([repo, tag]) => {
            if (REPOSITORY.test(repo) && TAG.test(tag)) return true;
            log("Ignoring content tag %o for %o", tag, repo);
            return false;
        });
    return Object.fromEntries(ok);
}

/** Write the content tags into each chart that names ACS images. The
 * file records the registry and tag the image build wrote into the
 * charts' values, and a chart only uses a content tag for an image
 * that still has those: one an Edge deployment pins elsewhere keeps
 * its pin. With no tags nothing is written, and the charts use the
 * release tag as before.
 * @returns the tags written
 */
export function write_content_tags (opts) {
    const { dir, registry, tag, log } = opts;
    const tags = parse_content_tags(opts.json, log);

    if (!Object.keys(tags).length) {
        log("No content tags: edge images use the tag %s", tag);
        return tags;
    }

    const content = JSON.stringify({ registry, tag, tags }, null, 2) + "\n";
    for (const chart of CHARTS) {
        const file = path.join(dir, chart, FILE);
        fs.writeFileSync(file, content);
        log("Wrote %d content tags to %s", Object.keys(tags).length, file);
    }
    return tags;
}

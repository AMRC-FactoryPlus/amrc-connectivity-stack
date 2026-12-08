/*
 * AMRC Connectivity Stack Edge Helm charts
 * Tests for writing content tags into the charts
 * Copyright 2026 University of Sheffield
 */

import assert   from "node:assert/strict";
import fs       from "node:fs";
import os       from "node:os";
import path     from "node:path";
import test     from "node:test";

import {
    CHARTS, FILE, parse_content_tags, write_content_tags,
} from "../lib/content-tags.js";

const quiet = () => {};

function charts_dir () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-charts-"));
    for (const chart of [...CHARTS, "ntp-server"])
        fs.mkdirSync(path.join(dir, chart));
    return dir;
}

test("parse keeps repository to content tag entries", () => {
    const tags = parse_content_tags(JSON.stringify({
        "acs-edge":     "src-0123456789ab",
        "edge-modbus":  "src-ba9876543210",
    }), quiet);
    assert.deepEqual(tags, {
        "acs-edge":     "src-0123456789ab",
        "edge-modbus":  "src-ba9876543210",
    });
});

test("parse drops entries that are not content tags", () => {
    const logged = [];
    const tags = parse_content_tags(JSON.stringify({
        "acs-edge":         "src-0123456789ab",
        "edge-modbus":      "v7.2.0",
        "edge-rest":        "src-XYZ",
        "Bad Repo":         "src-0123456789ab",
        "edge-sim":         42,
    }), (...args) => logged.push(args));
    assert.deepEqual(tags, { "acs-edge": "src-0123456789ab" });
    assert.equal(logged.length, 4);
});

test("parse treats nothing, bad JSON and non-objects as no tags", () => {
    for (const json of [undefined, "", "{}", "not json", "[]", "null", "\"src\""])
        assert.deepEqual(parse_content_tags(json, quiet), {}, `${json}`);
});

test("write puts the tags in each chart that names ACS images", () => {
    const dir = charts_dir();
    const tags = { "acs-edge": "src-0123456789ab" };
    write_content_tags({
        dir, registry: "ghcr.io/amrc-factoryplus", tag: "v7.2.0",
        json: JSON.stringify(tags), log: quiet,
    });

    for (const chart of CHARTS) {
        const file = JSON.parse(
            fs.readFileSync(path.join(dir, chart, FILE), "utf8"));
        assert.deepEqual(file, {
            registry:   "ghcr.io/amrc-factoryplus",
            tag:        "v7.2.0",
            tags,
        });
    }
    assert.equal(fs.existsSync(path.join(dir, "ntp-server", FILE)), false);
});

test("write with no tags writes nothing", () => {
    const dir = charts_dir();
    const tags = write_content_tags({
        dir, registry: "ghcr.io/amrc-factoryplus", tag: "v7.2.0",
        json: undefined, log: quiet,
    });
    assert.deepEqual(tags, {});
    for (const chart of CHARTS)
        assert.equal(fs.existsSync(path.join(dir, chart, FILE)), false);
});

test("every chart that gets tags reads them in its image helper", () => {
    const charts = new URL("../charts/", import.meta.url).pathname;
    for (const chart of CHARTS) {
        const helpers = fs.readFileSync(
            path.join(charts, chart, "templates", "_helpers.tpl"), "utf8");
        assert.match(helpers, new RegExp(`Files.Get "${FILE}"`), chart);
    }
});

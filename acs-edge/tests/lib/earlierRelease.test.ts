/*
 * ACS Edge Agent
 * An Edge Agent of the release before form 2, given a form 2 config,
 * starts with no devices
 * Copyright 2026 University of Sheffield
 *
 * Section 10.3 of docs/design/2026-12-01-multiple-connections-design.md:
 * once service-setup has converted the stored configs, an Edge Agent
 * still on the earlier release runs nothing until it is upgraded. It
 * does not fail, and it does not run part of a device.
 */

import fs from "fs";
import path from "path";

import { earlier_run } from "../fixtures/earlier-release/config-path";

const FIXTURES = path.resolve(__dirname,
    "../../../lib/js-service-client/test/fixtures/edge-config");

const pairs = fs.readdirSync(FIXTURES)
    .filter(f => f.endsWith(".json"))
    .sort()
    .map(f => JSON.parse(fs.readFileSync(path.join(FIXTURES, f), "utf8")))
    .filter(f => f.form2 !== null)
    .map(f => [f.description, f] as [string, any]);

const copy = (x: any) => JSON.parse(JSON.stringify(x));

describe("An Edge Agent of the earlier release", () => {
    it.each(pairs)("given the form 2 of '%s', starts no connection and no device", (_, f) => {
        const form2 = f.form2 === "same" ? f.old : f.form2;
        const got = earlier_run(copy(form2));
        expect(got).toEqual({ connections: [], devices: [], notStarted: [] });
    });

    it("ran the same configs in form 1, so the test can tell the two apart", () => {
        const two = pairs.find(([d]) => d.startsWith("Two connections"))![1];
        const got = earlier_run(copy(two.old));
        expect(got.devices).toEqual(["Robot_1", "Cell_1"]);
        expect(got.connections).toEqual(["Controller", "PLC", "Spare"]);
    });
});

/*
 * ACS Derived Metrics
 * The replay command, run against one of the named replay cases
 * Copyright 2026 University of Sheffield
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { compare, main } from "../bin/replay.js";

const CASE = new URL("../../test/replay/connection-down-and-back/", import.meta.url);
const file = (name: string) => fileURLToPath(new URL(name, CASE));
const COMMAND = fileURLToPath(new URL("../bin/replay.js", import.meta.url));

function run (args: string[]) {
    const lines: string[] = [];
    const code = main(args, f => readFileSync(f, "utf8"), l => lines.push(l));
    return { code, lines };
}

describe("the replay command", () => {
    test("reproduces a named case and agrees with its expected results", () => {
        const { code, lines } = run([file("setup.json"), file("events.jsonl"),
            "--expected", file("expected.jsonl")]);
        assert.equal(code, 0);
        assert.equal(lines[lines.length - 1], "the results are as expected");
        /* One line per result, then the verdict. */
        const results = lines.slice(0, -1).map(l => JSON.parse(l));
        assert.equal(results.length, 7);
        assert.deepEqual(results.find(r => r.value === null), {
            at: 1500, t: 1500, metric: "sum", value: null,
            reason: "input a is on connection plc, which is down",
        });
    });

    test("reports each difference and exits 1", () => {
        const expected = readFileSync(file("expected.jsonl"), "utf8").replace('"value": 24', '"value": 25');
        const lines: string[] = [];
        const code = main([file("setup.json"), file("events.jsonl"), "--expected", "x"],
            f => f == "x" ? expected : readFileSync(f, "utf8"), l => lines.push(l));
        assert.equal(code, 1);
        assert.match(lines[lines.length - 2], /^sum result 5: got .*"value":24.*expected .*"value":25/);
        assert.equal(lines[lines.length - 1], "1 differences");
    });

    test("prints its usage for the wrong arguments", () => {
        const { code, lines } = run(["only-one"]);
        assert.equal(code, 2);
        assert.match(lines[0], /^usage: replay/);
    });

    test("compare is empty for equal lists in any key order", () => {
        assert.deepEqual(compare(
            [{ at: 1, t: 1, metric: "m", value: 2 }],
            [{ metric: "m", value: 2, t: 1, at: 1 } as any]), []);
    });

    test("runs as a command", () => {
        const out = execFileSync(process.execPath, [COMMAND, file("setup.json"), file("events.jsonl"),
            "--expected", file("expected.jsonl")], { encoding: "utf8" });
        assert.match(out, /the results are as expected\n$/);
    });
});

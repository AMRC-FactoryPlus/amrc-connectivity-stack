/*
 * ACS Derived Metrics
 * The named replay cases of section 14, and the replay format
 * Copyright 2026 University of Sheffield
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

import { EngineRule } from "../lib/engine.js";
import { parse_events, replay, ReplayOptions, ReplayResult } from "../lib/replay.js";
import { Source } from "../lib/types.js";

/* The cases live in test/replay/<name>/, which the compiled test reads
 * from build/test/. Each has setup.json (the rules, the source of each
 * input, and replay options), events.jsonl and expected.jsonl. */
const CASES = new URL("../../test/replay/", import.meta.url);

interface Setup {
    rules: Record<string, EngineRule>,
    sources?: Record<string, Source>,
    options?: ReplayOptions,
}

function read (name: string, file: string) {
    return readFileSync(new URL(`${name}/${file}`, CASES), "utf8");
}

/* Results of one metric in order. The order of results for different
 * metrics in one delivery does not matter, as they go out in one
 * message. */
function by_metric (rs: ReplayResult[]) {
    const out: Record<string, ReplayResult[]> = {};
    for (const r of rs) (out[r.metric] ??= []).push(r);
    return out;
}

describe("the named replay cases (section 14)", () => {
    const names = readdirSync(CASES, { withFileTypes: true })
        .filter(d => d.isDirectory()).map(d => d.name).sort();

    test("there are eleven", () => assert.equal(names.length, 11));

    for (const name of names) {
        test(name, () => {
            const setup: Setup = JSON.parse(read(name, "setup.json"));
            const got = replay(setup.rules, read(name, "events.jsonl"),
                { ...setup.options, sources: setup.sources });
            const want = parse_events(read(name, "expected.jsonl")) as unknown as ReplayResult[];
            assert.deepEqual(by_metric(got), by_metric(want));
        });
    }
});

describe("the replay format", () => {
    const rules = { s: { rule: { Kind: "Scale", Inputs: { x: { Metric: "x" } }, Scale: 2 }, type: "Double" } };

    test("at defaults to t, and a line of its own ends a batch", () => {
        const got = replay(rules, '{ "t": 5, "input": "x", "value": 1 }\n{ "end_batch": true }\n');
        assert.deepEqual(got, [{ at: 5, t: 5, metric: "s", value: 2 }]);
    });

    test("blank lines and comments are skipped", () => {
        const got = replay(rules, '# a comment\n\n// another\n{ "t": 5, "input": "x", "value": 1 }\n');
        assert.equal(got.length, 1);
    });

    test("a line that is not JSON is reported with its number", () =>
        assert.throws(() => parse_events('{ "t": 1 }\n{ t: 2 }'), /replay line 2 is not JSON/));

    test("an invalid line marks the input invalid at its arrival", () => {
        const got = replay(rules, [
            { t: 0, input: "x", value: 1 }, { end_batch: true },
            { at: 900, invalid: "x", reason: "read failed" }, { end_batch: true },
        ]);
        assert.deepEqual(got[1], { at: 900, t: 900, metric: "s", value: null, reason: "input x is invalid: read failed" });
    });

    test("the engine's own debug lines are skipped, so a captured log replays as it is", () => {
        const got = replay(rules, [
            { t: 0, input: "x", value: 1 }, { end_batch: true },
            { at: 0, calc: "s", value: 2 }, { at: 0, recovered: "s" },
        ]);
        assert.equal(got.length, 1);
    });

    test("a debug log written by the engine replays to the same results", () => {
        const lines: string[] = [];
        const events = [
            { t: 0, input: "x", value: 1 }, { end_batch: true },
            { t: 100, at: 130, input: "x", value: 2 }, { end_batch: true },
        ];
        const first = replay(rules, events, { debug: l => lines.push(l) });
        assert.ok(lines.length > 0);
        assert.deepEqual(replay(rules, lines.join("\n")), first);
    });

    test("a sample of a direct read is named by its input name", () => {
        const direct = { d: { rule: { Kind: "Scale", Inputs: { v: { Address: "40001", Type: "Int16" } } }, type: "Double" } };
        const got = replay(direct, [{ t: 0, input: "v", value: 7 }]);
        assert.deepEqual(got.map(r => r.value), [7]);
    });
});

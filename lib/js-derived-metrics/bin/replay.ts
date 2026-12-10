/*
 * ACS Derived Metrics
 * The replay command: run a captured sequence against a device's rules
 * Copyright 2026 University of Sheffield
 *
 *   npm run replay -- <setup.json> <events.jsonl> [--expected <expected.jsonl>]
 *
 * setup.json holds the rules, the source of each input and the replay
 * options, in the form of the named cases in test/replay. The events
 * are JSON lines in the format of section 14 of the design, such as the
 * Edge Agent's debug log of a device. Every result is printed as one
 * JSON line. With --expected, the results are compared with the lines
 * of that file metric by metric, the differences are printed, and the
 * command exits 1 when there are any.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { EngineRule } from "../lib/engine.js";
import { parse_events, replay, ReplayOptions, ReplayResult } from "../lib/replay.js";
import { canonical_json } from "../lib/sha256.js";
import { Source } from "../lib/types.js";

export interface Setup {
    rules: Record<string, EngineRule>,
    sources?: Record<string, Source>,
    options?: ReplayOptions,
}

const USAGE = "usage: replay <setup.json> <events.jsonl> [--expected <expected.jsonl>]";

/* Each metric's results in order. Results for different metrics in one
 * delivery go out in one message, so their order between metrics does
 * not matter. */
function by_metric (rs: ReplayResult[]) {
    const out: Record<string, ReplayResult[]> = {};
    for (const r of rs) (out[r.metric] ??= []).push(r);
    return out;
}

/* The differences between results and the expected list, one line
 * each. Empty when they agree. */
export function compare (got: ReplayResult[], expected: ReplayResult[]): string[] {
    const out: string[] = [];
    const g = by_metric(got), e = by_metric(expected);
    for (const metric of [...new Set([...Object.keys(e), ...Object.keys(g)])].sort()) {
        const a = g[metric] ?? [], b = e[metric] ?? [];
        for (let i = 0; i < Math.max(a.length, b.length); i++) {
            const x = a[i] === undefined ? "nothing" : canonical_json(a[i]);
            const y = b[i] === undefined ? "nothing" : canonical_json(b[i]);
            if (x != y) out.push(`${metric} result ${i + 1}: got ${x}, expected ${y}`);
        }
    }
    return out;
}

/* Run the command. Returns the exit code. read and write are given so
 * the tests can run it without files or a console. */
export function main (
    args: string[],
    read: (file: string) => string = f => readFileSync(f, "utf8"),
    write: (line: string) => void = l => console.log(l),
): number {
    const files: string[] = [];
    let expected: string | undefined;
    for (let i = 0; i < args.length; i++) {
        if (args[i] == "--expected") expected = args[++i];
        else files.push(args[i]);
    }
    if (files.length != 2 || (args.includes("--expected") && !expected)) {
        write(USAGE);
        return 2;
    }

    const setup = JSON.parse(read(files[0])) as Setup;
    const results = replay(setup.rules, read(files[1]), {
        ...(setup.options ?? {}),
        sources: setup.sources ?? setup.options?.sources,
    });
    for (const r of results) write(JSON.stringify(r));
    if (expected == undefined) return 0;

    const diffs = compare(results, parse_events(read(expected)) as unknown as ReplayResult[]);
    for (const d of diffs) write(d);
    write(diffs.length ? `${diffs.length} differences` : "the results are as expected");
    return diffs.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) == process.argv[1])
    process.exitCode = main(process.argv.slice(2));

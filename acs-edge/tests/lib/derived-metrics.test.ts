/*
 * ACS Edge Agent
 * The derived metrics rule library loads in the agent's tests
 * Copyright 2026 University of Sheffield
 *
 * The library is TypeScript in lib/js-derived-metrics, and jest maps
 * the package to its source. This test fails if that mapping breaks,
 * or if the library uses syntax the agent's TypeScript can't compile.
 */

import * as derived from "@amrc-factoryplus/derived-metrics";

import { ManualClock } from "../support/manual-clock";

describe("the derived metrics library", () => {
    it("reports the engine version the agent publishes", () => {
        expect(derived.ENGINE_VERSION).toBe(1);
    });

    /* The agent's Clock is both the clock and the timers the engine
     * takes, so the agent's tests can drive an engine on ManualClock. */
    it("runs an engine on the agent's ManualClock", () => {
        const clock = new ManualClock(0);
        const results: derived.Result[] = [];
        const engine = new derived.Engine({
            rules: {
                Speed_RPM: {
                    rule: JSON.stringify({
                        Kind: "Scale", Inputs: { x: { Metric: "Speed" } }, Scale: 60,
                        Trigger: { On: "Interval", Every: 1000 },
                    }),
                    type: "Double",
                },
            },
            clock, timers: clock,
            on_results: rs => results.push(...rs),
        });
        engine.sample("Speed", 2.5, 100_000_000n, 100_000_000n);
        expect(engine.end_batch()).toEqual([]);
        clock.advance(2000);
        expect(results.map(r => [r.timestamp, r.value]))
            .toEqual([[1_000_000_000n, 150], [2_000_000_000n, 150]]);
        engine.stop();
    });
});

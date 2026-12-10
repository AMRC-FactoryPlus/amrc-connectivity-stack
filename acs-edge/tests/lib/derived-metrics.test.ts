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
});

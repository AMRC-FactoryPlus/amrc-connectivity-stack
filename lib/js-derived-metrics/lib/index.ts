/*
 * ACS Derived Metrics
 * The library's public interface
 * Copyright 2026 University of Sheffield
 */

/* The version of the rule engine. The Edge Agent publishes it as its
 * Derived_Metrics node metric. */
export const ENGINE_VERSION = 1;

export {
    CONNECTION_DOWN, ms_to_ns, ns_to_ms,
} from "./types.js";
export type {
    Clock, DeviceIssue, Flags, Issue, Result, ResultValue, Source, Timers, Value,
} from "./types.js";

export {
    compile_rule, input_id, is_metric_input, parse_rule, rule_revision,
    KINDS, Limits, STATELESS_KINDS, WINDOW_FUNCTIONS,
} from "./rule.js";
export type {
    CompiledRule, CompileResult, DirectInput, InputContext, InputDef, Kind,
    MetricInput, RuleContext, RuleInput, Trigger,
} from "./rule.js";

export { compile_formula, FUNCTIONS, WORDS } from "./formula.js";
export type { CompiledFormula, FormulaResult } from "./formula.js";

export { base_type, fit_result, Refusal } from "./sparkplug.js";

export { Engine, interval_offset } from "./engine.js";
export type { EngineOptions, EngineRule, RuleSnapshot, SavedSample, Snapshot } from "./engine.js";

export { engine_options, validate_device } from "./device.js";
export type { DeviceCheck, DeviceConnection, DeviceMetric, DeviceSpec } from "./device.js";

export { parse_events, replay } from "./replay.js";
export type { ReplayEvent, ReplayOptions, ReplayResult } from "./replay.js";

export { SimClock } from "./sim-clock.js";

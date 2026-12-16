/*
 * ACS Derived Metrics
 * Check every rule of a device together
 * Copyright 2026 University of Sheffield
 */

import { EngineRule } from "./engine.js";
import {
    compile_rule, CompiledRule, InputContext, input_id, Limits, parse_rule,
    source_warnings, STATELESS_KINDS,
} from "./rule.js";
import { canonical_json } from "./sha256.js";
import { DeviceIssue, Source } from "./types.js";

/* One metric of a device. A metric with derived is derived. Otherwise
 * a metric with value is static. Otherwise it is read, through
 * connection, or through the device's first connection when it names
 * none. */
export interface DeviceMetric {
    type: string,
    derived?: unknown,
    value?: unknown,
    connection?: string | null,
    /* A read metric's preferred source, as one string, if it has one:
     * its connection, address and path. */
    preferred?: string,
}

/* One of the device's connections, by UUID. */
export interface DeviceConnection {
    polled?: boolean,
    poll_interval?: number,
    name?: string,
}

export interface DeviceSpec {
    /* Every metric of the device, by name. */
    metrics: Record<string, DeviceMetric>,
    connections?: Record<string, DeviceConnection>,
    first_connection?: string | null,
}

export interface DeviceCheck {
    problems: DeviceIssue[],
    warnings: DeviceIssue[],
}

/* The Edge Agent's own metrics, and the connection alert metrics,
 * which are not in the origin map and can't be inputs (section 5.2). */
const RESERVED = ["Device Control/", "Alerts/Connection/", "Alerts/Preferred_Source/",
    "Preferred_Source/"];

function kind_of (m: DeviceMetric): "derived" | "static" | "read" {
    if (m.derived !== undefined && m.derived !== null) return "derived";
    if (m.value !== undefined && m.value !== null) return "static";
    return "read";
}

function source_of (spec: DeviceSpec, conn: string | null | undefined, preferred?: string): Source | null {
    const uuid = conn ?? spec.first_connection;
    if (!uuid) return null;
    const c = spec.connections?.[uuid];
    if (!c) return null;
    const src: Source = { connection: uuid, polled: !!c.polled, poll_interval: c.poll_interval, name: c.name };
    if (preferred) src.preferred = preferred;
    return src;
}

interface Resolved {
    rules: Record<string, EngineRule>,
    sources: Record<string, Source>,
    problems: DeviceIssue[],
}

/* Work out each derived metric's context and each input's source. */
function resolve (spec: DeviceSpec): Resolved {
    const rules: Record<string, EngineRule> = {};
    const sources: Record<string, Source> = {};
    const problems: DeviceIssue[] = [];
    const metrics = spec.metrics ?? {};

    for (const name of Object.keys(metrics).sort()) {
        const m = metrics[name];
        if (kind_of(m) != "derived") continue;
        const problem = (field: string, message: string) => problems.push({ metric: name, field, message });

        const parsed = parse_rule(m.derived);
        const inputs: Record<string, InputContext> = {};
        if (parsed.ok && parsed.rule.Inputs && typeof parsed.rule.Inputs == "object") {
            for (const [iname, def] of Object.entries(parsed.rule.Inputs as Record<string, any>)) {
                if (!def || typeof def != "object") continue;
                const field = `Inputs.${iname}`;
                if (typeof def.Metric == "string") {
                    const target = def.Metric as string;
                    if (RESERVED.some(p => target.startsWith(p))) {
                        problem(field, `${target} is one of the Edge Agent's own metrics and can't be an input`);
                        continue;
                    }
                    const tm = metrics[target];
                    if (!tm) {
                        problem(field, `the device has no metric ${target}`);
                        continue;
                    }
                    const tk = kind_of(tm);
                    if (tk == "derived") {
                        problem(field, `${target} is a derived metric, and a rule can't use one`);
                        continue;
                    }
                    const ctx: InputContext = { type: tm.type };
                    if (tk == "static") {
                        ctx.static = true;
                        ctx.value = tm.value;
                    }
                    else {
                        const src = source_of(spec, tm.connection, tm.preferred);
                        if (src) {
                            ctx.source = src;
                            sources[target] = src;
                        }
                    }
                    inputs[iname] = ctx;
                }
                else if (typeof def.Address == "string") {
                    const conn = typeof def.Connection == "string" ? def.Connection : null;
                    if (conn && !spec.connections?.[conn]) {
                        problem(`${field}.Connection`, `the device has no connection ${conn}`);
                        continue;
                    }
                    if (!conn && !spec.first_connection) {
                        problem(field, "the device has no connection for this direct read to use");
                        continue;
                    }
                    const src = source_of(spec, conn);
                    if (src) {
                        inputs[iname] = { source: src };
                        sources[input_id(def)] = src;
                    }
                }
            }
        }
        rules[name] = { rule: m.derived, type: m.type, inputs };
    }
    return { rules, sources, problems };
}

/* The rules and sources to build an Engine with, from the same
 * description of a device that validate_device takes. */
export function engine_options (spec: DeviceSpec) {
    const { rules, sources } = resolve(spec);
    return { rules, sources };
}

/* Check every rule of a device together (section 13.1). A problem
 * stops a save, and a warning does not. */
export function validate_device (spec: DeviceSpec): DeviceCheck {
    const { rules, problems } = resolve(spec);
    const warnings: DeviceIssue[] = [];
    const names = Object.keys(rules);

    if (names.length > Limits.derived)
        problems.push({
            metric: "", field: "",
            message: `the device has ${names.length} derived metrics, and the limit is ${Limits.derived}`,
        });

    const compiled = new Map<string, CompiledRule>();
    const groups = new Map<string, string[]>();
    for (const name of names) {
        const r = rules[name];
        const p = parse_rule(r.rule);
        const group = p.ok && typeof p.rule.Group == "string" ? p.rule.Group : null;
        const res = compile_rule(r.rule, { type: r.type, inputs: r.inputs, grouped: group != null });
        /* A problem already reported for an input is not reported
         * again. */
        const known = new Set(problems.filter(x => x.metric == name).map(x => x.field.split(".").slice(0, 2).join(".")));
        if (res.ok === false)
            for (const i of res.problems)
                if (!known.has(i.field.split(".").slice(0, 2).join(".")))
                    problems.push({ metric: name, ...i });
        for (const w of res.warnings) warnings.push({ metric: name, ...w });
        if (res.ok) compiled.set(name, res.rule);
        if (group) {
            const list = groups.get(group) ?? [];
            list.push(name);
            groups.set(group, list);
        }
    }

    for (const [group, members] of groups) {
        const ok = members.filter(n => compiled.has(n));
        if (!ok.length) continue;
        const lead = compiled.get(ok[0])!;
        const key = canonical_json([lead.trigger, lead.stale_after]);
        for (const n of ok.slice(1)) {
            const r = compiled.get(n)!;
            if (canonical_json([r.trigger, r.stale_after]) != key)
                problems.push({
                    metric: n, field: "Trigger",
                    message: `the members of group ${group} must agree on Trigger and Stale_After, and this one differs from ${ok[0]}`,
                });
        }
        for (const n of ok) {
            const kind = compiled.get(n)!.kind;
            if (!STATELESS_KINDS.includes(kind))
                problems.push({ metric: n, field: "Group", message: "only Scale, Bit, Map and Formula rules may join a group" });
        }
        const inputs = new Map<string, { name: string, source: Source | null }>();
        for (const n of ok)
            for (const i of compiled.get(n)!.inputs)
                if (!i.static) inputs.set(i.id, { name: i.name, source: i.source });
        if (!lead.trigger && inputs.size > 1)
            problems.push({
                metric: ok[0], field: "Trigger",
                message: `group ${group} has more than one input, so its members must have a Trigger`,
            });
        source_warnings({
            warn: (field, message) => warnings.push({ metric: ok[0], field, message: `group ${group}: ${message}` }),
        }, lead.trigger, lead.stale_after, [...inputs.values()]);
    }

    return { problems, warnings };
}

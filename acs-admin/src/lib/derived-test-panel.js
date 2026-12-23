/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The derived metric form's test panel. It runs one metric's rule in
 * the rule library's engine on a simulated clock, against samples typed
 * into the panel, so the results are the ones the Edge Agent would
 * publish for the same samples. Nothing waits on real time.
 */

import {
  Engine, SimClock, engine_options, input_id, ms_to_ns, ns_to_ms,
} from '@amrc-factoryplus/derived-metrics'

import { parseRule, ruleInputs, staticValue } from '@/lib/derived-rules.js'

/** How long the panel runs past the last sample, in milliseconds, so a
 * Wait, an Interval or a window has time to give its result. */
export const RUN_ON = 10000

/**
 * The engine's name for each of a rule's inputs: the metric's name for
 * a metric input, and `input_id` for a direct read.
 *
 * @returns {Map<string, string>} From input name to engine name.
 */
export function engineInputs (rule) {
  return new Map(ruleInputs(rule).map(({ name, input }) => [name, input_id(input)]))
}

/**
 * Run a metric's rule against samples.
 *
 * Samples at the same time are one batch, as one read of several
 * addresses is to the Edge Agent, and each batch ends with end_batch.
 *
 * @param {object} spec The device, from deviceSpec, with the metric's
 *   rule as it is in the form.
 * @param {string} metric The metric's path.
 * @param {{t: number, input: string, value: *}[]} samples Times in ms
 *   from the start of the test. A value typed as text is read by the
 *   input's type, as a number or a Boolean where the type is one.
 * @param {object} [opts]
 * @param {number} [opts.until] The time to run to, in ms. Defaults to
 *   RUN_ON after the last sample.
 * @returns {{results: {at: number, t: number, value: *, reason?: string}[],
 *   nulls: {at: number, reason: string}[], error: string|null}} The
 *   engine publishes a null once, so a rule whose first result is null
 *   has no entry in results. nulls has the reason for each null, with
 *   the time the engine gave it.
 */
export function runTest (spec, metric, samples, { until } = {}) {
  const { rules, sources } = engine_options(spec)
  const own = rules[metric]
  if (!own) return { results: [], nulls: [], error: 'No rule' }
  const rule = parseRule(own.rule)
  const names = engineInputs(rule)
  /* The type of each input, to read typed values by. */
  const types = new Map(ruleInputs(rule).map(({ name, input }) =>
    [name, typeof input.Metric === 'string' ? spec.metrics?.[input.Metric]?.type : input.Type]))

  const clock = new SimClock(0)
  const results = []
  /* The engine logs the reason for every null, published or not. */
  const nulls = []
  const is_null = `test: ${metric} is null: `
  const log = line => {
    if (line.startsWith(is_null))
      nulls.push({ at: ns_to_ms(clock.now_ns()), reason: line.slice(is_null.length) })
  }
  const record = rs => {
    const at = ns_to_ms(clock.now_ns())
    for (const r of rs) {
      if (r.metric !== metric) continue
      const o = { at, t: ns_to_ms(r.timestamp), value: r.value }
      if (r.reason !== undefined) o.reason = r.reason
      results.push(o)
    }
  }

  let engine
  try {
    engine = new Engine({
      rules: { [metric]: own },
      sources,
      clock,
      timers: clock,
      on_results: record,
      name: 'test',
      log,
    })
  }
  catch (e) {
    return { results: [], nulls, error: e?.message ?? String(e) }
  }

  const list = [...(samples ?? [])]
    .filter(s => s && names.has(s.input) && Number.isFinite(Number(s.t)))
    .map(s => ({ ...s, t: Number(s.t) }))
    .sort((a, b) => a.t - b.t)

  try {
    let i = 0
    while (i < list.length) {
      const t = list[i].t
      clock.advance_to(ms_to_ns(t))
      for (; i < list.length && list[i].t === t; i++) {
        const s = list[i]
        engine.sample(names.get(s.input), staticValue(s.value, types.get(s.input)), ms_to_ns(t), ms_to_ns(t))
      }
      record(engine.end_batch())
    }
    const last = list.length ? list[list.length - 1].t : 0
    clock.advance_to(ms_to_ns(until ?? last + RUN_ON))
    record(engine.end_batch())
  }
  catch (e) {
    return { results, nulls, error: e?.message ?? String(e) }
  }
  finally {
    engine.stop()
  }
  return { results, nulls, error: null }
}

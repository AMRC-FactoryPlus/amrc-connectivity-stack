/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The derived metric form's preview panel. Manual runs the rule on
 * values typed into the panel, and Recent data runs it on the inputs'
 * stored history. Both run the rule in the rule library's engine
 * through derived-test-panel.js, so the results are the ones the Edge
 * Agent would publish. Everything here is pure, so the tests drive it
 * without stores.
 */

import { STATELESS_KINDS } from '@amrc-factoryplus/derived-metrics'

import { ruleInputs } from '@/lib/derived-rules.js'
import { runTest } from '@/lib/derived-test-panel.js'

/** Whether a rule's kind keeps no history, so one set of values gives
 * its result. */
export const isStateless = rule => STATELESS_KINDS.includes(rule?.Kind)

/** The Sparkplug type of a rule's input, from its metric or its
 * direct read. */
export function inputType (rule, spec, name) {
  const input = rule?.Inputs?.[name]
  if (!input) return null
  if (typeof input.Metric === 'string') return spec?.metrics?.[input.Metric]?.type ?? null
  return input.Type ?? null
}

/** Whether an input's type is Boolean, so the panel offers true and
 * false. */
export const isBooleanInput = (rule, spec, name) => /^Boolean/.test(String(inputType(rule, spec, name) ?? ''))

/** The device with the form's rule in place of the stored one. */
export function specWith (spec, path, type, text) {
  return { ...spec, metrics: { ...spec?.metrics, [path]: { type, derived: text } } }
}

/** Typed values as test samples, all at time 0. An empty value is no
 * sample, so the input has had no value. */
export function manualSamples (values) {
  return Object.entries(values ?? {})
    .filter(([, v]) => v !== '' && v !== undefined && v !== null)
    .map(([input, value]) => ({ t: 0, input, value }))
}

/**
 * Timed readings as test samples. Each reading is `{ t, values }` with
 * `t` in seconds and a value for each input.
 */
export function readingSamples (readings) {
  const out = []
  for (const r of readings ?? []) {
    const t = Number(r?.t)
    if (!Number.isFinite(t)) continue
    for (const [input, value] of Object.entries(r.values ?? {}))
      if (value !== '' && value !== undefined && value !== null) out.push({ t: t * 1000, input, value })
  }
  return out.sort((a, b) => a.t - b.t)
}

/** The readings the panel starts with for a rule that keeps history:
 * two, five seconds apart, with no values. */
export function startReadings (names) {
  const empty = () => Object.fromEntries((names ?? []).map(n => [n, '']))
  return [{ t: 0, values: empty() }, { t: 5, values: empty() }]
}

/** The next reading: the last one's values, five seconds on. */
export function nextReading (readings) {
  const last = readings?.[readings.length - 1]
  return last ? { t: Number(last.t) + 5, values: { ...last.values } } : { t: 0, values: {} }
}

/**
 * The result of the Manual tab.
 *
 * A rule with no history gives its first result for the typed values,
 * so a Wait or an Interval has run but a Stale_After has not. A rule
 * with history gives its last result up to the last reading.
 *
 * @returns {{value: *, reason: string|null, error: string|null, at: number|null}}
 */
export function manualResult ({ spec, path, type, text, rule, values, readings }) {
  const stateless = isStateless(rule)
  const samples = stateless ? manualSamples(values) : readingSamples(readings)
  const last = samples.length ? samples[samples.length - 1].t : 0
  const wait = Number(rule?.Trigger?.Wait) || 0
  const { results, nulls, error } = runTest(specWith(spec, path, type, text), path, samples,
    stateless ? {} : { until: last + wait })
  if (error) return { value: null, reason: null, error, at: null }
  const r = stateless ? results[0] : results.filter(x => x.t <= last + wait).at(-1)
  if (!r) {
    /* A first result of null is not published, so its reason is here. */
    const why = stateless ? nulls[0] : nulls.at(-1)
    return { value: null, reason: why?.reason ?? 'no result', error: null, at: why?.at ?? null }
  }
  return { value: r.value, reason: r.reason ?? null, error: null, at: r.t }
}

/* -------------------------------------------------------------------
 * Recent data
 * ------------------------------------------------------------------- */

const MINUTE = 60 * 1000

/** How far back Recent data reads, in milliseconds: five minutes, or
 * for a window two and a half periods up to half an hour. */
export function recentSpan (rule) {
  if (rule?.Kind !== 'Window') return 5 * MINUTE
  const p = Number(rule.Period) || 0
  return Math.max(5 * MINUTE, Math.min(30 * MINUTE, Math.round(p * 2.5 / MINUTE) * MINUTE))
}

/** The metric paths of a rule's metric inputs. A direct read has no
 * stored history. */
export function historyPaths (rule) {
  return [...new Set(ruleInputs(rule)
    .map(({ input }) => input.Metric)
    .filter(p => typeof p === 'string' && p !== ''))]
}

/**
 * Stored history as test samples.
 *
 * @param {object} rule
 * @param {Map<string, {t: number, value: *}[]>} history Values by
 *   metric path, `t` in ms since the epoch.
 * @param {number} from The start of the read, in ms since the epoch.
 */
export function historySamples (rule, history, from) {
  const out = []
  for (const { name, input } of ruleInputs(rule)) {
    const values = typeof input.Metric === 'string' ? history?.get(input.Metric) : null
    for (const v of values ?? [])
      if (Number.isFinite(v?.t) && v.t >= from) out.push({ t: v.t - from, input: name, value: v.value })
  }
  return out.sort((a, b) => a.t - b.t)
}

/** The newest value of each input in stored history, by input name. */
export function lastValues (rule, history) {
  const out = {}
  for (const { name, input } of ruleInputs(rule)) {
    const values = typeof input.Metric === 'string' ? history?.get(input.Metric) : null
    const last = values?.length ? values[values.length - 1] : null
    if (last) out[name] = last.value
  }
  return out
}

/**
 * Run a rule over stored history.
 *
 * Only changes are stored, so an input that is read every second and
 * holds steady looks as if it stopped. The rule runs without its
 * Stale_After, which would give nulls the Edge Agent does not publish.
 *
 * @returns {{results: object[], error: string|null, samples: number}}
 *   Results with `t` in ms from the start of the read.
 */
export function recentResults ({ spec, path, type, text, rule, history, from, to }) {
  const samples = historySamples(rule, history, from)
  const run = rule?.Stale_After === undefined ? text
    : JSON.stringify({ ...rule, Stale_After: undefined })
  const { results, error } = runTest(specWith(spec, path, type, run), path, samples, { until: to - from })
  return { results: results.filter(r => r.t <= to - from), error, samples: samples.length }
}

/** No stored history: the reader the panel uses when the Admin has no
 * history source for the device. */
export async function noHistory () {
  return new Map()
}

/**
 * The shape of a results chart: a line for numbers, bands for anything
 * else. Times are fractions of the span, values of the range.
 *
 * @param {{t: number, value: *}[]} results
 * @param {number} span In ms.
 */
export function chartShape (results, span) {
  const list = results ?? []
  const x = t => (span > 0 ? Math.min(1, Math.max(0, t / span)) : 0)
  const numeric = list.some(r => typeof r.value === 'number')
    && list.every(r => r.value === null || typeof r.value === 'number')
  if (numeric) {
    const nums = list.map(r => r.value).filter(v => v !== null)
    let lo = Math.min(...nums)
    let hi = Math.max(...nums)
    if (hi === lo) { lo -= 1; hi += 1 }
    const segments = []
    let seg = null
    for (const r of list) {
      if (r.value === null) { seg = null; continue }
      if (!seg) segments.push(seg = [])
      seg.push([x(r.t), (r.value - lo) / (hi - lo)])
    }
    return { kind: 'line', lo, hi, segments }
  }
  const labels = []
  const bands = list.map((r, i) => {
    const label = r.value === null ? 'null' : String(r.value)
    if (!labels.includes(label)) labels.push(label)
    const end = i + 1 < list.length ? list[i + 1].t : span
    return { x0: x(r.t), x1: x(end), label }
  })
  return { kind: 'bands', labels, bands }
}

/** A result as the panel shows it. */
export function resultText (v) {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'number') return Math.abs(v) >= 1e6 ? v.toFixed(0) : String(+v.toFixed(4))
  return String(v)
}

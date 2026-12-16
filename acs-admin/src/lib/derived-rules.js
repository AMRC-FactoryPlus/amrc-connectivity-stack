/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * Derived metrics in the origin map editor.
 *
 * A derived metric is an origin map metric with a `Derived` key, whose
 * value is the rule as a JSON string (section 5.1 of
 * docs/design/2026-12-01-derived-metrics-design.md). The checks come
 * from the rule library, @amrc-factoryplus/derived-metrics, so the
 * editor and the Edge Agent agree on what a rule means. This module
 * turns Device Information into the library's description of a
 * device, and holds the editor's tables for the trigger (section
 * 13.3).
 *
 * Everything here is pure, so the tests drive it without stores.
 */

import {
  Limits, validate_device,
} from '@amrc-factoryplus/derived-metrics'
import {
  device_connection_list, device_entries, direct_read_connection, metric_preferred,
  origin_map_metrics,
} from '@amrc-factoryplus/service-client'

/** The node metric an Edge Agent that runs rules publishes. */
export const DERIVED_METRICS_METRIC = 'Derived_Metrics'

/** The node metric an Edge Agent that takes preferred sources
 * publishes (section 9.1 of the preferred source design). */
export const PREFERRED_SOURCES_METRIC = 'Preferred_Sources'

/* -------------------------------------------------------------------
 * A metric and its rule
 * ------------------------------------------------------------------- */

/** Whether an origin map metric has a rule. */
export function hasRule (metric) {
  return !!metric && typeof metric === 'object'
    && metric.Derived !== undefined && metric.Derived !== null && metric.Derived !== ''
}

/**
 * Whether a metric is filled in: it has an address, a path, a static
 * value or a rule. A metric with none of these is removed from the
 * origin map.
 */
export function isPopulated (metric) {
  if (!metric || typeof metric !== 'object') return false
  return !!(('Value' in metric && metric.Value)
    || ('Address' in metric && metric.Address)
    || ('Path' in metric && metric.Path)
    || hasRule(metric))
}

/** How a metric gets its value: `read`, `static` or `derived`. */
export function metricMode (metric) {
  if (hasRule(metric)) return 'derived'
  if (metric && 'Value' in metric && metric.Value !== null) return 'static'
  return 'read'
}

/** A metric's rule as an object, or null when it has none or its text
 * is not a JSON object. */
export function ruleOf (metric) {
  if (!hasRule(metric)) return null
  return parseRule(metric.Derived)
}

/** A rule's text as an object, or null. */
export function parseRule (text) {
  if (text && typeof text === 'object') return Array.isArray(text) ? null : text
  if (typeof text !== 'string') return null
  try {
    const r = JSON.parse(text)
    return r && typeof r === 'object' && !Array.isArray(r) ? r : null
  }
  catch {
    return null
  }
}

/** The text a rule is stored as. */
export const ruleText = rule => JSON.stringify(rule)

/** The inputs of a rule, each `{ name, input }`. */
export function ruleInputs (rule) {
  const inputs = rule?.Inputs
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) return []
  return Object.entries(inputs)
    .filter(([, i]) => i && typeof i === 'object')
    .map(([name, input]) => ({ name, input }))
}

/** Whether a rule input reads an address itself. */
export const isDirectRead = input => typeof input?.Address === 'string'

/** The direct reads of a metric's rule, each `{ name, input }`. */
export function directReads (metric) {
  return ruleInputs(ruleOf(metric)).filter(i => isDirectRead(i.input))
}

/**
 * The derived metrics whose rules take a metric as an input.
 *
 * @param {object} originMap
 * @param {string|string[]} path The metric's path.
 * @returns {string[]} The paths of the derived metrics.
 */
export function rulesUsing (originMap, path) {
  const target = Array.isArray(path) ? path.join('/') : path
  const out = []
  for (const { path: p, metric } of origin_map_metrics(originMap)) {
    if (p === target) continue
    if (ruleInputs(ruleOf(metric)).some(i => i.input.Metric === target)) out.push(p)
  }
  return out
}

/**
 * The derived metrics whose rules take any metric under a path, such as
 * an object about to be deleted.
 */
export function rulesUsingUnder (originMap, path) {
  const prefix = (Array.isArray(path) ? path.join('/') : path) + '/'
  const out = new Set()
  for (const { path: p, metric } of origin_map_metrics(originMap)) {
    if (p.startsWith(prefix)) continue
    if (ruleInputs(ruleOf(metric)).some(i => typeof i.input.Metric === 'string' && i.input.Metric.startsWith(prefix)))
      out.add(p)
  }
  return [...out]
}

/* -------------------------------------------------------------------
 * The device as the rule library describes it
 * ------------------------------------------------------------------- */

/* A static value as the Edge Agent holds it. The origin map keeps what
 * was typed, often a string, so a number or a Boolean is converted by
 * the metric's type. */
const NUMBER_TYPE = /^(U?Int(8|16|32|64)|Float|Double|DateTime)(LE|BE)?$/

export function staticValue (value, type) {
  if (typeof value !== 'string') return value
  const t = String(type ?? '')
  if (NUMBER_TYPE.test(t)) {
    const n = Number(value.trim())
    return value.trim() !== '' && Number.isFinite(n) ? n : value
  }
  if (t === 'Boolean') {
    const v = value.trim().toLowerCase()
    if (v === 'true' || v === '1') return true
    if (v === 'false' || v === '0') return false
  }
  return value
}

/**
 * A connection's description for the rule library, from a connection
 * record as `edge-agent-save.js` makes them.
 */
export function connectionSource (record) {
  return {
    polled: record?.driver?.polled === true,
    poll_interval: Number(record?.config?.pollInt) || 1000,
    name: record?.name,
  }
}

/**
 * The rule library's description of a device (its DeviceSpec), from
 * Device Information and the connection records.
 *
 * @param {object} info Device Information, with its origin map.
 * @param {object[]} records `{ uuid, name, config, driver }` for each
 *   connection the device may list.
 * @param {object} [originMap] An origin map to use in place of the
 *   one in `info`.
 */
export function deviceSpec (info, records = [], originMap = info?.originMap) {
  const metrics = {}
  for (const { path, metric } of origin_map_metrics(originMap)) {
    const m = { type: metric.Sparkplug_Type }
    /* An empty rule is a rule, so the check reports it. */
    if (metric.Derived !== undefined && metric.Derived !== null) m.derived = metric.Derived
    else if ('Value' in metric && metric.Value !== null && metric.Value !== undefined)
      m.value = staticValue(metric.Value, metric.Sparkplug_Type)
    if (typeof metric.Connection === 'string' && metric.Connection !== '')
      m.connection = metric.Connection
    /* As the Edge Agent gives it, so a rule's revision matches. */
    const pref = m.derived === undefined && m.value === undefined ? metric_preferred(metric) : null
    if (pref?.connection) m.preferred = [pref.connection, pref.address, pref.path].join('\n')
    metrics[path] = m
  }

  const list = device_connection_list(info ?? {})
  const connections = {}
  for (const u of list) {
    const r = (records ?? []).find(c => c.uuid === u)
    if (r) connections[u] = connectionSource(r)
  }
  return { metrics, connections, first_connection: list[0] ?? null }
}

/**
 * The rule check for `check_device` (its `check_rules` option): each
 * problem `validate_device` finds, by metric path. A device with no
 * rules has nothing to check.
 *
 * @param {object} info Device Information as it is about to be saved.
 * @param {object} context `check_device`'s context, with the connection
 *   records.
 * @returns {{metric?: string, field: string, message: string}[]}
 */
export function checkRules (info, context = {}) {
  const spec = deviceSpec(info, context.connections ?? [])
  if (!Object.values(spec.metrics).some(m => m.derived !== undefined)) return []
  return validate_device(spec).problems.map(p => (p.metric
    ? { metric: p.metric, field: p.field, message: `${p.metric}: ${p.message}` }
    : { field: p.field, message: p.message }))
}

/**
 * The problems and warnings of one metric's rule, with the rest of the
 * device as it is now, for the form.
 *
 * @param {object} spec The device, from deviceSpec.
 * @param {string} path The metric's path.
 * @param {string} text The rule's text.
 * @param {string} type The metric's Sparkplug type.
 */
export function ruleCheck (spec, path, text, type) {
  const metrics = { ...spec.metrics, [path]: { ...(spec.metrics?.[path] ?? {}), type, derived: text } }
  delete metrics[path].value
  const { problems, warnings } = validate_device({ ...spec, metrics })
  const mine = i => i.metric === path || i.metric === ''
  return {
    problems: problems.filter(mine),
    warnings: warnings.filter(mine),
  }
}

/**
 * Sort issues by the form field they concern. An issue goes to the
 * longest field that is its field or a prefix of it, so
 * `Inputs.x.Type` goes to `Inputs.x`. The rest are shown together.
 *
 * @param {{field: string, message: string}[]} issues
 * @param {string[]} fields The fields the form shows.
 * @returns {{at: function(string): string[], rest: string[]}}
 */
export function issuesByField (issues, fields) {
  const by = new Map()
  const rest = []
  for (const i of issues ?? []) {
    const f = String(i.field ?? '')
    let best = null
    for (const k of fields)
      if ((f === k || f.startsWith(k + '.')) && (!best || k.length > best.length)) best = k
    if (best === null) rest.push(i.message)
    else by.set(best, [...(by.get(best) ?? []), i.message])
  }
  return { at: f => by.get(f) ?? [], rest }
}

/**
 * The source of each live input of a rule: the connection it is read
 * through and whether that is polled. A static metric, a derived one or
 * one the device does not have gives no source.
 *
 * @param {object} rule
 * @param {object} spec The device, from deviceSpec.
 * @returns {(object|null)[]} One per live input.
 */
export function inputSources (rule, spec) {
  const source = conn => {
    const u = conn ?? spec?.first_connection
    const c = u ? spec?.connections?.[u] : null
    return c ? { connection: u, polled: !!c.polled, poll_interval: c.poll_interval, name: c.name } : null
  }
  const out = []
  for (const { input } of ruleInputs(rule)) {
    if (typeof input.Metric === 'string') {
      const m = spec?.metrics?.[input.Metric]
      if (!m) {
        out.push(null)
        continue
      }
      if (m.derived !== undefined || m.value !== undefined) continue
      out.push(source(m.connection))
    }
    else if (isDirectRead(input))
      out.push(source(typeof input.Connection === 'string' && input.Connection !== '' ? input.Connection : null))
    else
      out.push(null)
  }
  return out
}

/* -------------------------------------------------------------------
 * The trigger (section 13.3 of the design)
 * ------------------------------------------------------------------- */

/** The editor's trigger choices, in the order the form lists them. */
export const TRIGGER_CHOICES = [
  { id: 'change', label: 'When any input updates' },
  { id: 'from', label: 'When these inputs update' },
  { id: 'wait', label: 'When any input updates, then wait' },
  { id: 'all', label: 'When a full set has arrived' },
  { id: 'interval', label: 'Every N ms' },
]

/** The wait the editor starts with, in milliseconds. */
export const DEFAULT_WAIT = 20

/**
 * The editor's choice for a rule's trigger.
 *
 * @param {object|null} trigger The rule's `Trigger`.
 * @returns {string|null} One of TRIGGER_CHOICES' ids, or null for none.
 */
export function triggerChoice (trigger) {
  if (!trigger || typeof trigger !== 'object') return null
  switch (trigger.On) {
    case 'Change':
      if (trigger.From !== undefined) return 'from'
      if (trigger.Wait !== undefined) return 'wait'
      return 'change'
    case 'All': return 'all'
    case 'Interval': return 'interval'
    default: return null
  }
}

/**
 * The `Trigger` for an editor choice. "When these inputs update" may
 * take a wait as well.
 *
 * @param {string} choice One of TRIGGER_CHOICES' ids.
 * @param {object} [opts]
 * @param {string[]} [opts.from] The inputs, for `from`.
 * @param {number} [opts.wait] Milliseconds, for `wait` and `from`.
 * @param {number} [opts.every] Milliseconds, for `interval`.
 * @param {number} [opts.within] Milliseconds, for `all`.
 */
export function triggerFor (choice, { from, wait, every, within } = {}) {
  const num = v => (v === undefined || v === null || v === '' ? undefined : Number(v))
  switch (choice) {
    case 'change': return { On: 'Change' }
    case 'from': {
      const t = { On: 'Change', From: [...(from ?? [])] }
      if (num(wait) !== undefined) t.Wait = num(wait)
      return t
    }
    case 'wait': return { On: 'Change', Wait: num(wait) ?? DEFAULT_WAIT }
    case 'all': {
      const t = { On: 'All' }
      if (num(within) !== undefined) t.Within = num(within)
      return t
    }
    case 'interval': return { On: 'Interval', Every: num(every) ?? 1000 }
    default: return null
  }
}

/**
 * The trigger the editor preselects for a rule, from the sources of its
 * inputs. All polled at one interval gives "When a full set has
 * arrived" with Stale_After at three times the interval. Polled at
 * different intervals gives "Every N ms" at the slowest. Anything else
 * gives "When any input updates, then wait" at 20 ms. The times are
 * raised to the library's least where an interval is shorter.
 *
 * @param {(object|null)[]} sources From inputSources.
 * @returns {{choice: string, Trigger: object, Stale_After?: number}}
 */
export function preselectTrigger (sources) {
  const all = sources ?? []
  if (all.length && all.every(s => s?.polled)) {
    const intervals = [...new Set(all.map(s => Number(s.poll_interval) || 1000))]
    if (intervals.length === 1)
      return {
        choice: 'all',
        Trigger: { On: 'All' },
        Stale_After: Math.max(Limits.stale_after, 3 * intervals[0]),
      }
    return {
      choice: 'interval',
      Trigger: { On: 'Interval', Every: Math.max(Limits.every, ...intervals) },
    }
  }
  return { choice: 'wait', Trigger: { On: 'Change', Wait: DEFAULT_WAIT } }
}

/** The number of inputs of a rule that can change: not static. */
export function liveInputs (rule, spec) {
  return ruleInputs(rule).filter(({ input }) => {
    if (typeof input.Metric !== 'string') return true
    const m = spec?.metrics?.[input.Metric]
    return !(m && m.value !== undefined && m.derived === undefined)
  }).length
}

/**
 * Choose a trigger for a rule in the form, in place. A choice keeps the
 * times the trigger had where it takes them. "When these inputs update"
 * starts with every input. "When a full set has arrived" takes
 * Stale_After, which starts at the preselected time.
 *
 * @param {object} rule
 * @param {string} choice One of TRIGGER_CHOICES' ids.
 * @param {object} spec The device, from deviceSpec.
 */
export function chooseTrigger (rule, choice, spec) {
  const t = rule.Trigger ?? {}
  rule.Trigger = triggerFor(choice, {
    from: choice === 'from' ? (t.From ?? Object.keys(rule.Inputs ?? {})) : undefined,
    wait: t.Wait,
    every: t.Every,
    within: t.Within,
  })
  if (choice === 'all' && rule.Stale_After === undefined) {
    const pre = preselectTrigger(inputSources(rule, spec))
    rule.Stale_After = pre.Stale_After ?? Limits.stale_after * 30
  }
  return rule
}

/**
 * Give a rule its preselected trigger when it needs one and has none:
 * it has more than one live input. Changes the rule in place.
 *
 * @returns {boolean} Whether a trigger was given.
 */
export function ensureTrigger (rule, spec) {
  if (rule.Trigger || liveInputs(rule, spec) < 2) return false
  const pre = preselectTrigger(inputSources(rule, spec))
  rule.Trigger = pre.Trigger
  if (pre.Stale_After !== undefined && rule.Stale_After === undefined) rule.Stale_After = pre.Stale_After
  return true
}

/* -------------------------------------------------------------------
 * The kinds' forms
 * ------------------------------------------------------------------- */

/** The keys each kind takes besides the common ones. */
export const KIND_FIELDS = {
  Scale: ['Scale', 'Offset', 'Round'],
  Bit: ['Bit', 'Count'],
  Map: ['Map', 'Default', 'Bit', 'Count'],
  Formula: ['Formula'],
  Window: ['Function', 'Period', 'Of'],
  Count: ['Of'],
  Time_Between: ['Of'],
  Time_In_State: ['Of'],
}

/** The kinds that take an `Of` formula. */
export const OF_KINDS = ['Window', 'Count', 'Time_Between', 'Time_In_State']

/**
 * Change a rule's kind, in place. Keys the new kind does not take are
 * removed, as is the group of a kind that keeps history.
 */
export function setKind (rule, kind) {
  const keep = new Set(['Kind', 'Inputs', 'Trigger', 'Stale_After', 'Group', ...(KIND_FIELDS[kind] ?? [])])
  for (const k of Object.keys(rule)) if (!keep.has(k)) delete rule[k]
  rule.Kind = kind
  if (OF_KINDS.includes(kind)) delete rule.Group
  if (kind === 'Formula' && rule.Formula === undefined) rule.Formula = ruleInputs(rule)[0]?.name ?? ''
  if (kind === 'Window' && rule.Function === undefined) rule.Function = 'Mean'
  if (kind === 'Window' && rule.Period === undefined) rule.Period = 60000
  if (kind === 'Bit' && rule.Bit === undefined) rule.Bit = 0
  if (kind === 'Map' && rule.Map === undefined) {
    rule.Map = [{ From: 0, To: 'Off' }, { From: 1, To: 'On' }]
    if (rule.Default === undefined) rule.Default = 'Unknown'
  }
  return rule
}

/** The kind picker's two groups. */
export const KIND_GROUPS = [
  { label: 'From the latest values', kinds: ['Scale', 'Bit', 'Map', 'Formula'] },
  { label: 'Over time', kinds: ['Window', 'Count', 'Time_Between', 'Time_In_State'] },
]

/** The kinds that take exactly one input. */
export const SINGLE_INPUT_KINDS = ['Scale', 'Bit', 'Map']

/** A kind or window function as the form shows it. */
export const kindLabel = k => String(k ?? '').replace(/_/g, ' ').replace(/ ([A-Z])/g, (_, c) => ' ' + c.toLowerCase())

/** The Window rule's period presets, in milliseconds. */
export const PERIOD_PRESETS = [
  { ms: 10000, label: '10 s' },
  { ms: 60000, label: '1 min' },
  { ms: 300000, label: '5 min' },
  { ms: 600000, label: '10 min' },
  { ms: 3600000, label: '1 h' },
]

/** The Interval trigger's presets, in milliseconds. */
export const EVERY_PRESETS = [
  { ms: 1000, label: '1 s' },
  { ms: 10000, label: '10 s' },
  { ms: 60000, label: '1 min' },
]

/** Stale_After's presets, in milliseconds. Null is no Stale_After. */
export const STALE_PRESETS = [
  { ms: null, label: 'Never' },
  { ms: 5000, label: '5 s' },
  { ms: 30000, label: '30 s' },
]

/** The formula functions and words the Formula editor offers. */
export const FORMULA_FUNCTIONS = [
  'abs', 'min', 'max', 'round', 'floor', 'ceil', 'sqrt', 'pow', 'exp', 'ln', 'log10',
  'clamp', 'if', 'bit', 'and', 'or', 'not',
]

/** The text a formula chip puts in: a function with its bracket, a
 * word with a space. */
export const formulaChipText = f => (['and', 'or', 'not'].includes(f) ? `${f} ` : `${f}(`)

/** The number of bits in a value of a Sparkplug type, for the bit
 * grid. A type with no bits of its own shows 16. */
export function bitWidth (type) {
  const m = /^U?Int(8|16|32|64)(LE|BE)?$/.exec(String(type ?? ''))
  return m ? Number(m[1]) : 16
}

/**
 * Pick bits for a Bit rule or a Map rule by bits, in place. A click
 * picks one bit. With `extend` the field grows from the bits it has to
 * take in `bit`. A field of one bit has no Count, as 1 is the default.
 */
export function pickBits (rule, bit, extend = false) {
  const b = Number(bit)
  if (extend && Number.isInteger(rule.Bit)) {
    const top = rule.Bit + (Number.isInteger(rule.Count) ? rule.Count : 1) - 1
    const lo = Math.min(rule.Bit, b)
    const hi = Math.max(top, b)
    rule.Bit = lo
    rule.Count = hi - lo + 1
  }
  else {
    rule.Bit = b
    rule.Count = 1
  }
  if (rule.Count === 1) delete rule.Count
  return rule
}

/** Whether a Map rule maps a field of bits, not the whole value. */
export const mapsBits = rule => rule?.Bit !== undefined && rule?.Bit !== null

/** Make a Map rule map the whole value or a field of bits, in place. */
export function setMapBits (rule, bits) {
  if (bits) {
    if (!mapsBits(rule)) {
      rule.Bit = 0
      rule.Count = 3
    }
  }
  else {
    delete rule.Bit
    delete rule.Count
  }
  return rule
}

/** The trigger card a rule's trigger shows as: Change, All or
 * Interval. No trigger is Change. */
export function triggerOn (trigger) {
  const on = trigger?.On
  return on === 'All' || on === 'Interval' ? on : 'Change'
}

/**
 * Choose a trigger card, in place. Change on a rule of one live input
 * needs no trigger, so it has none. The other cards take their times
 * as chooseTrigger gives them.
 */
export function setTriggerOn (rule, on, spec) {
  if (triggerOn(rule.Trigger) === on && (on !== 'Change' || rule.Trigger)) return rule
  if (on === 'Change') {
    if (liveInputs(rule, spec) < 2) delete rule.Trigger
    else rule.Trigger = { On: 'Change' }
    return rule
  }
  return chooseTrigger(rule, on === 'All' ? 'all' : 'interval', spec)
}

/**
 * Turn one input on or off in the list of inputs that start a Change
 * trigger, in place. Every input on is no list. The last input can't
 * be turned off.
 */
export function toggleTriggerFrom (rule, name) {
  const all = Object.keys(rule.Inputs ?? {})
  const now = Array.isArray(rule.Trigger?.From) ? rule.Trigger.From : all
  const next = now.includes(name) ? now.filter(n => n !== name) : [...now, name]
  if (!next.length) return rule
  rule.Trigger = { On: 'Change', ...(rule.Trigger?.On === 'Change' ? rule.Trigger : {}) }
  if (all.every(n => next.includes(n))) delete rule.Trigger.From
  else rule.Trigger.From = all.filter(n => next.includes(n))
  return rule
}

/**
 * Set one of the trigger's times (Wait, Within or Every), in place.
 * An empty value removes it. A rule with no trigger gets a Change
 * trigger for a Wait.
 */
export function setTriggerTime (rule, key, value) {
  const v = value === '' || value === null || value === undefined ? undefined : Number(value)
  if (!rule.Trigger) {
    if (v === undefined) return rule
    rule.Trigger = { On: 'Change' }
  }
  if (v === undefined || !Number.isFinite(v)) delete rule.Trigger[key]
  else rule.Trigger[key] = v
  return rule
}

/**
 * Unit conversions for a Scale rule. Each fills Scale and Offset and
 * names the unit the result is in, by its symbol in the unit
 * vocabulary.
 */
export const SCALE_PRESETS = [
  { id: 'unchanged', label: 'Publish unchanged', Scale: 1, Offset: 0, unit: null },
  { id: 'rad-deg', label: 'rad to °', Scale: 180 / Math.PI, Offset: 0, unit: '°' },
  { id: 'deg-rad', label: '° to rad', Scale: Math.PI / 180, Offset: 0, unit: 'rad' },
  { id: 'c-f', label: '°C to °F', Scale: 1.8, Offset: 32, unit: '°F' },
  { id: 'f-c', label: '°F to °C', Scale: 5 / 9, Offset: -160 / 9, unit: '°C' },
  { id: 'k-c', label: 'K to °C', Scale: 1, Offset: -273.15, unit: '°C' },
  { id: 'c-k', label: '°C to K', Scale: 1, Offset: 273.15, unit: 'K' },
  { id: 'bar-kpa', label: 'bar to kPa', Scale: 100, Offset: 0, unit: 'kPa' },
  { id: 'psi-bar', label: 'psi to bar', Scale: 0.0689475729, Offset: 0, unit: 'bar' },
  { id: 'mm-in', label: 'mm to in', Scale: 1 / 25.4, Offset: 0, unit: 'in' },
  { id: 'in-mm', label: 'in to mm', Scale: 25.4, Offset: 0, unit: 'mm' },
  { id: 'ms-kmh', label: 'm/s to km/h', Scale: 3.6, Offset: 0, unit: 'km/h' },
  { id: 'wh-kwh', label: 'Wh to kWh', Scale: 0.001, Offset: 0, unit: 'kWh' },
  { id: 'w-kw', label: 'W to kW', Scale: 0.001, Offset: 0, unit: 'kW' },
]

/** Apply a Scale preset to a rule, in place. A scale of 1 and an
 * offset of 0 are the defaults, so they are left out. */
export function applyScalePreset (rule, preset) {
  if (preset.Scale === 1) delete rule.Scale
  else rule.Scale = preset.Scale
  if (preset.Offset === 0) delete rule.Offset
  else rule.Offset = preset.Offset
  return rule
}

/**
 * A value typed into a Map entry or the test panel: a number, true or
 * false when it reads as one, else the text.
 */
export function parseScalar (text) {
  if (typeof text !== 'string') return text
  const s = text.trim()
  if (s === 'true') return true
  if (s === 'false') return false
  if (s !== '' && Number.isFinite(Number(s))) return Number(s)
  return text
}

/** A value as the form shows it. */
export const scalarText = v => (v === undefined || v === null ? '' : String(v))

/**
 * The formula and inputs of another derived metric, to copy into an
 * `Of` formula. A Formula rule gives its formula and a rule with `Of`
 * gives that. A rule of one input with neither gives the input's name.
 *
 * @returns {{Of: string, Inputs: object}|null}
 */
export function formulaOf (rule) {
  if (!rule || typeof rule !== 'object') return null
  const inputs = rule.Inputs && typeof rule.Inputs === 'object' ? rule.Inputs : {}
  const names = Object.keys(inputs)
  let of = null
  if (rule.Kind === 'Formula' && typeof rule.Formula === 'string') of = rule.Formula
  else if (typeof rule.Of === 'string' && rule.Of !== '') of = rule.Of
  else if (names.length === 1) of = names[0]
  if (of === null) return null
  return { Of: of, Inputs: JSON.parse(JSON.stringify(inputs)) }
}

/**
 * Copy another metric's formula and inputs into a rule's `Of`, in
 * place. The copy is not linked to the other rule. An input of the
 * same name is replaced.
 */
export function copyFormula (rule, from) {
  const f = formulaOf(from)
  if (!f) return false
  rule.Of = f.Of
  rule.Inputs = { ...(rule.Inputs ?? {}), ...f.Inputs }
  return true
}

/** A name for a new input that the rule does not use yet. */
export function newInputName (rule) {
  const used = new Set(Object.keys(rule?.Inputs ?? {}))
  for (const n of ['x', 'y', 'z']) if (!used.has(n)) return n
  for (let i = 1; ; i++) if (!used.has(`in${i}`)) return `in${i}`
}

/** The rule a metric starts with when it is made derived. */
export const NEW_RULE = { Kind: 'Scale', Inputs: { x: { Metric: '' } } }

/**
 * Make a metric read, static or derived, in place. Giving a metric a
 * rule writes null for Address, Path, Value and Connection, and taking
 * it away writes null for Derived, so the save's merge patch removes
 * them (section 5.1 of the design). The keys the new mode fills start
 * empty, so the form shows them.
 *
 * @param {object} metric
 * @param {string} mode `read`, `static` or `derived`.
 * @param {object} [opts]
 * @param {boolean} [opts.hidePath] The driver takes no path.
 */
export function setMetricMode (metric, mode, { hidePath = false } = {}) {
  /* A preferred source needs an ordinary source, so a rule or a static
   * value removes it (section 5.4 of the preferred source design). */
  if (mode !== 'read')
    for (const k of ['Preferred_Connection', 'Preferred_Address', 'Preferred_Path'])
      if (k in metric) metric[k] = null
  if (mode === 'derived') {
    if (typeof metric.Derived !== 'string' || metric.Derived === '') metric.Derived = ruleText(NEW_RULE)
    metric.Address = null
    metric.Path = null
    metric.Value = null
    metric.Connection = null
    return metric
  }
  metric.Derived = null
  if (mode === 'static') {
    if (!metric.Value) metric.Value = ''
    metric.Address = null
    metric.Path = null
  }
  else {
    if (!metric.Address) metric.Address = ''
    metric.Path = hidePath ? null : (metric.Path || '')
    metric.Value = null
  }
  if (metric.Connection === null) delete metric.Connection
  return metric
}

/* -------------------------------------------------------------------
 * The stored Edge Agent config and the Edge Agent
 * ------------------------------------------------------------------- */

/**
 * The derived metrics of a device whose rules the stored Edge Agent
 * config does not hold: the device's tag has no `derived`. A page from
 * before this release writes a device that way, so its rules stop
 * running until the device is saved again (section 13.4).
 *
 * @param {object} info Device Information.
 * @param {object|null} config The node's stored Edge Agent config.
 * @param {{uuid: string, name: string}} device
 * @returns {string[]} The metric paths. Empty when there is no config
 *   to compare with.
 */
export function rulesMissingFromConfig (info, config, device) {
  const rules = origin_map_metrics(info?.originMap).filter(m => hasRule(m.metric)).map(m => m.path)
  if (!rules.length || !config || typeof config !== 'object') return []
  const entries = device_entries(config)
  const entry = entries.find(d => (d.tags ?? []).some(t => t?.Name === 'Instance_UUID' && t.value === device?.uuid))
    ?? entries.find(d => d.deviceId === device?.name)
  if (!entry) return rules
  const tags = new Map((entry.tags ?? []).map(t => [t?.Name, t]))
  return rules.filter(p => tags.get(p)?.derived == null)
}

/**
 * Whether a node's Edge Agent runs rules, from its last birth.
 *
 * - `yes`: its last birth has Derived_Metrics 1 or more.
 * - `no`: it has been born without it.
 * - `unknown`: no birth has been seen, or it is offline.
 *
 * @param {object} s
 * @param {boolean|null} s.online
 * @param {object[]|null} s.birth The metrics of its last birth.
 */
/** Whether a node's Edge Agent takes preferred sources, from its last
 * birth: `yes`, `no` or `unknown`. */
export function agentPreferredState ({ online, birth } = {}) {
  if (online === false || !Array.isArray(birth)) return 'unknown'
  const m = birth.find(x => x?.name === PREFERRED_SOURCES_METRIC)
  return m && Number(m.value) >= 1 ? 'yes' : 'no'
}

export function agentRulesState ({ online, birth } = {}) {
  if (online === false || !Array.isArray(birth)) return 'unknown'
  const m = birth.find(x => x?.name === DERIVED_METRICS_METRIC)
  return m && Number(m.value) >= 1 ? 'yes' : 'no'
}

/* -------------------------------------------------------------------
 * Direct reads and the device's connections
 * ------------------------------------------------------------------- */

/**
 * How many direct reads go through each connection.
 *
 * @param {object} info Device Information.
 * @param {object} [originMap]
 * @returns {Map<string, number>}
 */
export function directReadCounts (info, originMap = info?.originMap) {
  const out = new Map()
  for (const { metric } of origin_map_metrics(originMap))
    for (const { input } of directReads(metric)) {
      const u = direct_read_connection(info, input)
      if (!u) continue
      out.set(u, (out.get(u) ?? 0) + 1)
    }
  return out
}

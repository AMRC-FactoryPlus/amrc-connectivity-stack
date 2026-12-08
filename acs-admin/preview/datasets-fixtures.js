/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* Fixtures for the Datasets Tree view and the pinned Data view: an
 * ISA-95 hierarchy from i3X, devices with origin maps, a fake Data
 * Access that answers arrival counts and bucket means from made-up
 * signals, and a fake i3X for latest values and the live stream. Every
 * name is made up. Not part of the shipped application. */

import { bucket_start, bucket_end } from '../src/lib/datasets/series.js'
import { devices_from_tree } from '../src/lib/datasets/i3x-devices.js'
import { object_children } from '../src/lib/datasets/tree.js'
import { default_dataset_uuid } from '../src/lib/datasets/model.js'
import { DA, STRUCTURE } from '../src/lib/datasets/constants.js'

const LEVEL = 'isa95-level'
const lid = n => `b2b2b2b2-0000-4000-8000-${String(n).padStart(12, '0')}`
const vid = n => `c3c3c3c3-0000-4000-8000-${String(n).padStart(12, '0')}`
const did = n => `d4d4d4d4-0000-4000-8000-${String(n).padStart(12, '0')}`

/* The hierarchy: [i3X id, vocabulary id, name, ISA-95 level, parent]. */
const TREE = [
  [lid(1), vid(1), 'Example Engineering', 'Enterprise', null],
  [lid(2), vid(2), 'North works', 'Site', lid(1)],
  [lid(3), vid(3), 'Machining', 'Area', lid(2)],
  [lid(4), vid(4), 'Cell 3', 'Work Center', lid(3)],
  [lid(5), vid(5), 'Cell 4', 'Work Center', lid(3)],
  [lid(6), vid(6), 'Assembly', 'Area', lid(2)],
  [lid(7), vid(7), 'Utilities', 'Area', lid(2)],
  [lid(8), vid(8), 'South works', 'Site', lid(1)],
  [lid(9), vid(9), 'Stores', 'Area', lid(8)],
]

export const levels = TREE.map(([elementId, , displayName, , parentId]) =>
  ({ elementId, displayName, parentId, typeElementId: LEVEL, isComposition: false }))

/* The ISA-95 vocabulary, so Manage access resolves each level. */
export const vocabulary = TREE.map(([id, uuid, name, level]) => ({
  uuid, name, level, aliases: [],
  children: TREE.filter(t => t[4] === id).map(t => t[1]),
}))

/* Origin maps by kind of device. */
const m = (type, unit = null) => ({ Sparkplug_Type: type, ...(unit ? { Eng_Unit: unit } : {}) })
const KINDS = {
  cnc: {
    Spindle: { Speed: m('Double', 'rpm'), Load: m('Float', '%'), Temperature: m('Double', '°C') },
    Axes: { X: { Position: m('Double', 'mm') }, Y: { Position: m('Double', 'mm') }, Z: { Position: m('Double', 'mm') } },
    Program: { Program_name: m('String'), Part_count: m('Int32') },
  },
  pump: { Flow: m('Float', 'L/min'), Pressure: m('Float', 'bar'), Motor: { Current: m('Float', 'A'), Running: m('Boolean') } },
  robot: { State: m('String'), Cycle_time: m('Double', 's'), Gripper: { Closed: m('Boolean'), Force: m('Float', 'N') } },
  press: { Force: m('Double', 'kN'), Stroke_count: m('Int32'), Die: { Temperature: m('Double', '°C') } },
  meter: { Power: m('Double', 'kW'), Energy: m('Double', 'kWh'), Voltage: m('Float', 'V') },
  sensor: { Open: m('Boolean'), Battery: m('Float', '%') },
}

/* [name, kind, level, how it runs]. `stops` hours ago it went quiet. */
const DEVICES = [
  ['CNC-05', 'cnc', 4], ['CNC-06', 'cnc', 4, { stops: 2.2 }], ['Coolant pump 3', 'pump', 4], ['Robot R2', 'robot', 4, { stops: 5.5 }],
  ['CNC-07', 'cnc', 5], ['CNC-08', 'cnc', 5], ['CNC-09', 'cnc', 5, { stops: 30 }], ['CNC-10', 'cnc', 5], ['CNC-11', 'cnc', 5],
  ['CNC-12', 'cnc', 5], ['Washer 1', 'pump', 5], ['Deburr 1', 'robot', 5], ['Coolant pump 4', 'pump', 5],
  ['Press 1', 'press', 6], ['Press 2', 'press', 6], ['Screwdriver station 1', 'robot', 6], ['Screwdriver station 2', 'robot', 6],
  ['Leak tester', 'pump', 6], ['Vision station', 'robot', 6],
  ['Compressor 1', 'pump', 7], ['Compressor 2', 'pump', 7, { stops: 12 }], ['Chiller 1', 'pump', 7], ['Main meter', 'meter', 7], ['Boiler 1', 'meter', 7],
  ['Weigh scale 1', 'sensor', 9], ['Door sensor A', 'sensor', 9], ['Door sensor B', 'sensor', 9],
]

export const devices = DEVICES.map(([name, kind, level, how = {}], i) => ({
  uuid: did(i + 1), name, kind, level: lid(level), i, stops: how.stops ?? null,
  originMap: structuredClone(KINDS[kind]),
}))
const byUuid = new Map(devices.map(d => [d.uuid, d]))

/* The device store's records, as the ConfigDB gives them. */
export const configdb = devices.map(d => ({
  uuid: d.uuid, name: d.name,
  deviceInformation: { originMap: d.originMap, sparkplugName: d.name.replace(/\W+/g, '_') },
}))

/* What i3X lists under each level. */
export const i3xDevices = devices_from_tree(levels, levels.map(l => ({
  success: true, elementId: l.elementId,
  result: devices.filter(d => d.level === l.elementId).map(d => ({ elementId: d.uuid, displayName: d.name })),
})))

export const status = Object.fromEntries(devices.map(d => [d.uuid, { online: d.stops == null, last_change: null }]))

/* ------------------------------------------------------------------
 * Made-up signals
 * ------------------------------------------------------------------ */

const H = 3600e3
const wave = (t, period, phase = 0) => Math.sin((t / period) * 2 * Math.PI + phase)
const until = d => d.stops == null ? Infinity : Date.now() - d.stops * H

/* Whether a device is sending at t: a day shift and a back shift, with
 * a gap each night, and nothing after it stopped. */
function active (d, t) {
  if (t > until(d) || t > Date.now()) return false
  const h = new Date(t).getHours() + new Date(t).getMinutes() / 60
  return h >= 5.5 + (d.i % 3) * 0.25 && h < 23
}

/* How busy a device is at t, 0 to 1, for the arrival strips. */
function busy (d, t) {
  if (!active(d, t)) return 0
  const cycle = (Math.floor(t / (25 * 60e3)) + d.i) % 6
  // Far apart, because the strip shades by the log of the count.
  return cycle === 0 ? 0.01 : cycle === 3 || cycle === 4 ? 0.08 : 1
}

/* A metric's value at t. */
function value (d, path, t) {
  const p = d.i * 0.7
  const on = active(d, t)
  const run = on && Math.floor(t / (75 * 60e3) + d.i) % 3 !== 0
  switch (path.split('/').pop()) {
    case 'Speed': return run ? 11800 + 180 * wave(t, 7 * 60e3, p) : 0
    case 'Load': return run ? 62 + 6 * wave(t, 3 * 60e3, p) + 2 * wave(t, 41e3) : 1.5
    case 'Temperature': return 31 + 7 * (wave(t, 9 * H, p) + 1) / 2 + (run ? 1.5 : 0)
    case 'Position': return on ? 120 * wave(t, (2 + (d.i % 3)) * 60e3, p) : 0
    case 'Part_count': return on ? Math.floor(((t / 1000) % 86400) / 95) : 0
    case 'Program_name': return `O${1038 + Math.floor(t / (3 * H)) % 8 * 2}`
    case 'Flow': return on ? 41 + 4 * wave(t, 40 * 60e3, p) : 0
    case 'Pressure': return on ? 3.2 + 0.3 * wave(t, 25 * 60e3, p) : 0.1
    case 'Current': return on ? 11 + 1.5 * wave(t, 12 * 60e3, p) : 0
    case 'Running': case 'Closed': return on
    case 'State': return run ? 'Running' : on ? 'Idle' : 'Stopped'
    case 'Cycle_time': return on ? 48 + 3 * wave(t, 50 * 60e3, p) : 0
    case 'Force': return on ? 220 + 30 * wave(t, 15 * 60e3, p) : 0
    case 'Stroke_count': return on ? Math.floor(((t / 1000) % 86400) / 20) : 0
    case 'Power': return 18 + 9 * (wave(t, 24 * H, p - 1.5) + 1) / 2 + (on ? 6 : 0)
    case 'Energy': return 1200 + t / H * 22
    case 'Voltage': return 415 + 2 * wave(t, 37 * 60e3)
    case 'Open': return Math.floor(t / (40 * 60e3) + d.i) % 4 === 0
    case 'Battery': return 87 - (t / H % 500) / 50
    default: return 0
  }
}

/* ------------------------------------------------------------------
 * Fake Data Access: POST v1/series
 * ------------------------------------------------------------------ */

const ms = v => typeof v === 'number' ? v : Date.parse(v)
const iso = t => new Date(t).toISOString()

// Samples each fake metric sends every 10 s, 1 to 12, so the Tree
// view's component strips shade differently.
function rate (metric) {
  let h = 0
  for (const c of String(metric)) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return 1 + h % 12
}

function series (body) {
  const every = body.every ?? '5m'
  const from = ms(body.from), to = ms(body.to)
  const out = { from: iso(from), to: iso(to), every, asOf: iso(Date.now()), devices: {}, metrics: [] }
  const buckets = []
  for (let t = bucket_start(from, every), n = 0; t < to && n < 5000; t = bucket_end(t, every), n++) buckets.push(t)
  const width = s => (bucket_end(s, every) - s) / 1000
  for (const uuid of body.devices ?? []) {
    const d = byUuid.get(uuid)
    if (!d) continue
    const entry = {}
    if (body.count) {
      entry.count = buckets.map(t => {
        // Sample a few times across the bucket, so long buckets count right.
        let sum = 0
        for (let k = 0; k < 4; k++) sum += busy(d, t + (k + 0.5) * width(t) * 250)
        return [t, Math.round(sum / 4 * width(t) * 2)]
      }).filter(r => r[1] > 0)
    }
    if (body.last) entry.last = iso(Math.min(until(d), Date.now() - 1500))
    out.devices[uuid] = entry
  }
  for (const e of body.mean ?? []) {
    const d = byUuid.get(e.device)
    if (!d) continue
    // The newest value before the window: the fixtures change every
    // second, so the value a second before `from`.
    const before = from - 1000
    const prior = body.prior && before < until(d) && active(d, before)
      ? [before, (v => typeof v === 'boolean' ? +v : v)(value(d, e.metric, before))]
      : null
    out.metrics.push({
      device: e.device, metric: e.metric, type: e.type ?? null,
      ...(body.prior ? { prior } : {}),
      points: e.type === 's' ? [] : buckets
        .filter(t => t < Date.now() && t < until(d))
        .map(t => {
          const mid = t + width(t) * 500
          const v = value(d, e.metric, Math.min(mid, Date.now()))
          return [t, typeof v === 'boolean' ? +v : v, Math.max(1, Math.round(rate(e.metric) * width(t) / 10))]
        }),
    })
  }
  return out
}

/* ------------------------------------------------------------------
 * Fake i3X: current values, subscriptions and the stream
 * ------------------------------------------------------------------ */

const leaves = new Map()
for (const d of devices) {
  const walk = list => { for (const n of list) n.kind === 'metric' ? leaves.set(n.id, { d, path: n.path }) : walk(n.children) }
  walk(object_children(d.originMap, d.uuid))
}

export function make_i3x () {
  const registered = new Set()
  const routes = (url, body) => {
    if (url === 'v1/objects/value') {
      return { success: true, results: body.elementIds.map(id => {
        const leaf = leaves.get(id)
        if (!leaf) return { success: false, elementId: id, responseDetail: { status: 404, detail: 'Not found' } }
        const t = Math.min(Date.now(), until(leaf.d))
        return { success: true, elementId: id, result: { value: value(leaf.d, leaf.path, t), quality: 'Good', timestamp: iso(t) } }
      }) }
    }
    if (url === 'v1/objects/history') {
      // Raw values, one a minute or 300 across the span, whichever is fewer.
      const from = Date.parse(body.startTime), to = Math.min(Date.parse(body.endTime), Date.now())
      const step = Math.max(60 * 1000, (to - from) / 300)
      return { success: true, results: body.elementIds.map(id => {
        const leaf = leaves.get(id)
        if (!leaf) return { success: false, elementId: id, responseDetail: { status: 404, detail: 'Not found' } }
        const values = []
        for (let t = from; t <= Math.min(to, until(leaf.d)); t += step) {
          if (active(leaf.d, t)) values.push({ value: value(leaf.d, leaf.path, t), quality: 'Good', timestamp: iso(t) })
        }
        return { success: true, elementId: id, result: { values } }
      }) }
    }
    if (url === 'v1/subscriptions') return { success: true, result: { subscriptionId: 'preview-sub' } }
    if (url === 'v1/subscriptions/register') {
      body.elementIds.forEach(id => registered.add(id))
      return { success: true, results: body.elementIds.map(id => ({ success: true, elementId: id })) }
    }
    if (url === 'v1/subscriptions/unregister') {
      body.elementIds.forEach(id => registered.delete(id))
      return { success: true, results: body.elementIds.map(id => ({ success: true, elementId: id })) }
    }
    if (url === 'v1/subscriptions/delete') return { success: true, result: {} }
    return null
  }
  const fetch = async ({ url, body }) => {
    const out = routes(url, body ? JSON.parse(body) : {})
    return new Response(JSON.stringify(out ?? { success: false }), {
      status: out ? 200 : 404, headers: { 'Content-Type': 'application/json' },
    })
  }
  /* Every registered metric sends about once a second. */
  const items = () => {
    const out = []
    for (const id of registered) {
      const leaf = leaves.get(id)
      if (!leaf || !active(leaf.d, Date.now()) || Math.random() > 0.25) continue
      out.push({ elementId: id, value: value(leaf.d, leaf.path, Date.now()), quality: 'Good', timestamp: iso(Date.now()) })
    }
    return out
  }
  return { fetch, items }
}

/** The Data Access client the pages use: fetch_series only. */
export const data_access = {
  fetch: async ({ url, body }) => {
    if (url !== 'v1/series') return [404, { message: 'Not in the preview' }]
    await new Promise(r => setTimeout(r, 120))
    return [200, series(typeof body === 'string' ? JSON.parse(body) : body)]
  },
}

/* Pins for the pinned surfaces: two CNC-05 spindle metrics and a pump's flow. */
export function pin_keys () {
  const cnc = devices[0], pump = devices[2]
  return [`${cnc.uuid}|Spindle/Speed`, `${cnc.uuid}|Spindle/Load`, `${pump.uuid}|Flow`]
}

/* The tree opened down to CNC-05's spindle, with CNC-05 selected. */
export function open_state () {
  const cnc = devices[0]
  const spindle = object_children(cnc.originMap, cnc.uuid).find(n => n.name === 'Spindle')
  const program = object_children(cnc.originMap, cnc.uuid).find(n => n.name === 'Program')
  return Object.fromEntries([lid(1), lid(2), lid(3), lid(4), cnc.uuid, spindle.id, program.id].map(id => [id, true]))
}

/* Datasets for the Datasets and Timeline views: every device's own
 * dataset, CNC-05's spindle on its own, the Machining cell equipment
 * (CNC-05, CNC-06 and Coolant pump 3) with a run on it, and an ongoing
 * union of the two CNCs. In the store's metadata and structures
 * shapes. */
const dsid = n => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`
const dev = name => devices.find(d => d.name === name)
const own = name => default_dataset_uuid(dev(name).uuid)
const CELL = dsid(1), RUN = dsid(2), SPINDLE = dsid(3), CNCS = dsid(4)
const run_from = new Date(Date.now() - 5 * 3600e3)

export const datasets = {
  metadata: [
    ...devices.map(d => ({ uuid: default_dataset_uuid(d.uuid), name: d.name, function: [] })),
    { uuid: CELL, name: 'Machining cell', function: [DA.Class.Equipment],
      metadata: { [DA.App.RunMetadata]: { createdBy: 'kim' } } },
    { uuid: RUN, name: 'Machining cell run, batch 12', function: [DA.Class.Run],
      from: run_from.toISOString(), to: new Date(run_from.getTime() + 2 * 3600e3).toISOString(),
      metadata: { [DA.App.RunMetadata]: { equipment: CELL, operator: 'Sam', createdBy: 'sam' }, [DA.App.Tags]: { tags: ['batch-12'] } } },
    { uuid: SPINDLE, name: 'CNC-05 spindle', function: [],
      metadata: { [DA.App.RunMetadata]: { createdBy: 'kim' } } },
    { uuid: CNCS, name: 'Both CNCs', function: [],
      metadata: { [DA.App.RunMetadata]: { createdBy: 'sam' } } },
  ],
  structures: [
    ...devices.map(d => ({ uuid: default_dataset_uuid(d.uuid), structure: STRUCTURE.UNS_DEVICE, config: { source: d.uuid } })),
    { uuid: CELL, structure: STRUCTURE.UNION, config: [own('CNC-05'), own('CNC-06'), own('Coolant pump 3')] },
    { uuid: RUN, structure: STRUCTURE.SESSION, config: { source: CELL, from: run_from.toISOString(), to: new Date(run_from.getTime() + 2 * 3600e3).toISOString() } },
    { uuid: SPINDLE, structure: STRUCTURE.UNS_METRICS,
      config: { source: dev('CNC-05').uuid, metrics: [{ instance: dev('CNC-05').uuid, metric: 'Spindle/Speed' }] } },
    { uuid: CNCS, structure: STRUCTURE.UNION, config: [own('CNC-05'), own('CNC-06')] },
  ],
}

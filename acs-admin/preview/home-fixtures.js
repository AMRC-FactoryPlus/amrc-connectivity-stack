/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* Fixtures for the Home page and the visualiser on the nav surface: a
 * small i3X with devices placed in an ISA-95 hierarchy, a fake live
 * stream so the status dots blink and the rates fill in, fake MQTT
 * traffic for the visualiser, and some alerts. Every name is made up.
 * Not part of the shipped application. */

import { DEVICE } from './nav-fixtures.js'

const LEVEL = 'isa95-level'
const now = () => new Date().toISOString()

/* The ISA-95 levels, Enterprise first. */
const levels = [
  { elementId: 'l-ent', displayName: 'Example Works', parentId: null },
  { elementId: 'l-site', displayName: 'North site', parentId: 'l-ent' },
  { elementId: 'l-shop', displayName: 'Machine shop', parentId: 'l-site' },
  { elementId: 'l-asm', displayName: 'Assembly', parentId: 'l-site' },
  { elementId: 'l-south', displayName: 'South site', parentId: 'l-ent' },
  { elementId: 'l-test', displayName: 'Test cell', parentId: 'l-south' },
].map(l => ({ ...l, typeElementId: LEVEL, isComposition: false }))

/* Every device, with the area it sits in, its message rate a second in
 * the fake stream, and its state: offline and nodata show those dots. */
const KINDS = [
  ['Mill', 'l-shop', 4], ['Lathe', 'l-shop', 1.5], ['Press', 'l-shop', 0.4], ['Grinder', 'l-shop', 2],
  ['Robot cell', 'l-asm', 9], ['Conveyor', 'l-asm', 3], ['Screwdriver station', 'l-asm', 0.8],
  ['Leak tester', 'l-test', 0.2], ['Vision station', 'l-test', 6], ['Torque rig', 'l-test', 1],
]
const uuid = n => `d0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const all_devices = [
  { id: DEVICE, name: 'Mill 1 spindle', level: 'l-shop', rate: 4, state: 'online' },
]
for (let i = 0; i < 36; i++) {
  const [kind, level, rate] = KINDS[i % KINDS.length]
  const n = Math.floor(i / KINDS.length) + 1
  all_devices.push({
    id: uuid(i + 1), name: `${kind} ${n + (kind === 'Mill' ? 1 : 0)}`, level, rate,
    state: i === 2 ? 'offline' : i === 7 ? 'nodata' : 'online',
  })
}

/* The data points of a device: [section, point, value]. */
const POINTS = (d, i) => [
  ['Spindle', 'Speed_RPM', 1200 + 37 * i],
  ['Spindle', 'Load_Percent', 40 + (i * 7) % 50],
  ['Spindle', 'Temperature_C', 31.4 + (i % 9) * 1.7],
  ['Status', 'State', i % 5 ? 'Running' : 'Idle'],
  ['Status', 'Program', `OP-${2040 + i}`],
  ['Status', 'Part_Count', 1180 + 13 * i],
  ['Energy', 'Power_kW', 4.2 + (i % 6) * 1.3],
  ['Energy', 'Energy_Today_kWh', 38.5 + i * 2.1],
  ['Device_Information', 'Manufacturer', 'Example Machines'],
  ['Device_Information', 'Model', `EX-${300 + (i % 4) * 100}`],
  ['Device_Information', 'Serial', `SN-${String(10231 + i)}`],
]

/** The fake i3X for the devices the user can read. */
export function make_i3x (devices) {
  const by_id = new Map(devices.map((d, i) => [d.id, { ...d, i }]))
  const branch = (d, s) => `${d.id}:${s}`
  const leaf = (d, s, p) => `${d.id}:${s}:${p}`
  const points = d => POINTS(d, d.i)

  const value_of = d => {
    const components = {}
    for (const [s, p, v] of points(d)) {
      components[leaf(d, s, p)] = d.state === 'nodata'
        ? { value: null, quality: 'GoodNoData', timestamp: now() }
        : {
            value: v,
            quality: d.state === 'offline' ? 'Bad' : 'Good',
            timestamp: new Date(Date.now() - (d.state === 'offline' ? 3600e3 : 2000 + d.i * 7000)).toISOString(),
          }
    }
    return { elementId: d.id, isComposition: true, value: null, quality: 'GoodNoData', timestamp: now(), components }
  }

  const related = (id, rel) => {
    if (rel === 'HasChildren') {
      const kids = [
        ...levels.filter(l => l.parentId === id),
        ...devices.filter(d => d.level === id).map(d => ({
          elementId: d.id, displayName: d.name, typeElementId: 'device', isComposition: true, parentId: id,
        })),
      ]
      return kids.map(object => ({ sourceRelationship: 'HasChildren', object }))
    }
    const [dev, section] = id.split(':')
    const d = by_id.get(dev)
    if (!d) return []
    const objs = section
      ? points(d).filter(([s]) => s === section).map(([s, p]) =>
          ({ elementId: leaf(d, s, p), displayName: p, isComposition: false }))
      : [...new Set(points(d).map(([s]) => s))].map(s =>
          ({ elementId: branch(d, s), displayName: s, isComposition: true }))
    return objs.map(object => ({ sourceRelationship: 'HasComponent', object }))
  }

  /* The ids registered on the subscription, for the fake stream. */
  const registered = new Set()

  const routes = (url, body) => {
    if (url === 'v1/objects') return { success: true, result: levels }
    if (url === 'v1/objects/related')
      return { success: true, results: body.elementIds.map(id =>
        ({ success: true, elementId: id, result: related(id, body.relationshipType) })) }
    if (url === 'v1/objects/value')
      return { success: true, results: body.elementIds.map(id => by_id.has(id)
        ? { success: true, elementId: id, result: value_of(by_id.get(id)) }
        : { success: false, elementId: id, responseDetail: { status: 404, detail: 'Not found' } }) }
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

  /* The stream: every quarter second, each registered device sends
   * a value with the chance its rate gives. */
  const items = () => {
    const out = []
    for (const id of registered) {
      const d = by_id.get(id)
      if (!d || d.state !== 'online' || Math.random() > d.rate / 4) continue
      const [s, p, v] = points(d)[Math.floor(Math.random() * 3)]
      out.push({ elementId: leaf(d, s, p), value: typeof v === 'number' ? v + Math.random() : v,
        quality: 'Good', timestamp: now() })
    }
    return out
  }

  return { fetch, items }
}

/** Serve the i3X stream from `prefix`: fetchEventSource uses the
 * page's fetch, so the stream is answered here. */
export function serve_stream (prefix, items) {
  const real = window.fetch.bind(window)
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input.url
    if (!url.includes(`${prefix}v1/subscriptions/stream`)) return real(input, init)
    const enc = new TextEncoder()
    let timer
    const body = new ReadableStream({
      start (ctrl) {
        timer = setInterval(() => {
          const batch = items()
          if (batch.length) ctrl.enqueue(enc.encode(`data: ${JSON.stringify(batch)}\n\n`))
        }, 250)
        init?.signal?.addEventListener('abort', () => { clearInterval(timer); ctrl.close() })
      },
      cancel () { clearInterval(timer) },
    })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
  }
}

/* Sparkplug traffic for the visualiser: group, node, devices. */
const TRAFFIC = [
  ['North_Site-Machine_Shop', 'Edge_1', ['Mill_1', 'Mill_2', 'Lathe_1', 'Press_1']],
  ['North_Site-Machine_Shop', 'Edge_2', ['Grinder_1', 'Grinder_2']],
  ['North_Site-Assembly', 'Edge_3', ['Robot_Cell_1', 'Conveyor_1', 'Screwdriver_1']],
  ['North_Site-Test_Cell', 'Edge_4', ['Leak_Tester', 'Vision_1', 'Torque_Rig']],
  ['South_Site-Stores', 'Edge_5', ['Weigh_Scale', 'Door_Sensor']],
]

/** A fake MQTT client that publishes DATA from the devices above, and
 * now and then a DEATH or a command. */
export function make_mqtt () {
  const handlers = {}
  let timer
  const emit = (ev, ...a) => (handlers[ev] ?? []).forEach(h => h(...a))
  const empty = new Uint8Array(0)
  return {
    connected: true,
    on (ev, h) { (handlers[ev] ??= []).push(h); return this },
    subscribe () {
      for (const [g, n, ds] of TRAFFIC)
        for (const d of ds) emit('message', `spBv1.0/${g}/DDATA/${n}/${d}`, empty)
      timer = setInterval(() => {
        const [g, n, ds] = TRAFFIC[Math.floor(Math.random() * TRAFFIC.length)]
        const d = ds[Math.floor(Math.random() * ds.length)]
        emit('message', `spBv1.0/${g}/DDATA/${n}/${d}`, empty)
        if (Math.random() < 0.15) emit('message', `spBv1.0/${g}/NDATA/${n}`, empty)
      }, 120)
    },
    end () { clearInterval(timer); emit('end') },
  }
}

/* Alerts and cluster states for Home. */
export const alerts = [
  ['Node offline', 'Machine shop / Edge_2', 12],
  ['Device not responding', 'Assembly / Conveyor 1', 47],
  ['Disk nearly full', 'Test cell / Edge_4', 180],
].map(([type, device, mins], i) => ({
  uuid: `a0000000-0000-4000-8000-00000000000${i}`, type, device, since: new Date(Date.now() - mins * 60e3),
}))

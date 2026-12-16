/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * A device's connections, as the Manager changes them.
 *
 * Device Information names a device's first connection in
 * `connection`, any further ones in `connections`, and the ones it
 * cannot do without in `requiredConnections`. An origin map metric
 * reads through its own `Connection`, or the first connection if it
 * has none. See section 5 of
 * docs/design/2026-12-01-multiple-connections-design.md.
 *
 * Everything here is pure, so the tests drive it without stores.
 */

import {
  device_connection_list, direct_read_connection, driver_id, is_read_metric, metric_connection,
  metric_preferred, origin_map_metrics, PREFERRED_PREFIX, PREFERRED_TIMEOUT,
} from '@amrc-factoryplus/service-client'
import { directReadCounts, directReads, ruleOf, ruleText } from '@/lib/derived-rules.js'

/** The device's connection UUIDs, first connection first. */
export const deviceConnections = info => device_connection_list(info ?? {})

/**
 * The Device Information keys that hold the connections, for a merge
 * patch. Lists that are empty become null, so the patch removes them.
 *
 * @param {string[]} list The connections, first connection first.
 * @param {string[]} required The required connections.
 */
export function connectionKeys (list, required = []) {
  const [first = null, ...further] = list
  const req = (required ?? []).filter(u => list.includes(u))
  return {
    connection: first,
    connections: further.length ? further : null,
    requiredConnections: req.length ? req : null,
  }
}

/**
 * The Device Information patch that adds a connection to a device. The
 * first connection a device gets goes in `connection`.
 */
export function addConnectionPatch (info, uuid) {
  const list = deviceConnections(info)
  if (list.includes(uuid)) return null
  return connectionKeys([...list, uuid], info?.requiredConnections)
}

/**
 * The Device Information patch that removes a connection from a device,
 * or an error when a metric still reads through it. Removing the first
 * connection makes the next one first. A metric that names that one
 * keeps working, because a `Connection` naming the first connection
 * means the same as none.
 *
 * @returns {{patch: object|null, error: string|null}}
 */
export function removeConnectionPatch (info, uuid) {
  const n = metricCounts(info).get(uuid) ?? 0
  if (n > 0)
    return { patch: null, error: `${n} metric${n === 1 ? ' reads' : 's read'} through this connection. Move ${n === 1 ? 'it' : 'them'} first.` }
  const p = preferredCounts(info).get(uuid) ?? 0
  if (p > 0)
    return { patch: null, error: `${p} metric${p === 1 ? ' has' : 's have'} a preferred source on this connection. Move or remove ${p === 1 ? 'it' : 'them'} first.` }
  const list = deviceConnections(info).filter(u => u !== uuid)
  return {
    patch: {
      ...connectionKeys(list, info?.requiredConnections),
      ...(info?.preferredPaused?.includes(uuid) ? pausedPatch(info, uuid, false) : {}),
    },
    error: null,
  }
}

/**
 * The Device Information patch that pauses a connection's preferred
 * sources or starts them again. `preferredPaused` is absent when no
 * connection is paused (section 5.3 of the preferred source design).
 */
export function pausedPatch (info, uuid, paused) {
  const now = (info?.preferredPaused ?? []).filter(u => u !== uuid)
  if (paused) now.push(uuid)
  return { preferredPaused: now.length ? now : null }
}

/**
 * How many metrics have a preferred source on each connection.
 *
 * @param {object} info Device Information.
 * @param {object} [originMap] An origin map to count instead of the
 *   stored one.
 * @returns {Map<string, number>}
 */
export function preferredCounts (info, originMap = info?.originMap) {
  const out = new Map()
  for (const { metric } of origin_map_metrics(originMap)) {
    const u = metric_preferred(metric)?.connection
    if (u) out.set(u, (out.get(u) ?? 0) + 1)
  }
  return out
}

/**
 * The marker of a connection's preferred sources, from the Edge Agent's
 * metrics for it: whether one is in use, and its fault. Either is null
 * while the Manager has not seen the metric.
 *
 * @param {object} values Metric values by name.
 * @param {string} driverId The connection's driver id.
 * @returns {{inUse: boolean|null, fault: string|null}}
 */
export function preferredMarker (values, driverId) {
  const base = `${PREFERRED_PREFIX}${driverId}/`
  const inUse = values?.[`${base}In_Use`]
  const fault = values?.[`${base}Fault`]
  return {
    inUse: typeof inUse === 'boolean' ? inUse : null,
    fault: typeof fault === 'string' && fault !== '' && fault !== 'None' ? fault : null,
  }
}

/**
 * The connections a device uses only for preferred sources. Such a
 * connection cannot be required (section 8.3 of the preferred source
 * design).
 */
export function preferredOnlyConnections (info, originMap = info?.originMap) {
  const ordinary = metricCounts(info, originMap)
  return [...preferredCounts(info, originMap).keys()].filter(u => !ordinary.has(u))
}

/** The Device Information patch that makes a connection required or not. */
export function requiredPatch (info, uuid, required) {
  const now = (info?.requiredConnections ?? []).filter(u => u !== uuid)
  if (required) now.push(uuid)
  const list = deviceConnections(info)
  const req = now.filter(u => list.includes(u))
  return { requiredConnections: req.length ? req : null }
}

/**
 * How many read metrics go through each connection. A metric naming a
 * connection the device does not list is counted under that UUID. Each
 * direct read of a rule counts as a metric of its connection (section
 * 13.3 of the derived metrics design).
 *
 * @param {object} info Device Information.
 * @param {object} [originMap] An origin map to count instead of the
 *   stored one, such as the editor's unsaved model.
 * @returns {Map<string, number>}
 */
export function metricCounts (info, originMap = info?.originMap) {
  const out = new Map()
  for (const { metric } of origin_map_metrics(originMap)) {
    if (!is_read_metric(metric)) continue
    const u = metric_connection(info, metric)
    if (!u) continue
    out.set(u, (out.get(u) ?? 0) + 1)
  }
  for (const [u, n] of directReadCounts(info, originMap))
    out.set(u, (out.get(u) ?? 0) + n)
  return out
}

/**
 * Whether adding a connection to a device starts its driver: no device
 * on the node lists it yet, so the Edge Agent's pod restarts.
 *
 * @param {string} uuid The connection.
 * @param {object[]} devices Device store entries.
 * @param {string} node The node's UUID.
 */
export function connectionIsNewToNode (uuid, devices, node) {
  return !(devices ?? []).some(d => d.deviceInformation?.node === node
    && deviceConnections(d.deviceInformation).includes(uuid))
}

/**
 * The devices that list a connection, with how many metrics each reads
 * through it. Deleting a connection is refused while this is not empty.
 *
 * @param {string} uuid The connection.
 * @param {object[]} devices Device store entries.
 * @returns {{uuid: string, name: string, metrics: number}[]}
 */
export function connectionUsers (uuid, devices) {
  return (devices ?? [])
    .filter(d => deviceConnections(d.deviceInformation).includes(uuid))
    .map(d => ({
      uuid: d.uuid,
      name: d.name ?? d.deviceInformation?.sparkplugName ?? d.uuid,
      metrics: metricCounts(d.deviceInformation).get(uuid) ?? 0,
      preferred: preferredCounts(d.deviceInformation).get(uuid) ?? 0,
    }))
}

/** The text of a refused connection delete. */
export function connectionUsersText (users) {
  const uses = u => {
    const n = `${u.metrics} metric${u.metrics === 1 ? '' : 's'}`
    return u.preferred ? `${n}, ${u.preferred} preferred` : n
  }
  const list = users.map(u => `${u.name} (${uses(u)})`).join(', ')
  return `This connection is used by ${list}. Move or remove ${users.length === 1 ? 'that device\'s' : 'those devices\''} use of it first.`
}

/**
 * A preferred timeout as the connection dialog's field holds it: a
 * number, or undefined for an empty field, which means 1000 ms.
 */
export function preferredTimeoutValue (field) {
  if (field === null || field === undefined || field === '') return undefined
  return Number(field)
}

/**
 * The preferred timeout to save, or undefined when the field is empty
 * or 1000 ms. The timeout is saved only when it is not 1000 (section 11
 * of the preferred source design).
 */
export function savedPreferredTimeout (field) {
  const v = preferredTimeoutValue(field)
  return v === undefined || v === PREFERRED_TIMEOUT.default ? undefined : v
}

/* -------------------------------------------------------------------
 * The device page's Connections panel
 * ------------------------------------------------------------------- */

/** The prefix of the Edge Agent's alert for each of a device's
 * connections (section 8.4 of the multiple connections design). */
export const CONNECTION_ALERT_PREFIX = 'Alerts/Connection/'

/**
 * The live state of an ordinary connection, from what the Edge Agent
 * publishes: `up`, `down`, or null when the Manager cannot tell.
 *
 * The Edge Agent publishes nothing for a device that is dead, so no
 * connection of a dead device has a state. On a live device every
 * required connection is up, and so is the only active connection
 * (section 8.2). Otherwise the connection's alert says: Active is true
 * while it is down. Active is false while it is up and also while it
 * is starting, which lasts at most 30 seconds, so false shows as up.
 * A device with one active connection has no alert.
 *
 * @param {object} row A row of connectionPanelRows.
 * @param {object} s
 * @param {boolean|null} s.online Whether the device is alive.
 * @param {object} s.values The device's metric values by name.
 * @param {number} s.active How many active connections it has.
 * @returns {'up'|'down'|null}
 */
export function connectionLive (row, { online, values, active }) {
  if (online !== true || row.preferredOnly || row.missing) return null
  if (row.required) return 'up'
  if (row.metrics > 0 && active === 1) return 'up'
  const v = values?.[`${CONNECTION_ALERT_PREFIX}${row.driverId}/Active`]
  if (typeof v !== 'boolean') return null
  return v ? 'down' : 'up'
}

/**
 * The device's connections as the Connections panel lists them, first
 * connection first.
 *
 * @param {object} info Device Information.
 * @param {object} s
 * @param {object[]} s.connections Connection store entries.
 * @param {boolean} s.ready Whether the connection store has loaded.
 * @param {(uuid: string) => string} s.driverName A driver's name by UUID.
 * @param {object[]} [s.entries] The connection entries of the node's
 *   stored Edge Agent config, for the driver ids.
 * @param {boolean|null} [s.online] Whether the device is alive.
 * @param {object} [s.values] The device's Preferred_Source and
 *   Alerts/Connection metric values by name.
 */
export function connectionPanelRows (info, { connections, ready, driverName, entries = [], online = null, values = {} }) {
  const counts = metricCounts(info)
  const prefs = preferredCounts(info)
  const required = info?.requiredConnections ?? []
  const paused = info?.preferredPaused ?? []
  const rows = deviceConnections(info).map(uuid => {
    const c = (connections ?? []).find(x => x.uuid === uuid)
    const metrics = counts.get(uuid) ?? 0
    const preferred = prefs.get(uuid) ?? 0
    const entry = (entries ?? []).find(e => e.uuid === uuid) ?? { name: c?.name }
    const driverId = driver_id(entry)
    const marker = preferred && online !== false
      ? preferredMarker(values, driverId)
      : { inUse: null, fault: null }
    return {
      uuid,
      connection: c ?? null,
      missing: !c && !!ready,
      name: c?.name ?? uuid,
      driver: driverName(c?.configuration?.driver_uuid) ?? '',
      driverId,
      metrics,
      preferred,
      preferredOnly: preferred > 0 && metrics === 0,
      paused: paused.includes(uuid),
      ...marker,
      required: required.includes(uuid),
    }
  })
  const active = rows.filter(r => r.metrics > 0).length
  return rows.map(r => ({ ...r, live: connectionLive(r, { online, values, active }) }))
}

/* The words of a preferred source fault (section 8.5 of the preferred
 * source design). */
const FAULT_TEXT = {
  Driver: 'Driver fault',
  Clock: 'Clock out of step',
  Disagreement: 'Sources disagree',
  Timeout: 'Timing out',
}

/** The Tailwind classes of each status: the dot and the word. */
export const STATUS_CLASSES = {
  up: { dot: 'bg-green-600', word: '' },
  down: { dot: 'bg-red-500', word: 'text-red-800 font-medium' },
  starting: { dot: 'bg-yellow-500', word: '' },
  idle: { dot: 'bg-slate-400', word: '' },
  inUse: { dot: 'bg-green-600', word: 'text-green-800 font-medium' },
  paused: { dot: 'bg-slate-300', word: '' },
  fault: { dot: 'bg-red-500', word: 'text-red-800' },
}

/**
 * A row's status: its word and its tone, a key of STATUS_CLASSES, or
 * null when the row shows no status.
 *
 * A preferred source fault comes first. Then a connection with
 * ordinary uses shows its live state, and a connection with preferred
 * uses shows whether its preferred sources are paused, in use or idle.
 *
 * @returns {{word: string, tone: string}|null}
 */
export function connectionStatus (row) {
  if (row.missing) return null
  if (row.preferred && !row.paused && row.fault)
    return { word: FAULT_TEXT[row.fault] ?? row.fault, tone: 'fault' }
  if (!row.preferredOnly && row.live) return {
    up: { word: 'Up', tone: 'up' },
    down: { word: 'Down', tone: 'down' },
    starting: { word: 'Starting', tone: 'starting' },
  }[row.live] ?? null
  if (row.preferred) {
    if (row.paused) return { word: 'Paused', tone: 'paused' }
    if (row.inUse === true) return { word: 'In use', tone: 'inUse' }
    if (row.inUse === false) return { word: 'Idle', tone: 'idle' }
  }
  return null
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

/** The uses of a connection as the row's second line counts them. */
export function connectionUses (row) {
  if (row.preferredOnly) return `preferred for ${plural(row.preferred, 'metric', 'metrics')}`
  const n = plural(row.metrics, 'metric', 'metrics')
  return row.preferred ? `${n}, preferred for ${row.preferred}` : n
}

/** The row's second line after the status: driver and uses. */
export function connectionMeta (row) {
  return [row.missing ? null : row.driver, connectionUses(row)].filter(x => x).join(' · ')
}

/* Names as a sentence joins them. */
const joined = (names, word) => names.length < 2
  ? names.join('')
  : `${names.slice(0, -1).join(', ')} ${word} ${names.at(-1)}`

/**
 * The summary over the rows: when the device goes offline, or why it
 * is offline. Follows the alive rule of section 8.2 of the multiple
 * connections design: a device is alive while every required
 * connection is up and at least one active connection is up. A
 * connection used only for preferred sources never counts (section
 * 8.3 of the preferred source design).
 *
 * The device is offline when the Manager has seen it die, or when the
 * live states given break the rule. A dead device publishes nothing,
 * so its cause is named only when the states given show it; otherwise
 * the summary lists what takes it offline.
 *
 * @param {object[]} rows Rows with `live`.
 * @param {boolean|null} online Whether the device is alive.
 * @returns {{offline: boolean, label: string, text: string}}
 */
export function connectionSummary (rows, online = null) {
  const counted = rows.filter(r => !r.preferredOnly && !r.missing)
  const required = counted.filter(r => r.required)
  const active = counted.filter(r => r.metrics > 0)
  const ruled = active.length ? active : counted
  const notUp = r => r.live === 'down' || r.live === 'starting'
  const rule = required.length
    ? `${joined(required.map(r => r.name), 'or')} is down, or every connection is down`
    : 'Every connection is down'

  const reqOut = required.filter(notUp)
  const allOut = ruled.length > 0 && ruled.every(notUp)
  if (online !== false && !reqOut.length && !allOut)
    return { offline: false, label: 'Device goes offline when', text: rule }

  let text = rule
  if (reqOut.length) {
    const starting = reqOut.every(r => r.live === 'starting')
    text = `${joined(reqOut.map(r => r.name), 'and')} ${reqOut.length === 1 ? 'is' : 'are'} ${starting ? 'starting' : 'down'}`
  }
  else if (allOut) text = 'Every connection is down'
  return { offline: true, label: 'Device offline', text }
}

/**
 * The items of a row's menu. The role and the pause are changed here.
 * A connection with ordinary uses, or none, can be made required or
 * optional; a connection with preferred uses can have them paused or
 * resumed. Remove stays in the menu, disabled while the connection
 * has uses, with their count.
 *
 * @param {object} row
 * @param {object} s
 * @param {boolean} s.busy A change of the device's connections is
 *   being saved.
 * @param {boolean} s.canEdit The user may change the device's Edge
 *   Agent config.
 * @returns {object[]} Items with `action`, `label`, `disabled` and an
 *   optional `shortcut`, or `{separator: true}`.
 */
export function connectionMenu (row, { busy = false, canEdit = false } = {}) {
  const off = busy || !canEdit
  const items = []
  if (!row.preferredOnly)
    items.push({ action: 'required', label: row.required ? 'Mark as optional' : 'Mark as required', disabled: off })
  if (row.preferred)
    items.push({ action: 'paused', label: row.paused ? 'Resume preferred values' : 'Pause preferred values', disabled: off })
  if (!row.missing)
    items.push({ action: 'edit', label: 'Edit connection', disabled: off })
  items.push({ action: 'metrics', label: 'Show metrics', disabled: off })
  items.push({ separator: true })
  const uses = row.metrics + row.preferred
  items.push({
    action: 'remove',
    label: 'Remove',
    disabled: off || uses > 0,
    shortcut: uses ? plural(uses, 'metric', 'metrics') : null,
  })
  return items
}

/**
 * The metrics that use a connection, by path: those that read through
 * it, or have a rule with a direct read through it, and those with a
 * preferred source on it.
 *
 * @returns {{metrics: string[], preferred: string[]}}
 */
export function connectionMetricPaths (info, uuid, originMap = info?.originMap) {
  const metrics = []
  const preferred = []
  for (const { path, metric } of origin_map_metrics(originMap)) {
    if ((is_read_metric(metric) && metric_connection(info, metric) === uuid)
        || directReads(metric).some(({ input }) => direct_read_connection(info, input) === uuid))
      metrics.push(path)
    if (metric_preferred(metric)?.connection === uuid) preferred.push(path)
  }
  return { metrics, preferred }
}

/* -------------------------------------------------------------------
 * The node page's tables (design section 9.8)
 * ------------------------------------------------------------------- */

/**
 * The node's connections table rows: each connection with its driver's
 * name and how many devices list it.
 *
 * @param {object[]} connections Connection store entries of the node.
 * @param {object[]} devices Device store entries of the node.
 * @param {(uuid: string) => string} driverName The name of a driver by
 *   its UUID.
 */
export function connectionRows (connections, devices, driverName) {
  return (connections ?? []).map(c => ({
    ...c,
    _driver: driverName(c.configuration?.driver_uuid),
    _devices: (devices ?? [])
      .filter(d => deviceConnections(d.deviceInformation).includes(c.uuid)).length,
  }))
}

/**
 * The names of a device's connections, first connection first. A
 * connection the node does not have shows as its UUID.
 *
 * @param {object} info The device's Device Information.
 * @param {object[]} connections Connection store entries.
 */
export function deviceConnectionNames (info, connections) {
  const byUuid = new Map((connections ?? []).map(c => [c.uuid, c.name ?? c.uuid]))
  return deviceConnections(info).map(u => byUuid.get(u) ?? u)
}

/* Set or clear a metric's Connection so a metric on the first
 * connection carries no key. */
function stamp (metric, uuid, first) {
  if (!uuid || uuid === first) delete metric.Connection
  else metric.Connection = uuid
}

/**
 * Move every read metric of one connection to another, in the origin
 * map given, with every direct read of a rule that goes through it and
 * every preferred source on it. The addresses are kept. If the old connection is left with no metric
 * it leaves the device, and the new one takes its place in the list,
 * so on a device with one connection this is a change of connection.
 *
 * A rule is held as a string, so each rule whose direct reads change
 * is written back whole, and a rule with none is left as it was.
 *
 * @param {object} originMap Changed in place.
 * @param {object} info The device's connection keys now.
 * @param {string} from The connection to move from.
 * @param {string} to The connection to move to.
 * @returns {{moved: number, keys: object, rules: number}} `moved` counts
 *   metrics and direct reads, `rules` the rules rewritten, and `keys`
 *   are the device's connection keys after the move, as connectionKeys
 *   gives them.
 */
export function moveMetrics (originMap, info, from, to) {
  const before = deviceConnections(info)
  const metrics = origin_map_metrics(originMap)
  const eff = new Map(metrics.map(m => [m.metric, metric_connection(info, m.metric)]))

  let moved = 0
  for (const { metric } of metrics) {
    if (!is_read_metric(metric) || eff.get(metric) !== from) continue
    eff.set(metric, to)
    moved++
  }

  /* Each direct read with the connection it will use. */
  const reads = metrics.flatMap(({ metric }) => {
    const rule = ruleOf(metric)
    if (!rule) return []
    return directReads(metric).map(({ name }) => {
      const input = rule.Inputs[name]
      let u = direct_read_connection(info, input)
      if (u === from) {
        u = to
        moved++
      }
      return { metric, rule, input, u }
    })
  })

  /* A preferred source names its connection whether or not it is the
   * first one, so it is moved in place. */
  for (const { metric } of metrics) {
    if (metric_preferred(metric)?.connection !== from) continue
    metric.Preferred_Connection = to
    moved++
  }

  const used = new Set([
    ...[...eff.entries()].filter(([m]) => is_read_metric(m)).map(([, u]) => u),
    ...reads.map(r => r.u),
    ...metrics.map(({ metric }) => metric_preferred(metric)?.connection).filter(u => u),
  ])
  let list = [...before]
  if (!list.includes(to)) {
    const at = list.indexOf(from)
    if (at >= 0 && !used.has(from)) list[at] = to
    else list.push(to)
  }
  if (!used.has(from)) list = list.filter(u => u !== from)
  list = [...new Set(list)]

  const required = (info?.requiredConnections ?? [])
    .map(u => (u === from && !list.includes(from) ? to : u))
  const keys = connectionKeys(list, [...new Set(required)])
  if (!list.includes(from) && info?.preferredPaused?.includes(from))
    keys.preferredPaused = pausedPatch(info, from, false).preferredPaused
  /* The first connection may have changed, so every read metric and
   * every direct read is stamped again against the new one. */
  for (const { metric } of metrics)
    if (is_read_metric(metric)) stamp(metric, eff.get(metric), keys.connection)
  const changed = new Set()
  for (const r of reads) {
    const was = r.input.Connection
    stamp(r.input, r.u, keys.connection)
    if (r.input.Connection !== was) changed.add(r.metric)
  }
  for (const metric of changed) {
    const rule = reads.find(r => r.metric === metric).rule
    metric.Derived = ruleText(rule)
  }
  return { moved, keys, rules: changed.size }
}

/**
 * The connection a metric reads through, and whether the device has it.
 *
 * @returns {{uuid: string|null, missing: boolean}}
 */
export function metricConnectionState (info, metric) {
  const uuid = metric_connection(info, metric)
  return { uuid, missing: !!uuid && !deviceConnections(info).includes(uuid) }
}

/* ---------------------------------------------------------------------
 * Saving the origin map
 * ------------------------------------------------------------------- */

const is_obj = v => v && typeof v === 'object' && !Array.isArray(v)

/**
 * The merge patch that turns the origin map that was loaded into the
 * one being saved. A merge patch keeps every key it does not mention,
 * so each key that has gone is sent as an explicit null, Connection
 * included. A whole metric or group that has gone is sent as null.
 *
 * @param {object|null} loaded The origin map as it was loaded.
 * @param {object} current The origin map to save.
 * @returns {object}
 */
export function originMapPatch (loaded, current) {
  if (!is_obj(loaded)) return current
  const out = {}
  for (const [k, v] of Object.entries(current ?? {})) {
    out[k] = is_obj(v) && is_obj(loaded[k]) ? originMapPatch(loaded[k], v) : v
  }
  for (const k of Object.keys(loaded))
    if (!(k in (current ?? {}))) out[k] = null
  return out
}

/* ---------------------------------------------------------------------
 * CSV
 * ------------------------------------------------------------------- */

/**
 * Turn the Connection column of CSV rows from names into UUIDs, by the
 * device's connections. An empty name is the first connection, which a
 * metric holds as no key. A name that matches none of the device's
 * connections, or more than one, is reported and its row is left out.
 * Rows from a file with no Connection column are left as they are.
 *
 * The Preferred_Connection column is resolved the same way, except that
 * it names the first connection too, and an empty one is a metric with
 * no preferred source. A row with a preferred address or path and no
 * preferred connection is reported and left out.
 *
 * @param {{tagPath: string, fields: object}[]} rows From parseCsv.
 * @param {{uuid: string, name: string}[]} connections The device's
 *   connections, first connection first.
 * @returns {{rows: object[], problems: {tagPath: string, name: string, message: string}[]}}
 */
export function resolveCsvConnections (rows, connections) {
  const out = []
  const problems = []
  const first = connections[0]?.uuid ?? null
  for (const given of rows) {
    const row = resolvePreferred(given, connections, problems)
    if (!row) continue
    if (!('Connection' in row.fields)) {
      out.push(row)
      continue
    }
    const name = String(row.fields.Connection ?? '').trim()
    if (name === '') {
      out.push({ ...row, fields: { ...row.fields, Connection: '' } })
      continue
    }
    const hits = connections.filter(c => c.name === name)
    if (hits.length !== 1) {
      problems.push({
        tagPath: row.tagPath,
        name,
        message: hits.length
          ? `${row.tagPath}: more than one of the device's connections is called ${name}`
          : `${row.tagPath}: the device has no connection called ${name}`,
      })
      continue
    }
    out.push({ ...row, fields: { ...row.fields, Connection: hits[0].uuid === first ? '' : hits[0].uuid } })
  }
  return { rows: out, problems }
}

/* A row's Preferred_Connection as a UUID, or null when the row is
 * reported. A file with no such column leaves the row as it is. */
function resolvePreferred (row, connections, problems) {
  if (!('Preferred_Connection' in row.fields)) return row
  const name = String(row.fields.Preferred_Connection ?? '').trim()
  const filled = k => String(row.fields[k] ?? '').trim() !== ''
  if (name === '') {
    if (filled('Preferred_Address') || filled('Preferred_Path')) {
      problems.push({
        tagPath: row.tagPath, name,
        message: `${row.tagPath}: a preferred address needs a preferred connection`,
      })
      return null
    }
    return { ...row, fields: { ...row.fields, Preferred_Connection: '' } }
  }
  const hits = connections.filter(c => c.name === name)
  if (hits.length !== 1) {
    problems.push({
      tagPath: row.tagPath, name,
      message: hits.length
        ? `${row.tagPath}: more than one of the device's connections is called ${name}`
        : `${row.tagPath}: the device has no connection called ${name}`,
    })
    return null
  }
  return { ...row, fields: { ...row.fields, Preferred_Connection: hits[0].uuid } }
}

/* ---------------------------------------------------------------------
 * Edge Agent release
 * ------------------------------------------------------------------- */

/** The node metric an Edge Agent that reads config form 2 publishes. */
export const CONFIG_FORMAT_METRIC = 'Config_Format'

/** The message shown for an Edge Agent on the earlier release. */
export const AGENT_OLD_TEXT = 'Edge Agent needs upgrading'

/**
 * Which release an Edge Agent runs, as far as the Manager can tell.
 *
 * - `offline`: the node is not online.
 * - `current`: its last birth has Config_Format 2 or more.
 * - `old`: it is online and its last birth has no Config_Format.
 * - `unknown`: it is online and no birth has been seen yet.
 *
 * @param {object} s
 * @param {boolean|null} s.online
 * @param {object[]|null} s.birth The metrics of the last NBIRTH seen,
 *   or null.
 */
export function agentFormatState ({ online, birth }) {
  if (online === false) return 'offline'
  if (Array.isArray(birth)) {
    const m = birth.find(x => x?.name === CONFIG_FORMAT_METRIC)
    return m && Number(m.value) >= 2 ? 'current' : 'old'
  }
  return 'unknown'
}

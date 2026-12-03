/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * Pure helpers for the dataset page. Nothing here talks to a service,
 * so all of it is unit-tested in test/datasets-page.test.js.
 */

import { STRUCTURE, is_device_structure, is_metrics_structure } from '@/lib/datasets/constants.js'
import { direct_sources, included_in, fmt_window } from '@/lib/datasets/model.js'
import { i3x_leaf_id, metric_label, device_metric_labels, split_key, series_key, chartable } from '@/lib/datasets/series.js'

// The Data Access "Read dataset" permission, granted by Share.
export const READ_DATASET = 'ec48462e-37eb-4f56-8efa-83d813e85559'

export const TABS = [
    { id: 'overview',  label: 'Overview' },
    { id: 'data',      label: 'Data' },
    { id: 'use',       label: 'Use' },
    { id: 'release',   label: 'Release' },
    { id: 'add-ons',   label: 'Add-ons' },
    { id: 'structure', label: 'Structure' },
]

export const VOID_REASONS = ['Started late', 'Stopped late', 'Test', 'Wrong equipment', 'Other']

/**
 * The tabs a dataset page shows. Release only shows when the briefcase
 * exporter runs on this site: without it, a released dataset never
 * gets a briefcase.
 */
export function tabs_for ({ briefcases }) {
    return briefcases ? TABS : TABS.filter(t => t.id !== 'release')
}

/** The tab from the URL, or overview for anything unknown or hidden. */
export function tab_of (param, tabs = TABS) {
    return tabs.some(t => t.id === param) ? param : 'overview'
}

/**
 * The equipment a run was recorded on: from its run metadata, or the
 * source of its session when that is an equipment dataset.
 */
export function equipment_of (rec, byUuid) {
    if (!rec || rec.kind !== 'run') return null
    const id = rec.run?.equipment ?? (rec.structure === STRUCTURE.SESSION ? rec.config?.source : null)
    const eq = id ? byUuid[id] : null
    return eq?.kind === 'equipment' ? eq : (id && !eq ? { uuid: id, missing: true } : null)
}

/**
 * Datasets that include this one, from the structures you can see.
 * `parts` from Data Access is not used: it mixes what a dataset is
 * made of with what includes it. The delete dialog's 409 list is the
 * full picture.
 */
export function included_list (rec, byUuid) {
    if (!rec) return []
    return [...new Set(included_in(rec.uuid, byUuid))].filter(id => id !== rec.uuid)
}

/** Map a device dataset UUID to its device UUID; keep anything else. */
function to_device (id, byUuid) {
    const r = byUuid[id]
    return is_device_structure(r?.structure) && r.config?.source ? r.config.source : id
}

/**
 * Whether the equipment's devices changed after a run was recorded.
 * The run keeps a snapshot in `run.devices` (device datasets or
 * devices). Returns null when nothing can be compared, otherwise
 * { added, removed } as device UUIDs (both empty when unchanged).
 */
export function equipment_change (run_rec, current_device_datasets, byUuid) {
    const snap = run_rec?.run?.devices
    if (!Array.isArray(snap) || !snap.length || !current_device_datasets) return null
    const before = new Set(snap.map(id => to_device(id, byUuid)))
    const now = new Set(current_device_datasets.map(id => to_device(id, byUuid)))
    return {
        added: [...now].filter(d => !before.has(d)),
        removed: [...before].filter(d => !now.has(d)),
    }
}

/**
 * The items a process or part groups. A group is a union of runs, or
 * a session over such a union.
 */
export function group_items (rec, byUuid) {
    const src = direct_sources(rec)
    if (rec?.structure === STRUCTURE.SESSION && src.length === 1) {
        const inner = byUuid[src[0]]
        if (inner?.structure === STRUCTURE.UNION) return direct_sources(inner)
    }
    return src
}

/**
 * Labels set on equipment for its device datasets, for every
 * equipment dataset this one reaches (itself, or the equipment of its
 * runs). Returns { [device dataset uuid]: label }.
 */
export function labels_for (rec, byUuid) {
    const out = {}
    const seen = new Set()
    const walk = id => {
        if (seen.has(id)) return
        seen.add(id)
        const r = byUuid[id]
        if (!r) return
        if (r.kind === 'equipment') Object.assign(out, r.labels ?? {})
        if (r.run?.equipment) walk(r.run.equipment)
        for (const s of direct_sources(r)) walk(s)
    }
    if (rec) walk(rec.uuid)
    return out
}

/* ------------------------------------------------------------------
 * Metrics
 * ------------------------------------------------------------------ */

/** Total historised metrics over a list of devices. */
export function metric_total (devices) {
    return devices.reduce((n, d) => n + (d?.metrics?.length ?? 0), 0)
}

// Groups that describe the device or drive it, not what it measures.
const LAST_GROUPS = new Set(['Player_Controls', 'Device_Information'])

/**
 * A device's metrics in picker order: ones that can be charted first,
 * then text, and anything under Player_Controls or Device_Information
 * last. Otherwise the order stays as it was.
 */
export function picker_order (metrics) {
    const rank = m => (LAST_GROUPS.has(String(m.path ?? '').split('/')[0]) ? 2 : 0) + (chartable(m.type) ? 0 : 1)
    return metrics.map((m, i) => [rank(m), i, m]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2])
}

/*
 * A device's metrics as a tree of their path segments, as the origin
 * map and the i3X Explorer lay them out. A folder is
 * { name, path, folders, metrics }; metrics keep picker_order. At each
 * level folders come first, then metrics, then the Player_Controls
 * and Device_Information folders.
 */
function metric_folders (metrics) {
    const root = { name: '', path: '', folders: new Map(), metrics: [] }
    for (const m of picker_order(metrics ?? [])) {
        const segs = String(m.path ?? '').split('/').filter(Boolean)
        let at = root
        segs.slice(0, -1).forEach((s, i) => {
            if (!at.folders.has(s)) at.folders.set(s, { name: s, path: segs.slice(0, i + 1).join('/'), folders: new Map(), metrics: [] })
            at = at.folders.get(s)
        })
        at.metrics.push(m)
    }
    return root
}

/** The folder key for the Data tab tree: device UUID and folder path. */
export const folder_key = (device, path) => `${device}\u0000${path}`

/**
 * The Data tab's metric picker rows, top down. Each device is a row,
 * and under it its metrics nest in folders by path segment:
 *
 *   { kind: 'device', key, device, depth: 0, open, count }
 *   { kind: 'folder', key, device, name, label, path, depth, open, count }
 *   { kind: 'metric', key, device, metric, label, depth, pinned }
 *
 * `count` is the metrics under the row the search shows. A device is
 * open by default when it is the only one or holds a pin; a folder when
 * it holds a pin. `opened` (key -> boolean) overrides the default.
 * While searching, only rows with a match show, and they are all open.
 *
 * @param devices  [{ uuid, name, metrics: [{ path, name, unit, type }] }]
 * @param opts.query   search text
 * @param opts.opened  Map or object of key -> boolean
 * @param opts.pinned  (device uuid, path) => boolean
 */
export function metric_tree_rows (devices, { query = '', opened = {}, pinned = () => false } = {}) {
    const words = (query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean)
    const get = k => opened instanceof Map ? opened.get(k) : opened[k]
    const rows = []
    const list = devices ?? []

    for (const d of list) {
        // The picker notes a device with no metrics under the tree instead.
        if (!d.metrics?.length) continue
        const labels = device_metric_labels(d.metrics)
        const shows = m => !words.length || words.every(w =>
            `${m.path} ${m.name ?? ''} ${labels.get(m.path) ?? ''} ${m.unit ?? ''}`.toLowerCase().includes(w))
        const has_pin = m => pinned(d.uuid, m.path)

        // Walk a folder: the rows under it, its count and whether it holds a pin.
        const walk = (f, depth) => {
            const out = []
            let count = 0, pin = false
            const sub = (g) => {
                const key = folder_key(d.uuid, g.path)
                const r = walk(g, depth + 1)
                if (!r.count) return
                count += r.count
                pin ||= r.pin
                const open = words.length ? true : get(key) ?? r.pin
                out.push({ kind: 'folder', key, device: d.uuid, name: g.name, label: metric_label(g.name), path: g.path, depth, open, count: r.count })
                if (open) out.push(...r.rows)
            }
            const folders = [...f.folders.values()]
            const last = g => depth === 1 && LAST_GROUPS.has(g.name)
            folders.filter(g => !last(g)).forEach(sub)
            for (const m of f.metrics) {
                if (!shows(m)) continue
                count++
                const p = has_pin(m)
                pin ||= p
                const segs = String(m.path).split('/').filter(Boolean)
                out.push({ kind: 'metric', key: series_key(d.uuid, m.path), device: d.uuid, metric: m,
                    label: metric_label(segs.at(-1) ?? m.path), depth, pinned: p })
            }
            folders.filter(last).forEach(sub)
            return { rows: out, count, pin }
        }

        const r = walk(metric_folders(d.metrics), 1)
        if (words.length && !r.count) continue
        const key = folder_key(d.uuid, '')
        const open = words.length ? true : get(key) ?? (list.length === 1 || r.pin)
        rows.push({ kind: 'device', key, device: d, depth: 0, open, count: r.count })
        if (open) rows.push(...r.rows)
    }
    return rows
}

/**
 * Every folder and device key in metric_tree_rows' tree, for Expand all.
 */
export function metric_tree_keys (devices) {
    const keys = []
    for (const d of devices ?? []) {
        keys.push(folder_key(d.uuid, ''))
        const walk = f => {
            for (const g of f.folders.values()) {
                keys.push(folder_key(d.uuid, g.path))
                walk(g)
            }
        }
        walk(metric_folders(d.metrics))
    }
    return keys
}

/* ------------------------------------------------------------------
 * Structure tree
 * ------------------------------------------------------------------ */

/**
 * Flatten a structure_tree into rows for the Structure tab, each with
 * plain wording. `deviceName(uuid)` names a device. Equipment members
 * carry the label their parent gives them.
 */
export function tree_rows (tree, { deviceName = () => null, now = Date.now() } = {}) {
    const rows = []
    const walk = (node, parent) => {
        const r = node.record
        const label = parent?.kind === 'equipment' ? parent.labels?.[node.uuid] ?? null : null
        rows.push({
            uuid: node.uuid,
            depth: node.depth,
            name: r?.name ?? null,
            kind: r?.kind ?? null,
            structure: node.structure,
            label,
            cycle: node.cycle,
            unknown: !r || (!node.structure && !node.cycle),
            invalid: !!r?.invalid,
            wording: wording(node, deviceName, now),
        })
        if (!node.cycle) for (const c of node.children) walk(c, r)
    }
    walk(tree, null)
    return rows
}

function wording (node, deviceName, now) {
    const r = node.record
    if (node.cycle) return 'already shown above (a loop)'
    if (!r) return 'a dataset you cannot see'
    if (r.invalid) return 'reported as invalid by the service'
    if (!node.structure) return 'structure not visible to you'
    if (is_device_structure(node.structure)) {
        return `device ${deviceName(r.config?.source) ?? r.name ?? r.config?.source ?? 'unknown'}`
    }
    if (is_metrics_structure(node.structure)) {
        const n = r.config?.metrics?.length ?? 0
        return `${n} ${n === 1 ? 'metric' : 'metrics'} of device ${deviceName(r.config?.source) ?? r.config?.source ?? 'unknown'}`
    }
    if (node.structure === STRUCTURE.UNION) {
        const n = node.children.length
        return `combines ${n} ${n === 1 ? 'dataset' : 'datasets'}`
    }
    if (node.structure === STRUCTURE.SESSION) {
        return `limited to ${fmt_window(r.config?.from, r.config?.to, now)}`
    }
    return 'unknown structure'
}

/**
 * A structure type, in words. The older device kinds and the ones that
 * read the UNS have the same names: which store a dataset reads from is
 * not something a person chooses.
 */
export function structure_type (structure) {
    if (is_device_structure(structure)) return 'Device'
    if (is_metrics_structure(structure)) return 'Device metrics'
    switch (structure) {
        case STRUCTURE.UNION:   return 'Union components'
        case STRUCTURE.SESSION: return 'Session limits'
        case STRUCTURE.INVALID: return 'Invalid'
        default:                return 'Unknown'
    }
}

/* ------------------------------------------------------------------
 * Pins
 * ------------------------------------------------------------------ */

/**
 * Pins whose device is no longer in the dataset. `devices` are the
 * dataset's resolved device UUIDs.
 */
export function stale_pins (keys, devices) {
    const have = new Set(devices ?? [])
    return keys.filter(k => !have.has(split_key(k)?.device))
}

/**
 * What a chart or sparkline needs for each pin, from the device list:
 * { key, device, path, type, unit, label, deviceName, elementId }.
 * Pins for metrics that can no longer be charted are left out. When
 * `devices` (the dataset's resolved device UUIDs) is given, pins for
 * any other device are left out too: the service refuses a request
 * that charts a device the dataset does not cover. With `text`, text
 * metrics are kept, marked `text: true`, to draw as states.
 */
export function pinned_entries (keys, deviceByUuid, devices = null, { text = false } = {}) {
    const have = devices ? new Set(devices) : null
    const out = []
    for (const key of keys) {
        const { device, metric: path } = split_key(key)
        if (have && !have.has(device)) continue
        const dev = deviceByUuid[device]
        const m = dev?.metrics?.find(x => x.path === path)
        const is_text = !!m && !chartable(m.type)
        if (is_text && !text) continue
        out.push({
            text: is_text,
            key,
            device,
            path,
            type: m?.type ?? null,
            unit: m?.unit ?? null,
            label: device_metric_labels(dev?.metrics).get(path) ?? metric_label(m?.name ?? path.split('/').pop()),
            deviceName: dev?.name ?? device.slice(0, 8),
            elementId: dev?.originMap ? i3x_leaf_id(dev.originMap, device, path) : null,
        })
    }
    return out
}

/* ------------------------------------------------------------------
 * Live values
 * ------------------------------------------------------------------ */

/**
 * What the Live badge shows, from useChartSeries: 'live', 'denied', or
 * null for nothing.
 *
 * At coarse buckets (`stream` false) the chart refetches its newest
 * buckets and i3X is not used, so a live view is live. At fine buckets
 * the values come from i3X: the badge shows only once i3X streams at
 * least one metric, and says so when i3X refused them all.
 *
 * @param live    the view includes now
 * @param stream  the view takes i3X values
 * @param status  useI3xLive status: 'off', 'live', 'denied' or 'unavailable'
 */
export function live_badge (live, stream, status) {
    if (!live) return null
    if (!stream) return 'live'
    if (status === 'live') return 'live'
    if (status === 'denied') return 'denied'
    return null
}

// Shown in place of Live when i3X does not show the person the devices.
export const LIVE_DENIED = 'Live values need i3X access'

/**
 * Devices from a Data Access contents answer, by UUID, in the shape
 * the device store gives ({ uuid, name, metrics: [{ path, name, type,
 * unit }] }). Someone who can read a dataset may not be able to read
 * its devices in ConfigDB, so the page falls back to these. A device
 * listed once per store gets the union of its metrics.
 */
export function contents_devices (contents) {
    const out = {}
    for (const d of contents?.devices ?? []) {
        const dev = out[d.uuid] ??= { uuid: d.uuid, name: d.name ?? d.uuid.slice(0, 8), metrics: [] }
        const have = new Set(dev.metrics.map(m => m.path))
        for (const m of d.metrics ?? []) {
            if (have.has(m.path)) continue
            have.add(m.path)
            dev.metrics.push({ path: m.path, name: m.path.split('/').pop(), type: m.type ?? null, unit: m.unit ?? null })
        }
    }
    return out
}

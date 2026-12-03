/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The Datasets tree: the i3X Explorer's hierarchy beside the timeline.
 * It is rebuilt from what the Datasets store already holds, so it
 * costs no i3X calls of its own. ISA-95 levels come from i3X, each
 * device sits under its deepest level, and a device's components and
 * metrics come from its origin map, with the elementIds i3X gives them
 * (acs-i3x/lib/object-tree.ts). Rows, paging and the sticky header
 * follow the i3X Explorer's tree (i3x-explorer/src/components/tree).
 *
 * Pure functions: tested in test/datasets-tree.test.js.
 */

import { I3X_METADATA_KEYS, has_children, i3x_id, chartable, y_range } from './series.js'
import { NO_PATH } from './i3x-devices.js'

// Every row is the same height, as in the i3X Explorer.
export const ROW_H = 28
// Indent per level, and where the first guide line sits.
export const INDENT = 16
export const GUIDE_X = 15
// Ancestors held at the top of the frame while their rows are scrolled away.
export const MAX_STICKY_ROWS = 3
// Children shown under one parent before a "Show more" row.
export const CHILD_PAGE_SIZE = 50
// A few more than a page are shown rather than hidden behind "Show more".
export const CHILD_PAGE_SLACK = 10
const MAX_DEPTH = 20

// The pins store key for metrics pinned in the tree, not in a dataset.
export const TREE_PINS = 'tree'
// Pinning a level, device or component pins every metric under it, as
// subscribing to one does in the i3X Explorer. More than PIN_CONFIRM at
// once asks first, and the tree holds at most PIN_MAX pins.
export const PIN_CONFIRM = 50
export const PIN_MAX = 1000
// Results the search lists, as in the i3X Explorer.
export const SEARCH_MAX = 50

const collator = new Intl.Collator('en-GB', { numeric: true, sensitivity: 'base' })
const by_name = (a, b) => collator.compare(a.name ?? '', b.name ?? '') || String(a.id).localeCompare(String(b.id))

/**
 * The hierarchy: ISA-95 levels, with each device under its deepest
 * level. A device i3X does not list is placed by the names in its
 * ConfigDB path, and a level that only such a device names is made
 * from its path (`synthetic`, with no i3X elementId). Devices with no
 * path go under one last root, `unplaced`.
 *
 * @param levels   i3X isa95-level objects: [{ elementId, displayName, parentId }]
 * @param devices  the store's deviceIndex: [{ uuid, name, parent, path, metrics, originMap }]
 * @returns the root nodes. A level is { id, kind: 'level', name,
 *   children }; a device is { id, kind: 'device', name, device, info }.
 *   Levels list their levels first, then their devices, each by name.
 */
export function build_hierarchy (levels, devices) {
    const byId = new Map()
    for (const l of levels ?? []) {
        if (!l?.elementId || byId.has(l.elementId)) continue
        byId.set(l.elementId, { id: l.elementId, kind: 'level', name: l.displayName || l.elementId, parentId: l.parentId ?? null, children: [] })
    }
    const roots = []
    for (const n of byId.values()) {
        const p = n.parentId && n.parentId !== n.id ? byId.get(n.parentId) : null
        if (p) p.children.push(n)
        else roots.push(n)
    }

    // Levels by their path of names, for devices placed by path.
    const byPath = new Map()
    const seen = new Set()
    const index = (n, names) => {
        if (seen.has(n.id)) return
        seen.add(n.id)
        const path = [...names, n.name]
        const k = path.join('\u0000')
        if (!byPath.has(k)) byPath.set(k, n)
        for (const c of n.children) index(c, path)
    }
    for (const r of roots) index(r, [])

    const level_for = path => {
        let parent = null
        for (let i = 0; i < path.length; i++) {
            const k = path.slice(0, i + 1).join('\u0000')
            let n = byPath.get(k)
            if (!n) {
                n = { id: `path:${k}`, kind: 'level', name: path[i], synthetic: true, children: [] }
                byPath.set(k, n)
                ;(parent ? parent.children : roots).push(n)
            }
            parent = n
        }
        return parent
    }

    let unplaced = null
    for (const d of devices ?? []) {
        if (!d?.uuid) continue
        const node = { id: d.uuid, kind: 'device', name: d.name ?? d.uuid.slice(0, 8), device: d.uuid, info: d }
        const direct = d.parent ? byId.get(d.parent) : null
        const at = direct ?? (d.path?.length ? level_for(d.path) : null)
        if (at) at.children.push(node)
        else {
            unplaced ??= { id: 'unplaced', kind: 'level', name: NO_PATH, unplaced: true, synthetic: true, children: [] }
            unplaced.children.push(node)
        }
    }

    const sorted = new Set()
    const finish = n => {
        if (sorted.has(n)) return
        sorted.add(n)
        const lv = n.children.filter(c => c.kind === 'level').sort(by_name)
        const dv = n.children.filter(c => c.kind === 'device').sort(by_name)
        n.children = [...lv, ...dv]
        for (const c of lv) finish(c)
    }
    roots.sort(by_name)
    for (const r of roots) finish(r)
    if (unplaced) { finish(unplaced); roots.push(unplaced) }
    return roots
}

/*
 * A device's components and metrics, as i3X lists them: an origin map
 * entry with children is a component, a typed entry without is a
 * metric. Built when first needed and kept per origin map.
 */
const objectCache = new WeakMap()

export function object_children (originMap, device) {
    if (!originMap || typeof originMap !== 'object') return []
    const hit = objectCache.get(originMap)
    if (hit?.device === device) return hit.children
    const walk = (node, parent, prefix) => {
        const out = []
        for (const [key, value] of Object.entries(node)) {
            if (I3X_METADATA_KEYS.has(key) || value == null || typeof value !== 'object') continue
            const typed = typeof value.Sparkplug_Type === 'string'
            const kids = has_children(value)
            if (!typed && !kids) continue
            const id = i3x_id(value, parent, key)
            const path = prefix ? `${prefix}/${key}` : key
            if (typed && !kids) {
                out.push({
                    id, kind: 'metric', name: key, device, path,
                    type: value.Sparkplug_Type,
                    unit: value.Eng_Unit ?? null,
                    recorded: value.Record_To_Historian !== false,
                })
            }
            else out.push({ id, kind: 'component', name: key, device, path, children: walk(value, id, path) })
        }
        return out
    }
    const children = walk(originMap, device, '')
    objectCache.set(originMap, { device, children })
    return children
}

/** What sits directly under a node. */
export function children_of (node) {
    if (node.kind === 'device') return object_children(node.info?.originMap, node.device)
    return node.children ?? []
}

/**
 * The rows the tree shows, top down. Each node row:
 *   { key, id, kind, name, depth, index, parentIndex, open, expandable,
 *     count, node }
 * plus, for metrics and components, `device` and `path`. A parent with
 * more than a page of children shows the first page and a row
 *   { kind: 'more', key, parent, depth, index, parentIndex, hidden }.
 *
 * @param roots    from build_hierarchy
 * @param is_open  id => boolean
 * @param limits   id => how many children to show, after "Show more"
 */
export function tree_rows (roots, { is_open = () => false, limits = {} } = {}) {
    const rows = []
    const walk = (node, depth, parentIndex, ancestors) => {
        if (depth > MAX_DEPTH || ancestors.has(node.id)) return
        const kids = children_of(node)
        const index = rows.length
        const expandable = kids.length > 0
        const open = expandable && !!is_open(node.id)
        rows.push({
            key: node.id, id: node.id, kind: node.kind, name: node.name, depth, index, parentIndex,
            open, expandable, count: expandable ? kids.length : 0, node,
            device: node.device ?? null, path: node.path ?? null,
        })
        if (!open) return
        const under = new Set(ancestors).add(node.id)
        const limit = limits[node.id] ?? CHILD_PAGE_SIZE
        const shown = kids.length <= limit + CHILD_PAGE_SLACK ? kids.length : limit
        for (let i = 0; i < shown; i++) walk(kids[i], depth + 1, index, under)
        if (shown < kids.length) {
            rows.push({ kind: 'more', key: `${node.id}#more`, parent: node.id, depth: depth + 1, index: rows.length, parentIndex: index, hidden: kids.length - shown, shown })
        }
    }
    for (const r of roots ?? []) walk(r, 0, -1, new Set())
    return rows
}

/** The rows from `first` to `last` (inclusive) are in view, with some to spare. */
export function visible_range (count, scroll_top, client_height, overscan = 10) {
    const first = Math.max(0, Math.floor(scroll_top / ROW_H) - overscan)
    const last = Math.min(count - 1, Math.ceil((scroll_top + client_height) / ROW_H) + overscan)
    return { first, last }
}

/** A row's ancestors' indexes, root first. */
export function ancestor_indexes (rows, i) {
    const out = []
    for (let a = rows[i]?.parentIndex; a != null && a >= 0; a = rows[a].parentIndex) out.unshift(a)
    return out
}

/**
 * The rows held at the top of the frame, as the i3X Explorer holds
 * them: the ancestors of the first row in view, at most `max`, nearest
 * last. The held rows cover rows of their own, so the chain is worked
 * out again for the row just below them until it settles.
 */
export function sticky_rows (rows, scroll_top, max = MAX_STICKY_ROWS) {
    const first = Math.max(0, Math.floor(scroll_top / ROW_H))
    if (first <= 0 || !rows?.length) return []
    // The held rows cover as many rows as they number, so they are the
    // ancestors of the row just below them. The i3X Explorer offsets by
    // the uncapped chain, which picks a row too far down past depth 3.
    // At the end of a subtree there may be no fixed point: holding n
    // rows uncovers a deeper row, holding more a shallower one. Hold the
    // longer chain then, as the rows push up, unless it would hold a row
    // that is itself in view.
    const held_for = n => ancestor_indexes(rows, Math.min(first + n, rows.length - 1)).slice(-max)
    const above = chain => chain.every(i => i < first + chain.length)
    let held = held_for(0)
    for (let k = 0; k < 4; k++) {
        const next = held_for(held.length)
        if (next.length === held.length) return next
        const back = held_for(next.length)
        if (back.length === held.length) {
            const [long, short] = next.length > held.length ? [next, held] : [held, next]
            return above(long) ? long : short
        }
        held = next
    }
    return above(held) ? held : held_for(0).filter(i => i < first)
}

/** Where to scroll so row `i` sits just below the rows held above it. */
export function jump_offset (rows, i, max = MAX_STICKY_ROWS) {
    return Math.max(0, (i - Math.min(ancestor_indexes(rows, i).length, max)) * ROW_H)
}

/** The index past the last row under row `i`. */
export function subtree_end (rows, i) {
    const d = rows[i]?.depth
    if (d == null) return i
    let j = i + 1
    while (j < rows.length && rows[j].depth > d) j++
    return j
}

/** Every device at or under a node, for a collapsed level's strip. */
export function devices_under (node, cap = Infinity) {
    const out = []
    const seen = new Set()
    const walk = n => {
        if (out.length >= cap || seen.has(n)) return
        seen.add(n)
        if (n.kind === 'device') { out.push(n.device); return }
        for (const c of n.children ?? []) walk(c)
    }
    walk(node)
    return out
}

/**
 * The metrics with a line at or under a node, tree order, up to `cap`.
 * Pinning the node pins these.
 */
export function metrics_under (node, cap = Infinity) {
    const out = []
    const seen = new Set()
    const walk = n => {
        if (out.length >= cap || seen.has(n)) return
        seen.add(n)
        if (n.kind === 'metric') {
            if (metric_chartable(n)) out.push(n)
            return
        }
        for (const c of children_of(n)) walk(c)
    }
    walk(node)
    return out
}

/*
 * Search, as the i3X Explorer searches (acs/searchMatch.ts there): case,
 * spaces and punctuation are ignored, and every typed word must be in
 * the name, in any order. An element ID matches as typed.
 */
const squash = text => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** The words of a query, squashed. Empty for a blank query. */
export function query_words (query) {
    return String(query ?? '').split(/[^\p{L}\p{N}]+/u).map(squash).filter(Boolean)
}

/** Whether a node with this name and elementId matches the query. */
export function matches_query (name, id, query) {
    const words = query_words(query)
    if (!words.length) return false
    const name_s = squash(name)
    if (words.every(w => name_s.includes(w))) return true
    return typeof id === 'string' && id.toLowerCase().includes(String(query).trim().toLowerCase())
}

/** 0 when the name starts with the whole query run together, else 1. */
export function match_rank (name, query) {
    return squash(name).startsWith(query_words(query).join('')) ? 0 : 1
}

/* A level made from a ConfigDB path has no i3X elementId to match. */
const real_id = n => n.synthetic ? null : n.id

/**
 * Nodes whose name or elementId matches the query: levels, devices,
 * components and metrics, in tree order up to `max`, then the closest
 * matches first. Each: { id, kind, name, path (ancestor names),
 * ancestors (ancestor nodes), node }.
 */
export function search_tree (roots, query, max = SEARCH_MAX) {
    if (!query_words(query).length) return []
    const out = []
    const seen = new Set()
    const walk = (n, ancestors) => {
        if (out.length >= max || seen.has(n)) return
        seen.add(n)
        if (matches_query(n.name, real_id(n), query)) {
            out.push({ id: n.id, kind: n.kind, name: n.name, path: ancestors.map(a => a.name), ancestors, node: n })
        }
        if (n.kind === 'metric') return
        const kids = children_of(n)
        if (!kids.length) return
        const under = [...ancestors, n]
        for (const c of kids) walk(c, under)
    }
    for (const r of roots ?? []) walk(r, [])
    return out.sort((a, b) => match_rank(a.name, query) - match_rank(b.name, query) || collator.compare(a.name ?? '', b.name ?? ''))
}

/** The nodes above the node with this id, root first, or null if it is not in the tree. */
export function find_path (roots, id) {
    const seen = new Set()
    const walk = (n, ancestors) => {
        if (seen.has(n)) return null
        seen.add(n)
        if (n.id === id) return ancestors
        if (n.kind === 'metric') return null
        const under = [...ancestors, n]
        for (const c of children_of(n)) {
            const hit = walk(c, under)
            if (hit) return hit
        }
        return null
    }
    for (const r of roots ?? []) {
        const hit = walk(r, [])
        if (hit) return hit
    }
    return null
}

/**
 * What to open, and how far to page, so the node at the end of `path`
 * (from find_path, then the node's id) shows: { open: [ids], limits:
 * { parent id: children to show } } for children past the first page.
 */
export function reveal_plan (path, id) {
    const open = path.map(n => n.id)
    const limits = {}
    for (let i = 0; i < path.length; i++) {
        const next = path[i + 1]?.id ?? id
        const at = children_of(path[i]).findIndex(c => c.id === next)
        if (at >= CHILD_PAGE_SIZE) limits[path[i].id] = at + 1
    }
    return { open, limits }
}

/** Whether a metric row can have a line: recorded and numeric. */
export function metric_chartable (node) {
    return node?.kind === 'metric' && node.recorded !== false && chartable(node.type)
}

/**
 * An SVG path for a lane: `rows` ([[ms, value|null]]) over [from, to]
 * drawn `width` by `height`, fitted to the values in view. A null value
 * lifts the pen. `step` holds each value until the next.
 */
export function line_path (rows, { from, to, width, height, step = false, pad = 4 }) {
    if (!rows?.length || !(to > from) || !(width > 0)) return ''
    const yr = y_range(rows, from, to)
    if (!yr) return ''
    const sx = width / (to - from)
    const sy = (height - 2 * pad) / (yr.max - yr.min)
    const f = n => (Math.round(n * 10) / 10).toString()
    let d = ''
    let pen = false
    for (const [t, v] of rows) {
        if (v == null) { pen = false; continue }
        const x = f((t - from) * sx)
        const y = f(pad + (yr.max - v) * sy)
        if (!pen) d += `M${x} ${y}`
        else if (step) d += `H${x}V${y}`
        else d += `L${x} ${y}`
        pen = true
    }
    return d
}

const NUMBER = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 3 })
const SIGNIFICANT = new Intl.NumberFormat('en-GB', { maximumSignificantDigits: 4 })

/** A metric's latest value as the tree shows it. */
export function fmt_value (v) {
    if (v == null) return ''
    if (typeof v === 'number') {
        if (!Number.isFinite(v)) return String(v)
        return Math.abs(v) >= 1000 || Number.isInteger(v) ? NUMBER.format(Math.round(v)) : SIGNIFICANT.format(v)
    }
    if (typeof v === 'boolean') return v ? 'True' : 'False'
    if (typeof v === 'object') return JSON.stringify(v)
    return String(v)
}

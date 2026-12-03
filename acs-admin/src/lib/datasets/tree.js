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
// The pins store key for what the eye button opened in the Data view:
// a set apart from the tree's pins, replaced at each opening.
export const TREE_SELECTED = 'tree-selected'
// Pinning a level, device or component pins every metric under it, as
// subscribing to one does in the i3X Explorer. More than PIN_CONFIRM at
// once asks first, and the tree holds at most PIN_MAX pins.
export const PIN_CONFIRM = 50
export const PIN_MAX = 1000
// Results the search lists, as in the i3X Explorer.
export const SEARCH_MAX = 50

/* A level made from a ConfigDB path has no i3X elementId to match. */
const real_id = n => n.synthetic ? null : n.id

const collator = new Intl.Collator('en-GB', { numeric: true, sensitivity: 'base' })
const by_name = (a, b) => collator.compare(a.name ?? '', b.name ?? '') || String(a.id).localeCompare(String(b.id))

/**
 * The hierarchy: ISA-95 levels, with each device under its deepest
 * level. A device i3X does not list is placed by the names in its
 * ConfigDB path, and a level that only such a device names is made
 * from its path (`synthetic`, with no i3X elementId). Devices with no
 * place in the hierarchy are left out.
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

    for (const d of devices ?? []) {
        if (!d?.uuid) continue
        const node = { id: d.uuid, kind: 'device', name: d.name ?? d.uuid.slice(0, 8), device: d.uuid, info: d }
        const direct = d.parent ? byId.get(d.parent) : null
        const at = direct ?? (d.path?.length ? level_for(d.path) : null)
        if (at) at.children.push(node)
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
    return roots
}

/* The ISA-95 levels, top down. A level's depth in the tree is its
 * place in this list, as useISA95Store builds the hierarchy. */
export const ISA95_LEVELS = ['Enterprise', 'Site', 'Area', 'Work Center', 'Work Unit']

/** The ISA-95 level name of a level row at this depth, or null below Work Unit. */
export function level_name (depth) {
    return ISA95_LEVELS[depth] ?? null
}

const LEVEL_ICONS = ['enterprise', 'site', 'area', 'work-center', 'work-unit']

/** The TreeIcon for a node at this depth: its level, device, component or metric. */
export function row_icon (node, depth) {
    if (node?.kind === 'level') return LEVEL_ICONS[depth] ?? 'cube'
    if (node?.kind === 'device') return 'device'
    if (node?.kind === 'metric') return chartable(node.type) ? 'activity' : 'text'
    return 'cube'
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
 * @param filter   from filter_tree, or null: only matches, what is
 *                 under them and their ancestors show, and the
 *                 ancestors open
 */
export function tree_rows (roots, { is_open = () => false, limits = {}, filter = null } = {}) {
    const rows = []
    const walk = (node, depth, parentIndex, ancestors, in_match) => {
        if (depth > MAX_DEPTH || ancestors.has(node.id)) return
        const here = in_match || !!filter?.matched.has(node.id)
        const all = children_of(node)
        const kids = filter && !here ? all.filter(k => filter.show.has(k.id)) : all
        const index = rows.length
        const expandable = kids.length > 0
        const open = expandable && (!!is_open(node.id) || !!filter?.open.has(node.id))
        rows.push({
            key: node.id, id: node.id, kind: node.kind, name: node.name, depth, index, parentIndex,
            open, expandable, count: expandable ? kids.length : 0, node,
            device: node.device ?? null, path: node.path ?? null,
        })
        if (!open) return
        const under = new Set(ancestors).add(node.id)
        const limit = limits[node.id] ?? CHILD_PAGE_SIZE
        const shown = kids.length <= limit + CHILD_PAGE_SLACK ? kids.length : limit
        for (let i = 0; i < shown; i++) walk(kids[i], depth + 1, index, under, here)
        if (shown < kids.length) {
            rows.push({ kind: 'more', key: `${node.id}#more`, parent: node.id, depth: depth + 1, index: rows.length, parentIndex: index, hidden: kids.length - shown, shown })
        }
    }
    const top = filter ? (roots ?? []).filter(r => filter.show.has(r.id)) : (roots ?? [])
    for (const r of top) walk(r, 0, -1, new Set(), false)
    return rows
}

// Above this many matches the filter does not open their ancestors, as
// in the i3X Explorer, where opening everything would bury the tree.
export const FILTER_OPEN_LIMIT = 500

/**
 * The tree filter, as the i3X Explorer's filter box works: a node
 * matches when its name or elementId contains the text, case ignored.
 * Matches, everything under them and their ancestors show, and the
 * ancestors open (up to FILTER_OPEN_LIMIT matches).
 *
 * @returns null for blank text, else { matched, show, open } (Sets of ids)
 */
export function filter_tree (roots, text) {
    const q = String(text ?? '').trim().toLowerCase()
    if (!q) return null
    const matched = new Set()
    const show = new Set()
    const open = new Set()
    const hits = []
    const seen = new Set()
    const walk = (n, ancestors) => {
        if (seen.has(n)) return
        seen.add(n)
        const id = real_id(n)
        if (String(n.name ?? '').toLowerCase().includes(q) || (id && id.toLowerCase().includes(q))) {
            matched.add(n.id)
            hits.push(ancestors)
        }
        if (n.kind === 'metric') return
        const under = [...ancestors, n]
        for (const c of children_of(n)) walk(c, under)
    }
    for (const r of roots ?? []) walk(r, [])
    const opening = hits.length <= FILTER_OPEN_LIMIT
    for (const id of matched) show.add(id)
    for (const ancestors of hits) {
        for (const a of ancestors) {
            show.add(a.id)
            if (opening) open.add(a.id)
        }
    }
    return { matched, show, open, count: matched.size }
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
 * The metrics at or under a node that can be charted, tree order, up
 * to `cap`: every recorded metric, or with `lines` only those that draw
 * a line (numbers). Pinning the node pins all of them.
 */
export function metrics_under (node, cap = Infinity, { lines = false } = {}) {
    const out = []
    const seen = new Set()
    const take = lines ? metric_chartable : metric_pinnable
    const walk = n => {
        if (out.length >= cap || seen.has(n)) return
        seen.add(n)
        if (n.kind === 'metric') {
            if (take(n)) out.push(n)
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

/** Whether a metric row can be pinned: recorded. Text draws as states. */
export function metric_pinnable (node) {
    return node?.kind === 'metric' && node.recorded !== false && typeof node.type === 'string'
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

const RAW = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 20 })

/**
 * A number as it was sent, never rounded. Sparkplug Float values reach
 * the browser widened to doubles (20.6 as 20.600000381469727), so a
 * value that is exactly a float32 shows as the shortest decimal that is
 * the same float32. Anything else shows every digit the double holds.
 */
export function raw_number (v) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return String(v)
    if (!Number.isInteger(v) && Math.fround(v) === v) {
        for (let p = 1; p <= 9; p++) {
            const s = +v.toPrecision(p)
            if (Math.fround(s) === v) return RAW.format(s)
        }
    }
    return RAW.format(v)
}

/** A metric's latest value as the tree shows it, numbers unrounded. */
export function fmt_value (v) {
    if (v == null) return ''
    if (typeof v === 'number') return raw_number(v)
    if (typeof v === 'boolean') return v ? 'True' : 'False'
    if (typeof v === 'object') return JSON.stringify(v)
    return String(v)
}

/**
 * A component's strip, shaded by its share of its device's data. `mine`
 * holds the [[ms, mean, n]] buckets of each of the component's metrics,
 * `all` those of every metric on its device, and `step` is the bucket
 * size in ms. A cell is marked where the component's metrics have
 * samples. Its share is the component's samples in its busiest bucket
 * there over the device's busiest bucket in [from, to), so a component
 * that sends most of its device's data is dark, one that sends a little
 * is faint, and the device's own rate does not matter. Taking the
 * busiest bucket per cell, rather than the sum, keeps cells that happen
 * to hold two buckets from looking twice as busy.
 * Cells are `cell` px over [from, to) drawn `width` px wide from `x`.
 * Each: { x, w, share, colour }.
 */
export function weighted_cells (mine, all, { from, to, step = 0, x = 0, width, cell = 6, rgb = '109,40,217' }) {
    if (!mine?.length || !(to > from) || !(width > 0)) return []
    const bins = Math.max(1, Math.floor(width / cell))
    const span = to - from
    const len = Math.max(1, step)
    const totals = lists => {
        const out = new Map()
        for (const pts of lists ?? []) {
            for (const [t, , n] of pts ?? []) {
                if (!(n > 0) || t + len <= from || t >= to) continue
                out.set(t, (out.get(t) ?? 0) + n)
            }
        }
        return out
    }
    const own = totals(mine)
    if (!own.size) return []
    let peak = 0
    for (const n of totals(all).values()) peak = Math.max(peak, n)
    for (const n of own.values()) peak = Math.max(peak, n)
    const bin = t => Math.min(bins - 1, Math.max(0, Math.floor(((t - from) / span) * bins)))
    const best = new Float64Array(bins)
    for (const [t, n] of own) {
        for (let i = bin(t), end = bin(t + len - 1); i <= end; i++) best[i] = Math.max(best[i], n / peak)
    }
    const out = []
    const w = width / bins
    best.forEach((share, b) => {
        if (!(share > 0)) return
        const a = 0.15 + 0.75 * Math.sqrt(share)
        out.push({ x: x + b * w, w: Math.max(1, w - 1), share, colour: `rgba(${rgb},${a.toFixed(2)})` })
    })
    return out
}

/** The open devices among `rows`, as [first, end) row index ranges, for the group tint. */
export function device_groups (rows) {
    const out = []
    for (const r of rows ?? []) {
        if (r.kind === 'device' && r.open) out.push({ id: r.id, first: r.index, end: subtree_end(rows, r.index) })
    }
    return out
}

/** Where the track starts: Now this far across the view when the view is at now. */
export const NOW_AT = 0.9

// Muted colours for text states, picked by the value so one value keeps
// its colour across rows and views.
const STATE_COLOURS = ['#475569', '#0f766e', '#7c3aed', '#b45309', '#2563eb', '#be185d', '#4d7c0f', '#0e7490']

/** The colour for a text value. */
export function state_colour (value) {
    const text = String(value ?? '')
    let h = 0
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0
    return STATE_COLOURS[h % STATE_COLOURS.length]
}

/**
 * Bands for a text metric: each value holds until the next, and the
 * last until `end` (now, or the end of the view). `points` is
 * [[ms, value]] in time order, and may start before `from`. Bands are
 * drawn over [from, to), `width` px wide from `x`. Each:
 * { x, w, label, colour }.
 */
export function state_bands (points, { from, to, end = to, x = 0, width }) {
    if (!points?.length || !(to > from) || !(width > 0)) return []
    const sx = width / (to - from)
    const stop = Math.min(end, to)
    const out = []
    for (let i = 0; i < points.length; i++) {
        const [t, v] = points[i]
        const next = i + 1 < points.length ? points[i + 1][0] : stop
        const a = Math.max(t, from), b = Math.min(next, stop)
        if (!(b > a)) continue
        const label = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)
        const prev = out[out.length - 1]
        const bx = x + (a - from) * sx
        if (prev && prev.label === label && Math.abs(prev.x + prev.w - bx) < 0.5) {
            prev.w = x + (b - from) * sx - prev.x
            continue
        }
        out.push({ x: bx, w: (b - a) * sx, label, colour: state_colour(label) })
    }
    return out
}

const vqt_time = v => Date.parse(v?.timestamp ?? '') || 0

/**
 * Put i3X values into a map of latest values, keeping a value already
 * there when it is newer: a bulk read that was asked for before a
 * stream item came must not take the newer value back.
 *
 * @param values  Map of elementId to { value, quality, timestamp }
 * @param items   [{ elementId, value, quality, timestamp }]
 * @returns a new Map, or `values` itself if nothing changed
 */
export function merge_latest (values, items) {
  let next = null
  for (const it of items ?? []) {
    if (!it?.elementId) continue
    const { elementId, ...vqt } = it
    const had = (next ?? values).get(elementId)
    if (had && vqt_time(had) > vqt_time(vqt)) continue
    next ??= new Map(values)
    next.set(elementId, vqt)
  }
  return next ?? values
}

/**
 * A bucket mean for people: worked out by the historian, not sent by
 * the device, so its trailing digits mean nothing. Six significant
 * figures; whole numbers stay whole.
 */
export function fmt_mean (v) {
    if (typeof v !== 'number' || !Number.isFinite(v) || Number.isInteger(v)) return fmt_value(v)
    return raw_number(Number(v.toPrecision(6)))
}

/**
 * The devices a drag across tree rows a..b covers, in row order: a
 * device, component or metric row gives its device, and a level row
 * every device under it. At most `cap`.
 *
 * @param rows  tree_rows() rows
 * @returns [device UUID]
 */
export function rows_devices (rows, a, b, cap = Infinity) {
    const out = new Set()
    const lo = Math.max(0, Math.min(a, b)), hi = Math.min(rows.length - 1, Math.max(a, b))
    for (let i = lo; i <= hi && out.size < cap; i++) {
        const r = rows[i]
        if (!r || r.kind === 'more') continue
        if (r.device) { out.add(r.device); continue }
        if (r.node) for (const d of devices_under(r.node, cap - out.size)) out.add(d)
    }
    return [...out].slice(0, cap)
}

/** How far a selection snaps at each Tree view zoom, in ms. */
export const SELECT_SNAP = {
    seconds: 10 * 1000, minutes: 60 * 1000, hours: 5 * 60 * 1000,
    days: 15 * 60 * 1000, weeks: 60 * 60 * 1000, years: 24 * 60 * 60 * 1000,
}

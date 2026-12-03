/*
 * ACS Admin
 * Raw values from i3X history, kept for the whole page and preferred
 * over bucket means wherever they cover
 * Copyright 2026 University of Sheffield
 */

import { ref } from 'vue'
import { merge_spans, spans_less } from './series.js'

// The most raw values kept across every metric. The metric used
// longest ago goes first.
export const RAW_MAX_POINTS = 2000000

/** [from, to] spans of `spans` that fall within [from, to). */
export function spans_within (spans, from, to) {
    const out = []
    for (const [a, b] of spans) {
        const lo = Math.max(a, from), hi = Math.min(b, to)
        if (lo < hi) out.push([lo, hi])
    }
    return out
}

/** Two sorted [[t, v]] lists as one, a time in both kept once (from `b`). */
export function merge_points (a, b) {
    if (!a.length) return b.slice()
    if (!b.length) return a.slice()
    const out = []
    let i = 0, j = 0
    while (i < a.length || j < b.length) {
        if (j >= b.length || (i < a.length && a[i][0] < b[j][0])) out.push(a[i++])
        else {
            if (i < a.length && a[i][0] === b[j][0]) i++
            out.push(b[j++])
        }
    }
    return out
}

/** The first index in sorted `points` at or after `t`. */
function index_at (points, t) {
    let lo = 0, hi = points.length
    while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (points[mid][0] < t) lo = mid + 1
        else hi = mid
    }
    return lo
}

/**
 * Chart rows ([[t, v|null]], sorted) with raw values in place of the
 * rows inside each covered span. Outside the spans the rows stay as
 * they were, so means fill in only where there are no raw values.
 */
export function splice_raw (rows, raw, spans) {
    if (!spans.length) return rows
    const out = []
    let r = 0
    for (const [a, b] of spans) {
        while (r < rows.length && rows[r][0] < a) out.push(rows[r++])
        while (r < rows.length && rows[r][0] < b) r++
        for (let i = index_at(raw, a); i < raw.length && raw[i][0] < b; i++) out.push(raw[i])
    }
    while (r < rows.length) out.push(rows[r++])
    return out
}

/**
 * At most about four rows per pixel: the first, lowest, highest and
 * last value in each pixel's time, in time order. Every row kept is a
 * measured value, so the shape of the line, its peaks included, stays
 * true.
 */
export function thin_rows (rows, from, to, width) {
    const px = Math.max(1, Math.round(width))
    if (rows.length <= px * 4 || !(to > from)) return rows
    const per = (to - from) / px
    const out = []
    let cell = null, group = []
    const flush = () => {
        if (!group.length) return
        if (group.length <= 4) { out.push(...group); group = []; return }
        let lo = group[0], hi = group[0]
        for (const g of group) {
            if (g[1] == null) continue
            if (lo[1] == null || g[1] < lo[1]) lo = g
            if (hi[1] == null || g[1] > hi[1]) hi = g
        }
        const keep = new Set([group[0], lo, hi, group[group.length - 1]])
        out.push(...group.filter(g => keep.has(g)))
        group = []
    }
    for (const row of rows) {
        const c = row[0] < from || row[0] >= to ? row[0] : Math.floor((row[0] - from) / per)
        if (c !== cell) { flush(); cell = c }
        group.push(row)
    }
    flush()
    return out
}

/** The lowest, highest and mean of the numbers in [from, to), or null. */
export function raw_stats (points, from, to) {
    let n = 0, sum = 0, lo = Infinity, hi = -Infinity
    for (let i = index_at(points, from); i < points.length && points[i][0] < to; i++) {
        const v = points[i][1]
        if (typeof v !== 'number') continue
        n++
        sum += v
        if (v < lo) lo = v
        if (v > hi) hi = v
    }
    return n ? { mean: sum / n, lo, hi, n } : null
}

/**
 * Raw values per elementId, with the [from, to] spans they cover. A
 * span covered holds every value i3X has in it, so a gap in the values
 * inside a span is a gap in the data.
 */
export class RawStore {
    constructor (max = RAW_MAX_POINTS) {
        this.max = max
        this.items = new Map()   // id -> { spans, points, used }
        this.total = 0
        this.version = ref(0)
        this.clock = 0
    }

    /** Store the values read for [from, to). */
    add (id, from, to, points) {
        const old = this.items.get(id)
        const sorted = [...points].sort((x, y) => x[0] - y[0])
        const merged = old ? merge_points(old.points, sorted) : sorted
        this.total += merged.length - (old?.points.length ?? 0)
        this.items.set(id, {
            spans: merge_spans([...(old?.spans ?? []), [from, to]]),
            points: merged,
            used: ++this.clock,
        })
        this.evict(id)
        this.version.value++
    }

    evict (keep) {
        while (this.total > this.max && this.items.size > 1) {
            let oldest = null
            for (const [id, it] of this.items) {
                if (id !== keep && (!oldest || it.used < this.items.get(oldest).used)) oldest = id
            }
            if (!oldest) return
            this.total -= this.items.get(oldest).points.length
            this.items.delete(oldest)
        }
    }

    /** The spans of [from, to) covered for `id`. */
    covered (id, from, to) {
        const it = this.items.get(id)
        if (!it) return []
        it.used = ++this.clock
        return spans_within(it.spans, from, to)
    }

    /** The stretches of [from, to) not covered for `id`. */
    missing (id, from, to) {
        return spans_less([[from, to]], this.items.get(id)?.spans ?? [])
    }

    /** Sorted [[t, v]] for `id`. */
    points (id) {
        return this.items.get(id)?.points ?? []
    }

    clear () {
        this.items.clear()
        this.total = 0
        this.version.value++
    }
}

// One store for the whole page, so values read anywhere show everywhere.
export const raw_store = new RawStore()

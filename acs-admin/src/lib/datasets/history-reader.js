/*
 * ACS Admin
 * Reads i3X history newest first, in growing windows, up to a budget
 * of values per metric
 * Copyright 2026 University of Sheffield
 */

const HOUR = 60 * 60 * 1000

// The first window read. Each window after it doubles while the
// last one held few values, so a slow metric reaches back years in a
// few requests and a fast one never asks for more than its budget
// allows by much.
export const FIRST_WINDOW = HOUR

/**
 * Read [from, to) for `ids` newest first. `fetch(ids, a, b)` reads one
 * window for some ids and resolves to i3X history results
 * ({ elementId, success, result: { values } }). `onWindow(results, a,
 * b, ids)` gets each window's results as they arrive, with the ids
 * asked for. An id stops once it has `budget` values or more; the
 * others go on.
 *
 * Resolves to a Map of id -> the earliest time read for it, which is
 * `from` for every id that was read in full.
 *
 * @param opts.perCall  the most ids in one request
 * @param opts.stopped  () => true to stop between requests
 */
export async function read_back ({ ids, from, to, budget, fetch, onWindow, perCall = 50, first = FIRST_WINDOW, stopped = () => false }) {
    const counts = new Map(ids.map(id => [id, 0]))
    const reached = new Map(ids.map(id => [id, to]))
    let active = ids.slice()
    let hi = to
    let span = first
    while (active.length && hi > from) {
        const lo = Math.max(from, hi - span)
        let most = 0
        for (let i = 0; i < active.length; i += perCall) {
            if (stopped()) return reached
            const part = active.slice(i, i + perCall)
            const results = await fetch(part, lo, hi) ?? []
            if (stopped()) return reached
            for (const r of results) {
                if (!counts.has(r?.elementId)) continue
                const n = r.success ? (r.result?.values?.length ?? 0) : 0
                counts.set(r.elementId, counts.get(r.elementId) + n)
                if (n > most) most = n
            }
            for (const id of part) reached.set(id, lo)
            onWindow?.(results, lo, hi, part)
        }
        active = active.filter(id => counts.get(id) < budget)
        if (most * 4 < budget) span *= 2
        hi = lo
    }
    return reached
}

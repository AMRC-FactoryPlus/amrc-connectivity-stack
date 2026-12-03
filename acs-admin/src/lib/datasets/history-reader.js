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

// A fetch answers with { results, partial }; a plain array of results
// was never cut.
const answer = a => Array.isArray(a)
    ? { results: a, partial: false }
    : { results: a?.results ?? [], partial: !!a?.partial }

const time_of = v => Date.parse(v?.timestamp)

/**
 * The ids an answer cut short. i3X sends each id's earliest values,
 * up to `max`, and answers 206 when it cut any. Where `max` is not
 * known, the ids with the most values in the answer are the cut ones,
 * as none can have more than the limit.
 */
export function cut_ids ({ results, partial }, max = null) {
    if (!partial) return new Set()
    const ok = results.filter(r => r?.success && r.elementId != null)
    const n = r => r.result?.values?.length ?? 0
    const most = max ?? Math.max(0, ...ok.map(n))
    return new Set(ok.filter(r => most > 0 && n(r) >= most).map(r => r.elementId))
}

/**
 * Read [from, to) for `ids` newest first. `fetch(ids, a, b)` reads one
 * window for some ids and resolves to { results, partial }, the
 * results i3X history results ({ elementId, success, result: { values
 * } }). An id the server cut short (`partial`, see cut_ids) is read on
 * from just after its last value until it is not cut, and only then
 * counts as read for the window.
 *
 * `onWindow(results, a, b, ids)` gets each window's results as they
 * arrive, with the ids asked for. Each result has `covered`, the [from,
 * to) its values cover: [a, b), or less for an id whose budget ran out
 * part way through the window, so the rest still counts as not read.
 * An id stops once it has `budget` values or more; the others go on.
 *
 * Resolves to a Map of id -> the earliest time read for it, which is
 * `from` for every id that was read in full.
 *
 * @param opts.max      the most values the server sends an id in one
 *                      read, or null if not known
 * @param opts.maxRange the longest range the server reads at once, or
 *                      null; no window is longer
 * @param opts.perCall  the most ids in one request
 * @param opts.stopped  () => true to stop between requests
 */
export async function read_back ({
    ids, from, to, budget, fetch, onWindow,
    perCall = 50, first = FIRST_WINDOW, max = null, maxRange = null,
    stopped = () => false,
}) {
    const counts = new Map(ids.map(id => [id, 0]))
    const reached = new Map(ids.map(id => [id, to]))
    const longest = maxRange ?? Infinity
    let active = ids.slice()
    let hi = to
    let span = Math.min(first, longest)
    while (active.length && hi > from) {
        const lo = Math.max(from, hi - span)
        let most = 0
        let dense = false
        for (let i = 0; i < active.length; i += perCall) {
            if (stopped()) return reached
            const part = active.slice(i, i + perCall)
            const ans = answer(await fetch(part, lo, hi))
            if (stopped()) return reached
            const cut = cut_ids(ans, max)
            const out = []
            const seen = new Set()
            for (const r of ans.results) {
                const id = r?.elementId
                if (!counts.has(id) || seen.has(id)) continue
                seen.add(id)
                let values = r.success ? (r.result?.values ?? []) : []
                let covered = [lo, hi]
                if (cut.has(id)) {
                    dense = true
                    const rest = await read_on(id, values, lo, hi, budget - counts.get(id), fetch, max, stopped)
                    if (stopped()) return reached
                    values = rest.values
                    covered = rest.covered
                }
                counts.set(id, counts.get(id) + values.length)
                if (values.length > most) most = values.length
                if (covered[1] >= hi) reached.set(id, lo)
                out.push({ ...r, result: { ...r.result, values }, covered })
            }
            for (const id of part) if (!seen.has(id)) reached.set(id, lo)
            onWindow?.(out, lo, hi, part)
        }
        active = active.filter(id => counts.get(id) < budget)
        // A window cut short is as dense as the next older one will be.
        if (!dense && most * 4 < budget) span = Math.min(span * 2, longest)
        hi = lo
    }
    return reached
}

/**
 * Read on from just after the last of `values` to `hi` for one id,
 * until the server stops cutting it short or `left` values are read.
 * Resolves to { values, covered }: every value read, in time order, and
 * the [from, to) they cover.
 */
async function read_on (id, values, lo, hi, left, fetch, max, stopped) {
    let all = values.slice()
    let cut = true
    while (cut && all.length < left && !stopped()) {
        const last = time_of(all[all.length - 1])
        if (!Number.isFinite(last) || last + 1 >= hi) return { values: all, covered: [lo, hi] }
        const ans = answer(await fetch([id], last + 1, hi))
        const r = ans.results.find(x => x?.elementId === id)
        if (!r?.success) return { values: all, covered: [lo, last + 1] }
        const more = r.result?.values ?? []
        all = all.concat(more.filter(v => time_of(v) > last))
        cut = cut_ids(ans, max).has(id)
    }
    if (!cut) return { values: all, covered: [lo, hi] }
    const last = time_of(all[all.length - 1])
    return { values: all, covered: [lo, Number.isFinite(last) ? Math.min(hi, last + 1) : lo] }
}

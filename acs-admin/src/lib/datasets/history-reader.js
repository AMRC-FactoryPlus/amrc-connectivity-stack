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

// An i3X timestamp (RFC 3339) as nanoseconds since the epoch, or null.
// i3X sends the precision InfluxDB holds, to the nanosecond, and many
// values can fall in one millisecond, so times are compared at full
// precision and never as Date.parse milliseconds.
export function ns_of (timestamp) {
    const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/i.exec(timestamp ?? '')
    if (!m) return null
    const ms = Date.parse(m[1] + m[3].toUpperCase())
    if (!Number.isFinite(ms)) return null
    return BigInt(ms) * 1000000n + BigInt((m[2] ?? '').padEnd(9, '0').slice(0, 9))
}

// The millisecond a nanosecond time falls in.
const ms_of = ns => Number(ns / 1000000n)

/**
 * A history read's start or end as i3X takes it: a time in ms as an
 * RFC 3339 string, and a timestamp i3X sent as it is, so a read on
 * starts at full precision. Use it in the `fetch` given to read_back.
 */
export const i3x_time = t => typeof t === 'string' ? t : new Date(t).toISOString()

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
 * } }). `a` and `b` are times in ms, except when an id is read on: then
 * `a` is the last timestamp read, as i3X sent it (see i3x_time). An id
 * the server cut short (`partial`, see cut_ids) is read on from its
 * last timestamp, inclusive, until it is not cut, and only then counts
 * as read for the window.
 *
 * `onWindow(results, a, b, ids)` gets each window's results as they
 * arrive, with the ids asked for. Each result has `covered`, the [from,
 * to) its values cover: [a, b), or less for an id whose budget ran out
 * part way through the window, or whose read on could not move past
 * one timestamp (then also `stuck: true`), so the rest still counts as
 * not read. An id stops once it has `budget` values or more; the
 * others go on.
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
            for (let r of ans.results) {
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
                    if (rest.stuck) r = { ...r, stuck: true }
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
 * Read on for one id from the timestamp of the last of `values` to
 * `hi`, until the server stops cutting it short or `left` values are
 * read. Each read on starts at the last timestamp read and includes
 * it, because several values can share one timestamp (a metric whose
 * unit or schema changed is several series merged) and the cut can
 * fall between them. i3X sends the values at one timestamp in the same
 * order each time, so the values already read at that timestamp are
 * the first ones there, and only those are left out.
 *
 * Resolves to { values, covered, stuck }: every value read, in time
 * order, and the [from, to) in ms they cover. A read on that brings
 * nothing past the values already read cannot move forward (more
 * values share one timestamp than the server sends at once): it stops
 * there with `stuck`, and `covered` ends before that timestamp's
 * millisecond, so the rest of the window counts as not read.
 */
async function read_on (id, values, lo, hi, left, fetch, max, stopped) {
    let all = values.slice()
    const hi_ns = BigInt(hi) * 1000000n
    // [from, to) known to be read whole: up to the millisecond of the
    // last timestamp, whose values may not all have been read.
    const upto = () => {
        const last = ns_of(all.at(-1)?.timestamp)
        return [lo, last == null ? lo : Math.max(lo, Math.min(hi, ms_of(last)))]
    }
    let cut = true
    while (cut && all.length < left && !stopped()) {
        const last = all.at(-1)?.timestamp
        const last_ns = ns_of(last)
        if (last_ns == null || last_ns >= hi_ns) return { values: all, covered: [lo, hi] }
        let seen = 0
        for (let i = all.length - 1; i >= 0 && ns_of(all[i].timestamp) === last_ns; i--) seen++
        const ans = answer(await fetch([id], last, hi))
        const r = ans.results.find(x => x?.elementId === id)
        if (!r?.success) return { values: all, covered: upto() }
        const fresh = []
        for (const v of r.result?.values ?? []) {
            const t = ns_of(v?.timestamp)
            if (t == null || t < last_ns) continue
            if (t === last_ns && seen > 0) { seen--; continue }
            fresh.push(v)
        }
        cut = cut_ids(ans, max).has(id)
        if (cut && !fresh.length) return { values: all, covered: upto(), stuck: true }
        all = all.concat(fresh)
    }
    if (!cut) return { values: all, covered: [lo, hi] }
    return { values: all, covered: upto() }
}

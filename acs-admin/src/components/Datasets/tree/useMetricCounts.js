/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { onBeforeUnmount, ref, shallowRef, toValue, watch } from 'vue'
import { useDocumentVisibility } from '@vueuse/core'
import { useServiceClientStore } from '@store/serviceClientStore.js'
import { fetch_series } from '@/lib/datasets/api.js'
import { DEVICE_STORE, LIMITS, STEP_MS, chunk, every_for_width, mean_entry, series_key, series_request, spans_less } from '@/lib/datasets/series.js'

const DEBOUNCE_MS = 400
const REFRESH_MS = 60 * 1000
// The most metrics read at once, across every device on screen.
export const COUNT_MAX = 400

/**
 * How many samples each metric of some devices sent, per bucket over
 * the view, for the Tree view's component strips (weighted_cells in
 * lib/datasets/tree.js). Every chartable metric of each device is read,
 * not only those on screen, so a component's share is of the whole
 * device. Data Access gives the counts with bucket means, at most
 * LIMITS.mean metrics a request, so the metrics go in batches.
 *
 * What was read is kept while the bucket size and metrics stay the
 * same: a scroll reads only the part not read yet, and while the view
 * reaches now the refresh each minute reads only the newest two
 * buckets.
 *
 * @param entries  ref or getter: [{ device, path, type }] to read, at
 *                 most COUNT_MAX
 * @param view     ref or getter: { from, to } in ms
 * @param cells    ref or getter: how many cells the view is drawn in;
 *                 buckets are about one a cell
 * @returns { points(key), step }: points(key) is [[ms, mean, n]] for
 *   series_key(device, path), or undefined until read; `step` is the
 *   bucket size in ms of the last answer
 */
export function useMetricCounts (entries, view, cells) {
    const sc = useServiceClientStore()
    const visibility = useDocumentVisibility()
    // `sig` is the bucket size and metrics; [from, to) what was read.
    const data = shallowRef({ sig: null, step: 0, from: 0, to: 0, metrics: {} })
    // A load is waiting or running, for the loading placeholders.
    const loadingNow = ref(false)

    let gen = 0
    let timer = null
    let refresh = null

    function want () {
        const list = (toValue(entries) ?? []).slice(0, COUNT_MAX)
        const v = toValue(view)
        if (!list.length || !v || !(v.to > v.from)) return null
        const every = every_for_width(v.from, v.to, Math.max(30, toValue(cells) ?? 0))
        const step = STEP_MS[every]
        // Whole buckets, so a small scroll asks for the same thing.
        const from = Math.floor(v.from / step) * step
        const to = Math.ceil(v.to / step) * step
        const keys = list.map(e => series_key(e.device, e.path))
        const sig = `${every}|${keys.join(',')}`
        return { list, every, step, from, to, keys, sig, key: `${sig}|${from}|${to}` }
    }

    // Every metric over [from, to), in batches at once, as key -> points.
    async function read (w, from, to) {
        const answers = await Promise.all(chunk(w.list, LIMITS.mean).map(batch => fetch_series(sc.client, series_request({
            devices: batch.map(e => e.device),
            store: DEVICE_STORE,
            from, to, every: w.every,
            mean: batch.map(e => mean_entry(e.device, e)),
        }))))
        const metrics = {}
        for (const ans of answers) {
            for (const [k, m] of Object.entries(ans.metrics)) metrics[k] = m.points
        }
        return metrics
    }

    /* Read what the view needs. `tail` reads the newest two buckets
     * again as well, since they were still filling when read. */
    async function load (tail = false) {
        const w = want()
        if (!w) { data.value = { sig: null, step: 0, from: 0, to: 0, metrics: {} }; loadingNow.value = false; return }
        const d = data.value
        const keep = d.sig === w.sig && w.from <= d.to && w.to >= d.from
        const parts = []
        if (!keep) parts.push([w.from, w.to])
        else {
            if (w.from < d.from) parts.push([w.from, d.from])
            const edge = tail ? Math.min(d.to, Math.floor(Date.now() / w.step) * w.step - w.step) : d.to
            if (w.to > edge) parts.push([Math.max(edge, w.from), Math.max(w.to, d.to)])
        }
        if (!parts.length) { loadingNow.value = false; return }
        const my = ++gen
        try {
            const got = await Promise.all(parts.map(([a, b]) => read(w, a, b)))
            if (my !== gen) return
            const base = keep ? data.value : { metrics: {}, from: w.from, to: w.to }
            // Keep at most one more view's width before the view.
            const from = Math.max(Math.min(base.from, ...parts.map(p => p[0])), w.from - (w.to - w.from))
            const to = Math.max(base.to, ...parts.map(p => p[1]))
            const metrics = {}
            for (const k of w.keys) {
                let pts = base.metrics[k] ?? []
                parts.forEach(([a, b], i) => {
                    pts = [...pts.filter(p => p[0] < a || p[0] >= b), ...(got[i][k] ?? [])]
                })
                if (pts.length || got.some(g => g[k]) || base.metrics[k])
                    metrics[k] = pts.filter(p => p[0] >= from).sort((x, y) => x[0] - y[0])
            }
            data.value = { sig: w.sig, step: w.step, from, to, metrics }
        }
        catch (err) {
            if (my !== gen) return
            console.error('Datasets: metric counts did not load', err)
        }
        finally {
            if (my === gen) loadingNow.value = false
        }
    }

    watch(() => want()?.key ?? null, () => {
        loadingNow.value = true
        clearTimeout(timer)
        timer = setTimeout(() => load(), DEBOUNCE_MS)
    }, { immediate: true })

    // While the view reaches now, read the newest buckets again each minute.
    refresh = setInterval(() => {
        const v = toValue(view)
        if (visibility.value === 'hidden' || !v || v.to < Date.now() - REFRESH_MS) return
        load(true)
    }, REFRESH_MS)

    onBeforeUnmount(() => {
        gen++
        clearTimeout(timer)
        clearInterval(refresh)
    })

    return {
        points: key => data.value.metrics[key],
        step: () => data.value.step,
        data,
        /** Where any of these keys is still loading: the view less what was read. */
        loadingSpans (keys) {
            const v = toValue(view)
            if (!loadingNow.value || !v) return []
            const d = data.value
            const have = keys.some(k => d.metrics[k])
            return spans_less([[v.from, Math.min(v.to, Date.now())]], have ? [[d.from, d.to]] : [])
        },
    }
}

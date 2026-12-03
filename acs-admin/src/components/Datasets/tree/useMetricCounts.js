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
    const data = shallowRef({ key: null, step: 0, metrics: {} })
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
        return { list, every, step, from, to, keys, key: `${every}|${from}|${to}|${keys.join(',')}` }
    }

    async function load (force = false) {
        const w = want()
        if (!w) { data.value = { key: null, step: 0, metrics: {} }; loadingNow.value = false; return }
        if (!force && w.key === data.value.key) { loadingNow.value = false; return }
        const my = ++gen
        try {
            const answers = await Promise.all(chunk(w.list, LIMITS.mean).map(batch => fetch_series(sc.client, series_request({
                devices: batch.map(e => e.device),
                store: DEVICE_STORE,
                from: w.from, to: w.to, every: w.every,
                mean: batch.map(e => mean_entry(e.device, e)),
            }))))
            if (my !== gen) return
            const metrics = {}
            for (const ans of answers) {
                for (const [k, m] of Object.entries(ans.metrics)) metrics[k] = m.points
            }
            data.value = { key: w.key, step: w.step, from: w.from, to: w.to, metrics }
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

    // While the view reaches now, read again each minute.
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

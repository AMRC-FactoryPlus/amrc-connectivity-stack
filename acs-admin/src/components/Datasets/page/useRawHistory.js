/*
 * ACS Admin
 * Reads raw values from i3X history into the page's raw store
 * Copyright 2026 University of Sheffield
 */

import { ref } from 'vue'
import { useI3xClient } from '@composables/useI3xClient.js'
import { good_quality, live_number } from '@/lib/datasets/series.js'
import { raw_store } from '@/lib/datasets/raw-history.js'
import { read_back } from '@/lib/datasets/history-reader.js'

// History is read in bulk; keep each request modest.
const PER_CALL = 20
// The most values read for one metric in one load, newest first.
// Older stretches stay as bucket means.
const RAW_BUDGET = 500000

/**
 * Full resolution, from i3X history. `load(ids, from, to)` reads only
 * the stretches the store does not hold yet, up to now, newest first,
 * up to RAW_BUDGET values per metric, and stores every value. Charts that draw these metrics then show the raw values
 * over those stretches (useChartSeries). Values whose quality is not
 * good, or that are not numbers, are not charted.
 */
export function useRawHistory () {
    const i3x = useI3xClient()
    const loading = ref(false)
    const error = ref(null)

    async function load (ids, from, to) {
        const end = Math.min(to, Date.now())
        const wanted = ids.filter(Boolean)
            .map(id => ({ id, gaps: raw_store.missing(id, from, end) }))
            .filter(x => x.gaps.length)
        if (!wanted.length) return
        loading.value = true
        error.value = null
        try {
            // One read per stretch, the metrics that need it together.
            const byGap = new Map()
            for (const { id, gaps } of wanted) {
                for (const g of gaps) {
                    const k = g.join('|')
                    if (!byGap.has(k)) byGap.set(k, { gap: g, ids: [] })
                    byGap.get(k).ids.push(id)
                }
            }
            const { maxValues, maxRangeMs } = await i3x.historyLimits()
            for (const { gap: [a, b], ids: list } of byGap.values()) {
                await read_back({
                    ids: list, from: a, to: b, budget: RAW_BUDGET, perCall: PER_CALL,
                    max: maxValues, maxRange: maxRangeMs,
                    fetch: (part, lo, hi) => i3x.getHistoryBulk({
                        elementIds: part,
                        startTime: new Date(lo).toISOString(),
                        endTime: new Date(hi).toISOString(),
                    }),
                    onWindow: (results, lo, hi) => {
                        for (const r of results ?? []) {
                            if (!r?.success || !r.elementId) continue
                            const pts = []
                            for (const x of r.result?.values ?? []) {
                                const t = Date.parse(x.timestamp)
                                const v = live_number(x.value)
                                if (Number.isFinite(t) && v != null && good_quality(x.quality)) pts.push([t, v])
                            }
                            // Only the stretch read: a budget that ran out part
                            // way leaves the rest to read another time.
                            const [ca, cb] = r.covered ?? [lo, hi]
                            if (cb > ca) raw_store.add(r.elementId, ca, cb, pts)
                        }
                    },
                })
            }
        }
        catch (err) {
            console.warn('Datasets: full resolution did not load from i3X', err)
            error.value = err?.message ?? 'Full resolution did not load.'
        }
        finally {
            loading.value = false
        }
    }

    return { load, loading, error, version: raw_store.version }
}

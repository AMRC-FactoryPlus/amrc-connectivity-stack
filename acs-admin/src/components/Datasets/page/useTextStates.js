/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { onBeforeUnmount, ref, shallowRef, toValue, watch } from 'vue'
import { useDocumentVisibility } from '@vueuse/core'
import { useI3xClient } from '@composables/useI3xClient.js'
import { useServiceClientStore } from '@store/serviceClientStore.js'
import { fetch_series } from '@/lib/datasets/api.js'
import { DEVICE_STORE, LIMITS, series_request, spans_less } from '@/lib/datasets/series.js'

const DEBOUNCE_MS = 400
const REFRESH_MS = 30 * 1000
// History is read in bulk; keep each request modest.
const PER_CALL = 50

/**
 * The values of text metrics over the view, from i3X history, for
 * drawing as states (state_bands in lib/datasets/tree.js). Data Access
 * only averages numbers, so text comes from i3X. The view is widened
 * by half its span each side, so a little scrolling does not ask again.
 * Each metric's value from before the view comes from Data Access
 * (`prior`), so its first band starts at the left edge.
 *
 * @param ids   ref or getter: the text metrics to read, as elementIds or
 *              as { id, device, path }; only those with a device and path
 *              get the value from before the view
 * @param view  ref or getter: { from, to } in ms
 * @returns { points(id) }: [[ms, value]] in time order, or undefined
 *   until read
 */
export function useTextStates (ids, view) {
  const i3x = useI3xClient()
  const sc = useServiceClientStore()
  const visibility = useDocumentVisibility()
  const values = shallowRef(new Map())
  let loaded = null
  let gen = 0
  let debounce = null
  // A load is waiting or running, for the loading placeholders.
  const loadingNow = ref(false)

  const covers = (have, v) => have && have.from <= v.from && have.to >= Math.min(v.to, Date.now())

  async function load (force = false) {
    const items = new Map((toValue(ids) ?? [])
      .map(x => typeof x === 'string' ? { id: x } : x)
      .filter(x => x?.id)
      .map(x => [x.id, x]))
    const list = [...items.keys()]
    const v = toValue(view)
    if (!list.length || !v || !(v.to > v.from)) { loadingNow.value = false; return }
    const key = list.slice().sort().join(',')
    if (!force && loaded?.key === key && covers(loaded, v)) { loadingNow.value = false; return }
    const pad = (v.to - v.from) / 2
    const from = v.from - pad
    const to = Math.min(v.to + pad, Date.now())
    const my = ++gen
    const next = new Map(values.value)
    try {
      // A metric i3X does not answer for has no values, not "still loading".
      for (const id of list) next.set(id, [])
      for (let i = 0; i < list.length; i += PER_CALL) {
        const results = await i3x.getHistoryBulk({
          elementIds: list.slice(i, i + PER_CALL),
          startTime: new Date(from).toISOString(),
          endTime: new Date(to).toISOString(),
        })
        if (my !== gen) return
        for (const r of results ?? []) {
          if (!r?.elementId) continue
          const vqts = r.success ? (r.result?.values ?? []) : []
          next.set(r.elementId, vqts
            .map(x => [Date.parse(x.timestamp), x.value])
            .filter(([t]) => Number.isFinite(t))
            .sort((a, b) => a[0] - b[0]))
        }
      }
      await addPriors([...items.values()].filter(x => x.device && x.path), from, next, my)
      if (my !== gen) return
      values.value = next
      loaded = { key, from, to }
    }
    catch (err) {
      console.warn('Datasets: text values did not load from i3X', err)
    }
    finally {
      if (my === gen) loadingNow.value = false
    }
  }

  /* The newest value before `from`, put first where the values read
   * start later. An older Data Access sends no prior: nothing changes. */
  async function addPriors (list, from, next, my) {
    for (let i = 0; i < list.length; i += LIMITS.mean) {
      const part = list.slice(i, i + LIMITS.mean)
      let ans
      try {
        ans = await fetch_series(sc.client, series_request({
          devices: part.map(x => x.device), store: DEVICE_STORE,
          from, to: from + 10 * 1000, every: '10s', prior: true,
          mean: part.map(x => ({ device: x.device, metric: x.path, type: 's' })),
        }))
      }
      catch (err) {
        console.warn('Datasets: text values before the view did not load', err)
        return
      }
      if (my !== gen) return
      part.forEach((x, j) => {
        const p = ans?.metrics?.[j]?.prior
        const pts = next.get(x.id) ?? []
        if (p && p[0] < from && !(pts[0]?.[0] <= from)) next.set(x.id, [[p[0], p[1]], ...pts])
      })
    }
  }

  function schedule () {
    loadingNow.value = true
    clearTimeout(debounce)
    debounce = setTimeout(() => load(), DEBOUNCE_MS)
  }

  watch(() => {
    const v = toValue(view)
    const list = (toValue(ids) ?? []).map(x => typeof x === 'string' ? x : x?.id)
    return [[...new Set(list)].sort().join(','), v?.from, v?.to]
  }, schedule, { immediate: true })
  // While the view reaches now, read again for new values.
  const timer = setInterval(() => {
    const v = toValue(view)
    if (visibility.value !== 'hidden' && v && v.to >= Date.now() - REFRESH_MS) load(true)
  }, REFRESH_MS)

  onBeforeUnmount(() => {
    gen++
    clearTimeout(debounce)
    clearInterval(timer)
  })

  /** Where a metric's states are still loading: the view less what was read. */
  function loadingSpans (id) {
    const v = toValue(view)
    if (!loadingNow.value || !v) return []
    const whole = [[v.from, Math.min(v.to, Date.now())]]
    return values.value.has(id) && loaded ? spans_less(whole, [[loaded.from, loaded.to]]) : whole
  }

  return { points: id => values.value.get(id), loadingSpans }
}

/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { onBeforeUnmount, ref, shallowRef, toValue, watch } from 'vue'
import { useDocumentVisibility } from '@vueuse/core'
import { useI3xClient } from '@composables/useI3xClient.js'
import { useServiceClientStore } from '@store/serviceClientStore.js'
import { fetch_series } from '@/lib/datasets/api.js'
import { DEVICE_STORE, LIMITS, series_request, spans_less } from '@/lib/datasets/series.js'
import { read_back } from '@/lib/datasets/history-reader.js'

const DEBOUNCE_MS = 400
const REFRESH_MS = 30 * 1000
// The most values read for one metric at a time. A metric that
// changes faster shows its newest values only.
const TEXT_BUDGET = 20000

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
  // The running load's range, and per metric the earliest time read.
  let reading = null
  let gen = 0
  let debounce = null
  // A load is waiting or running, for the loading placeholders.
  const loadingNow = ref(false)

  // A view that follows now moves on every tick. What was read up to a
  // refresh ago still covers it: the refresh reads the newest values.
  const covers = (have, v) => have && have.from <= v.from && have.to >= Math.min(v.to, Date.now()) - REFRESH_MS

  async function load (force = false) {
    const items = new Map((toValue(ids) ?? [])
      .map(x => typeof x === 'string' ? { id: x } : x)
      .filter(x => x?.id)
      .map(x => [x.id, x]))
    const list = [...items.keys()]
    const v = toValue(view)
    if (!list.length || !v || !(v.to > v.from)) { loadingNow.value = false; return }
    const key = list.slice().sort().join(',')
    const now = Date.now()
    if (!force && loaded?.key === key && covers(loaded, v)) { loadingNow.value = false; return }
    // A read already running for these metrics that will cover the view
    // goes on, so neither a view that follows now nor a refresh starts
    // it again.
    if (reading?.key === key && !reading.done && covers(reading, v)) return
    const my = ++gen
    const { maxValues: max, maxRangeMs: maxRange } = await i3x.historyLimits()
    if (my !== gen) return
    const limits = { max, maxRange }
    // A refresh, or a view that moved on past what was read, reads only
    // what is new since the last read.
    if (loaded?.key === key && loaded.from <= v.from) {
      const next = new Map(values.value)
      // Counts as a running read over all that was read before, so it
      // draws no placeholders and the next tick does not restart it.
      const mine = reading = { key, from: loaded.from, to: now, done: false, at: new Map(list.map(id => [id, loaded.from])) }
      try {
        await read_back({
          ids: list, from: loaded.to - REFRESH_MS, to: now, budget: TEXT_BUDGET,
          fetch: read, stopped: () => my !== gen, ...limits,
          onWindow: (results, a, b) => add(next, whole(results, b)),
        })
        if (my !== gen) return
        values.value = next
        loaded = { ...loaded, to: now }
      }
      catch (err) {
        console.warn('Datasets: text values did not load from i3X', err)
      }
      finally {
        mine.done = true
        if (my === gen) loadingNow.value = false
      }
      return
    }
    const pad = (v.to - v.from) / 2
    const from = v.from - pad
    const to = Math.min(v.to + pad, now)
    const next = new Map()
    // A metric i3X does not answer for has no values, not "still loading".
    for (const id of list) next.set(id, [])
    const mine = reading = { key, from, to, done: false, at: new Map(list.map(id => [id, to])) }
    try {
      const reached = await read_back({
        ids: list, from, to, budget: TEXT_BUDGET,
        fetch: read, stopped: () => my !== gen, ...limits,
        onWindow: (results, a, b, part) => {
          const done = whole(results, b)
          add(next, done)
          const short = new Set(results.filter(r => !done.includes(r)).map(r => r.elementId))
          for (const id of part) if (!short.has(id)) mine.at.set(id, a)
          // Values already drawn stay until the whole read is in; a
          // metric with none yet shows each window as it arrives.
          const shown = new Map(values.value)
          for (const id of part) if (!values.value.get(id)?.length) shown.set(id, next.get(id))
          values.value = shown
        },
      })
      if (my !== gen) return
      // Only a metric read back to the start gets the value from before it.
      await addPriors([...items.values()].filter(x => x.device && x.path && reached.get(x.id) <= from), from, next, my)
      if (my !== gen) return
      values.value = new Map([...values.value, ...next])
      loaded = { key, from, to }
    }
    catch (err) {
      console.warn('Datasets: text values did not load from i3X', err)
    }
    finally {
      mine.done = true
      if (my === gen) loadingNow.value = false
    }
  }

  const read = (part, a, b) => i3x.getHistoryBulk({
    elementIds: part,
    startTime: new Date(a).toISOString(),
    endTime: new Date(b).toISOString(),
  })

  /* The results that cover their whole window. A metric whose budget
   * ran out part way leaves a gap before the newer values, and a state
   * drawn across it would not be measured, so its part is left out. */
  const whole = (results, b) => results.filter(r => !r.covered || r.covered[1] >= b)

  /* Put a window's values into `next`, each metric's kept in time order. */
  function add (next, results) {
    for (const r of results ?? []) {
      if (!r?.elementId) continue
      const vqts = r.success ? (r.result?.values ?? []) : []
      const pts = vqts
        .map(x => [Date.parse(x.timestamp), x.value])
        .filter(([t]) => Number.isFinite(t))
      if (!pts.length) continue
      const seen = new Set((next.get(r.elementId) ?? []).map(p => p[0]))
      next.set(r.elementId, [...(next.get(r.elementId) ?? []), ...pts.filter(p => !seen.has(p[0]))]
        .sort((x, y) => x[0] - y[0]))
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
    if (!reading || reading.done) return whole
    return spans_less(whole, [[reading.at.get(id) ?? reading.to, reading.to]])
  }

  return { points: id => values.value.get(id), loadingSpans }
}

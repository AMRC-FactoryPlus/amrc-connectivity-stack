/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { onBeforeUnmount, shallowRef, toValue, watch } from 'vue'
import { useDocumentVisibility } from '@vueuse/core'
import { useI3xClient } from '@composables/useI3xClient.js'

const DEBOUNCE_MS = 400
const REFRESH_MS = 30 * 1000
// History is read in bulk; keep each request modest.
const PER_CALL = 50

/**
 * The values of text metrics over the view, from i3X history, for
 * drawing as states (state_bands in lib/datasets/tree.js). Data Access
 * only averages numbers, so text comes from i3X. The view is widened
 * by half its span each side, so a little scrolling does not ask again.
 *
 * @param ids   ref or getter: the elementIds of the text metrics to read
 * @param view  ref or getter: { from, to } in ms
 * @returns { points(id) }: [[ms, value]] in time order, or undefined
 *   until read
 */
export function useTextStates (ids, view) {
  const i3x = useI3xClient()
  const visibility = useDocumentVisibility()
  const values = shallowRef(new Map())
  let loaded = null
  let gen = 0
  let debounce = null

  const covers = (have, v) => have && have.from <= v.from && have.to >= Math.min(v.to, Date.now())

  async function load (force = false) {
    const list = [...new Set(toValue(ids) ?? [])]
    const v = toValue(view)
    if (!list.length || !v || !(v.to > v.from)) return
    const key = list.slice().sort().join(',')
    if (!force && loaded?.key === key && covers(loaded, v)) return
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
      values.value = next
      loaded = { key, from, to }
    }
    catch (err) {
      console.warn('Datasets: text values did not load from i3X', err)
    }
  }

  function schedule () {
    clearTimeout(debounce)
    debounce = setTimeout(() => load(), DEBOUNCE_MS)
  }

  watch(() => {
    const v = toValue(view)
    return [[...new Set(toValue(ids) ?? [])].sort().join(','), v?.from, v?.to]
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

  return { points: id => values.value.get(id) }
}

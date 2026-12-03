/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { onBeforeUnmount, shallowRef, toValue, watch } from 'vue'
import { useDocumentVisibility } from '@vueuse/core'
import { useI3xClient } from '@composables/useI3xClient.js'

const DEBOUNCE_MS = 300
const REFRESH_MS = 30 * 1000
// i3X reads values in bulk; keep each request modest.
const PER_CALL = 200

/**
 * The latest value of each metric row in view, from i3X's current
 * values: one bulk read after scrolling stops, and again every 30 s
 * while the page is seen. Values already read are kept, so scrolling
 * back shows them at once.
 *
 * @param ids  ref or getter: the elementIds of the metric rows in view
 * @returns { value(id) }: i3X's { value, quality, timestamp }, or
 *   undefined until read
 */
export function useTreeLatest (ids) {
  const i3x = useI3xClient()
  const visibility = useDocumentVisibility()
  const values = shallowRef(new Map())
  let gen = 0
  let debounce = null

  async function load () {
    const list = [...new Set(toValue(ids) ?? [])]
    if (!list.length) return
    const my = ++gen
    const next = new Map(values.value)
    try {
      for (let i = 0; i < list.length; i += PER_CALL) {
        const { results } = await i3x.getValueBulk(list.slice(i, i + PER_CALL), 0)
        if (my !== gen) return
        for (const r of results ?? []) {
          if (r?.elementId) next.set(r.elementId, r.success ? (r.result ?? null) : null)
        }
      }
      values.value = next
    }
    catch (err) {
      console.warn('Datasets: latest values did not load from i3X', err)
    }
  }

  function schedule () {
    clearTimeout(debounce)
    debounce = setTimeout(load, DEBOUNCE_MS)
  }

  watch(() => [...new Set(toValue(ids) ?? [])].sort().join(','), schedule, { immediate: true })
  const timer = setInterval(() => { if (visibility.value !== 'hidden') load() }, REFRESH_MS)

  onBeforeUnmount(() => {
    gen++
    clearTimeout(debounce)
    clearInterval(timer)
  })

  return { value: id => values.value.get(id) }
}

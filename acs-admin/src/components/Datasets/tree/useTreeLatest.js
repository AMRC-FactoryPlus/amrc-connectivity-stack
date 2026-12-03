/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { onBeforeUnmount, shallowRef, toValue, watch } from 'vue'
import { useDocumentVisibility } from '@vueuse/core'
import { useI3xClient } from '@composables/useI3xClient.js'
import { useI3xLive } from '@composables/useI3xLive.js'
import { merge_latest } from '@/lib/datasets/tree.js'

const DEBOUNCE_MS = 300
// Only while i3X is not streaming.
const REFRESH_MS = 30 * 1000
// i3X reads values in bulk; keep each request modest.
const PER_CALL = 200

/**
 * The latest value of each metric row in view. One bulk read from
 * i3X when the rows change, then an i3X subscription streams each
 * change as it comes. If i3X cannot stream, it reads again every 30 s
 * instead. Values already read are kept, so scrolling back shows them
 * at once.
 *
 * @param ids  ref or getter: the elementIds of the metric rows in view
 * @returns { value(id), status }: value(id) is i3X's { value, quality,
 *   timestamp }, null if i3X has none, or undefined until read.
 *   `status` is the stream's useI3xLive status.
 */
export function useTreeLatest (ids) {
  const i3x = useI3xClient()
  const visibility = useDocumentVisibility()
  const values = shallowRef(new Map())
  const live = useI3xLive(items => {
    values.value = merge_latest(values.value, items)
  }, { name: 'ACS Admin Data Explorer tree', tag: 'tree' })
  let gen = 0
  let debounce = null

  const list = () => [...new Set(toValue(ids) ?? [])]

  async function load () {
    const want = list()
    live.watch(want)
    if (!want.length) return
    const my = ++gen
    try {
      for (let i = 0; i < want.length; i += PER_CALL) {
        const part = want.slice(i, i + PER_CALL)
        const { results } = await i3x.getValueBulk(part, 0)
        if (my !== gen) return
        const got = []
        const none = []
        for (const r of results ?? []) {
          if (!r?.elementId) continue
          if (r.success && r.result) got.push({ elementId: r.elementId, ...r.result })
          else none.push(r.elementId)
        }
        let next = merge_latest(values.value, got)
        if (none.length) {
          next = new Map(next)
          for (const id of none) if (!next.get(id)) next.set(id, null)
        }
        values.value = next
      }
    }
    catch (err) {
      console.warn('Datasets: latest values did not load from i3X', err)
    }
  }

  function schedule () {
    clearTimeout(debounce)
    debounce = setTimeout(load, DEBOUNCE_MS)
  }

  watch(() => list().sort().join(','), schedule, { immediate: true })
  const timer = setInterval(() => {
    if (visibility.value !== 'hidden' && live.status.value !== 'live') load()
  }, REFRESH_MS)

  onBeforeUnmount(() => {
    gen++
    clearTimeout(debounce)
    clearInterval(timer)
  })

  return { value: id => values.value.get(id), status: live.status }
}

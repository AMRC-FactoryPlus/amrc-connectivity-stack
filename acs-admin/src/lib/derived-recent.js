/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * Recent data for the derived metric form's preview: the stored
 * history of a rule's input metrics, read from i3X. A metric's i3X
 * elementId comes from the device's origin map, as the Datasets pages
 * find it. Nothing is read until the person asks.
 */

import { good_quality, i3x_leaf_id } from '@/lib/datasets/series.js'

/**
 * A reader for the preview's Recent data tab.
 *
 * @param {object} opts
 * @param {object} opts.i3x The i3X client, from useI3xClient. Only
 *   getHistoryBulk is used.
 * @param {() => object} opts.originMap The device's origin map, as the
 *   editor holds it.
 * @param {string} opts.device The device's UUID.
 * @returns {(paths: string[], from: number, to: number) => Promise<Map<string, {t: number, value: *}[]>>}
 *   Values by metric path, oldest first, `t` in ms since the epoch. A
 *   metric i3X does not have is left out.
 */
export function i3xHistoryReader ({ i3x, originMap, device }) {
  return async (paths, from, to) => {
    const out = new Map()
    if (!device) return out
    const ids = new Map()
    for (const p of paths ?? []) {
      const id = i3x_leaf_id(originMap(), device, p)
      if (id) ids.set(id, p)
    }
    if (!ids.size) return out
    const { results } = await i3x.getHistoryBulk({
      elementIds: [...ids.keys()],
      startTime: new Date(from).toISOString(),
      endTime: new Date(to).toISOString(),
    })
    for (const r of results ?? []) {
      const path = ids.get(r?.elementId)
      if (!r?.success || !path) continue
      const values = []
      for (const v of r.result?.values ?? []) {
        const t = Date.parse(v?.timestamp)
        if (Number.isFinite(t) && good_quality(v.quality) && v.value !== null && v.value !== undefined)
          values.push({ t, value: v.value })
      }
      out.set(path, values.sort((a, b) => a.t - b.t))
    }
    return out
  }
}

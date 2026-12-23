/*
 * ACS Admin
 * Reads one element's history to the end of its range when the server
 * cuts a read short
 * Copyright 2026 University of Sheffield
 */

/** One history read: its values, and whether the server cut it (HTTP 206). */
export interface HistoryPage {
  values: Array<Record<string, unknown>>
  partial: boolean
  detail?: string
}

/** The server's limits on one read, from /info. */
export interface HistoryLimits {
  maxValues?: number
  maxRangeMs?: number
}

/** The most values read for one element before giving up. */
export const HISTORY_READ_LIMIT = 200000

/**
 * An RFC 3339 timestamp as nanoseconds since the epoch, or null. A
 * server can send times to the nanosecond, and many values can fall in
 * one millisecond, so times are compared at full precision.
 */
export function nsOf(timestamp: unknown): bigint | null {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/i.exec(String(timestamp ?? ''))
  if (!m) return null
  const ms = Date.parse(m[1] + m[3].toUpperCase())
  if (!Number.isFinite(ms)) return null
  return BigInt(ms) * 1000000n + BigInt((m[2] ?? '').padEnd(9, '0').slice(0, 9))
}

/**
 * A server may send each element only its earliest values in a range
 * (i3X 1.0 section 5.4) and answer 206. Read on from the last value's
 * timestamp, inclusive, until a read is not cut, or `limit` values are
 * read. Several values can share one timestamp (an element whose unit
 * or schema changed is several series merged) and a cut can fall
 * between them, so a read on starts at that timestamp and leaves out
 * only as many values there as were already read.
 *
 * A server may also read only `limits.maxRangeMs` from the start. Such
 * a read brings nothing new where the element has a gap that long, so
 * the next one starts where the server read to. Any other read on that
 * brings nothing new cannot move forward, so the reading stops there.
 * `partialDetail` is set when the values still stop short of the end.
 */
export async function readHistoryPages(
  fetchPage: (startTime: string | undefined) => Promise<HistoryPage>,
  startTime: string | undefined,
  endTime: string | undefined,
  limits: HistoryLimits = {},
  limit = HISTORY_READ_LIMIT,
): Promise<{ values: Array<Record<string, unknown>>; partialDetail?: string }> {
  const end = endTime ? nsOf(endTime) : null
  let from = startTime
  let page = await fetchPage(from)
  let values = page.values.slice()
  let fresh = values.length > 0
  const cut = () => ({ values, partialDetail: page.detail ?? 'A server-imposed limit truncated this result' })
  // Where a read from `from` that only the range limit cut stopped, or
  // null if something else cut it, or it reached the end.
  const readTo = () => {
    if (!limits.maxRangeMs || !from || end == null) return null
    if (limits.maxValues && page.values.length >= limits.maxValues) return null
    const to = new Date(Date.parse(from) + limits.maxRangeMs).toISOString()
    return nsOf(to)! < end ? to : null
  }
  while (page.partial) {
    if (!fresh) {
      const to = readTo()
      if (to == null) return cut()
      from = to
      page = await fetchPage(from)
      fresh = page.values.length > 0
      values = values.concat(page.values)
      continue
    }
    const lastTime = values[values.length - 1]?.timestamp
    const last = nsOf(lastTime)
    if (last == null || values.length >= limit) return cut()
    if (end != null && last >= end) return { values }
    let seen = 0
    for (let i = values.length - 1; i >= 0 && nsOf(values[i].timestamp) === last; i--) seen++
    from = String(lastTime)
    page = await fetchPage(from)
    const more = []
    for (const v of page.values) {
      const t = nsOf(v.timestamp)
      if (t == null || t < last) continue
      if (t === last && seen > 0) { seen--; continue }
      more.push(v)
    }
    fresh = more.length > 0
    values = values.concat(more)
  }
  return { values }
}

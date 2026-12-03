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

/** The most values read for one element before giving up. */
export const HISTORY_READ_LIMIT = 200000

const timeOf = (v: Record<string, unknown> | undefined) => Date.parse(String(v?.timestamp))

/**
 * A server may send each element only its earliest values in a range
 * (i3X 1.0 section 5.4) and answer 206. Read on from just after the
 * last value until a read is not cut, or `limit` values are read.
 * `partialDetail` is set when the values still stop short of the end.
 */
export async function readHistoryPages(
  fetchPage: (startTime: string | undefined) => Promise<HistoryPage>,
  startTime: string | undefined,
  endTime: string | undefined,
  limit = HISTORY_READ_LIMIT,
): Promise<{ values: Array<Record<string, unknown>>; partialDetail?: string }> {
  const end = endTime ? Date.parse(endTime) : Infinity
  let page = await fetchPage(startTime)
  let values = page.values.slice()
  while (page.partial) {
    const last = timeOf(values[values.length - 1])
    if (!Number.isFinite(last) || values.length >= limit) {
      return { values, partialDetail: page.detail ?? 'A server-imposed limit truncated this result' }
    }
    if (last + 1 >= end) return { values }
    page = await fetchPage(new Date(last + 1).toISOString())
    const more = page.values.filter(v => timeOf(v) > last)
    if (!more.length && page.partial) {
      return { values, partialDetail: page.detail ?? 'A server-imposed limit truncated this result' }
    }
    values = values.concat(more)
  }
  return { values }
}

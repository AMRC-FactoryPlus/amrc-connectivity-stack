/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* What the Live Activity page knows about each device i3X shows: when
 * each update came, and what that says about the device.
 *
 * The page keeps one of these per device, outside Vue's reactivity, as
 * a busy i3X stream sends many updates a second. The page redraws once
 * soon after each update, and once a second, from them instead. Everything here is plain functions
 * of the stats and the time, so the page and the tests share them. */

/** How long to keep message times. The sparkline's ten minutes. */
export const KEEP_MS = 10 * 60_000

/** No message for this long and the device is stale. */
export const STALE_MS = 5 * 60_000

/** No device is quiet before this, however fast it usually sends. */
export const QUIET_MIN_MS = 30_000

/** The rate counts updates over this window and scales it to a
 * minute, so it follows a device that speeds up or stops within
 * seconds. A device that sends less often than this reads 0 or 12
 * by turns. */
export const RATE_WINDOW_MS = 5_000

/** Most message times kept for one address, so a very busy device
 * can't take all the memory. */
export const MAX_TIMES = 5000

export const Status = {
  Live: 'live',
  Quiet: 'quiet',
  Stale: 'stale',
  Offline: 'offline',
  NoData: 'nodata',
}

export const STATUS_LABEL = {
  live: 'Live',
  quiet: 'Quiet',
  stale: 'Stale',
  offline: 'Offline',
  nodata: 'No data',
}

/**
 * Stats for a device first seen now. `latest` is the time of its newest
 * value, if it has one, so a device that went silent before the page
 * opened shows as quiet or stale at once.
 */
export function new_stats (latest = null) {
  return { count: 0, last: latest, times: [] }
}

/** Move `last` on to a newer value time read from i3X. */
export function seen_at (stats, latest) {
  if (latest != null && (stats.last == null || latest > stats.last)) stats.last = latest
}

/**
 * Record one update from the stream. One stream batch counts once for
 * each device in it, as one Sparkplug message changes several values.
 */
export function record (stats, now) {
  stats.last = now
  stats.count++
  stats.times.push(now)
  if (stats.times.length > MAX_TIMES)
    stats.times.splice(0, stats.times.length - MAX_TIMES)
}

/** Drop message times older than KEEP_MS. */
export function prune (stats, now) {
  const from = now - KEEP_MS
  let i = 0
  while (i < stats.times.length && stats.times[i] <= from) i++
  if (i) stats.times.splice(0, i)
}

/* Times in (from, to]. Times after `to` are left out, so a paused
 * page stays still. */
function count_between (times, from, to) {
  let n = 0
  for (let i = times.length - 1; i >= 0 && times[i] > from; i--)
    if (times[i] <= to) n++
  return n
}

const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

/** A count in a few characters: 2143 is 2.1K. */
export function compact (n) {
  return COMPACT.format(n)
}

/**
 * Updates a minute, from the last RATE_WINDOW_MS. `from` starts the
 * window later, for a stream that started less than a window ago, and
 * the count is scaled from however long the window is, but never less
 * than a second, so one early update does not read as a flood.
 */
export function rate (stats, now, from = now - RATE_WINDOW_MS) {
  const start = Math.max(from, now - RATE_WINDOW_MS)
  const span = Math.max(1000, now - start)
  return Math.round(count_between(stats.times, start, now) * 60_000 / span)
}

/**
 * How the device is doing. Quiet means it has gone silent for longer
 * than it usually does: three of its usual gaps, and never less than
 * QUIET_MIN_MS. So a device that sends every 2 seconds is quiet after
 * 30, and one that sends every minute is quiet after 3 minutes. Stale is silent for STALE_MS.
 * Offline is i3X marking the device's values Bad, and no data is a
 * device with no value at all.
 */
export function status_of (stats, now, offline = false) {
  if (offline) return Status.Offline
  if (stats.last == null) return Status.NoData
  const age = now - stats.last
  if (age >= STALE_MS) return Status.Stale
  if (age > Math.max(QUIET_MIN_MS, 3 * usual_gap(stats.times))) return Status.Quiet
  return Status.Live
}

/* The average gap between updates over the five minutes up to the last
 * one. Measured up to the last update, not up to now, so the silence
 * being judged does not shrink the sample. Infinity with fewer than two
 * updates to go on. */
function usual_gap (times) {
  if (times.length < 2) return Infinity
  const end = times[times.length - 1]
  let first = end, n = 0
  for (let i = times.length - 1; i >= 0 && times[i] > end - STALE_MS; i--) {
    first = times[i]
    n++
  }
  return n > 1 ? (end - first) / (n - 1) : Infinity
}

/**
 * Updates in each of `n` buckets of `size` ms, oldest first, ending
 * now. For the sparklines.
 */
export function buckets (stats, now, n = 20, size = 30_000) {
  const out = new Array(n).fill(0)
  const from = now - n * size
  for (let i = stats.times.length - 1; i >= 0; i--) {
    const t = stats.times[i]
    if (t <= from) break
    if (t > now) continue
    out[Math.min(n - 1, Math.floor((t - from) / size))]++
  }
  return out
}

/** Steps in the message rate graph, and how long each is: ten
 * minutes, at the rate's own 5 s. */
export const SERIES_STEPS = 120
export const SERIES_STEP_MS = RATE_WINDOW_MS

/**
 * Updates a minute for each group of devices, oldest first, in
 * SERIES_STEPS steps of SERIES_STEP_MS ending now. `groups` maps a key,
 * such as a site, to the stats of its devices. The last step is the
 * sum of the devices' rates. A step that started before `from`, when
 * the stream started, is null: scaling part of one up to a minute
 * turns the first burst of updates into a spike.
 */
export function rate_series (groups, now, from, n = SERIES_STEPS, size = SERIES_STEP_MS) {
  const start = now - n * size
  const full = i => from != null && start + i * size >= from
  const out = new Map()
  for (const [key, list] of groups) {
    const sum = new Array(n).fill(0)
    /* Each step takes the times in (its start, its end], as rate()
     * does, so the last step matches the rates in the table. */
    for (const st of list)
      for (let i = st.times.length - 1; i >= 0; i--) {
        const t = st.times[i]
        if (t <= start) break
        if (t <= now) sum[Math.ceil((t - start) / size) - 1]++
      }
    out.set(key, sum.map((c, i) => full(i) ? Math.round(c * 60_000 / size) : null))
  }
  return out
}

/** A round number at or above `n`, for the top of a graph, close
 * enough that the graph fills most of its height. Half of it is round
 * too, for the middle line. */
export function nice_max (n) {
  if (!(n > 0)) return 10
  const p = 10 ** Math.floor(Math.log10(n))
  return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map(m => m * p).find(v => v >= n)
}

/** "just now", "12s ago", "4m ago", "2h ago", or "no data" for null. */
export function ago (ms) {
  if (ms == null) return 'no data'
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 2) return 'just now'
  if (s < 60) return `${s}s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  return `${Math.floor(m / 60)}h ago`
}

/** HH:MM:SS in local time. */
export function clock (t) {
  return new Date(t).toLocaleTimeString('en-GB', { hour12: false })
}

/* The table view's tables side by side. A table narrower than
 * TABLE_MIN_WIDTH has no room to be one of several, and one narrower
 * than SPARK_WIDTH drops its sparkline. In pixels. */
export const TABLE_MIN_WIDTH = 600
export const SPARK_WIDTH = 820
export const TABLE_GAP = 16
const TABLE_MAX = 3

/** How many tables fit side by side in a box this wide, from 1 to 3. */
export function table_columns (width) {
  const n = Math.floor((width + TABLE_GAP) / (TABLE_MIN_WIDTH + TABLE_GAP))
  return Math.max(1, Math.min(TABLE_MAX, n))
}

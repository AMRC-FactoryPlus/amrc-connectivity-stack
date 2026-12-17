/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { computed, onBeforeUnmount, ref, shallowRef, toValue, watch } from 'vue'
import { useDocumentVisibility, useNow } from '@vueuse/core'
import { useServiceClientStore } from '@store/serviceClientStore.js'
import { fetch_series } from '@/lib/datasets/api.js'
import { useI3xLive } from '@composables/useI3xLive.js'
import { raw_store, splice_raw, thin_rows } from '@/lib/datasets/raw-history.js'
import {
  LIMITS, STEP_MS, SeriesCache, CountBook, COUNT_EVERY, series_request, mean_entry, count_too_long,
  dataset_window, window_is_live, bucket_start, bucket_end, every_for_width,
  append_live_items, display_rows, measured_hold, live_mode, stray_mean_device, TAIL_REFRESH_MS, bucket_total, serial,
  DEVICE_STORE,
} from '@/lib/datasets/series.js'

// Buckets fetched before the view, so a value that holds from earlier
// shows from the left edge.
const LEAD_BUCKETS = 60
// Wait this long after a bucket closes, so late points have landed.
const SETTLE_MS = 3 * 1000
const MIN_TAIL_MS = 10 * 1000
const LOAD_DEBOUNCE_MS = 150
// How often the newest counts are checked while the view includes now,
// and how far back each newest read starts before the last answer, for
// points that land late.
const COUNT_TAIL_MS = TAIL_REFRESH_MS
const COUNT_OVERLAP_MS = 60 * 1000
// Counts are known up to about this long ago; the count tail keeps that edge.
const COUNT_SLACK_MS = 2 * COUNT_TAIL_MS + COUNT_OVERLAP_MS

/**
 * Pinned metrics over a range, for the Data tab charts, the Overview
 * sparklines and the Tree view's metric lanes. The one place the chart
 * and live rules live:
 *
 * 1. Bucket means for the range in view, about one bucket per pixel of
 *    chart width, from POST v1/series. Finished chunks are cached per
 *    bucket size, so panning back costs nothing.
 * 2. While the view includes now, i3X values are drawn as they arrive,
 *    at every zoom: a raw tail per metric (LIVE_TAIL) after the bucket
 *    the first one falls in. A raw value is kept once: the newest kept
 *    time is the floor for the next.
 * 3. Data Access is asked again only to fill a gap: when the raw tail
 *    outgrows LIVE_TAIL and drops values newer than the buckets, or,
 *    while any charted metric is not streaming, as each newest bucket
 *    closes (at least every 5 minutes).
 * 4. Metrics sent on change hold their value between changes while the
 *    device is sending (display_rows, measured_hold): in an hour the
 *    device sent in, up to its last charted data in that hour, so a
 *    line breaks at the first bucket after a device stops. Whether a
 *    device sent anything is read per hour (CountBook), once for the time in view: pins,
 *    zooms and refreshes of the means do not read it again. While the
 *    view includes now, the newest hour is read again only while a
 *    charted device has sent nothing in it yet.
 * 5. Requests start at the view (less LEAD_BUCKETS) and end at now, so
 *    a live day reads about a day.
 *
 * @param record   ref or getter: the dataset record. A record with no
 *                 `uuid` reads the entries' devices directly, from the
 *                 store device datasets read (the Tree view's pins).
 * @param entries  ref or getter: pinned_entries() to chart
 * @param opts     { view, width, stream }: `view` is a ref or getter for
 *                 the range in view ({ from, to }), or null for the
 *                 dataset's window; `width` for the chart's px width;
 *                 `stream` false never subscribes to i3X
 */
export function useChartSeries (record, entries, { view = null, width = 600, stream = true } = {}) {
  const sc = useServiceClientStore()
  const nowDate = useNow({ interval: 1000 })
  const now = computed(() => nowDate.value.getTime())
  const visibility = useDocumentVisibility()
  const hidden = () => visibility.value === 'hidden'

  const loading = ref(false)
  const error = ref(null)

  const win = computed(() => dataset_window(toValue(record), now.value))
  const windowLive = computed(() => window_is_live(win.value, now.value))

  // The range in view, at most the 400 days the service charts.
  const range = computed(() => {
    const v = toValue(view) ?? win.value
    const from = Math.max(v.from, v.to - LIMITS.mean_span)
    return { from, to: v.to, clamped: from > v.from }
  })
  const every = computed(() => every_for_width(range.value.from, range.value.to, toValue(width)))
  const step = computed(() => STEP_MS[every.value])
  const mode = computed(() => live_mode(range.value, every.value, now.value, windowLive.value))

  const stray = ref(new Set())
  // Text metrics draw as states elsewhere (useTextStates): Data Access averages numbers only.
  const numeric = computed(() => (toValue(entries) ?? []).filter(e => !e.text))
  const charted = computed(() => numeric.value.filter(e => !stray.value.has(e.device)).slice(0, LIMITS.mean))
  const capped = computed(() => Math.max(0, numeric.value.length - LIMITS.mean))
  const means = computed(() => charted.value.map(e => mean_entry(e.device, { path: e.path, type: e.type })))
  const meansKey = computed(() => JSON.stringify(means.value))
  const keys = computed(() => charted.value.map(e => e.key))
  // What the cache is for: the dataset, or (without one) the devices.
  const source = computed(() => toValue(record)?.uuid ?? 'devices')
  const byElement = computed(() => new Map(charted.value.filter(e => e.elementId).map(e => [e.elementId, e])))

  /* The cache: one per bucket size, kept per metric, so a metric that
   * scrolls away and back, or is unpinned and pinned again, draws at
   * once from what was fetched before. Cleared only when the source
   * (dataset or devices) changes. */
  let caches = new Map()
  let cachedFor = null
  const tick = ref(0)
  const book = new CountBook()
  function cacheFor (e) {
    if (cachedFor !== source.value) {
      caches = new Map()
      cachedFor = source.value
      book.clear()
      priors.value = new Map()
      tails.value = { asOf: -Infinity, every: e, devices: {}, metrics: {} }
    }
    if (!caches.has(e)) caches.set(e, new SeriesCache(e))
    return caches.get(e)
  }

  // Each metric's newest point before the chunk the loaded range
  // starts in, by key, as { at: `${every}|${chunk}`, value }, so a line
  // starts at its left edge with the value that held there.
  const priors = shallowRef(new Map())

  // Raw live values, per metric, in the shape append_live_items takes.
  const tails = shallowRef({ asOf: -Infinity, every: '10s', devices: {}, metrics: {} })

  // `list`: the entries to ask for, all of them by default.
  function request (from, to, e, extra = {}, list = charted.value) {
    const uuid = toValue(record)?.uuid
    return series_request({
      ...(uuid ? { dataset: uuid } : { devices: [...new Set(list.map(x => x.device))], store: DEVICE_STORE }),
      from, to, every: e,
      mean: list.map(x => mean_entry(x.device, { path: x.path, type: x.type })),
      ...extra,
    })
  }

  /* Counts tell when a device sent anything, for values sent on change.
   * A dataset's answer counts all its devices, so it is booked as '*';
   * device requests are booked per device. */
  const countKey = device => toValue(record)?.uuid ? '*' : device
  const countKeys = () => [...new Set(charted.value.map(x => countKey(x.device)))]
  // The stretch counts are wanted for, or null past the 14 days a count may span.
  function countSpan (n = Date.now()) {
    const from = range.value.from - LEAD_BUCKETS * step.value
    const to = Math.min(range.value.to, n)
    return to > from && !count_too_long(from, to) ? { from, to } : null
  }
  function countRequest (from, to, keys) {
    const uuid = toValue(record)?.uuid
    return series_request({
      ...(uuid ? { dataset: uuid } : { devices: keys, store: DEVICE_STORE }),
      from, to, every: COUNT_EVERY, count: true,
    })
  }
  // Counts not read yet for the time in view. The newest few minutes
  // are left to the count tail.
  async function loadCounts (signal) {
    const n = Date.now()
    const want = countSpan(n)
    if (!want) return
    const need = book.missing(countKeys(), want.from, Math.min(want.to, n - COUNT_SLACK_MS))
    if (!need) return
    const src = source.value
    const to = Math.min(need.to, bucket_end(bucket_start(n, COUNT_EVERY), COUNT_EVERY))
    const ans = await fetch_series(sc.client, countRequest(need.from, to, need.keys), { signal })
    if (src !== source.value || cachedFor !== src) return
    book.put(need.keys, need.from, to, ans)
    tick.value++
  }

  // One request at a time: a slow one is never stacked under newer ones.
  const loads = serial()
  const load = () => loads.run(loadNow)
  // Stops the retries of a busy service's refusals once the view
  // changes, so a waiting retry never holds up the new view's load.
  let retries = new AbortController()
  function cancelRetries () {
    retries.abort()
    retries = new AbortController()
  }

  let gen = 0
  async function loadNow () {
    const rec = toValue(record)
    const my = ++gen
    const signal = retries.signal
    if (!rec || !means.value.length) { error.value = null; loadingNow.value = false; return }
    const e = every.value
    const cache = cacheFor(e)
    const s = STEP_MS[e]
    const from = bucket_start(range.value.from - LEAD_BUCKETS * s, e)
    const n = Date.now()
    // Requests end with the bucket now is in, not at their chunk's end.
    const edgeEnd = bucket_end(bucket_start(n, e), e)
    // Only the metrics this cache has not got for the range.
    const need = cache.missing(from, Math.min(range.value.to, n + s), n, keys.value)
    const fetch = need ? charted.value.filter(x => need.devices.includes(x.key)) : []
    // The newest edge, if it went stale while another bucket size was in view.
    const gap = cache.stale(range.value.to, n)
    // Device requests only: a dataset's windows decide what it may read.
    const chunk = cache.chunk_start(from)
    const at = `${e}|${chunk}`
    const noPrior = rec.uuid ? [] : charted.value.filter(x => priors.value.get(x.key)?.at !== at)
    // Counts go alongside the means; a failure shows like any other.
    const counts = loadCounts(signal).catch(err => err)
    if (!fetch.length && !gap && !noPrior.length) {
      const failed = await counts
      if (failed instanceof Error && !signal.aborted) console.warn('Datasets: counts did not load', failed)
      loadingNow.value = false
      plan()
      return
    }
    loading.value = true
    try {
      /* Answers are kept even when the view has moved on meanwhile:
       * they are right for their metrics and range, and the cache is
       * per metric. A newer load only stops this one going further. */
      // The values before the window go at the same time as the means.
      const leads = noPrior.length
        ? fetch_series(sc.client, request(chunk, chunk + s, e, { prior: true, count: false }, noPrior), { signal }).then(ans => {
            if (cachedFor !== source.value) return
            const next = new Map(priors.value)
            noPrior.forEach((x, i) => next.set(x.key, { at, value: ans?.metrics?.[i]?.prior ?? null }))
            priors.value = next
          }, err => err)
        : null
      for (const p of need ? cache.pieces(need.from, need.to) : []) {
        // Past now there is nothing yet: the chunk is fetched again once it ends.
        const to = Math.min(p.to, edgeEnd)
        if (to <= p.from) continue
        const ans = await fetch_series(sc.client, request(p.from, to, e, {}, fetch), { signal })
        if (cache !== caches.get(e)) return
        cache.put(p.from, to, ans, { keys: fetch.map(x => x.key), hi: to < p.to ? Infinity : to })
        tick.value++
        if (my !== gen) return
      }
      const failed = await leads
      if (failed instanceof Error) throw failed
      const countFailed = await counts
      if (countFailed instanceof Error && !signal.aborted) console.warn('Datasets: counts did not load', countFailed)
      if (my !== gen) return
      const edge = cache.stale(range.value.to, Date.now())
      for (const p of edge ? cache.pieces(edge.from, edge.to) : []) {
        const ans = await fetch_series(sc.client, request(p.from, p.to, e), { signal })
        if (cache !== caches.get(e)) return
        cache.put(p.from, p.to, ans, { keys: keys.value, final: false })
        tick.value++
        if (my !== gen) return
      }
      error.value = null
    }
    catch (err) {
      // A changed view stopped this load's retries: the next load runs.
      if (my !== gen || signal.aborted) return
      // A pinned device left the dataset: chart the rest.
      const d = stray_mean_device(err)
      if (d && !stray.value.has(d)) {
        stray.value = new Set([...stray.value, d])
        return
      }
      console.error('Datasets: series request failed', err)
      error.value = err?.message ?? 'The data did not load.'
    }
    finally {
      if (my === gen) { loading.value = false; loadingNow.value = false }
    }
    if (my === gen) plan()
  }

  /* The newest buckets, while the view includes now. */
  let timer = null
  function plan () {
    clearTimeout(timer)
    if (countTimer == null) planCounts()
    if (!mode.value.live || !means.value.length || allStreaming.value) return
    const n = Date.now()
    const close = bucket_end(bucket_start(n, every.value), every.value) + SETTLE_MS
    const wait = Math.max(MIN_TAIL_MS, Math.min(TAIL_REFRESH_MS, close - n))
    timer = setTimeout(refreshTail, wait)
  }

  // A load in progress plans the next refresh when it ends.
  function refreshTail () {
    clearTimeout(timer)
    if (loads.busy()) return
    loads.run(refreshNow)
  }

  async function refreshNow () {
    if (hidden() || !mode.value.live) return
    const my = gen
    const e = every.value
    const cache = cacheFor(e)
    const n = Date.now()
    const cur = bucket_start(n, e)
    // The two newest buckets, or from the edge if it fell behind.
    const behind = cache.stale(n, n)
    const from = Math.max(range.value.from - LEAD_BUCKETS * STEP_MS[e], Math.min(bucket_start(cur - 1, e), behind?.from ?? Infinity))
    const to = bucket_end(cur, e)
    if (bucket_total(from, to, e) > LIMITS.buckets - 1) { load(); return }
    const signal = retries.signal
    try {
      const ans = await fetch_series(sc.client, request(from, to, e), { signal })
      if (my !== gen || cache !== caches.get(e)) return
      cache.put(from, to, ans, { keys: keys.value, final: false })
      tick.value++
    }
    catch (err) {
      if (!signal.aborted) console.warn('Datasets: refreshing the newest buckets failed', err)
    }
    if (my === gen) plan()
  }

  /* The newest counts, while the view includes now. At an hour's
   * resolution a device that has sent in this hour stays sending until
   * the hour ends, so the newest hour is read again only while a
   * charted device has sent nothing in it; otherwise what is known just
   * moves on to now. Each read starts at the last answer, so Data
   * Access counts only the minutes since. */
  let countTimer = null
  let countBusy = false
  function planCounts () {
    clearTimeout(countTimer)
    countTimer = null
    if (!mode.value.live || !means.value.length) return
    countTimer = setTimeout(refreshCounts, COUNT_TAIL_MS)
  }
  async function refreshCounts () {
    if (countBusy || hidden() || !mode.value.live || !countSpan()) { planCounts(); return }
    countBusy = true
    const n = Date.now()
    const hour = bucket_start(n, COUNT_EVERY)
    // Keys whose counts reach the newest edge; the others load with the view.
    const edge = countKeys().filter(k => book.through(k) >= n - COUNT_SLACK_MS)
    const quiet = new Set(charted.value.map(x => x.device).filter(d => !book.active(d, hour)))
    const since = Math.min(...edge.map(k => book.through(k)))
    const src = source.value
    if (edge.length && !quiet.size) book.extend(edge, since, n)
    else if (edge.length) {
      const ask = toValue(record)?.uuid ? edge : edge.filter(k => quiet.has(k))
      const from = since - COUNT_OVERLAP_MS
      const signal = retries.signal
      try {
        const ans = await fetch_series(sc.client, countRequest(from, n, ask), { signal })
        if (src === source.value && cachedFor === src) {
          book.put(ask, from, n, ans)
          book.extend(edge.filter(k => !ask.includes(k)), since, n)
          tick.value++
        }
      }
      catch (err) {
        if (!signal.aborted) console.warn('Datasets: refreshing the newest counts failed', err)
      }
    }
    countBusy = false
    planCounts()
  }

  /* i3X, only while streaming. */
  const i3x = useI3xLive(items => {
    if (!mode.value.stream) return
    const next = append_live_items({ ...tails.value, every: every.value }, items, id => byElement.value.get(id))
    if (next.metrics === tails.value.metrics) return
    const before = tails.value.metrics
    tails.value = { ...tails.value, metrics: next.metrics }
    // A tail that dropped values newer than the buckets leaves a gap.
    const through = caches.get(every.value)?.through ?? -Infinity
    const gap = Object.entries(next.metrics).some(([k, m]) => {
      const was = before[k]?.tail?.[0]?.[0]
      const first = m.tail?.[0]?.[0]
      return Number.isFinite(was) && first > was && first > through + step.value
    })
    if (gap && !loads.busy()) refreshTail()
  })
  // The pinned metrics i3X is streaming, by key.
  const liveKeys = computed(() => [...byElement.value]
    .filter(([id]) => i3x.subscribed.value.has(id))
    .map(([, e]) => e.key))
  // Every charted metric streams: no need to ask Data Access again.
  const allStreaming = computed(() => stream && i3x.status.value === 'live'
    && charted.value.length > 0 && liveKeys.value.length === charted.value.length)
  let watching = false
  function ensureLive () {
    const ids = stream && mode.value.stream ? [...byElement.value.keys()] : []
    if (!ids.length && !watching) return
    watching = ids.length > 0
    i3x.watch(ids)
    if (!ids.length) tails.value = { ...tails.value, metrics: {} }
  }

  // A load is waiting or running, for the loading placeholders.
  const loadingNow = ref(false)
  let debounce = null
  function schedule () {
    cancelRetries()
    loadingNow.value = true
    clearTimeout(debounce)
    debounce = setTimeout(load, LOAD_DEBOUNCE_MS)
  }
  /** Where a key's line is still loading: [from, to] spans never fetched. */
  function loadingSpans (key) {
    void tick.value
    if (!loadingNow.value || !keys.value.includes(key)) return []
    return cacheFor(every.value).unloaded(key, range.value.from, range.value.to)
  }
  // Moves within one bucket do not load again.
  watch(
    [source, meansKey, every,
      () => Math.floor(range.value.from / step.value), () => Math.floor(range.value.to / step.value)],
    schedule,
    { immediate: true },
  )
  watch(() => mode.value.live, live => {
    if (live) { refreshTail(); refreshCounts() }
    else { clearTimeout(timer); clearTimeout(countTimer); countTimer = null }
  })
  watch(allStreaming, plan)
  watch([() => mode.value.stream, () => [...byElement.value.keys()].sort().join(',')], ensureLive, { immediate: true })
  watch(visibility, v => { if (v === 'visible' && mode.value.live) { refreshTail(); refreshCounts() } })

  onBeforeUnmount(() => {
    loads.stop()
    gen++
    retries.abort()
    clearTimeout(timer)
    clearTimeout(countTimer)
    clearTimeout(debounce)
  })

  /* What the charts draw. */
  const series = computed(() => {
    void tick.value
    const e = every.value
    const cache = caches.get(e)
    if (!cache || cachedFor !== source.value) return null
    const s = cache.view(range.value.from - LEAD_BUCKETS * step.value, range.value.to, keys.value)
    for (const [k, m] of Object.entries(s.metrics)) {
      const t = tails.value.metrics[k]?.tail
      if (t?.length) s.metrics[k] = { ...m, tail: t }
    }
    return s
  })

  /* The value that held at `from`: the newest cached mean before it,
   * else the prior fetched for the chunk `from` is in (the cache holds
   * that chunk from its start, so nothing is missed between them). */
  function leadOf (cache, key, from) {
    const cached = cache?.newest_before(key, from)
    if (cached) return cached
    const p = priors.value.get(key)
    return cache && p?.at === `${cache.every}|${cache.chunk_start(from)}` ? p.value : null
  }

  /** { rows, step } for one pinned metric. */
  function display (key) {
    const s = series.value
    const m = s?.metrics[key]
    if (!m) return { rows: [], step: false }
    const cache = caches.get(s.every)
    const n = now.value
    // The device's newest data and every time it has any, from the
    // charted metrics' means and raw values: only measured data.
    let newest = null
    const times = []
    for (const x of Object.values(s.metrics)) {
      if (x.device !== m.device) continue
      for (const p of x.points) times.push(p[0])
      for (const r of x.tail ?? []) times.push(r[0])
      const t = x.tail?.at(-1)?.[0]
      if (t != null && (newest == null || t > newest)) newest = t
      const p = x.points.at(-1)?.[0]
      if (p != null && (newest == null || bucket_end(p, s.every) > newest)) newest = bucket_end(p, s.every)
    }
    times.sort((a, b) => a - b)
    const until = Math.min(n, range.value.to, newest ?? -Infinity)
    const counted = book.covered(countKey(m.device), range.value.from - LEAD_BUCKETS * step.value,
      Math.min(range.value.to, n - COUNT_SLACK_MS))
    const active = counted
      ? measured_hold(book, m.device, times, s.every)
      : t => newest != null && t < newest
    const from = range.value.from - LEAD_BUCKETS * step.value
    const out = display_rows(m, s.every, { active, until, prior: leadOf(cache, key, from), from })
    return with_raw(key, out)
  }

  /* Raw values from i3X history, wherever the page has read them,
   * in place of the bucket means: full resolution is always preferred. */
  const elementOf = computed(() => new Map(charted.value.map(e => [e.key, e.elementId])))
  function with_raw (key, out) {
    void raw_store.version.value
    const id = elementOf.value.get(key)
    if (!id) return out
    const { from, to } = range.value
    const spans = raw_store.covered(id, from, to)
    if (!spans.length) return out
    const rows = splice_raw(out.rows, raw_store.points(id), spans)
    return { rows: thin_rows(rows, from, to, toValue(width)), step: true, raw: spans }
  }

  return {
    series,
    display,
    loading,
    error,
    range,
    every,
    window: win,
    now,
    live: computed(() => mode.value.live),
    stream: computed(() => stream && mode.value.stream),
    // i3X: 'off', 'live', 'denied' or 'unavailable' (useI3xLive).
    liveStatus: i3x.status,
    liveKeys,
    hint: computed(() => allStreaming.value || !charted.value.length ? null : mode.value.hint),
    capped,
    meanNote: computed(() => range.value.clamped ? 'Charts show at most 400 days at once.' : null),
    reload: load,
    loadingSpans,
  }
}

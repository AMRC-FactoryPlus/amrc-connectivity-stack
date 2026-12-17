/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * How many requests the Data Explorer sends Data Access for one day of
 * data, and what they ask for: the Data tab's charts (useChartSeries),
 * the Tree view's strips (useTimelineData) and its component strips
 * (useMetricCounts). Each composable runs in a bare component under
 * jsdom with fake timers, against a fake Data Access that answers
 * every request and records it.
 */
// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { computed, createApp, h, nextTick, ref } from 'vue'
import { useNow } from '@vueuse/core'
import { parse_series, STEP_MS, bucket_start } from '../src/lib/datasets/series.js'

const HOUR = 3600e3
const MIN = 60e3
// A Wednesday, 14:23:17 UTC.
const NOW = Date.parse('2026-12-16T14:23:17Z')

const DS = '00000000-0000-4000-8000-0000000000d5'
const DEV = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const DS_DEVICES = [DEV(1), DEV(2), DEV(3)]

/* The fake Data Access: every request, and an answer with a point in
 * every bucket up to now. */
const sent = []
// device -> the time it stopped sending, for some tests.
const stopped = new Map()
function answer (body) {
    const from = Date.parse(body.from), to = Date.parse(body.to)
    const every = body.every, step = STEP_MS[every]
    const now = Date.now()
    const buckets = []
    for (let t = bucket_start(from, every); t < Math.min(to, now); t += step) buckets.push(t)
    const devices = {}
    for (const d of body.dataset ? DS_DEVICES : body.devices) {
        const live = buckets.filter(t => t < (stopped.get(d) ?? Infinity))
        devices[d] = { count: body.count ? live.map(t => [t, 10]) : [] }
    }
    const metrics = (body.mean ?? []).map(m => ({
        device: m.device, metric: m.metric, type: m.type ?? null, unit: null,
        points: buckets.filter(t => t < (stopped.get(m.device) ?? Infinity)).map(t => [t, 1.5, 10]),
    }))
    return parse_series({ from: body.from, to: body.to, every, asOf: new Date(now).toISOString(), devices, metrics })
}

vi.mock('@/lib/datasets/api.js', () => ({
    fetch_series: async (client, body) => {
        sent.push(body)
        return answer(body)
    },
}))
vi.mock('@store/serviceClientStore.js', () => ({ useServiceClientStore: () => ({ client: {} }) }))
vi.mock('@composables/useI3xLive.js', async () => {
    const { shallowRef } = await import('vue')
    return {
        useI3xLive: () => ({ watch () {}, close () {}, subscribed: shallowRef(new Set()), status: shallowRef('off') }),
    }
})

const { useChartSeries } = await import('../src/components/Datasets/page/useChartSeries.js')
const { useTimelineData } = await import('../src/components/Datasets/timeline/useTimelineData.js')
const { useMetricCounts } = await import('../src/components/Datasets/tree/useMetricCounts.js')

let app = null
let el = null
function run (setup) {
    let out = null
    el = document.createElement('div')
    document.body.appendChild(el)
    app = createApp({ setup () { out = setup(); return () => h('div') } })
    app.mount(el)
    return out
}

beforeEach(() => {
    sent.length = 0
    stopped.clear()
    vi.useFakeTimers({ now: NOW })
})
afterEach(() => {
    app?.unmount()
    el?.remove()
    app = el = null
    vi.useRealTimers()
})

// Let debounces, loads and their answers run.
const settle = async (ms = 1000) => { await vi.advanceTimersByTimeAsync(ms); await nextTick() }
const span_h = b => (Date.parse(b.to) - Date.parse(b.from)) / HOUR
const counted = list => list.filter(b => b.count)
const stats = list => ({
    requests: list.length,
    counts: counted(list).length,
    // Hours of data the counts cover, added up over requests.
    count_hours: Math.round(counted(list).reduce((n, b) => n + span_h(b), 0) * 10) / 10,
    // The widest request.
    widest_h: Math.round(Math.max(0, ...list.map(span_h)) * 10) / 10,
})
const take = () => sent.splice(0)

const entry = (device, path) => ({ key: `${device}|${path}`, device, path, type: 'Double' })
const metric = n => entry(DS_DEVICES[n % 3], `m${n}`)

/* The Data tab on a live, windowless dataset: the last 24 hours on a
 * 900 px chart (5 minute buckets), the view following now. */
function data_tab (pins) {
    const record = { uuid: DS, from: null, to: null }
    return run(() => {
        const now = useNow({ interval: 1000 })
        return useChartSeries(() => record, pins, {
            view: () => ({ from: now.value.getTime() - 24 * HOUR, to: now.value.getTime() }),
            width: 900,
        })
    })
}

describe('Data tab requests for one day', () => {
    it('loads a day once, with counts at 1 hour, clipped to the view', async () => {
        const pins = ref([metric(0), metric(1), metric(2)])
        const data = data_tab(pins)
        await settle()
        const s = stats(take())
        console.log('Data tab, first load:', s)
        expect(data.series.value).not.toBe(null)
        // Lines draw up to now from the means and hourly counts.
        const rows = data.display(metric(0).key).rows
        expect(rows.length).toBeGreaterThan(200)
        expect(rows.at(-1)[0]).toBeLessThanOrEqual(NOW + 1000)
        // One means request and one count request.
        expect(s.requests).toBe(2)
        expect(s.counts).toBe(1)
        // The view plus 60 buckets before it, not two 250-bucket chunks.
        expect(s.widest_h).toBeLessThanOrEqual(30)
    })

    it('sends counts as hourly buckets only', async () => {
        data_tab(ref([metric(0)]))
        await settle()
        const list = take()
        for (const b of counted(list)) {
            expect(b.every).toBe('1h')
            expect(b.mean).toBeUndefined()
        }
        for (const b of list.filter(b => b.mean)) expect(b.count).toBeUndefined()
    })

    it('does not count again when metrics are pinned one by one', async () => {
        const pins = ref([metric(0)])
        data_tab(pins)
        await settle()
        take()
        for (let i = 1; i <= 5; i++) {
            pins.value = [...pins.value, metric(i)]
            await settle()
        }
        const s = stats(take())
        console.log('Data tab, five pin clicks:', s)
        expect(s.requests).toBe(5)
        expect(s.counts).toBe(0)
    })

    it('does not count again on a zoom inside the loaded day', async () => {
        const record = { uuid: DS, from: null, to: null }
        const view = ref({ from: NOW - 24 * HOUR, to: NOW })
        run(() => useChartSeries(() => record, ref([metric(0), metric(1)]), { view, width: 900 }))
        await settle()
        take()
        view.value = { from: NOW - 6 * HOUR, to: NOW }
        await settle()
        const s = stats(take())
        console.log('Data tab, zoom to 6 hours:', s)
        expect(s.counts).toBe(0)
    })

    it('refreshes only the newest part while following now', async () => {
        data_tab(ref([metric(0), metric(1), metric(2)]))
        await settle()
        take()
        await settle(30 * MIN)
        const s = stats(take())
        console.log('Data tab, 30 minutes following now:', s)
        // Means: one tail every 5 minute bucket. Counts: the newest
        // part every 5 minutes, from the last answer.
        expect(s.requests - s.counts).toBeLessThanOrEqual(7)
        expect(s.counts).toBeLessThanOrEqual(7)
        expect(s.count_hours).toBeLessThanOrEqual(1)
    })
})

describe('Data tab counts at the newest edge', () => {
    it('reads the newest counts once a new hour starts, from the last answer', async () => {
        data_tab(ref([metric(0), metric(1), metric(2)]))
        await settle()
        take()
        await settle(60 * MIN)
        const list = take()
        const s = stats(list)
        console.log('Data tab, 60 minutes following now:', s)
        // 14:23 to 15:23: the hour from 15:00 is read once, after it starts.
        expect(s.counts).toBe(1)
        const c = counted(list)[0]
        expect(c.every).toBe('1h')
        expect(Date.parse(c.from)).toBeGreaterThanOrEqual(Date.parse('2026-12-16T14:50:00Z'))
        expect(s.count_hours).toBeLessThanOrEqual(0.5)
    })

    it('keeps reading while a charted device has sent nothing this hour', async () => {
        const record = { uuid: DS, from: null, to: null }
        const quiet = DEV(9)
        const data = run(() => {
            const now = useNow({ interval: 1000 })
            return useChartSeries(() => record, ref([metric(0), entry(quiet, 'q')]), {
                view: () => ({ from: now.value.getTime() - 24 * HOUR, to: now.value.getTime() }),
                width: 900,
            })
        })
        await settle()
        take()
        await settle(20 * MIN)
        const s = stats(take())
        // Every 5 minutes, since the device never shows up in the answers.
        expect(s.counts).toBe(4)
        expect(data.series.value).not.toBe(null)
    })

    it('reads counts again for devices pinned from another dataset only', async () => {
        const data = run(() => useChartSeries({ uuid: null }, ref([entry(DEV(1), 'a'), entry(DEV(2), 'b')]), {
            view: ref({ from: NOW - 30 * HOUR, to: NOW - 6 * HOUR }), width: 900,
        }))
        void data
        await settle()
        const first = counted(take())
        expect(first.length).toBe(1)
        expect(first[0].devices).toEqual([DEV(1), DEV(2)])
    })
})

describe('lines show only measured data', () => {
    it('breaks at the bucket after a device stops part way through a closed hour', async () => {
        // A finished run from 06:00 to 12:00; the device stops at 10:20.
        const record = { uuid: DS, from: '2026-12-15T06:00:00Z', to: '2026-12-15T12:00:00Z' }
        stopped.set(DS_DEVICES[0], Date.parse('2026-12-15T10:20:00Z'))
        const m = metric(0)
        const data = run(() => useChartSeries(() => record, ref([m]), { width: 900 }))
        await settle()
        // No count requests apart from the one at 1 hour.
        expect(counted(take()).map(b => b.every)).toEqual(['1h'])
        const rows = data.display(m.key).rows
        const last = rows.filter(r => r[1] != null).at(-1)
        // The 10:15 bucket is the last with data: its level ends at 10:20.
        expect(new Date(last[0]).toISOString()).toBe('2026-12-15T10:20:00.000Z')
        expect(rows.some(r => r[1] != null && r[0] > Date.parse('2026-12-15T10:20:00Z'))).toBe(false)
    })
})

describe('Tree view requests for one day', () => {
    /* The landing page: two level rows of 100 devices each, and three
     * device lanes, at Hours zoom (120 px an hour), 20 hours in view. */
    function tree () {
        const levels = {
            a: Array.from({ length: 100 }, (_, i) => ({ device: DEV(100 + i) })),
            b: Array.from({ length: 100 }, (_, i) => ({ device: DEV(200 + i) })),
        }
        const rows = [
            { kind: 'equipment', uuid: 'a', open: false },
            { kind: 'equipment', uuid: 'b', open: false },
            ...DS_DEVICES.map(device => ({ kind: 'device', device })),
        ]
        const px_per_ms = 120 / HOUR
        const start = NOW - 20 * HOUR
        const end = NOW + 2 * HOUR
        const range = { start, end, px_per_ms, width: (end - start) * px_per_ms }
        return run(() => useTimelineData({
            zoom: ref('hours'), range: ref(range), xWindow: ref({ x0: 0, x1: range.width }),
            rows: ref(rows), eqDevices: ref(levels), groupEvery: '1h',
        }))
    }

    it('counts level rows from hourly buckets', async () => {
        const t = tree()
        await settle()
        const list = take()
        const s = stats(list)
        console.log('Tree view, first load:', s)
        const level = list.filter(b => b.devices.includes(DEV(100)))
        expect(level.length).toBeGreaterThan(0)
        for (const b of level) expect(b.every).toBe('1h')
        // Device lanes keep their 5 minute cells.
        const lanes = list.filter(b => b.count && b.devices.includes(DEV(1)))
        for (const b of lanes) expect(b.every).toBe('5m')
        expect(t.equipmentCells('a').length).toBeGreaterThan(0)
    })

    it('polls only the newest part', async () => {
        tree()
        await settle()
        take()
        await settle(10 * MIN)
        const list = take()
        const s = stats(list)
        console.log('Tree view, 10 minutes:', s)
        // Every request in the poll is a tail: under two hours.
        expect(s.widest_h).toBeLessThanOrEqual(2)
    })

    /* Component strips for 120 metrics over the 10 hours in view. */
    function components () {
        const list = Array.from({ length: 120 }, (_, i) => entry(DS_DEVICES[i % 3], `c${i}`))
        // Ends at now until moved.
        const moved = ref(null)
        let view = null
        const c = run(() => {
            const now = useNow({ interval: 1000 })
            view = computed(() => moved.value ?? { from: now.value.getTime() - 10 * HOUR, to: now.value.getTime() })
            return useMetricCounts(list, view, 300)
        })
        return { c, moved }
    }

    it('refreshes component strips from the tail only', async () => {
        const { c } = components()
        await settle()
        const first = stats(take())
        console.log('Component strips, first load:', first)
        expect(first.requests).toBe(3)
        await settle(5 * MIN)
        const list = take()
        const s = stats(list)
        console.log('Component strips, 5 minutes:', s)
        // Three batches a minute, and three more as the view's end
        // moves into a new bucket.
        expect(s.requests).toBeLessThanOrEqual(18)
        expect(s.widest_h).toBeLessThanOrEqual(0.5)
        // The points read before are kept.
        expect(c.points(`${DS_DEVICES[0]}|c0`).length).toBeGreaterThan(100)
    })

    it('reads only the new part when the view moves', async () => {
        const { moved } = components()
        await settle()
        take()
        moved.value = { from: NOW - 12 * HOUR, to: NOW - 2 * HOUR }
        await settle()
        const s = stats(take())
        console.log('Component strips, scroll back 2 hours:', s)
        expect(s.requests).toBe(3)
        expect(s.widest_h).toBeLessThanOrEqual(2.5)
    })
})

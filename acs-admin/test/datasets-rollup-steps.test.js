/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The bucket sizes the Data Explorer asks Data Access for, so views
 * longer than 6 hours read Data Access's minute rollups (or the
 * coverage summary) and only short views read raw data: the step
 * rules, then the requests each composable sends for 1 hour, 6 hours,
 * 1 day and 7 days at several widths, against a fake Data Access with
 * fake timers.
 */
// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { useNow } from '@vueuse/core'
import {
    parse_series, STEP_MS, bucket_start, every_for_width, strip_every, rollup_every,
    RAW_VIEW_MS, ROLLUP_EVERY, LADDER,
} from '../src/lib/datasets/series.js'

const MIN = 60e3
const HOUR = 60 * MIN
const DAY = 24 * HOUR
// A Wednesday, 14:23:17 UTC.
const NOW = Date.parse('2026-12-16T14:23:17Z')

const DS = '00000000-0000-4000-8000-0000000000d5'
const DEV = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const DS_DEVICES = [DEV(1), DEV(2), DEV(3)]

const SPANS = { '1 h': HOUR, '6 h': 6 * HOUR, '1 day': DAY, '7 days': 7 * DAY }
const WIDTHS = [240, 400, 900, 1340, 1500, 2000]
const finer = (a, b) => STEP_MS[a] < STEP_MS[b]

/* The fake Data Access: every request, and an answer with a point in
 * every bucket up to now. */
const sent = []
function answer (body) {
    const from = Date.parse(body.from), to = Date.parse(body.to)
    const every = body.every, step = STEP_MS[every]
    const now = Date.now()
    const buckets = []
    for (let t = bucket_start(from, every); t < Math.min(to, now); t += step) buckets.push(t)
    const devices = {}
    for (const d of body.dataset ? DS_DEVICES : body.devices) {
        devices[d] = { count: body.count ? buckets.map(t => [t, 10]) : [], ...(body.last ? { last: new Date(now).toISOString() } : {}) }
    }
    const metrics = (body.mean ?? []).map(m => ({
        device: m.device, metric: m.metric, type: m.type ?? null, unit: null,
        points: buckets.map(t => [t, 1.5, 10]),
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
function stop () {
    app?.unmount()
    el?.remove()
    app = el = null
}

beforeEach(() => {
    sent.length = 0
    vi.useFakeTimers({ now: NOW })
})
afterEach(() => {
    stop()
    vi.useRealTimers()
})

const settle = async (ms = 1000) => { await vi.advanceTimersByTimeAsync(ms); await nextTick() }
const take = () => sent.splice(0)
const span_h = b => (Date.parse(b.to) - Date.parse(b.from)) / HOUR
const entry = (device, path) => ({ key: `${device}|${path}`, device, path, type: 'Double' })
const metric = n => entry(DS_DEVICES[n % 3], `m${n}`)

describe('the step rules', () => {
    it('has one 6 hour threshold and a 1 minute rollup step', () => {
        expect(RAW_VIEW_MS).toBe(6 * HOUR)
        expect(ROLLUP_EVERY).toBe('1m')
    })

    it('raises steps finer than 1 minute only for spans over 6 hours', () => {
        expect(rollup_every('10s', 0, 6 * HOUR)).toBe('10s')
        expect(rollup_every('30s', 0, 6 * HOUR + 1)).toBe('1m')
        expect(rollup_every('10s', 0, DAY)).toBe('1m')
        expect(rollup_every('5m', 0, DAY)).toBe('5m')
        expect(rollup_every('1m', 0, 7 * DAY)).toBe('1m')
    })

    it('never asks below 1 minute for a chart over 6 hours, at any width', () => {
        for (const span of [6 * HOUR + MIN, 10 * HOUR, 12.5 * HOUR, DAY, 7 * DAY]) {
            for (let w = 100; w <= 4000; w += 50) {
                expect(finer(every_for_width(NOW - span, NOW, w), '1m'), `${span / HOUR} h at ${w} px`).toBe(false)
            }
        }
    })

    it('still reads raw at fine steps for a chart of 6 hours or less', () => {
        expect(every_for_width(NOW - HOUR, NOW, 400)).toBe('10s')
        expect(every_for_width(NOW - HOUR, NOW, 240)).toBe('30s')
        expect(every_for_width(NOW - 6 * HOUR, NOW, 1500)).toBe('30s')
        expect(every_for_width(NOW - 6 * HOUR, NOW, 400)).toBe('1m')
    })

    it('gives these steps for 1 hour, 6 hours, 1 day and 7 days', () => {
        const got = {}
        for (const [name, span] of Object.entries(SPANS)) {
            got[name] = WIDTHS.map(w => every_for_width(NOW - span, NOW, w))
        }
        //                 240    400    900    1340   1500   2000 px
        expect(got).toEqual({
            '1 h':    ['30s', '10s', '10s', '10s', '10s', '10s'],
            '6 h':    ['5m',  '1m',  '30s', '30s', '30s', '30s'],
            '1 day':  ['15m', '5m',  '5m',  '5m',  '1m',  '1m'],
            '7 days': ['1h',  '30m', '15m', '15m', '15m', '15m'],
        })
    })

    it('keeps timeline strips at 1 minute or coarser over 6 hours', () => {
        for (const zoom of ['seconds', 'minutes', 'hours', 'days', 'weeks', 'years']) {
            for (const span of [7 * HOUR, DAY, 7 * DAY]) {
                expect(finer(strip_every(zoom, NOW - span, NOW, 1900), '1m'), `${zoom} over ${span / HOUR} h`).toBe(false)
            }
        }
        // Short spans at fine zooms still read 10 s raw.
        expect(strip_every('seconds', NOW - HOUR, NOW, 1900)).toBe('10s')
        expect(strip_every('hours', NOW - DAY, NOW, 1900)).toBe('5m')
        expect(strip_every('days', NOW - 7 * DAY, NOW, 1900)).toBe('1h')
    })

    it('uses only steps on the ladder', () => {
        for (const span of Object.values(SPANS)) {
            for (const w of WIDTHS) expect(LADDER).toContain(every_for_width(NOW - span, NOW, w))
        }
    })
})

describe('Data tab and Overview sparkline requests', () => {
    /* A chart over a view ending now, `width` px wide. */
    function chart (span, width, { pins = [metric(0), metric(1)], devices = false } = {}) {
        const record = devices ? {} : { uuid: DS, from: null, to: null }
        return run(() => {
            const now = useNow({ interval: 1000 })
            return useChartSeries(() => record, ref(pins), {
                view: () => ({ from: now.value.getTime() - span, to: now.value.getTime() }),
                width,
            })
        })
    }

    for (const [name, span] of Object.entries(SPANS)) {
        for (const width of [400, 1500, 2000]) {
            it(`asks for the expected means and counts over ${name} at ${width} px`, async () => {
                chart(span, width)
                await settle()
                const list = take()
                const means = list.filter(b => b.mean)
                expect(means.length).toBeGreaterThan(0)
                const want = every_for_width(NOW - span, NOW, width)
                for (const b of means) expect(b.every).toBe(want)
                if (span > RAW_VIEW_MS) for (const b of means) expect(finer(b.every, '1m')).toBe(false)
                // Counts come at 1 hour, which the coverage summary answers.
                for (const b of list.filter(b => b.count)) expect(b.every).toBe('1h')
                stop()
            })
        }
    }

    it('asks for 1 minute, not 30 s, on a wide live chart at Hours zoom', async () => {
        // 1,500 px at 120 px an hour is 12.5 hours: 30 s before.
        chart(12.5 * HOUR, 1500)
        await settle()
        const means = take().filter(b => b.mean)
        expect(means.map(b => b.every)).toEqual(means.map(() => '1m'))
        // Following now for 10 minutes keeps the same step.
        await settle(10 * MIN)
        for (const b of take().filter(b => b.mean)) expect(b.every).toBe('1m')
    })

    it('asks for 1 minute in the Tree view pinned sheet at Hours zoom', async () => {
        // A 1,270 px track at 120 px an hour, device requests.
        chart(1270 / 120 * HOUR, 1270, { devices: true })
        await settle()
        const means = take().filter(b => b.mean)
        expect(means.length).toBeGreaterThan(0)
        for (const b of means) expect(b.every).toBe('1m')
    })

    it('reads raw at 10 s for a one hour view', async () => {
        chart(HOUR, 1500)
        await settle()
        const means = take().filter(b => b.mean)
        for (const b of means) expect(b.every).toBe('10s')
        // The short view reads a short window: the view plus 60 buckets
        // and whole chunks, not a day.
        for (const b of means) expect(span_h(b)).toBeLessThan(2)
    })
})

describe('Tree view and Timeline strips', () => {
    function timeline (zoom, px_per_hour, track, groupEvery = null) {
        const rows = [
            { kind: 'equipment', uuid: 'a', open: false },
            ...DS_DEVICES.map(device => ({ kind: 'device', device })),
        ]
        const levels = { a: Array.from({ length: 20 }, (_, i) => ({ device: DEV(100 + i) })) }
        const px_per_ms = px_per_hour / HOUR
        const span = track / px_per_hour * HOUR
        const start = NOW - span, end = NOW + span / 10
        const range = { start, end, px_per_ms, width: (end - start) * px_per_ms }
        return run(() => useTimelineData({
            zoom: ref(zoom), range: ref(range), xWindow: ref({ x0: 0, x1: range.width }),
            rows: ref(rows), eqDevices: ref(levels), groupEvery,
        }))
    }

    it('reads device lanes at 5 minutes and level rows at 1 hour at Hours zoom (Tree view)', async () => {
        timeline('hours', 120, 2400, '1h')
        await settle()
        const list = take().filter(b => b.count)
        expect(list.length).toBeGreaterThan(0)
        for (const b of list) {
            if (b.devices.includes(DEV(100))) expect(b.every).toBe('1h')
            else expect(b.every).toBe('5m')
        }
    })

    it('reads lanes at 5 minutes at Hours zoom on the Timeline page', async () => {
        timeline('hours', 120, 2400)
        await settle()
        for (const b of take().filter(b => b.count)) expect(b.every).toBe('5m')
    })

    it('reads 1 hour or coarser at Days and Weeks zoom', async () => {
        timeline('days', 26, 1600)
        await settle()
        for (const b of take().filter(b => b.count)) expect(STEP_MS[b.every]).toBeGreaterThanOrEqual(HOUR)
        stop()
        timeline('weeks', 3, 1600)
        await settle()
        for (const b of take().filter(b => b.count)) expect(STEP_MS[b.every]).toBeGreaterThanOrEqual(6 * HOUR)
    })

    it('reads no finer than 1 minute at Minutes zoom on a very wide track', async () => {
        // 1,000 px an hour over 8,000 px is 8 hours, plus the buffer.
        timeline('minutes', 1000, 8000)
        await settle()
        const list = take().filter(b => b.count)
        expect(list.length).toBeGreaterThan(0)
        for (const b of list) expect(finer(b.every, '1m')).toBe(false)
    })

    it('reads component strips at 1 minute or coarser over 10 hours', async () => {
        const list = Array.from({ length: 60 }, (_, i) => entry(DS_DEVICES[i % 3], `c${i}`))
        for (const cells of [100, 211, 600, 2000]) {
            run(() => {
                const now = useNow({ interval: 1000 })
                return useMetricCounts(list, () => ({ from: now.value.getTime() - 10.6 * HOUR, to: now.value.getTime() }), cells)
            })
            await settle()
            const got = take()
            expect(got.length).toBeGreaterThan(0)
            for (const b of got) expect(finer(b.every, '1m'), `${cells} cells`).toBe(false)
            stop()
        }
    })
})

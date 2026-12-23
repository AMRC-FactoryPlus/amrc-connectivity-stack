/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * Series requests when Data Access is busy: fetch_series tries again
 * after a 503 or 429 with Retry-After, with exponential backoff and
 * jitter, and a chart stops its retries when its view changes. Time is
 * vitest's fake clock.
 */
// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { STEP_MS, bucket_start } from '../src/lib/datasets/series.js'

const HOUR = 3600e3
const NOW = Date.parse('2026-12-16T14:23:17Z')
const DS = '00000000-0000-4000-8000-0000000000d5'
const D1 = '00000000-0000-4000-8000-000000000001'

/* The fake Data Access. `busy(body, n)` says whether to refuse the
 * n-th request, and with which status and Retry-After. */
const sent = []
let busy = () => null

function answer (body) {
    const from = Date.parse(body.from), to = Date.parse(body.to)
    const every = body.every, step = STEP_MS[every]
    const buckets = []
    for (let t = bucket_start(from, every); t < Math.min(to, Date.now()); t += step) buckets.push(t)
    return {
        from: body.from, to: body.to, every, asOf: new Date(Date.now()).toISOString(),
        source: 'raw',
        devices: { [D1]: { count: body.count ? buckets.map(t => [t, 10]) : [] } },
        metrics: (body.mean ?? []).map(m => ({
            device: m.device, metric: m.metric, type: m.type ?? null, unit: null,
            points: buckets.map(t => [t, 1.5, 10]),
        })),
        denied: [],
    }
}

const client = {
    DataAccess: {
        fetch: async opts => {
            sent.push({ body: opts.body, at: Date.now() })
            const refusal = busy(opts.body, sent.length)
            if (refusal) {
                const headers = new Headers(refusal.after != null ? { 'Retry-After': String(refusal.after) } : {})
                return [refusal.status ?? 503, new Response('Service Unavailable').body, undefined, headers]
            }
            return [200, new Response(JSON.stringify(answer(opts.body))).body, undefined, new Headers()]
        },
    },
}

vi.mock('@store/serviceClientStore.js', () => ({ useServiceClientStore: () => ({ client }) }))
vi.mock('@composables/useI3xLive.js', async () => {
    const { shallowRef } = await import('vue')
    return {
        useI3xLive: () => ({ watch () {}, close () {}, subscribed: shallowRef(new Set()), status: shallowRef('off') }),
    }
})

const { fetch_series, retry_after_s, retry_delay, SERIES_RETRY } = await import('../src/lib/datasets/api.js')
const { useChartSeries } = await import('../src/components/Datasets/page/useChartSeries.js')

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
    busy = () => null
    vi.useFakeTimers({ now: NOW })
})
afterEach(() => {
    app?.unmount()
    el?.remove()
    app = el = null
    vi.useRealTimers()
})

const settle = async (ms = 1000) => { await vi.advanceTimersByTimeAsync(ms); await nextTick() }
const body = { devices: [D1], from: new Date(NOW - HOUR).toISOString(), to: new Date(NOW).toISOString(), every: '5m', count: true }

describe('Retry-After and the backoff', () => {
    it('reads seconds and HTTP dates', () => {
        expect(retry_after_s('7')).toBe(7)
        expect(retry_after_s(' 0 ')).toBe(0)
        expect(retry_after_s(new Date(NOW + 4500).toUTCString(), NOW)).toBe(4)
        expect(retry_after_s(null)).toBe(null)
        expect(retry_after_s('soon')).toBe(null)
    })

    it('doubles each time, and never waits less than Retry-After', () => {
        const none = () => 0
        expect([0, 1, 2, 3].map(a => retry_delay(a, 0, none))).toEqual([1000, 2000, 4000, 8000])
        expect(retry_delay(0, 5, none)).toBe(5000)
        expect(retry_delay(3, 5, none)).toBe(8000)
        expect(retry_delay(10, 0, none)).toBe(SERIES_RETRY.max_ms)
        expect(retry_delay(0, 3600, none)).toBe(SERIES_RETRY.max_ms)
    })

    it('adds up to a quarter at random, on top of the wait', () => {
        expect(retry_delay(0, 4, () => 1)).toBe(5000)
        expect(retry_delay(0, 4, () => 0.5)).toBe(4500)
    })
})

describe('fetch_series when Data Access is busy', () => {
    it('tries again after Retry-After, and returns the answer', async () => {
        busy = (b, n) => n < 3 ? { after: 2 } : null
        const got = fetch_series(client, body, { random: () => 0 })
        await settle(0)
        expect(sent).toHaveLength(1)
        // Retry-After 2 s, more than the first 1 s backoff.
        await settle(1999)
        expect(sent).toHaveLength(1)
        await settle(1)
        expect(sent).toHaveLength(2)
        // The second wait is the 2 s backoff, or Retry-After, both 2 s.
        await settle(2000)
        expect(sent).toHaveLength(3)
        const s = await got
        expect(s.devices[D1].count.length).toBe(13)
        expect(sent.map(x => x.at - NOW)).toEqual([0, 2000, 4000])
    })

    it('tries again after a 429 too', async () => {
        busy = (b, n) => n == 1 ? { status: 429, after: 1 } : null
        const got = fetch_series(client, body, { random: () => 0 })
        await settle(1000)
        await expect(got).resolves.toMatchObject({ every: '5m' })
        expect(sent).toHaveLength(2)
    })

    it('waits the backoff alone when there is no Retry-After', async () => {
        busy = () => ({ after: null })
        const got = fetch_series(client, body, { random: () => 0 })
        const failed = expect(got).rejects.toMatchObject({ status: 503, message: 'The historian is not reachable.' })
        await settle(60 * 1000)
        await failed
        expect(sent.map(x => x.at - NOW)).toEqual([0, 1000, 3000, 7000])
    })

    it('does not try again after other errors', async () => {
        busy = () => ({ status: 504, after: 5 })
        await expect(fetch_series(client, body)).rejects.toMatchObject({ status: 504 })
        expect(sent).toHaveLength(1)
    })

    it('gives up after a few tries, and says the service is busy', async () => {
        busy = () => ({ after: 1 })
        const got = fetch_series(client, body, { random: () => 0 })
        const failed = expect(got).rejects.toMatchObject({ status: 503, message: 'The service is busy. Try again shortly.' })
        await settle(60 * 1000)
        await failed
        expect(sent).toHaveLength(SERIES_RETRY.tries)
        // Waits of 1, 2 and 4 s.
        expect(sent.map(x => x.at - NOW)).toEqual([0, 1000, 3000, 7000])
    })

    it('stops waiting when its signal aborts, and sends nothing more', async () => {
        busy = () => ({ after: 10 })
        const ctl = new AbortController()
        const got = fetch_series(client, body, { signal: ctl.signal })
        const stopped = expect(got).rejects.toThrow('view changed')
        await settle(3000)
        ctl.abort(new Error('view changed'))
        await stopped
        await settle(60 * 1000)
        expect(sent).toHaveLength(1)
    })
})

describe('a chart when Data Access is busy', () => {
    const pins = [{ key: `${D1}|m0`, device: D1, path: 'm0', type: 'Double' }]
    function chart (view) {
        return run(() => useChartSeries(() => ({ uuid: DS, from: null, to: null }), pins, { view, width: 900 }))
    }

    it('keeps loading while it waits, then draws', async () => {
        busy = b => b.mean && sent.filter(x => x.body.mean).length == 1 ? { after: 10 } : null
        const view = ref({ from: NOW - 24 * HOUR, to: NOW })
        const data = chart(view)
        await settle(1000)
        const means = () => sent.filter(x => x.body.mean)
        expect(means()).toHaveLength(1)
        expect(data.loading.value).toBe(true)
        expect(data.error.value).toBe(null)

        await settle(5000)
        expect(means()).toHaveLength(1)
        expect(data.loading.value).toBe(true)

        await settle(10000)
        expect(means()).toHaveLength(2)
        expect(data.loading.value).toBe(false)
        expect(data.error.value).toBe(null)
        expect(data.display(pins[0].key).rows.length).toBeGreaterThan(100)
    })

    it('stops retrying the old view when the view changes', async () => {
        let refuse = true
        busy = () => refuse ? { after: 10 } : null
        const view = ref({ from: NOW - 24 * HOUR, to: NOW })
        const data = chart(view)
        await settle(1000)
        const first = sent.splice(0)
        expect(first.length).toBeGreaterThan(0)
        const old_from = new Set(first.map(x => x.body.from))

        // The view moves to the day before, while the retries wait.
        refuse = false
        view.value = { from: NOW - 72 * HOUR, to: NOW - 48 * HOUR }
        await settle(1000)
        // The new view loads at once, not after the old Retry-After.
        expect(sent.length).toBeGreaterThan(0)
        expect(sent.every(x => x.at - NOW < 3000)).toBe(true)
        expect(data.loading.value).toBe(false)
        expect(data.error.value).toBe(null)

        // The old view's requests are never sent again.
        await settle(60 * 1000)
        expect(sent.filter(x => old_from.has(x.body.from))).toEqual([])
    })
})

/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The hourly counts charts use (CountBook), and chart chunks held from
 * part way through (StripCache with `clip` and `partial`).
 */

import { describe, it, expect } from 'vitest'
import { CountBook, SeriesCache, StripCache, COUNT_EVERY, measured_hold, display_rows } from '../src/lib/datasets/series.js'

const MIN = 60e3
const HOUR = 60 * MIN
const T0 = Date.parse('2026-12-16T00:00:00Z')
const D1 = '00000000-0000-4000-8000-000000000001'
const D2 = '00000000-0000-4000-8000-000000000002'

const counts = (asOf, rows) => ({ asOf, devices: Object.fromEntries(Object.entries(rows).map(([d, c]) => [d, { count: c }])) })

describe('hourly counts for charts', () => {
    it('reads at the coverage summary step', () => {
        expect(COUNT_EVERY).toBe('1h')
    })

    it('asks for whole hours, and only what no key has yet', () => {
        const b = new CountBook()
        expect(b.missing(['*'], T0 + 10 * MIN, T0 + 5 * HOUR + 10 * MIN)).toEqual({ keys: ['*'], from: T0, to: T0 + 6 * HOUR })
        b.put(['*'], T0, T0 + 6 * HOUR, counts(T0 + 6 * HOUR, { [D1]: [[T0, 4]] }))
        expect(b.missing(['*'], T0 + 10 * MIN, T0 + 5 * HOUR)).toBe(null)
        expect(b.missing(['*'], T0 - 2 * HOUR, T0 + 5 * HOUR)).toEqual({ keys: ['*'], from: T0 - 2 * HOUR, to: T0 })
    })

    it('knows only up to the answer asOf', () => {
        const b = new CountBook()
        b.put([D1], T0, T0 + 2 * HOUR, counts(T0 + 90 * MIN, {}))
        expect(b.through(D1)).toBe(T0 + 90 * MIN)
        expect(b.covered(D1, T0, T0 + 90 * MIN)).toBe(true)
        expect(b.covered(D1, T0, T0 + 100 * MIN)).toBe(false)
        b.extend([D1], T0 + 90 * MIN, T0 + 100 * MIN)
        expect(b.covered(D1, T0, T0 + 100 * MIN)).toBe(true)
    })

    it('books device requests per device', () => {
        const b = new CountBook()
        b.put([D1], T0, T0 + HOUR, counts(T0 + HOUR, { [D1]: [[T0, 1]] }))
        expect(b.missing([D1, D2], T0, T0 + HOUR)).toEqual({ keys: [D2], from: T0, to: T0 + HOUR })
    })

    it('says a device was active across any bucket that touches a counted hour', () => {
        const b = new CountBook()
        b.put([D1], T0, T0 + 4 * HOUR, counts(T0 + 4 * HOUR, { [D1]: [[T0 + HOUR, 3], [T0 + 2 * HOUR, 0]] }))
        expect(b.active(D1, T0 + HOUR + 5 * MIN, T0 + HOUR + 10 * MIN)).toBe(true)
        expect(b.active(D1, T0 + 2 * HOUR + 5 * MIN)).toBe(false)
        // A 6 hour bucket holding the hour.
        expect(b.active(D1, T0, T0 + 6 * HOUR)).toBe(true)
        expect(b.active(D2, T0, T0 + 6 * HOUR)).toBe(false)
        expect(b.newest(D1)).toBe(T0 + 2 * HOUR)
        expect(b.newest(D2)).toBe(null)
    })

    it('adds a part-hour answer to the hour it falls in', () => {
        const b = new CountBook()
        b.put(['*'], T0, T0 + 20 * MIN, counts(T0 + 20 * MIN, {}))
        expect(b.active(D1, T0)).toBe(false)
        // Data Access labels a part-hour count with the hour's start.
        b.put(['*'], T0 + 19 * MIN, T0 + 25 * MIN, counts(T0 + 25 * MIN, { [D1]: [[T0, 2]] }))
        expect(b.active(D1, T0 + 50 * MIN)).toBe(true)
        expect(b.covered('*', T0, T0 + 25 * MIN)).toBe(true)
    })
})

describe('chart chunks held from part way through', () => {
    const chunk = 250 * 5 * MIN
    const start = Math.ceil(T0 / chunk) * chunk
    const answer = asOf => ({ asOf, devices: {}, metrics: {} })

    it('asks from the view, not the chunk start', () => {
        const c = new SeriesCache('5m')
        const from = start + 100 * 5 * MIN
        const need = c.missing(from, start + chunk, start + 3 * chunk, ['k'])
        expect(need.from).toBe(from)
        c.put(need.from, need.to, answer(start + 3 * chunk), { keys: ['k'] })
        expect(c.missing(from, start + chunk, start + 3 * chunk, ['k'])).toBe(null)
        expect(c.missing(from + 5 * MIN, start + chunk, start + 3 * chunk, ['k'])).toBe(null)
        // Further back: only the part before.
        const back = c.missing(start + 50 * 5 * MIN, start + chunk, start + 3 * chunk, ['k'])
        expect(back).toEqual({ devices: ['k'], from: start + 50 * 5 * MIN, to: from })
        c.put(back.from, back.to, answer(start + 3 * chunk), { keys: ['k'] })
        expect(c.missing(start + 50 * 5 * MIN, start + chunk, start + 3 * chunk, ['k'])).toBe(null)
        expect(c.unloaded('k', start, start + chunk, start + 3 * chunk)).toEqual([[start, start + 50 * 5 * MIN]])
    })

    it('holds the open chunk to its end when the answer reaches now, and reads it again once it ends', () => {
        const c = new SeriesCache('5m')
        const now = start + chunk / 2
        const need = c.missing(start, now + 5 * MIN, now, ['k'])
        const to = now + 5 * MIN
        expect(need.to).toBe(start + chunk)
        c.put(need.from, to, answer(now), { keys: ['k'], hi: Infinity })
        expect(c.missing(start, now, now + MIN, ['k'])).toBe(null)
        expect(c.missing(start, start + chunk, start + chunk + MIN, ['k'])).not.toBe(null)
    })

    it('does not book a chunk an answer stops short of', () => {
        const c = new SeriesCache('5m')
        const now = start + 3 * chunk
        c.put(start, start + chunk / 2, answer(now), { keys: ['k'] })
        expect(c.missing(start, start + chunk, now, ['k'])).not.toBe(null)
    })

    it('leaves the timeline strips on whole chunks', () => {
        const s = new StripCache({ every: '5m' })
        const now = T0 + 10 * HOUR
        expect(s.missing([D1], T0 + 10 * MIN, T0 + 50 * MIN, now)).toEqual({ devices: [D1], from: T0, to: T0 + HOUR })
        s.put([D1], T0 + 10 * MIN, T0 + HOUR, { asOf: now, devices: {} })
        expect(s.missing([D1], T0 + 10 * MIN, T0 + 50 * MIN, now)).not.toBe(null)
    })
})

describe('holds drawn only from measured data', () => {
    const at = hm => Date.parse(`2026-12-16T${hm}:00Z`)
    const book = new CountBook()
    book.put([D1], at('09:00'), at('12:00'), counts(at('12:00'), { [D1]: [[at('09:00'), 50], [at('10:00'), 20]] }))

    it('holds a value sent on change while the device has charted data later in the hour', () => {
        // A metric that changed at 09:05, and another of the device with data to 09:55.
        const times = [at('09:05'), at('09:30'), at('09:55')]
        const hold = measured_hold(book, D1, times, '5m')
        expect(hold(at('09:10'))).toBe(true)
        expect(hold(at('09:50'))).toBe(true)
        const rows = display_rows({ points: [[at('09:05'), 7, 1]] }, '5m', { active: hold, until: at('10:00') })
        expect(rows.rows.filter(r => r[1] != null).at(-1)[0]).toBe(at('10:00'))
    })

    it('breaks at the bucket after a device stops part way through a closed hour', () => {
        // Data every 5 minutes up to the 10:15 bucket, then nothing.
        const pts = []
        for (let t = at('10:00'); t <= at('10:15'); t += 5 * MIN) pts.push([t, 3, 1])
        const hold = measured_hold(book, D1, pts.map(p => p[0]), '5m')
        expect(hold(at('10:20'))).toBe(false)
        expect(hold(at('10:55'))).toBe(false)
        const rows = display_rows({ points: pts }, '5m', { active: hold, until: at('12:00') }).rows
        // The line breaks at 10:20 and draws nothing after.
        expect(rows).toContainEqual([at('10:20'), null])
        expect(rows.some(r => r[1] != null && r[0] >= at('10:20'))).toBe(false)
    })

    it('holds a value sent on change through every hour the device sent in', () => {
        // Changes at 00:05 and 05:05, from a device sending other,
        // uncharted metrics all day.
        const day = new CountBook()
        const hours = Array.from({ length: 12 }, (_, i) => [at('00:00') + i * HOUR, 50])
        day.put([D1], at('00:00'), at('12:00'), counts(at('12:00'), { [D1]: hours }))
        const pts = [[at('00:05'), 1, 1], [at('05:05'), 2, 1]]
        const hold = measured_hold(day, D1, pts.map(p => p[0]), '5m')
        const { rows } = display_rows({ points: pts }, '5m', { active: hold, until: at('06:00') })
        expect(rows.every(r => r[1] != null)).toBe(true)
        expect(rows.filter(r => r[0] >= at('00:05') && r[0] < at('05:05'))).toHaveLength(60)
        expect(hold(at('05:30'))).toBe(true)
    })

    it('breaks only through the hours a device sent nothing in', () => {
        const day = new CountBook()
        day.put([D1], at('00:00'), at('06:00'), counts(at('06:00'), { [D1]: [[at('00:00'), 9], [at('01:00'), 9], [at('04:00'), 9]] }))
        const hold = measured_hold(day, D1, [at('00:05'), at('04:05')], '5m')
        expect(['00:30', '01:55', '02:00', '03:55', '04:00'].map(t => hold(at(t))))
            .toEqual([true, true, false, false, true])
    })

    it('never holds in an hour the device sent nothing in', () => {
        const hold = measured_hold(book, D1, [at('11:30')], '5m')
        expect(hold(at('11:10'))).toBe(false)
    })
})

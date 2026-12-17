/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The calendar time zone: the Datasets pages put days, weeks and typed
 * times in the zone Data Access reports in GET v1/coverage/status, and
 * in the browser's zone when it reports none.
 */

import { describe, it, expect, afterEach, vi } from 'vitest'
import { computed } from 'vue'
import {
    browser_zone, calendar_zone, set_calendar_zone, valid_zone, zone_date_key, zone_local_to_ms,
    ms_to_zone_local, zone_start_of_day, fmt_clock, fmt_time, quick_window, ticks, track_range,
} from '../src/lib/datasets/model.js'
import { bucket_start, bucket_end, axis_ticks } from '../src/lib/datasets/series.js'
import { fetch_calendar_zone, run_name } from '../src/lib/datasets/api.js'

const HOUR = 3600e3

// The setup file runs every test in UK time; put it back after each.
afterEach(() => { set_calendar_zone('Europe/London') })

// 8 Oct 2026 12:00 UTC: BST in London, EDT in New York.
const T = Date.parse('2026-10-08T12:00:00Z')

describe('choosing the zone', () => {
    it('uses the zone Data Access reports', () => {
        expect(set_calendar_zone('America/New_York')).toBe('America/New_York')
        expect(calendar_zone()).toBe('America/New_York')
    })

    it('falls back to the browser zone when Data Access reports none', () => {
        expect(set_calendar_zone(null)).toBe(browser_zone())
        expect(set_calendar_zone(undefined)).toBe(browser_zone())
        expect(set_calendar_zone('')).toBe(browser_zone())
    })

    it('falls back to the browser zone for a zone the browser does not know', () => {
        expect(valid_zone('Mars/Olympus_Mons')).toBe(false)
        expect(set_calendar_zone('Mars/Olympus_Mons')).toBe(browser_zone())
    })

    it('redraws what depends on it when it changes', () => {
        const day = computed(() => zone_date_key(Date.parse('2026-10-08T02:00:00Z')))
        expect(day.value).toBe('2026-10-08')
        set_calendar_zone('America/New_York')
        expect(day.value).toBe('2026-10-07')
    })
})

describe('days and weeks in UK time', () => {
    it('starts days at UK midnight', () => {
        set_calendar_zone('Europe/London')
        expect(zone_start_of_day(T)).toBe(Date.parse('2026-10-07T23:00:00Z'))
        expect(bucket_start(T, '1d')).toBe(Date.parse('2026-10-07T23:00:00Z'))
        // Monday 5 Oct, BST.
        expect(bucket_start(T, '1w')).toBe(Date.parse('2026-10-04T23:00:00Z'))
        expect(fmt_clock(T)).toBe('13:00')
        expect(zone_local_to_ms('2026-10-08T09:12')).toBe(Date.parse('2026-10-08T08:12:00Z'))
    })
})

describe('days and weeks in another zone', () => {
    it('starts days and weeks at midnight in New York', () => {
        set_calendar_zone('America/New_York')
        expect(zone_start_of_day(T)).toBe(Date.parse('2026-10-08T04:00:00Z'))
        expect(bucket_start(T, '1d')).toBe(Date.parse('2026-10-08T04:00:00Z'))
        expect(bucket_end(Date.parse('2026-10-08T04:00:00Z'), '1d')).toBe(Date.parse('2026-10-09T04:00:00Z'))
        expect(bucket_start(T, '1w')).toBe(Date.parse('2026-10-05T04:00:00Z'))
        // A week over the clock change (1 Nov) is 169 hours.
        const w = Date.parse('2026-10-26T04:00:00Z')
        expect(bucket_end(w, '1w') - w).toBe(169 * HOUR)
    })

    it('reads and shows typed times in New York time', () => {
        set_calendar_zone('America/New_York')
        expect(zone_local_to_ms('2026-10-08T09:12')).toBe(Date.parse('2026-10-08T13:12:00Z'))
        expect(ms_to_zone_local(Date.parse('2026-10-08T13:12:00Z'))).toBe('2026-10-08T09:12')
        expect(fmt_clock(T)).toBe('08:00')
        expect(fmt_time(T, T)).toBe('Thu 8 Oct, 08:00')
    })

    it('starts Today and Yesterday at New York midnight', () => {
        set_calendar_zone('America/New_York')
        expect(quick_window('today', T)).toEqual({ from: Date.parse('2026-10-08T04:00:00Z'), to: Date.parse('2026-10-09T04:00:00Z') })
        expect(quick_window('yesterday', T)).toEqual({ from: Date.parse('2026-10-07T04:00:00Z'), to: Date.parse('2026-10-08T04:00:00Z') })
    })

    it('puts timeline midnights and axis midnights at New York midnight', () => {
        set_calendar_zone('America/New_York')
        const r = track_range('hours', T)
        const majors = ticks('hours', r).filter(t => t.major).map(t => t.t)
        expect(majors).toContain(Date.parse('2026-10-08T04:00:00Z'))
        const axis = axis_ticks(Date.parse('2026-10-08T00:00:00Z'), Date.parse('2026-10-08T08:00:00Z'), 8)
        expect(axis.filter(t => t.major).map(t => t.t)).toEqual([Date.parse('2026-10-08T04:00:00Z')])
    })

    it('names a run with the New York clock', () => {
        set_calendar_zone('America/New_York')
        expect(run_name('Press', T)).toBe('Press run, 8 Oct 08:00')
    })
})

describe('asking Data Access', () => {
    const client = answer => ({ DataAccess: { fetch: vi.fn(async () => {
        if (answer instanceof Error) throw answer
        return answer
    }) } })

    it('reads timeZone from GET v1/coverage/status', async () => {
        const c = client([200, { enabled: true, ready: true, timeZone: 'Europe/Berlin' }])
        expect(await fetch_calendar_zone(c)).toBe('Europe/Berlin')
        expect(c.DataAccess.fetch).toHaveBeenCalledWith({ url: 'v1/coverage/status' })
    })

    it('reads the UNS summary zone when the default one has none', async () => {
        expect(await fetch_calendar_zone(client([200, { enabled: true, uns: { timeZone: 'Asia/Tokyo' } }]))).toBe('Asia/Tokyo')
    })

    it('gives null when the field is missing, refused or the call fails', async () => {
        expect(await fetch_calendar_zone(client([200, { enabled: true, ready: true }]))).toBe(null)
        expect(await fetch_calendar_zone(client([200, { enabled: false }]))).toBe(null)
        expect(await fetch_calendar_zone(client([403, null]))).toBe(null)
        expect(await fetch_calendar_zone(client(new Error('offline')))).toBe(null)
    })

    it('ends in the browser zone when the field is missing', async () => {
        set_calendar_zone('America/New_York')
        set_calendar_zone(await fetch_calendar_zone(client([200, { enabled: true }])))
        expect(calendar_zone()).toBe(browser_zone())
    })
})

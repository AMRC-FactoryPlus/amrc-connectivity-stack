/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/**
 * Live Activity: rates, status and sparklines from update times.
 */

import { describe, it, expect } from 'vitest'

import {
  KEEP_MS, MAX_TIMES, RATE_WINDOW_MS, SERIES_STEPS, STALE_MS, Status,
  ago, buckets, compact, new_stats, nice_max, prune, rate, rate_series, record, seen_at, status_of,
  table_columns,
} from '../src/lib/activity.js'

const T = 1_800_000_000_000
const S = 1000

/* Stats with an update every `every` ms over the `span` ms before `now`. */
function steady (every, span, now = T) {
  const st = new_stats()
  for (let t = now - span; t <= now; t += every) record(st, t)
  return st
}

describe('rate', () => {
  it('scales the updates in the last 5 s to a minute', () => {
    expect(RATE_WINDOW_MS).toBe(5 * S)
    expect(rate(steady(S, 5 * 60 * S), T)).toBe(60)
    expect(rate(steady(S / 2, 5 * 60 * S), T)).toBe(120)
  })

  it('scales a shorter window, for a stream that started less than 5 s ago', () => {
    const st = new_stats()
    record(st, T - 1500)
    record(st, T - 1000)
    record(st, T - 500)
    expect(rate(st, T, T - 2 * S)).toBe(90)
    expect(rate(st, T, T - 100)).toBe(0)
    expect(rate(st, T, T - 30 * S)).toBe(36)
  })

  it('drops to 0 once a device has been silent for 5 s', () => {
    expect(rate(steady(S, 60 * S, T - 6 * S), T)).toBe(0)
  })

  it('leaves out updates after now, so a paused page stays still', () => {
    const st = steady(S, 60 * S)
    expect(rate(st, T - 10 * S)).toBe(60)
  })
})

describe('status_of', () => {
  it('is no data for a device with no value at all', () => {
    expect(status_of(new_stats(), T)).toBe(Status.NoData)
  })

  it('is offline when i3X marks the values Bad, whatever the times say', () => {
    expect(status_of(steady(2 * S, 60 * S), T, true)).toBe(Status.Offline)
  })

  it('is live while a device sends at its usual pace', () => {
    expect(status_of(steady(2 * S, 5 * 60 * S), T + 10 * S)).toBe(Status.Live)
  })

  it('is quiet once a fast device is silent for 30 s', () => {
    const st = steady(2 * S, 5 * 60 * S)
    expect(status_of(st, T + 29 * S)).toBe(Status.Live)
    expect(status_of(st, T + 31 * S)).toBe(Status.Quiet)
  })

  it('waits three usual gaps for a slow device', () => {
    const st = steady(60 * S, 5 * 60 * S)
    expect(status_of(st, T + 2 * 60 * S)).toBe(Status.Live)
    expect(status_of(st, T + 4 * 60 * S)).toBe(Status.Quiet)
  })

  it('is stale after five minutes of silence', () => {
    const st = steady(2 * S, 60 * S)
    expect(status_of(st, T + STALE_MS)).toBe(Status.Stale)
  })

  it('takes the newest value time from i3X for a device that has not streamed', () => {
    const st = new_stats()
    seen_at(st, T - 10 * 60 * S)
    expect(status_of(st, T)).toBe(Status.Stale)
    seen_at(st, T - 20 * 60 * S)
    expect(st.last).toBe(T - 10 * 60 * S)
  })
})

describe('buckets', () => {
  it('counts updates into 30 s buckets, oldest first, ending now', () => {
    const st = new_stats()
    record(st, T - 11 * 60 * S)
    record(st, T - 45 * S)
    record(st, T - 5 * S)
    record(st, T - 4 * S)
    const b = buckets(st, T)
    expect(b).toHaveLength(20)
    expect(b[19]).toBe(2)
    expect(b[18]).toBe(1)
    expect(b.reduce((a, n) => a + n, 0)).toBe(3)
  })

  it('leaves out updates after now, so a paused page stays still', () => {
    const st = new_stats()
    record(st, T + 5 * S)
    expect(buckets(st, T).every(n => n === 0)).toBe(true)
  })
})

describe('rate_series', () => {
  it('adds up each group of devices, every 5 s for ten minutes, ending with their rates', () => {
    const north = [steady(S, 15 * 60 * S), steady(S / 2, 15 * 60 * S)]
    const south = [steady(2 * S, 15 * 60 * S)]
    const out = rate_series(new Map([['North', north], ['South', south]]), T, T - 60 * 60 * S)
    expect(out.get('North')).toHaveLength(SERIES_STEPS)
    expect(SERIES_STEPS * RATE_WINDOW_MS).toBe(KEEP_MS)
    expect(out.get('North').at(-1)).toBe(rate(north[0], T) + rate(north[1], T))
    expect(out.get('South').at(-1)).toBe(rate(south[0], T))
    expect(out.get('North').every(v => v === 180)).toBe(true)
  })

  it('leaves empty the steps that started before the stream did', () => {
    const st = new_stats()
    for (let t = T - 12 * S; t <= T; t += S) record(st, t)
    const out = rate_series(new Map([['Site', [st]]]), T, T - 12 * S - 1).get('Site')
    expect(out.slice(0, -2).every(v => v === null)).toBe(true)
    expect(out.slice(-2)).toEqual([60, 60])
  })

  it('is all empty before any update', () => {
    const out = rate_series(new Map([['Site', [new_stats()]]]), T, null).get('Site')
    expect(out.every(v => v === null)).toBe(true)
  })
})

describe('nice_max', () => {
  it('rounds up to a near round number', () => {
    expect(nice_max(2412)).toBe(2500)
    expect(nice_max(5064)).toBe(6000)
    expect(nice_max(6100)).toBe(8000)
    expect(nice_max(180)).toBe(200)
    expect(nice_max(0)).toBe(10)
  })
})

describe('keeping history', () => {
  it('drops times older than KEEP_MS', () => {
    const st = steady(60 * S, 20 * 60 * S)
    prune(st, T)
    expect(st.times.every(t => t > T - KEEP_MS)).toBe(true)
    expect(st.count).toBe(21)
  })

  it('keeps at most MAX_TIMES times for one device', () => {
    const st = new_stats()
    for (let i = 0; i < MAX_TIMES + 10; i++) record(st, T + i)
    expect(st.times).toHaveLength(MAX_TIMES)
    expect(st.times[0]).toBe(T + 10)
  })
})

describe('compact', () => {
  it('shortens counts over a thousand', () => {
    expect(compact(624)).toBe('624')
    expect(compact(2143)).toBe('2.1K')
    expect(compact(15_200)).toBe('15.2K')
  })
})

describe('ago', () => {
  it('writes the time since in plain units', () => {
    expect(ago(null)).toBe('no data')
    expect(ago(500)).toBe('just now')
    expect(ago(12 * S)).toBe('12s ago')
    expect(ago(4 * 60 * S)).toBe('4m ago')
    expect(ago(3 * 60 * 60 * S)).toBe('3h ago')
  })
})

describe('table_columns', () => {
  it('keeps one table until two fit, and stops at three', () => {
    expect(table_columns(0)).toBe(1)
    expect(table_columns(1215)).toBe(1)
    expect(table_columns(1216)).toBe(2)
    expect(table_columns(1832)).toBe(3)
    expect(table_columns(4000)).toBe(3)
  })
})

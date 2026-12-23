import { describe, expect, it } from 'vitest'

import { nsOf, readHistoryPages, type HistoryPage } from './historyPages'

const T0 = Date.parse('2026-01-01T00:00:00Z')
const at = (ms: number) => ({ timestamp: new Date(ms).toISOString(), value: ms })

// A fake server: a value every second over [T0, T0 + n s), the earliest
// `cap` from each read's start, and 206 when it cut the read.
function server(n: number, cap: number | null) {
  const starts: Array<string | undefined> = []
  const page = async (start: string | undefined): Promise<HistoryPage> => {
    starts.push(start)
    const from = start ? Date.parse(start) : T0
    const values = []
    for (let t = Math.ceil((from - T0) / 1000) * 1000 + T0; t < T0 + n * 1000; t += 1000) values.push(at(t))
    const partial = cap != null && values.length > cap
    return { values: partial ? values.slice(0, cap!) : values, partial, detail: partial ? 'cut' : undefined }
  }
  return { starts, page }
}

const end = (n: number) => new Date(T0 + n * 1000).toISOString()

describe('readHistoryPages', () => {
  it('reads on from the last value until the range is whole', async () => {
    const s = server(2500, 1000)
    const got = await readHistoryPages(s.page, new Date(T0).toISOString(), end(2500))
    expect(got.values.length).toBe(2500)
    expect(got.partialDetail).toBeUndefined()
    const t = got.values.map(v => Date.parse(String(v.timestamp)))
    for (let i = 1; i < t.length; i++) expect(t[i] - t[i - 1]).toBe(1000)
    expect(s.starts.length).toBe(3)
    // Each read on starts at the last value read, which it includes.
    expect(s.starts.slice(1)).toEqual([end(999), end(1998)])
  })

  it('says the values were cut when it stops at its limit', async () => {
    const s = server(5000, 1000)
    const got = await readHistoryPages(s.page, new Date(T0).toISOString(), end(5000), {}, 2000)
    // 1000, then 999 and 999 more: each read on sends the last value
    // again, which is left out.
    expect(got.values.length).toBe(2998)
    expect(got.partialDetail).toBe('cut')
  })

  it('reads once from a server that never cuts', async () => {
    const s = server(2500, null)
    const got = await readHistoryPages(s.page, new Date(T0).toISOString(), end(2500))
    expect(got.values.length).toBe(2500)
    expect(s.starts.length).toBe(1)
  })
})

// A fake server over a list of values in time order, which may share
// timestamps: the earliest `cap` from each read's start, included, to
// the end, comparing times to the nanosecond.
function exact(values: Array<Record<string, unknown>>, cap: number) {
  const starts: Array<string | undefined> = []
  const page = async (start: string | undefined): Promise<HistoryPage> => {
    starts.push(start)
    const from = start ? nsOf(start)! : 0n
    const inside = values.filter(v => nsOf(v.timestamp)! >= from)
    const partial = inside.length > cap
    return { values: inside.slice(0, cap), partial, detail: partial ? 'cut' : undefined }
  }
  return { starts, page }
}

const nano = (ms: number, n: number) => new Date(ms).toISOString().replace('Z', String(n).padStart(6, '0') + 'Z')

describe('readHistoryPages at full timestamp precision', () => {
  it('reads every value of a millisecond that holds more than one read', async () => {
    const values = Array.from({ length: 2500 }, (_, i) => ({ timestamp: nano(T0, i), value: i }))
    const s = exact(values, 1000)
    const got = await readHistoryPages(s.page, new Date(T0).toISOString(), end(10))
    expect(got.values.map(v => v.value)).toEqual(values.map(v => v.value))
    expect(got.partialDetail).toBeUndefined()
  })

  it('keeps values of two series that share a timestamp across a cut', async () => {
    const values = []
    for (let i = 0; i < 1500; i++) {
      const timestamp = new Date(T0 + i * 1000).toISOString()
      values.push({ timestamp, value: `A${i}` }, { timestamp, value: `B${i}` })
    }
    const s = exact(values, 999)
    const got = await readHistoryPages(s.page, new Date(T0).toISOString(), end(1500))
    expect(got.values.map(v => v.value)).toEqual(values.map(v => v.value))
  })

  it('stops and says the values were cut when more share one timestamp than a read sends', async () => {
    const values = [
      ...Array.from({ length: 1500 }, (_, i) => ({ timestamp: nano(T0, 7), value: i })),
      { timestamp: end(5), value: 'after' },
    ]
    const s = exact(values, 1000)
    const got = await readHistoryPages(s.page, new Date(T0).toISOString(), end(10))
    expect(got.values).toHaveLength(1000)
    expect(got.partialDetail).toBe('cut')
    expect(s.starts).toHaveLength(2)
  })
})

describe('readHistoryPages with a limit on the range of one read', () => {
  const HOUR = 3600e3
  const DAY = 24 * HOUR
  const iso = (ms: number) => new Date(ms).toISOString()

  // A fake server that reads `range` from each start, and sends the
  // earliest `cap` values of that.
  function ranged(times: number[], to: number, range: number, cap = 10000) {
    const starts: number[] = []
    const page = async (start: string | undefined): Promise<HistoryPage> => {
      const from = Date.parse(start!)
      starts.push(from)
      const stop = Math.min(to, from + range)
      const inside = times.filter(t => t >= from && t <= stop)
      const partial = stop < to || inside.length > cap
      return { values: inside.slice(0, cap).map(at), partial, detail: partial ? 'cut' : undefined }
    }
    return { starts, page }
  }
  const hourly = (from: number, to: number) => {
    const out = []
    for (let t = from; t < to; t += HOUR) out.push(T0 + t)
    return out
  }
  const limits = { maxValues: 10000, maxRangeMs: 7 * DAY }

  it('reads across gaps longer than the limit, at the start and in the middle', async () => {
    const to = T0 + 40 * DAY
    for (const times of [
      hourly(10 * DAY, 30 * DAY),
      [...hourly(0, 5 * DAY), ...hourly(13 * DAY, 30 * DAY)],
      [...hourly(0, DAY), ...hourly(36 * DAY, 40 * DAY)],
    ]) {
      const s = ranged(times, to, 7 * DAY)
      const got = await readHistoryPages(s.page, iso(T0), iso(to), limits)
      expect(got.values.map(v => v.value)).toEqual(times)
      expect(got.partialDetail).toBeUndefined()
    }
  })

  it('reads a value on the edge of a read once', async () => {
    const times = [T0, T0 + 7 * DAY, T0 + 14 * DAY, T0 + 28 * DAY]
    const s = ranged(times, T0 + 30 * DAY, 7 * DAY)
    const got = await readHistoryPages(s.page, iso(T0), iso(T0 + 30 * DAY), limits)
    expect(got.values.map(v => v.value)).toEqual(times)
  })

  it('returns nothing, uncut, for a range with no data', async () => {
    const s = ranged([], T0 + 30 * DAY, 7 * DAY)
    const got = await readHistoryPages(s.page, iso(T0), iso(T0 + 30 * DAY), limits)
    expect(got).toEqual({ values: [] })
    expect(s.starts).toHaveLength(5)
  })

  it('does not skip values when the value limit cut the read', async () => {
    const times = Array.from({ length: 20 }, () => T0)
    const s = ranged([...times, T0 + DAY], T0 + 30 * DAY, 7 * DAY, 10)
    const got = await readHistoryPages(s.page, iso(T0), iso(T0 + 30 * DAY), { ...limits, maxValues: 10 })
    expect(got.values).toHaveLength(10)
    expect(got.partialDetail).toBe('cut')
  })
})

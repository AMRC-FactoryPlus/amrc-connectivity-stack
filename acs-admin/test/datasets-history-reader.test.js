import { describe, expect, it } from 'vitest'
import { FIRST_WINDOW, i3x_time, ns_of, read_back } from '@/lib/datasets/history-reader.js'

const HOUR = 60 * 60 * 1000

// A fake i3X: each id has a value every `every` ms.
function fake (every) {
  const calls = []
  const fetch = async (ids, a, b) => {
    calls.push({ ids, a, b })
    return ids.map(id => {
      const values = []
      const step = every[id]
      for (let t = Math.ceil(a / step) * step; t < b; t += step) values.push({ timestamp: new Date(t).toISOString(), value: 1 })
      return { elementId: id, success: true, result: { values } }
    })
  }
  return { calls, fetch }
}

describe('read_back', () => {
  it('reads newest first and doubles the window while values are few', async () => {
    const { calls, fetch } = fake({ a: HOUR })
    const to = 100 * HOUR
    const reached = await read_back({ ids: ['a'], from: 0, to, budget: 1000, fetch })
    expect(reached.get('a')).toBe(0)
    expect(calls[0]).toMatchObject({ a: to - FIRST_WINDOW, b: to })
    expect(calls[1]).toMatchObject({ a: to - 3 * HOUR, b: to - HOUR })
    // Windows join up with no gap and no overlap.
    for (let i = 1; i < calls.length; i++) expect(calls[i].b).toBe(calls[i - 1].a)
    expect(calls.length).toBeLessThan(10)
  })

  it('stops an id at its budget and goes on with the others', async () => {
    const { calls, fetch } = fake({ fast: 1000, slow: HOUR })
    const reached = await read_back({ ids: ['fast', 'slow'], from: 0, to: 48 * HOUR, budget: 5000, fetch })
    // 3600 values an hour: the second hour passes the budget.
    expect(reached.get('fast')).toBe(46 * HOUR)
    expect(reached.get('slow')).toBe(0)
    expect(calls.at(-1).ids).toEqual(['slow'])
  })

  it('keeps the window while one id is near its budget', async () => {
    const { calls, fetch } = fake({ fast: 1000 })
    await read_back({ ids: ['fast'], from: 0, to: 10 * HOUR, budget: 10000, fetch })
    expect(calls.map(c => c.b - c.a)).toEqual([HOUR, HOUR, HOUR])
  })

  it('stops between requests when asked', async () => {
    const { calls, fetch } = fake({ a: HOUR })
    let n = 0
    await read_back({ ids: ['a'], from: 0, to: 1000 * HOUR, budget: 1000, fetch, stopped: () => n++ >= 2 })
    expect(calls.length).toBe(1)
  })

  it('splits ids into requests of perCall', async () => {
    const { calls, fetch } = fake({ a: HOUR, b: HOUR, c: HOUR })
    const seen = []
    await read_back({ ids: ['a', 'b', 'c'], from: 0, to: HOUR, budget: 10, perCall: 2, fetch, onWindow: (r, a, b, part) => seen.push(part) })
    expect(calls.map(c => c.ids)).toEqual([['a', 'b'], ['c']])
    expect(seen).toEqual([['a', 'b'], ['c']])
  })
})

// A fake i3X that sends each id's earliest `cap` values in the range
// and answers 206 when it cut any, as i3X does with historyMaxValues.
function capped (every, cap) {
  const calls = []
  const fetch = async (ids, a0, b) => {
    calls.push({ ids, a: a0, b })
    const a = typeof a0 === 'string' ? Date.parse(a0) : a0
    let partial = false
    const results = ids.map(id => {
      const values = []
      const step = every[id]
      for (let t = Math.ceil(a / step) * step; t < b; t += step) values.push({ timestamp: new Date(t).toISOString(), value: t })
      if (values.length > cap) { values.length = cap; partial = true }
      return { elementId: id, success: true, result: { values } }
    })
    return { results, partial }
  }
  return { calls, fetch }
}

const times = rs => rs.flatMap(r => r.result.values.map(v => Date.parse(v.timestamp)))

describe('read_back when i3X cuts reads short', () => {
  it('reads on from the last value until a window is whole', async () => {
    // 3600 values an hour, 1000 a read: four reads for the first hour.
    const { calls, fetch } = capped({ a: 1000 }, 1000)
    const got = []
    const to = 2 * HOUR
    await read_back({ ids: ['a'], from: HOUR, to, budget: 100000, max: 1000, fetch, onWindow: rs => got.push(...rs) })
    expect(calls.length).toBe(4)
    const t = times(got)
    expect(t.length).toBe(3600)
    for (let i = 1; i < t.length; i++) expect(t[i] - t[i - 1]).toBe(1000)
    expect(t[0]).toBe(HOUR)
    expect(t.at(-1)).toBe(to - 1000)
    expect(got[0].covered).toEqual([HOUR, to])
    // Each read on starts at the last timestamp read, as i3X sent it.
    for (let i = 1; i < calls.length; i++) expect(calls[i].a).toBe(new Date(HOUR + i * 999 * 1000).toISOString())
  })

  it('reads on only the id that was cut', async () => {
    const { calls, fetch } = capped({ fast: 1000, slow: 60000 }, 1000)
    const got = []
    const reached = await read_back({ ids: ['fast', 'slow'], from: 0, to: HOUR, budget: 100000, max: 1000, fetch, onWindow: rs => got.push(...rs) })
    expect(calls.slice(1).every(c => c.ids.length === 1 && c.ids[0] === 'fast')).toBe(true)
    const by = id => got.filter(r => r.elementId === id)
    expect(times(by('fast')).length).toBe(3600)
    expect(times(by('slow')).length).toBe(60)
    expect(reached.get('fast')).toBe(0)
    expect(reached.get('slow')).toBe(0)
  })

  it('stops part way through a window when the budget runs out', async () => {
    const { fetch } = capped({ a: 1000 }, 1000)
    const got = []
    const to = 2 * HOUR
    const reached = await read_back({ ids: ['a'], from: 0, to, budget: 2500, max: 1000, fetch, onWindow: rs => got.push(...rs) })
    const t = times(got)
    // The window's earliest values, and only the stretch they cover.
    // Each read on sends the last value again, which is left out.
    expect(t.length).toBe(2998)
    expect(t[0]).toBe(HOUR)
    // Up to the last value's millisecond: more values may share it.
    expect(got[0].covered).toEqual([HOUR, t.at(-1)])
    expect(reached.get('a')).toBe(to)
  })

  it('finds the cut ids from the answer when the limit is not known', async () => {
    const { fetch } = capped({ a: 1000 }, 1000)
    const got = []
    await read_back({ ids: ['a'], from: 0, to: HOUR, budget: 100000, fetch, onWindow: rs => got.push(...rs) })
    expect(times(got).length).toBe(3600)
  })

  it('reads as before from an older i3X that never cuts', async () => {
    const { calls, fetch } = fake({ a: 1000 })
    const got = []
    await read_back({ ids: ['a'], from: 0, to: HOUR, budget: 100000, fetch, onWindow: rs => got.push(...rs) })
    expect(calls.length).toBe(1)
    expect(times(got).length).toBe(3600)
    expect(got[0].covered).toEqual([0, HOUR])
  })

  it('keeps every window within the server range limit', async () => {
    const { calls, fetch } = fake({ a: HOUR })
    await read_back({ ids: ['a'], from: 0, to: 100 * HOUR, budget: 1000, maxRange: 6 * HOUR, fetch })
    for (const c of calls) expect(c.b - c.a).toBeLessThanOrEqual(6 * HOUR)
  })
})

// A fake i3X over a list of values in time order, which may share
// timestamps: it sends each read's earliest `cap` values from `a`
// (included) to `b`, comparing times to the nanosecond, as InfluxDB
// does, and answers 206 when it cut any.
function exact (values, cap) {
  const calls = []
  const at = t => typeof t === 'string' ? ns_of(t) : BigInt(t) * 1000000n
  const fetch = async (ids, a, b) => {
    calls.push({ ids, a, b })
    const inside = values.filter(v => ns_of(v.timestamp) >= at(a) && ns_of(v.timestamp) < at(b))
    const partial = inside.length > cap
    return { results: ids.map(id => ({ elementId: id, success: true, result: { values: inside.slice(0, cap) } })), partial }
  }
  return { calls, fetch }
}

// A timestamp `n` nanoseconds after `ms`.
const nano = (ms, n) => new Date(ms).toISOString().replace('Z', String(n).padStart(6, '0') + 'Z')

describe('read_back at full timestamp precision', () => {
  it('reads every value of a millisecond that holds more than one read', async () => {
    // 2500 values a nanosecond apart, all in one millisecond.
    const values = Array.from({ length: 2500 }, (_, i) => ({ timestamp: nano(HOUR + 5, i), value: i }))
    const { calls, fetch } = exact(values, 1000)
    const got = []
    await read_back({ ids: ['a'], from: 0, to: 2 * HOUR, budget: 100000, max: 1000, fetch, onWindow: rs => got.push(...rs) })
    const v = got.flatMap(r => r.result.values.map(x => x.value))
    expect(v).toEqual(values.map(x => x.value))
    expect(got.find(r => r.result.values.length).covered).toEqual([HOUR, 2 * HOUR])
    // Read on from the last value's own timestamp, not a millisecond on.
    expect(calls.filter(c => typeof c.a === 'string').map(c => c.a)).toEqual([nano(HOUR + 5, 999), nano(HOUR + 5, 1998)])
  })

  it('keeps values of two series that share a timestamp across a cut', async () => {
    // A metric whose unit changed: series A and B both have a value at
    // every second, so each timestamp holds two values.
    const values = []
    for (let i = 0; i < 1500; i++) {
      const timestamp = new Date(HOUR + i * 1000).toISOString()
      values.push({ timestamp, value: `A${i}` }, { timestamp, value: `B${i}` })
    }
    // 999 a read: every cut falls between A and B of one timestamp.
    const { fetch } = exact(values, 999)
    const got = []
    await read_back({ ids: ['a'], from: HOUR, to: HOUR + 1500 * 1000, budget: 100000, max: 999, fetch, onWindow: rs => got.push(...rs) })
    const v = got.flatMap(r => r.result.values.map(x => x.value))
    expect(v).toEqual(values.map(x => x.value))
  })

  it('stops with a visible cut when more values share one timestamp than a read sends', async () => {
    // 1500 values at exactly one instant, then more later in the hour.
    const t0 = nano(HOUR + 2000, 7)
    const values = [
      { timestamp: new Date(HOUR + 1000).toISOString(), value: 'before' },
      ...Array.from({ length: 1500 }, (_, i) => ({ timestamp: t0, value: i })),
      { timestamp: new Date(HOUR + 3000).toISOString(), value: 'after' },
    ]
    const { calls, fetch } = exact(values, 1000)
    const got = []
    const reached = await read_back({ ids: ['a'], from: HOUR, to: 2 * HOUR, budget: 100000, max: 1000, fetch, onWindow: rs => got.push(...rs) })
    const r = got.find(x => x.result.values.length)
    expect(r.stuck).toBe(true)
    // Covers only up to the millisecond that could not be read whole.
    expect(r.covered).toEqual([HOUR, HOUR + 2000])
    // 'before' and 999 at the instant, then one more from a read on.
    expect(r.result.values).toHaveLength(1001)
    expect(reached.get('a')).toBe(2 * HOUR)
    // The second read on brought nothing new, so the reading stopped.
    expect(calls.filter(c => typeof c.a === 'string')).toHaveLength(2)
  })
})

describe('timestamps', () => {
  it('compares i3X timestamps to the nanosecond', () => {
    expect(ns_of('2026-11-01T00:00:00Z')).toBe(BigInt(Date.parse('2026-11-01T00:00:00Z')) * 1000000n)
    expect(ns_of('2026-11-01T00:00:00.000000001Z') - ns_of('2026-11-01T00:00:00Z')).toBe(1n)
    expect(ns_of('2026-11-01T00:00:00.5Z') - ns_of('2026-11-01T00:00:00Z')).toBe(500000000n)
    expect(ns_of('2026-11-01T01:00:00+01:00')).toBe(ns_of('2026-11-01T00:00:00Z'))
    expect(ns_of('not a time')).toBeNull()
    expect(ns_of(undefined)).toBeNull()
  })

  it('sends a time in ms as RFC 3339 and a timestamp i3X sent as it is', () => {
    expect(i3x_time(Date.parse('2026-11-01T00:00:00Z'))).toBe('2026-11-01T00:00:00.000Z')
    expect(i3x_time('2026-11-01T00:00:00.123456789Z')).toBe('2026-11-01T00:00:00.123456789Z')
  })
})

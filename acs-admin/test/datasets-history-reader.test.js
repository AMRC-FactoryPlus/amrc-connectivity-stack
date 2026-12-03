import { describe, expect, it } from 'vitest'
import { FIRST_WINDOW, read_back } from '@/lib/datasets/history-reader.js'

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
  const fetch = async (ids, a, b) => {
    calls.push({ ids, a, b })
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
    // Each read on starts just after the last value read.
    for (let i = 1; i < calls.length; i++) expect(calls[i].a).toBe(HOUR + i * 1000 * 1000 - 1000 + 1)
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
    expect(t.length).toBe(3000)
    expect(t[0]).toBe(HOUR)
    expect(got[0].covered).toEqual([HOUR, t.at(-1) + 1])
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

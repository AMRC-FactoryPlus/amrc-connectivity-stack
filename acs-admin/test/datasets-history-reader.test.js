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

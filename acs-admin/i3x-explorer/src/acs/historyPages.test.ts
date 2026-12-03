import { describe, expect, it } from 'vitest'

import { readHistoryPages, type HistoryPage } from './historyPages'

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
  })

  it('says the values were cut when it stops at its limit', async () => {
    const s = server(5000, 1000)
    const got = await readHistoryPages(s.page, new Date(T0).toISOString(), end(5000), 2000)
    expect(got.values.length).toBe(2000)
    expect(got.partialDetail).toBe('cut')
  })

  it('reads once from a server that never cuts', async () => {
    const s = server(2500, null)
    const got = await readHistoryPages(s.page, new Date(T0).toISOString(), end(2500))
    expect(got.values.length).toBe(2500)
    expect(s.starts.length).toBe(1)
  })
})

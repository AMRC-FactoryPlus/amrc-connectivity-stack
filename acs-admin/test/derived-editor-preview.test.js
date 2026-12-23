/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The derived metric form's controls and preview, without the
 * components: picking bits, the trigger cards, the kind defaults, the
 * Manual results, and Recent data from i3X history.
 */

import { describe, it, expect, vi } from 'vitest'

import {
  bitWidth, kindLabel, pickBits, setKind, setMapBits, setTriggerOn, setTriggerTime,
  toggleTriggerFrom, triggerOn,
} from '@/lib/derived-rules.js'
import {
  chartShape, historyPaths, historySamples, lastValues, manualResult, nextReading, readingSamples,
  recentResults, recentSpan, resultText,
} from '@/lib/derived-preview.js'
import { i3xHistoryReader } from '@/lib/derived-recent.js'

const C1 = '1a2b3c4d-0000-4000-8000-000000000001'
const spec = {
  metrics: { A: { type: 'Double' }, B: { type: 'Double' }, Flag: { type: 'Boolean' } },
  connections: { [C1]: { polled: true, poll_interval: 500, name: 'plc' } },
  first_connection: C1,
}

describe('picking bits', () => {
  const rows = [
    { row: 'a click picks one bit', rule: { Bit: 3, Count: 4 }, bit: 6, extend: false, want: { Bit: 6 } },
    { row: 'a shift-click extends up', rule: { Bit: 2 }, bit: 5, extend: true, want: { Bit: 2, Count: 4 } },
    { row: 'a shift-click extends down', rule: { Bit: 4, Count: 2 }, bit: 1, extend: true, want: { Bit: 1, Count: 5 } },
    { row: 'a shift-click inside keeps the field', rule: { Bit: 4, Count: 4 }, bit: 5, extend: true, want: { Bit: 4, Count: 4 } },
    { row: 'a shift-click with no bit picks one', rule: {}, bit: 5, extend: true, want: { Bit: 5 } },
  ]
  for (const { row, rule, bit, extend, want } of rows)
    it(row, () => expect(pickBits({ ...rule }, bit, extend)).toEqual(want))

  it('sizes the grid by the input type', () => {
    expect(['UInt8', 'Int16BE', 'UInt32', 'Int64LE', 'Double', null].map(bitWidth)).toEqual([8, 16, 32, 64, 16, 16])
  })

  it('switches a Map rule between the whole value and bits', () => {
    const r = () => ({ Kind: 'Map', Map: [] })
    expect(setMapBits(r(), true)).toEqual({ Kind: 'Map', Map: [], Bit: 0, Count: 3 })
    expect(setMapBits({ ...r(), Bit: 4 }, true)).toEqual({ Kind: 'Map', Map: [], Bit: 4 })
    expect(setMapBits({ ...r(), Bit: 4, Count: 2 }, false)).toEqual({ Kind: 'Map', Map: [] })
  })
})

describe('kinds', () => {
  it('reads as words', () => {
    expect(['Time_Between', 'Time_In_State', 'Time_True', 'Scale'].map(kindLabel))
      .toEqual(['Time between', 'Time in state', 'Time true', 'Scale'])
  })

  it('keep their inputs and get their defaults', () => {
    const inputs = { a: { Metric: 'A' }, b: { Metric: 'B' } }
    expect(setKind({ Kind: 'Formula', Inputs: inputs, Formula: 'a', Group: 'G' }, 'Bit'))
      .toEqual({ Kind: 'Bit', Inputs: inputs, Group: 'G', Bit: 0 })
    expect(setKind({ Kind: 'Formula', Inputs: inputs, Group: 'G' }, 'Count'))
      .toEqual({ Kind: 'Count', Inputs: inputs })
    expect(setKind({ Kind: 'Bit', Inputs: inputs, Bit: 4, Count: 2 }, 'Map'))
      .toEqual({ Kind: 'Map', Inputs: inputs, Bit: 4, Count: 2, Map: [{ From: 0, To: 'Off' }, { From: 1, To: 'On' }], Default: 'Unknown' })
  })
})

describe('the trigger cards', () => {
  const two = () => ({ Kind: 'Formula', Inputs: { a: { Metric: 'A' }, b: { Metric: 'B' } }, Formula: 'a + b' })

  it('show no trigger as Change', () => {
    expect([undefined, { On: 'Change', Wait: 5 }, { On: 'All' }, { On: 'Interval', Every: 100 }].map(triggerOn))
      .toEqual(['Change', 'Change', 'All', 'Interval'])
  })

  it('give All its Stale_After and Interval its Every', () => {
    const r = two()
    setTriggerOn(r, 'All', spec)
    expect(r).toMatchObject({ Trigger: { On: 'All' }, Stale_After: 1500 })
    setTriggerOn(r, 'Interval', spec)
    expect(r.Trigger).toEqual({ On: 'Interval', Every: 1000 })
  })

  it('give Change a trigger only when the rule has more than one live input', () => {
    const r = two()
    r.Trigger = { On: 'All' }
    setTriggerOn(r, 'Change', spec)
    expect(r.Trigger).toEqual({ On: 'Change' })

    const one = { Kind: 'Scale', Inputs: { a: { Metric: 'A' } }, Trigger: { On: 'Interval', Every: 500 } }
    setTriggerOn(one, 'Change', spec)
    expect(one).not.toHaveProperty('Trigger')
  })

  it('keep a Change trigger\'s settings when Change is chosen again', () => {
    const r = { ...two(), Trigger: { On: 'Change', Wait: 20, From: ['a'] } }
    setTriggerOn(r, 'Change', spec)
    expect(r.Trigger).toEqual({ On: 'Change', Wait: 20, From: ['a'] })
  })

  it('list the inputs that start a Change trigger, and every input is no list', () => {
    const r = two()
    toggleTriggerFrom(r, 'a')
    expect(r.Trigger).toEqual({ On: 'Change', From: ['b'] })
    toggleTriggerFrom(r, 'b')
    expect(r.Trigger).toEqual({ On: 'Change', From: ['b'] })
    toggleTriggerFrom(r, 'a')
    expect(r.Trigger).toEqual({ On: 'Change' })
  })

  it('set and clear a time', () => {
    const r = two()
    setTriggerTime(r, 'Wait', '')
    expect(r).not.toHaveProperty('Trigger')
    setTriggerTime(r, 'Wait', '50')
    expect(r.Trigger).toEqual({ On: 'Change', Wait: 50 })
    setTriggerTime(r, 'Wait', '')
    expect(r.Trigger).toEqual({ On: 'Change' })
  })
})

describe('the Manual tab', () => {
  const run = (rule, extra) => manualResult({
    spec, path: 'Out', type: 'Double', text: JSON.stringify(rule), rule, ...extra,
  })

  it('gives the first result for typed values', () => {
    const rule = { Kind: 'Formula', Inputs: { a: { Metric: 'A' }, b: { Metric: 'B' } }, Formula: 'a * b',
      Trigger: { On: 'Change', Wait: 20 }, Stale_After: 1000 }
    expect(run(rule, { values: { a: '3', b: '4' } })).toMatchObject({ value: 12, error: null })
  })

  it('gives null with the reason when an input has no value', () => {
    const rule = { Kind: 'Formula', Inputs: { a: { Metric: 'A' }, b: { Metric: 'B' } }, Formula: 'a * b',
      Trigger: { On: 'Change', Wait: 20 } }
    const r = run(rule, { values: { a: '3', b: '' } })
    expect(r.value).toBeNull()
  })

  it('gives the reason when the first result is null', () => {
    const x = { x: { Metric: 'A' } }
    const round = { Kind: 'Scale', Inputs: x, Scale: 1, Offset: 0, Round: true }
    const r = run(round, { type: 'Int16', values: { x: '40000' } })
    expect(r.value).toBeNull()
    expect(r.reason).toContain('it is outside the range of Int16')
    expect(run(round, { type: 'Int16', values: { x: '151.6' } })).toMatchObject({ value: 152, reason: null })
    const div = { Kind: 'Formula', Inputs: { a: { Metric: 'A' }, b: { Metric: 'B' } }, Formula: 'a / b',
      Trigger: { On: 'Change' } }
    expect(run(div, { values: { a: '5', b: '0' } })).toMatchObject({ value: null, reason: 'the calculation gave no value' })
  })

  it('gives the result at the last reading for a rule with history', () => {
    const rule = { Kind: 'Count', Inputs: { f: { Metric: 'Flag' } } }
    const readings = [
      { t: 0, values: { f: 'false' } }, { t: 5, values: { f: 'true' } },
      { t: 10, values: { f: 'false' } }, { t: 15, values: { f: 'true' } },
    ]
    expect(readingSamples(readings).map(s => s.t)).toEqual([0, 5000, 10000, 15000])
    expect(run(rule, { readings })).toMatchObject({ value: 2, error: null })
  })

  it('adds a reading five seconds after the last, with its values', () => {
    expect(nextReading([{ t: 10, values: { a: 1 } }])).toEqual({ t: 15, values: { a: 1 } })
  })
})

describe('Recent data', () => {
  const from = Date.UTC(2026, 11, 16, 12, 0, 0)

  it('reads five minutes, or two and a half window periods up to half an hour', () => {
    expect(recentSpan({ Kind: 'Scale' })).toBe(300000)
    expect(recentSpan({ Kind: 'Window', Period: 60000 })).toBe(300000)
    expect(recentSpan({ Kind: 'Window', Period: 600000 })).toBe(1500000)
    expect(recentSpan({ Kind: 'Window', Period: 3600000 })).toBe(1800000)
  })

  it('reads the metric inputs only, as a direct read has no stored history', () => {
    const rule = { Inputs: { a: { Metric: 'A' }, d: { Address: '1', Type: 'Double' }, a2: { Metric: 'A' } } }
    expect(historyPaths(rule)).toEqual(['A'])
  })

  it('turns history into samples by input, from the start of the read', () => {
    const rule = { Kind: 'Formula', Inputs: { a: { Metric: 'A' }, b: { Metric: 'B' } } }
    const history = new Map([
      ['A', [{ t: from + 1000, value: 1 }, { t: from + 3000, value: 3 }]],
      ['B', [{ t: from - 5, value: 9 }, { t: from + 2000, value: 2 }]],
    ])
    expect(historySamples(rule, history, from)).toEqual([
      { t: 1000, input: 'a', value: 1 }, { t: 2000, input: 'b', value: 2 }, { t: 3000, input: 'a', value: 3 },
    ])
    expect(lastValues(rule, history)).toEqual({ a: 3, b: 2 })
  })

  it('runs the rule over the history', () => {
    const rule = { Kind: 'Scale', Inputs: { a: { Metric: 'A' } }, Scale: 10 }
    const history = new Map([['A', [{ t: from + 1000, value: 1 }, { t: from + 2000, value: 2 }]]])
    const r = recentResults({ spec, path: 'Out', type: 'Double', text: JSON.stringify(rule), rule,
      history, from, to: from + 300000 })
    expect(r.error).toBeNull()
    expect(r.results.map(x => [x.t, x.value])).toEqual([[1000, 10], [2000, 20]])
  })

  it('does not call a steady input stale, as only changes are stored', () => {
    const rule = { Kind: 'Scale', Inputs: { x: { Metric: 'A' } }, Scale: 10, Offset: 0, Stale_After: 6000 }
    const history = new Map([['A', [{ t: from + 1000, value: 1 }, { t: from + 60000, value: 2 }]]])
    const r = recentResults({ spec, path: 'Out', type: 'Double', text: JSON.stringify(rule), rule,
      history, from, to: from + 300000 })
    expect(r.results.map(x => [x.t, x.value])).toEqual([[1000, 10], [60000, 20]])
  })

  it('reads the inputs\' history from i3X by their elementIds, nothing for a metric i3X lacks', async () => {
    const device = 'd1d1d1d1-0000-4000-8000-0000000000d1'
    const LEAF = 'aaaaaaaa-0000-4000-8000-00000000000a'
    const originMap = { A: { Sparkplug_Type: 'Double', Instance_UUID: LEAF } }
    const i3x = {
      getHistoryBulk: vi.fn(async () => ({ results: [{
        elementId: LEAF, success: true, result: { values: [
          { value: 2, quality: 'Good', timestamp: new Date(from + 2000).toISOString() },
          { value: 1, quality: 'Good', timestamp: new Date(from + 1000).toISOString() },
          { value: 7, quality: 'Bad', timestamp: new Date(from + 1500).toISOString() },
        ] },
      }] })),
    }
    const read = i3xHistoryReader({ i3x, originMap: () => originMap, device })
    const got = await read(['A', 'Nothing'], from, from + 300000)
    expect(i3x.getHistoryBulk).toHaveBeenCalledWith({
      elementIds: [LEAF],
      startTime: new Date(from).toISOString(),
      endTime: new Date(from + 300000).toISOString(),
    })
    expect(got).toEqual(new Map([['A', [{ t: from + 1000, value: 1 }, { t: from + 2000, value: 2 }]]]))

    const none = i3xHistoryReader({ i3x, originMap: () => originMap, device: null })
    expect(await none(['A'], from, from + 1)).toEqual(new Map())
  })

  it('charts numbers as a line broken at nulls, and anything else as bands', () => {
    const line = chartShape([{ t: 0, value: 1 }, { t: 50, value: null }, { t: 60, value: 3 }, { t: 100, value: 5 }], 100)
    expect(line).toEqual({ kind: 'line', lo: 1, hi: 5, segments: [[[0, 0]], [[0.6, 0.5], [1, 1]]] })
    const bands = chartShape([{ t: 0, value: 'Idle' }, { t: 40, value: null }, { t: 50, value: 'Run' }], 100)
    expect(bands).toEqual({ kind: 'bands', labels: ['Idle', 'null', 'Run'], bands: [
      { x0: 0, x1: 0.4, label: 'Idle' }, { x0: 0.4, x1: 0.5, label: 'null' }, { x0: 0.5, x1: 1, label: 'Run' },
    ] })
  })

  it('shows results plainly', () => {
    expect([null, 1 / 3, 12345678.9, true, 'x'].map(resultText)).toEqual(['null', '0.3333', '12345679', 'true', 'x'])
  })
})

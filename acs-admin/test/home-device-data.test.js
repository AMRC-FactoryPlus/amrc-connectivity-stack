/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/**
 * The Home page's device block: how much room it takes for the number
 * of devices the user can see, and how a device's values are named.
 */

import { describe, it, expect } from 'vitest'

import {
  device_view, device_points, group_points, main_points, format_value, search_devices,
} from '../src/lib/home/device-data.js'

const DEV = 'dev'
const children = new Map([
  [DEV, [
    { elementId: 'env', displayName: 'Environmental', isComposition: true },
    { elementId: 'status', displayName: 'Status', isComposition: false },
  ]],
  ['env', [
    { elementId: 'temp', displayName: 'Temperature', isComposition: false },
    { elementId: 'hum', displayName: 'Humidity', isComposition: false },
  ]],
])
const value = {
  components: {
    temp: { value: 21.5, quality: 'Good', timestamp: '2026-12-02T10:00:00Z' },
    status: { value: 'Running', quality: 'Good', timestamp: '2026-12-02T10:00:00Z' },
  },
}

describe('device view', () => {
  it('fills the block for one device, cards a few, lists many', () => {
    expect([0, 1, 2, 6, 7, 500].map(device_view)).toEqual(['none', 'one', 'cards', 'cards', 'list', 'list'])
  })
})

describe('device points', () => {
  it('names each value by its branch in the schema', () => {
    expect(device_points(DEV, children, value).map(p => [p.group, p.name, p.value])).toEqual([
      ['Environmental', 'Temperature', 21.5],
      ['Environmental', 'Humidity', null],
      ['', 'Status', 'Running'],
    ])
  })

  it('groups by the top branch and names deeper ones in the point', () => {
    const deep = new Map([
      [DEV, [{ elementId: 'info', displayName: 'Info', isComposition: true }]],
      ['info', [
        { elementId: 'bat', displayName: 'Battery', isComposition: true },
        { elementId: 'hum', displayName: 'Humidity', isComposition: true },
      ]],
      ['bat', [{ elementId: 'pct', displayName: 'Percentage', isComposition: false }]],
      ['hum', [{ elementId: 'h', displayName: 'Humidity', isComposition: false }]],
    ])
    expect(device_points(DEV, deep, null).map(p => [p.group, p.name])).toEqual([
      ['Info', 'Battery / Percentage'],
      ['Info', 'Humidity'],
    ])
  })

  it('does not loop on a tree that points back on itself', () => {
    const loop = new Map([[DEV, [{ elementId: 'a', isComposition: true }]], ['a', [{ elementId: DEV, isComposition: true }]]])
    expect(device_points(DEV, loop, null)).toEqual([])
  })

  it('groups points in the order they came', () => {
    const g = group_points(device_points(DEV, children, value))
    expect(g.map(x => [x.name, x.points.length])).toEqual([['Environmental', 2], ['', 1]])
  })
})

describe('main points', () => {
  it('puts numbers first and points with no value last', () => {
    const p = device_points(DEV, children, value)
    expect(main_points(p, 2).map(x => x.name)).toEqual(['Temperature', 'Status'])
    expect(main_points(p).map(x => x.name)).toEqual(['Temperature', 'Status', 'Humidity'])
  })
})

describe('format value', () => {
  it('writes values plainly', () => {
    expect(format_value(null)).toBe('–')
    expect(format_value(1234)).toBe('1,234')
    expect(format_value(21.56789)).toBe('21.568')
    expect(format_value(true)).toBe('True')
    expect(format_value('bluetooth')).toBe('bluetooth')
  })
})

describe('search devices', () => {
  const devices = [
    { name: 'Robot 1', path: ['AMRC', 'Factory 2050'] },
    { name: 'Press', path: ['AMRC', 'Cymru'] },
  ]
  it('matches every word against the name and path', () => {
    expect(search_devices(devices, 'amrc robot').map(d => d.name)).toEqual(['Robot 1'])
    expect(search_devices(devices, 'cymru').map(d => d.name)).toEqual(['Press'])
    expect(search_devices(devices, '  ')).toHaveLength(2)
  })
})

describe('device status', async () => {
  const { device_status } = await import('../src/lib/home/device-data.js')
  const at = (quality, timestamp, value = 1) => ({ value, quality, timestamp })
  const dev = (...comps) => ({ value: null, components: Object.fromEntries(comps.map((c, i) => [i, c])) })

  it('is online with values, keeping the newest value time', () => {
    expect(device_status(dev(at('Good', '2026-12-02T11:58:00Z'), at('Uncertain', '2026-12-02T09:00:00Z'))))
      .toEqual({ state: 'online', latest: '2026-12-02T11:58:00Z' })
  })

  it('is offline when i3X marks its values Bad', () => {
    expect(device_status(dev(at('Bad', '2026-12-02T11:59:00Z'))).state).toBe('offline')
  })

  it('has no data when no value has come in, and is unknown before the read', () => {
    expect(device_status(dev(at('GoodNoData', '2026-12-02T12:00:00Z', null))).state).toBe('nodata')
    expect(device_status(null).state).toBe('unknown')
  })
})

describe('live stream items', async () => {
  const { leaf_owners, apply_items } = await import('../src/lib/home/device-data.js')
  const values = new Map([
    ['d1', { components: { a: { value: 1, quality: 'Good' }, b: { value: 2, quality: 'Good' } } }],
    ['d2', { components: { c: { value: 3, quality: 'Good' } } }],
  ])

  it('finds the device of each data point, and applies items to it', () => {
    const owners = leaf_owners(values)
    expect(owners.get('b')).toBe('d1')
    const { values: next, sent } = apply_items(values, owners, [
      { elementId: 'b', value: 5, quality: 'Good', timestamp: 't' },
      { elementId: 'zzz', value: 9, quality: 'Good', timestamp: 't' },
    ])
    expect([...sent]).toEqual(['d1'])
    expect(next.get('d1').components).toEqual({
      a: { value: 1, quality: 'Good' }, b: { value: 5, quality: 'Good', timestamp: 't' },
    })
    expect(values.get('d1').components.b.value).toBe(2)
  })
})

describe('message rates', async () => {
  const { Rates, format_rate } = await import('../src/lib/home/device-data.js')

  it('counts messages a second over the last minute', () => {
    const r = new Rates()
    r.watch('d', 0)
    for (let t = 0; t < 60000; t += 250) r.hit('d', t)
    expect(r.rate('d', 60000)).toBeCloseTo(4, 1)
    expect(r.rate('other', 60000)).toBeNull()
  })

  it('does not read the first message as a burst', () => {
    const r = new Rates()
    r.watch('d', 0)
    r.hit('d', 100)
    expect(r.rate('d', 1000)).toBeCloseTo(0.2)
  })

  it('forgets devices no longer watched', () => {
    const r = new Rates()
    r.watch('d', 0)
    r.keep_only(new Set())
    expect(r.rate('d', 10)).toBeNull()
  })

  it('writes fast rates a second and slow ones a minute', () => {
    expect([12.4, 4, 4.25, 0.5, 0, null].map(format_rate)).toEqual(['12/s', '4/s', '4.3/s', '30/min', '0/min', ''])
  })
})

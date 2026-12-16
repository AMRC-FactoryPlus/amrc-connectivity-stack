/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/**
 * The Datasets tree: the i3X Explorer's hierarchy rebuilt from the
 * store's levels and devices, its rows, paging, sticky header and the
 * lines drawn in its lanes.
 */

import { describe, it, expect } from 'vitest'
import {
  build_hierarchy, object_children, tree_rows, sticky_rows, jump_offset, ancestor_indexes, visible_range, subtree_end,
  devices_under, metric_chartable, line_path, fmt_value, ROW_H, CHILD_PAGE_SIZE, CHILD_PAGE_SLACK,
  metrics_under, search_tree, find_path, reveal_plan, matches_query, query_words,
  filter_tree, level_name, metric_pinnable, weighted_cells, device_groups, state_bands, state_colour, merge_latest, rows_devices, fmt_mean,
} from '../src/lib/datasets/tree.js'
import { i3x_leaf_id } from '../src/lib/datasets/series.js'

const DEV1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const DEV2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const DEV3 = 'aaaaaaaa-0000-4000-8000-000000000003'

const LEVELS = [
  { elementId: 'ent', displayName: 'Example Engineering', parentId: '/' },
  { elementId: 'north', displayName: 'North works', parentId: 'ent' },
  { elementId: 'cell10', displayName: 'Cell 10', parentId: 'north' },
  { elementId: 'cell9', displayName: 'Cell 9', parentId: 'north' },
]

const ORIGIN = {
  Schema_UUID: 's',
  Spindle: {
    Schema_UUID: 's2',
    Speed: { Sparkplug_Type: 'Double', Eng_Unit: 'rpm' },
    Load: { Sparkplug_Type: 'Float', Record_To_Historian: false },
  },
  Program: { Sparkplug_Type: 'String' },
  Notes: 'not an object',
}

const DEVICES = [
  { uuid: DEV1, name: 'CNC-05', parent: 'cell9', path: ['Example Engineering', 'North works', 'Cell 9'], originMap: ORIGIN },
  { uuid: DEV2, name: 'Robot R2', parent: null, path: ['Example Engineering', 'South works'], originMap: null },
  { uuid: DEV3, name: 'Loose meter', parent: null, path: [], originMap: null },
]

const open_all = () => true

describe('the hierarchy', () => {
  const roots = build_hierarchy(LEVELS, DEVICES)

  it('nests levels by parent, sorting names as numbers', () => {
    expect(roots.map(r => r.name)).toEqual(['Example Engineering'])
    const north = roots[0].children.find(c => c.name === 'North works')
    expect(north.children.map(c => c.name)).toEqual(['Cell 9', 'Cell 10'])
  })

  it('puts a device under its deepest level', () => {
    const cell9 = roots[0].children[0].children[0]
    expect(cell9.children.map(c => c.name)).toEqual(['CNC-05'])
  })

  it('places a device i3X does not list by its path, making the missing level', () => {
    const south = roots[0].children.find(c => c.name === 'South works')
    expect(south.synthetic).toBe(true)
    expect(south.children.map(c => c.device)).toEqual([DEV2])
  })

  it('leaves out devices with no place in the hierarchy', () => {
    expect(roots).toHaveLength(1)
    expect(search_tree(roots, 'Loose meter')).toEqual([])
  })

  it('lists levels before devices', () => {
    const r = build_hierarchy(
      [{ elementId: 'a', displayName: 'A' }, { elementId: 'b', displayName: 'Zone', parentId: 'a' }],
      [{ uuid: DEV1, name: 'Alpha', parent: 'a' }],
    )
    expect(r[0].children.map(c => c.kind)).toEqual(['level', 'device'])
  })
})

describe("a device's components and metrics", () => {
  const kids = object_children(ORIGIN, DEV1)

  it('lists components and metrics as i3X does, skipping metadata', () => {
    expect(kids.map(k => [k.kind, k.name])).toEqual([['component', 'Spindle'], ['metric', 'Program']])
    expect(kids[0].children.map(k => k.path)).toEqual(['Spindle/Speed', 'Spindle/Load'])
  })

  it('gives each metric the elementId i3X gives it', () => {
    const speed = kids[0].children[0]
    expect(speed.id).toBe(i3x_leaf_id(ORIGIN, DEV1, 'Spindle/Speed'))
    expect(speed.unit).toBe('rpm')
  })

  it('knows which metrics have a line', () => {
    const [speed, load] = kids[0].children
    expect(metric_chartable(speed)).toBe(true)
    // Not recorded.
    expect(metric_chartable(load)).toBe(false)
    // A string.
    expect(metric_chartable(kids[1])).toBe(false)
  })

  it('is empty without an origin map', () => {
    expect(object_children(null, DEV2)).toEqual([])
  })

  it('lists a metric named Value, which can be pinned', () => {
    const om = {
      Double: { Schema_UUID: 's1', Sin: { Schema_UUID: 's2', Instance_UUID: 'sin', Value: { Sparkplug_Type: 'DoubleBE', Record_To_Historian: true } } },
      Device_Information: { ISA95_Hierarchy: { Enterprise: { Value: 'AMRC' } } },
    }
    const [double] = object_children(om, 'dev-sin')
    const [sin] = double.children
    expect(sin).toMatchObject({ kind: 'component', name: 'Sin' })
    expect(sin.children.map(k => [k.kind, k.path])).toEqual([['metric', 'Double/Sin/Value']])
    expect(metric_pinnable(sin.children[0])).toBe(true)
    expect(metrics_under(double).map(m => m.path)).toEqual(['Double/Sin/Value'])
  })
})

describe('rows', () => {
  const roots = build_hierarchy(LEVELS, DEVICES)

  it('shows only roots while everything is closed', () => {
    const rows = tree_rows(roots)
    expect(rows.map(r => r.name)).toEqual(['Example Engineering'])
    expect(rows[0].count).toBe(2)
    expect(rows[0].open).toBe(false)
  })

  it('walks open nodes down to metrics, with depth and parent', () => {
    const rows = tree_rows(roots, { is_open: open_all })
    const speed = rows.find(r => r.path === 'Spindle/Speed')
    expect(speed.depth).toBe(5)
    expect(rows[speed.parentIndex].name).toBe('Spindle')
    expect(speed.device).toBe(DEV1)
  })

  it('pages a long list of children', () => {
    const many = Array.from({ length: CHILD_PAGE_SIZE + CHILD_PAGE_SLACK + 1 }, (_, i) => ({
      uuid: `d-${String(i).padStart(3, '0')}`, name: `Device ${i}`, parent: 'ent',
    }))
    const rows = tree_rows(build_hierarchy(LEVELS.slice(0, 1), many), { is_open: open_all })
    const more = rows.at(-1)
    expect(more.kind).toBe('more')
    expect(more.hidden).toBe(CHILD_PAGE_SLACK + 1)
    const all = tree_rows(build_hierarchy(LEVELS.slice(0, 1), many), { is_open: open_all, limits: { ent: 1000 } })
    expect(all.some(r => r.kind === 'more')).toBe(false)
  })

  it('shows a few over a page rather than a "Show more" row', () => {
    const some = Array.from({ length: CHILD_PAGE_SIZE + CHILD_PAGE_SLACK }, (_, i) => ({ uuid: `d${i}`, name: `D${i}`, parent: 'ent' }))
    const rows = tree_rows(build_hierarchy(LEVELS.slice(0, 1), some), { is_open: open_all })
    expect(rows.some(r => r.kind === 'more')).toBe(false)
  })

  it('finds the end of a subtree', () => {
    const rows = tree_rows(roots, { is_open: open_all })
    const spindle = rows.findIndex(r => r.name === 'Spindle')
    expect(rows[subtree_end(rows, spindle)].name).toBe('Program')
  })

  it('lists the devices under a level, up to a cap', () => {
    expect(devices_under(roots[0])).toEqual([DEV1, DEV2])
    expect(devices_under(roots[0], 1)).toEqual([DEV1])
  })
})

describe('the sticky header', () => {
  const rows = tree_rows(build_hierarchy(LEVELS, DEVICES), { is_open: open_all })
  const at = name => rows.findIndex(r => r.name === name)

  it('holds nothing at the top', () => {
    expect(sticky_rows(rows, 0)).toEqual([])
  })

  it('holds the ancestors of the row just below the held rows', () => {
    for (const k of [1, 3]) {
      const held = sticky_rows(rows, k * ROW_H)
      const below = Math.min(k + held.length, rows.length - 1)
      expect(held).toEqual(ancestor_indexes(rows, below).slice(-3))
    }
  })

  it('holds the right ancestors past depth 3', () => {
    // Scrolled to Spindle, four deep, the three held rows cover it and
    // the two metrics under it, so they are Program's ancestors. The i3X
    // Explorer's rule, offset by the uncapped chain, ends on [0] here.
    const k = at('Spindle')
    const held = sticky_rows(rows, k * ROW_H)
    expect(held).toHaveLength(3)
    expect(held).toEqual(ancestor_indexes(rows, k + 3).slice(-3))
  })

  it('never holds more than three rows or a row below the top', () => {
    for (let k = 1; k < rows.length; k++) {
      const held = sticky_rows(rows, k * ROW_H)
      expect(held.length).toBeLessThanOrEqual(3)
      expect(held.every(i => i < k + held.length)).toBe(true)
    }
  })

  it('holds the parent while scrolling through a long list of its children', () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ uuid: `d${i}`, name: `D${i}`, parent: 'ent' }))
    const long = tree_rows(build_hierarchy(LEVELS.slice(0, 1), many), { is_open: open_all, limits: { ent: 1000 } })
    expect(sticky_rows(long, ROW_H - 1)).toEqual([])
    expect(sticky_rows(long, 40 * ROW_H).map(i => long[i].name)).toEqual(['Example Engineering'])
  })

  it('jumps to a held row just below the rows held above it', () => {
    expect(jump_offset(rows, at('Spindle'))).toBe((at('Spindle') - 3) * ROW_H)
    expect(jump_offset(rows, 0)).toBe(0)
  })
})

describe('row windowing', () => {
  it('takes the rows in view and a few either side', () => {
    expect(visible_range(1000, 280, 560, 2)).toEqual({ first: 8, last: 32 })
    expect(visible_range(5, 0, 560, 2)).toEqual({ first: 0, last: 4 })
  })
})

describe('lane lines', () => {
  it('fits the values in view into the lane', () => {
    const d = line_path([[0, 0], [50, 10], [100, 5]], { from: 0, to: 100, width: 100, height: 28, pad: 4 })
    // y_range adds a tenth either side: 0 and 10 sit inside the lane.
    expect(d).toBe('M0 22.3L50 5.7L100 14')
  })

  it('lifts the pen over a gap and steps when asked', () => {
    const d = line_path([[0, 1], [10, null], [20, 2], [30, 3]], { from: 0, to: 30, width: 30, height: 20, step: true, pad: 0 })
    expect(d).toMatch(/^M0 [\d.]+M20 [\d.]+H30V[\d.]+$/)
  })

  it('draws nothing without values', () => {
    expect(line_path([], { from: 0, to: 1, width: 10, height: 10 })).toBe('')
    expect(line_path([[0, null]], { from: 0, to: 1, width: 10, height: 10 })).toBe('')
  })
})

describe('latest values', () => {
  it('words numbers, booleans and text', () => {
    expect(fmt_value(11977)).toBe('11,977')
    expect(fmt_value(11632.756)).toBe('11,632.756')
    expect(fmt_value(38.6912)).toBe('38.6912')
    // A float32 widened to a double shows as the device sent it.
    expect(fmt_value(Math.fround(20.6))).toBe('20.6')
    expect(fmt_value(0.1 + 0.2)).toBe('0.30000000000000004')
    expect(fmt_value(-40)).toBe('-40')
    expect(fmt_value(true)).toBe('True')
    expect(fmt_value('O1044')).toBe('O1044')
    expect(fmt_value(null)).toBe('')
  })
})

describe('pinning a level or device', () => {
  const roots = build_hierarchy(LEVELS, DEVICES)

  it('takes every recorded metric under it, text too', () => {
    // Load is not recorded. Program is text, which draws as states.
    expect(metrics_under(roots[0]).map(m => m.path)).toEqual(['Spindle/Speed', 'Program'])
    const south = roots[0].children.find(c => c.name === 'South works')
    expect(metrics_under(south)).toEqual([])
  })

  it('takes only metrics with a line when asked', () => {
    expect(metrics_under(roots[0], Infinity, { lines: true }).map(m => m.path)).toEqual(['Spindle/Speed'])
  })

  it('pins recorded metrics of any type', () => {
    const [speed, load] = object_children(ORIGIN, DEV1)[0].children
    const program = object_children(ORIGIN, DEV1)[1]
    expect([speed, load, program].map(metric_pinnable)).toEqual([true, false, true])
  })

  it('stops at the cap', () => {
    const many = { Schema_UUID: 's', ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`M${i}`, { Sparkplug_Type: 'Double' }])) }
    const r = build_hierarchy([], [{ uuid: DEV1, name: 'D', path: ['A'], originMap: many }])
    expect(metrics_under(r[0], 4)).toHaveLength(4)
  })
})

describe('the filter box', () => {
  const roots = build_hierarchy(LEVELS, DEVICES)
  const names = f => tree_rows(roots, { filter: f }).map(r => r.name)

  it('is off for blank text', () => {
    expect(filter_tree(roots, '  ')).toBe(null)
  })

  it('shows a match with its ancestors open, and nothing else', () => {
    const f = filter_tree(roots, 'cnc')
    expect(f.count).toBe(1)
    expect(names(f)).toEqual(['Example Engineering', 'North works', 'Cell 9', 'CNC-05'])
  })

  it('keeps what is under a match, closed until opened', () => {
    const f = filter_tree(roots, 'cell 9')
    expect(names(f)).toEqual(['Example Engineering', 'North works', 'Cell 9'])
    const rows = tree_rows(roots, { filter: f, is_open: id => id === 'cell9' })
    expect(rows.map(r => r.name)).toContain('CNC-05')
  })

  it('finds metrics inside devices, ignoring case', () => {
    const f = filter_tree(roots, 'SPEED')
    expect(names(f)).toEqual(['Example Engineering', 'North works', 'Cell 9', 'CNC-05', 'Spindle', 'Speed'])
  })

  it('matches an element ID as typed', () => {
    expect(filter_tree(roots, 'cell10').count).toBe(1)
  })

  it('shows nothing when nothing matches', () => {
    expect(names(filter_tree(roots, 'nothing like this'))).toEqual([])
  })

  it('counts the children it shows', () => {
    const rows = tree_rows(roots, { filter: filter_tree(roots, 'cnc') })
    expect(rows.find(r => r.name === 'North works').count).toBe(1)
  })
})

describe('level names', () => {
  it('follows ISA-95 by depth', () => {
    expect([0, 1, 2, 3, 4, 5].map(level_name)).toEqual(['Enterprise', 'Site', 'Area', 'Work Center', 'Work Unit', null])
  })
})

describe('search', () => {
  const roots = build_hierarchy(LEVELS, DEVICES)

  it('matches words in any order, ignoring case and punctuation', () => {
    expect(query_words('Line_press  3')).toEqual(['line', 'press', '3'])
    expect(matches_query('LinePressThree', 'x', 'press line')).toBe(true)
    expect(matches_query('Cell 9', 'x', 'cell9')).toBe(true)
    expect(matches_query('Cell 9', 'x', '')).toBe(false)
  })

  it('finds levels, devices and metrics with their paths', () => {
    expect(search_tree(roots, 'cnc').map(r => [r.name, r.path.join(' > ')]))
      .toEqual([['CNC-05', 'Example Engineering > North works > Cell 9']])
    const speed = search_tree(roots, 'speed')
    expect(speed.map(r => r.kind)).toEqual(['metric'])
    expect(speed[0].path).toEqual(['Example Engineering', 'North works', 'Cell 9', 'CNC-05', 'Spindle'])
  })

  it('matches an elementId as typed, but not a made-up one', () => {
    expect(search_tree(roots, DEV2.slice(-13)).map(r => r.name)).toEqual(['Robot R2'])
    expect(search_tree(roots, 'path:')).toEqual([])
  })

  it('puts names that start with the query first', () => {
    const r = build_hierarchy([], [
      { uuid: DEV1, name: 'Old press', path: ['A'] },
      { uuid: DEV2, name: 'Press 2', path: ['A'] },
    ])
    expect(search_tree(r, 'press').map(x => x.name)).toEqual(['Press 2', 'Old press'])
  })

  it('stops at the most results', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ uuid: `d${i}`, name: `Pump ${i}`, path: ['A'] }))
    expect(search_tree(build_hierarchy([], many), 'pump')).toHaveLength(50)
  })
})

describe('revealing a node', () => {
  it('opens its ancestors and pages far enough to show it', () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ uuid: `d${i}`, name: `Pump ${i}`, parent: 'ent' }))
    const roots = build_hierarchy(LEVELS.slice(0, 1), many)
    const path = find_path(roots, 'd150')
    expect(path.map(n => n.id)).toEqual(['ent'])
    const plan = reveal_plan(path, 'd150')
    expect(plan.open).toEqual(['ent'])
    const rows = tree_rows(roots, { is_open: id => plan.open.includes(id), limits: plan.limits })
    expect(rows.some(r => r.id === 'd150')).toBe(true)
  })

  it('finds a metric inside a device', () => {
    const roots = build_hierarchy(LEVELS, DEVICES)
    const id = search_tree(roots, 'speed')[0].id
    expect(find_path(roots, id).map(n => n.name)).toEqual(['Example Engineering', 'North works', 'Cell 9', 'CNC-05', 'Spindle'])
    expect(find_path(roots, 'nowhere')).toBe(null)
  })
})

describe('a component strip weighted by its device', () => {
  const H = 3600e3

  it('shades each cell by the component\'s share of the device\'s busiest bucket', () => {
    const mine = [[[0, 1, 10], [2 * H, 1, 40]]]
    const other = [[[0, 2, 60], [H, 2, 5]]]
    const cells = weighted_cells(mine, [...mine, ...other], { from: 0, to: 4 * H, step: H, width: 40, cell: 10 })
    // The device's busiest bucket is 70 samples, at 0.
    expect(cells.map(c => [c.x, +c.share.toFixed(3)])).toEqual([[0, 0.143], [20, 0.571]])
    expect(cells[1].colour).toBe('rgba(109,40,217,0.72)')
  })

  it('is darkest for a component that sends all of its device\'s data', () => {
    const mine = [[[0, 1, 3]]]
    const [c] = weighted_cells(mine, mine, { from: 0, to: H, step: H, width: 10, cell: 10 })
    expect(c.share).toBe(1)
    expect(c.colour).toBe('rgba(109,40,217,0.90)')
  })

  it('takes the busiest bucket in a cell, not the sum', () => {
    const mine = [[[0, 1, 4], [H / 2, 1, 4]]]
    const cells = weighted_cells(mine, mine, { from: 0, to: 2 * H, step: H / 2, width: 10, cell: 10 })
    expect(cells.map(c => c.share)).toEqual([1])
  })

  it('spreads a bucket wider than a cell over every cell it covers', () => {
    const mine = [[[0, 1, 1]]]
    const cells = weighted_cells(mine, mine, { from: 0, to: 2 * H, step: H, width: 40, cell: 10 })
    expect(cells.map(c => c.x)).toEqual([0, 10])
  })

  it('draws nothing without samples, metrics or width', () => {
    expect(weighted_cells([], [], { from: 0, to: 1, width: 10 })).toEqual([])
    expect(weighted_cells([[[0, 1, 0]]], [], { from: 0, to: 1, width: 10 })).toEqual([])
    expect(weighted_cells([[[0, 1, 1]]], [], { from: 0, to: 1, width: 0 })).toEqual([])
  })

  it('offsets cells by the start of the track in view', () => {
    expect(weighted_cells([[[0, 1, 1]]], [], { from: 0, to: 10, x: 100, width: 10, cell: 10 })[0].x).toBe(100)
  })
})

describe('device groups', () => {
  it('spans an open device and the rows under it', () => {
    const roots = build_hierarchy(LEVELS, DEVICES)
    const rows = tree_rows(roots, { is_open: open_all })
    const g = device_groups(rows)
    const cnc = rows.findIndex(r => r.name === 'CNC-05')
    expect(g).toEqual([{ id: DEV1, first: cnc, end: cnc + 5 }])
  })
})

describe('text states', () => {
  it('holds each value until the next, and the last until the end', () => {
    const b = state_bands([[0, 'Idle'], [40, 'Run'], [70, 'Idle']], { from: 0, to: 100, end: 90, width: 100 })
    expect(b.map(x => [x.x, x.w, x.label])).toEqual([[0, 40, 'Idle'], [40, 30, 'Run'], [70, 20, 'Idle']])
  })

  it('starts with the value held before the view', () => {
    const b = state_bands([[-50, 'Run'], [20, 'Stop']], { from: 0, to: 100, width: 100 })
    expect(b.map(x => [x.x, x.label])).toEqual([[0, 'Run'], [20, 'Stop']])
  })

  it('joins a repeated value into one band', () => {
    const b = state_bands([[0, 'A'], [10, 'A'], [20, 'B']], { from: 0, to: 30, width: 30 })
    expect(b.map(x => [x.w, x.label])).toEqual([[20, 'A'], [10, 'B']])
  })

  it('keeps one colour per value', () => {
    expect(state_colour('Run')).toBe(state_colour('Run'))
    expect(state_bands([], { from: 0, to: 1, width: 1 })).toEqual([])
  })
})

describe('merge_latest', () => {
  const at = s => `2026-12-03T10:00:${s}Z`

  it('adds stream items and keeps the map when nothing changes', () => {
    const empty = new Map()
    expect(merge_latest(empty, [])).toBe(empty)
    const next = merge_latest(empty, [{ elementId: 'a', value: 1, quality: 'Good', timestamp: at('01') }])
    expect(next.get('a')).toEqual({ value: 1, quality: 'Good', timestamp: at('01') })
    expect(empty.size).toBe(0)
  })

  it('does not let an older read replace a newer streamed value', () => {
    const now = new Map([['a', { value: 2, quality: 'Good', timestamp: at('05') }]])
    expect(merge_latest(now, [{ elementId: 'a', value: 1, timestamp: at('01') }])).toBe(now)
    expect(merge_latest(now, [{ elementId: 'a', value: 3, timestamp: at('06') }]).get('a').value).toBe(3)
  })

  it('replaces a missing value with any value', () => {
    const now = new Map([['a', null]])
    expect(merge_latest(now, [{ elementId: 'a', value: 1, timestamp: at('01') }]).get('a').value).toBe(1)
  })
})

describe('rows_devices', () => {
  const dev = (u) => ({ kind: 'device', id: u, device: u })
  const level = { kind: 'level', id: 'L', children: [dev('d1'), { kind: 'level', id: 'L2', children: [dev('d2')] }] }
  const rows = [
    { kind: 'level', node: level },
    { kind: 'device', device: 'd3', node: dev('d3') },
    { kind: 'metric', device: 'd3', node: { kind: 'metric' } },
    { kind: 'more', hidden: 4 },
    { kind: 'component', device: 'd4', node: { kind: 'component' } },
  ]

  it('takes every device under a level, and the device of other rows, once each', () => {
    expect(rows_devices(rows, 0, 4)).toEqual(['d1', 'd2', 'd3', 'd4'])
  })

  it('works dragged upwards and stops at the cap', () => {
    expect(rows_devices(rows, 4, 1)).toEqual(['d3', 'd4'])
    expect(rows_devices(rows, 0, 4, 2)).toEqual(['d1', 'd2'])
  })
})

describe('fmt_mean', () => {
  it('rounds a worked-out mean to six figures and leaves whole numbers alone', () => {
    expect(fmt_mean(50.15066596781413)).toBe('50.1507')
    expect(fmt_mean(240)).toBe('240')
    expect(fmt_mean(null)).toBe(fmt_value(null))
  })
})

describe('loading placeholders', () => {
    it('finds the stretches a cache has never fetched for a device', async () => {
        const { StripCache } = await import('../src/lib/datasets/series.js')
        const H = 3600 * 1000
        const c = new StripCache({ every: '5m' })
        c.put(['a'], 2 * H, 4 * H, { asOf: 10 * H, devices: { a: { count: [] } } })
        expect(c.unloaded('a', 0, 6 * H, 10 * H)).toEqual([[0, 2 * H], [4 * H, 6 * H]])
        expect(c.unloaded('a', 2 * H, 4 * H, 10 * H)).toEqual([])
        expect(c.unloaded('b', 0, 2 * H, H)).toEqual([[0, H]])
    })

    it('takes spans away from spans', async () => {
        const { spans_less, merge_spans } = await import('../src/lib/datasets/series.js')
        expect(spans_less([[0, 10]], [[2, 4], [6, 12]])).toEqual([[0, 2], [4, 6]])
        expect(merge_spans([[5, 8], [0, 3], [2, 6]])).toEqual([[0, 8]])
    })
})

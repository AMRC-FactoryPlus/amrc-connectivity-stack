/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/**
 * The device picker's list, from i3X. i3X shows each person only the
 * devices they may read, each under its deepest ISA-95 level, so the
 * list and each device's path come from the levels and has-children.
 */

import { describe, it, expect } from 'vitest'

import {
  devices_from_tree, device_tree, tree_rows, nest_rows, merge_device_index, path_label, NO_PATH,
  has_origin_map, needs_device_objects, origin_map_from_i3x, with_device_objects,
} from '../src/lib/datasets/i3x-devices.js'
import { object_children } from '../src/lib/datasets/tree.js'
import { i3x_id, i3x_leaf_id } from '../src/lib/datasets/series.js'

const DEV1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const DEV2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const DEV3 = 'aaaaaaaa-0000-4000-8000-000000000003'

/* An enterprise with two sites; one area under the first. */
const LEVELS = [
  { elementId: 'ent', displayName: 'Works', parentId: '/', typeElementId: 'isa95-level' },
  { elementId: 'north', displayName: 'North site', parentId: 'ent', typeElementId: 'isa95-level' },
  { elementId: 'south', displayName: 'South site', parentId: 'ent', typeElementId: 'isa95-level' },
  { elementId: 'hall', displayName: 'Hall 1', parentId: 'north', typeElementId: 'isa95-level' },
]

const LEVEL_TYPE = { typeElementId: 'isa95-level' }

/* has-children for every level: levels and devices mixed. */
const RELATED = [
  { success: true, elementId: 'ent', result: [
    { elementId: 'north', displayName: 'North site', parentId: 'ent', ...LEVEL_TYPE },
    { elementId: 'south', displayName: 'South site', parentId: 'ent', ...LEVEL_TYPE },
  ] },
  { success: true, elementId: 'north', result: [
    { elementId: 'hall', displayName: 'Hall 1', parentId: 'north', ...LEVEL_TYPE },
  ] },
  { success: true, elementId: 'hall', result: [
    { elementId: DEV2, displayName: 'Spindle', parentId: 'hall', typeElementId: 'schema-1' },
    { elementId: DEV1, displayName: 'Meter', parentId: 'hall', typeElementId: 'schema-2' },
  ] },
  { success: true, elementId: 'south', result: [
    { elementId: DEV3, displayName: 'Chiller', parentId: 'south', typeElementId: 'schema-1' },
  ] },
]

describe('devices_from_tree', () => {
  it('finds the devices under the levels, with their paths', () => {
    expect(devices_from_tree(LEVELS, RELATED)).toEqual([
      { uuid: DEV1, name: 'Meter', path: ['Works', 'North site', 'Hall 1'], parent: 'hall' },
      { uuid: DEV2, name: 'Spindle', path: ['Works', 'North site', 'Hall 1'], parent: 'hall' },
      { uuid: DEV3, name: 'Chiller', path: ['Works', 'South site'], parent: 'south' },
    ])
  })

  it('skips failed lookups and lists a device once', () => {
    const related = [
      ...RELATED,
      { success: false, elementId: 'gone', responseDetail: { status: 404 } },
      { success: true, elementId: 'south', result: [{ elementId: DEV3, displayName: 'Chiller' }] },
    ]
    expect(devices_from_tree(LEVELS, related).map(d => d.uuid)).toEqual([DEV1, DEV2, DEV3])
  })

  it('ignores answers for objects that are not levels', () => {
    const related = [{ success: true, elementId: DEV1, result: [{ elementId: 'leaf', displayName: 'Load' }] }]
    expect(devices_from_tree(LEVELS, related)).toEqual([])
  })

  it('names a device by its UUID when i3X gives no name', () => {
    const related = [{ success: true, elementId: 'south', result: [{ elementId: DEV3 }] }]
    expect(devices_from_tree(LEVELS, related)[0].name).toBe('aaaaaaaa')
  })

  it('stops at a loop in the levels', () => {
    const levels = [
      { elementId: 'a', displayName: 'A', parentId: 'b' },
      { elementId: 'b', displayName: 'B', parentId: 'a' },
    ]
    const related = [{ success: true, elementId: 'a', result: [{ elementId: DEV1, displayName: 'Meter' }] }]
    expect(devices_from_tree(levels, related)[0].path).toEqual(['B', 'A'])
  })

  it('handles nothing', () => {
    expect(devices_from_tree(null, null)).toEqual([])
    expect(devices_from_tree([], [])).toEqual([])
  })
})

describe('device_tree', () => {
  const D = (uuid, name, path) => ({ uuid, name, path })
  const tree = device_tree([
    D('t2', 'Torque 2', ['Works', 'North site', 'Hall 1']),
    D('t1', 'Torque 1', ['Works', 'North site', 'Hall 1']),
    D('m', 'Meter', ['Works']),
    D('l', 'Lathe', ['Works', 'South site']),
    D('r', 'Rig', []),
  ])

  it('nests levels by path, sorted by name, with unplaced devices last', () => {
    expect(tree.map(n => n.name)).toEqual(['Works', NO_PATH])
    expect(tree[0].nodes.map(n => n.name)).toEqual(['North site', 'South site'])
    expect(tree[0].nodes[0].nodes[0].devices.map(d => d.name)).toEqual(['Torque 1', 'Torque 2'])
    expect(tree[1].unplaced).toBe(true)
  })

  it('lists every device at or below each level', () => {
    expect(tree[0].all.sort()).toEqual(['l', 'm', 't1', 't2'])
    expect(tree[0].nodes[0].all.sort()).toEqual(['t1', 't2'])
  })

  it('keeps two levels with the same name apart when their parents differ', () => {
    const t = device_tree([D('a', 'A', ['Works', 'North site', 'Machining']), D('b', 'B', ['Works', 'South site', 'Machining'])])
    const [north, south] = t[0].nodes
    expect(north.nodes[0].key).not.toBe(south.nodes[0].key)
    expect(north.nodes[0].all).toEqual(['a'])
  })

  it('is empty with no devices', () => {
    expect(device_tree([])).toEqual([])
  })
})

describe('tree_rows', () => {
  const D = (uuid, name, path) => ({ uuid, name, path })
  const tree = device_tree([
    D('t1', 'Torque 1', ['Works', 'North site']),
    D('m', 'Meter', ['Works']),
    D('l', 'Lathe', ['Works', 'South site']),
  ])
  const label = r => r.node ? `${'  '.repeat(r.depth)}[${r.node.name}]` : `${'  '.repeat(r.depth)}${r.device.name}`

  it('shows only the closed top level by default', () => {
    expect(tree_rows(tree).map(label)).toEqual(['[Works]'])
  })

  it('lists an open level\'s levels before its devices', () => {
    const open = new Set([tree[0].key, tree[0].nodes[0].key])
    expect(tree_rows(tree, { is_open: k => open.has(k) }).map(label))
      .toEqual(['[Works]', '  [North site]', '    Torque 1', '  [South site]', '  Meter'])
  })

  it('while searching, opens every level with a match and hides the rest', () => {
    const rows = tree_rows(tree, { match: d => d.name.startsWith('Torque') })
    expect(rows.map(label)).toEqual(['[Works]', '  [North site]', '    Torque 1'])
    expect(rows[0].uuids).toEqual(['t1'])
  })

  it('counts every device under a level when not searching', () => {
    expect(tree_rows(tree)[0].uuids.sort()).toEqual(['l', 'm', 't1'])
  })

  it('shows nothing when no device matches', () => {
    expect(tree_rows(tree, { match: () => false })).toEqual([])
  })
})

describe('nest_rows', () => {
  const D = (uuid, name, path) => ({ uuid, name, path })
  const tree = device_tree([
    D('t1', 'Torque 1', ['Works', 'North site']),
    D('m', 'Meter', ['Works']),
    D('l', 'Lathe', ['Works', 'South site']),
    D('r', 'Rig', []),
  ])
  const all = new Set([tree[0].key, ...tree[0].nodes.map(n => n.key), tree[1].key])
  const shape = items => items.map(i => i.row.node ? { [i.row.node.name]: shape(i.children) } : i.row.device.name)

  it('puts each row inside the level above it', () => {
    expect(shape(nest_rows(tree_rows(tree, { is_open: k => all.has(k) })))).toEqual([
      { Works: [{ 'North site': ['Torque 1'] }, { 'South site': ['Lathe'] }, 'Meter'] },
      { [NO_PATH]: ['Rig'] },
    ])
  })

  it('keeps a closed level empty', () => {
    expect(shape(nest_rows(tree_rows(tree)))).toEqual([{ Works: [] }, { [NO_PATH]: [] }])
  })
})

describe('path_label', () => {
  it('joins a path, or names a device with none', () => {
    expect(path_label(['Works', 'Hall 1'])).toBe('Works / Hall 1')
    expect(path_label(null)).toBe(NO_PATH)
  })
})

describe('merge_device_index', () => {
  it('adds ConfigDB details to i3X devices, and keeps ConfigDB-only ones', () => {
    const i3x = [{ uuid: DEV1, name: 'Meter', path: ['Works'], parent: 'ent' }]
    const configdb = [
      { uuid: DEV1, name: 'Meter (cdb)', sparkplug: 'Meter_1', metrics: [{ path: 'Load' }] },
      { uuid: DEV2, name: 'Spindle', sparkplug: 'Spindle_1', metrics: [] },
    ]
    const status = { [DEV2]: { online: true } }
    const out = merge_device_index(i3x, configdb, status)
    expect(out.map(d => [d.uuid, d.name, d.path, d.in_i3x])).toEqual([
      [DEV1, 'Meter', ['Works'], true],
      [DEV2, 'Spindle', [], false],
    ])
    expect(out[0].sparkplug).toBe('Meter_1')
    expect(out[1].status).toEqual({ online: true })
  })

  it('leaves the metric list unknown for a device only i3X shows', () => {
    const out = merge_device_index([{ uuid: DEV3, name: 'Chiller', path: ['Works'] }], [], {})
    expect(out[0].metrics).toBeNull()
  })
})

/* A device the person may see in i3X but whose ConfigDB entry they
 * cannot read: its origin map comes back from i3X and Data Access. */
describe('origin maps rebuilt from i3X', () => {
  const INST = 'bbbbbbbb-0000-4000-8000-000000000001'
  // One component with its own Instance_UUID, one plain folder, and a
  // metric that is not recorded.
  const ORIGIN = {
    Schema_UUID: 'cccccccc-0000-4000-8000-000000000001',
    Instance_UUID: DEV1,
    Spindle: {
      Schema_UUID: 'cccccccc-0000-4000-8000-000000000002',
      Instance_UUID: INST,
      Speed: { Sparkplug_Type: 'Double', Eng_Unit: 'rpm', Record_To_Historian: true, Address: 'ns=2;s=Speed' },
      Running: { Sparkplug_Type: 'Boolean', Record_To_Historian: true },
    },
    Status: {
      Mode: { Sparkplug_Type: 'String', Record_To_Historian: true, Documentation: 'Machine mode' },
      Debug: { Sparkplug_Type: 'UInt32', Record_To_Historian: false },
    },
  }

  /* What i3X lists under the device: each object and metric, with the
   * IDs i3X gives them from the origin map. */
  function i3x_objects (node, parent) {
    const out = []
    for (const [key, value] of Object.entries(node)) {
      if (value == null || typeof value !== 'object') continue
      const id = i3x_id(value, parent, key)
      const typed = typeof value.Sparkplug_Type === 'string'
      out.push({ elementId: id, displayName: key, parentId: parent, isComposition: !typed })
      if (!typed) out.push(...i3x_objects(value, id))
    }
    return out
  }
  const OBJECTS = i3x_objects(ORIGIN, DEV1)
  // What Data Access lists: the recorded metrics only.
  const METRICS = [
    { instance: INST, metric: 'Speed', path: 'Spindle/Speed', type: 'Double', unit: 'rpm' },
    { instance: INST, metric: 'Running', path: 'Spindle/Running', type: 'Boolean' },
    { instance: DEV1, metric: 'Status/Mode', path: 'Status/Mode', type: 'String', documentation: 'Machine mode' },
  ]
  const shape = kids => kids.map(k => ({
    id: k.id, kind: k.kind, name: k.name, path: k.path,
    ...(k.kind === 'metric' ? { type: k.type, unit: k.unit, recorded: k.recorded } : { children: shape(k.children) }),
  }))

  it('gives the tree the same objects, IDs and types as the ConfigDB origin map', () => {
    const rebuilt = origin_map_from_i3x(DEV1, OBJECTS, METRICS)
    const want = shape(object_children(ORIGIN, DEV1))
    // Data Access does not list the unrecorded metric, so its type is unknown.
    want[1].children[1].type = ''
    expect(shape(object_children(rebuilt, DEV1))).toEqual(want)
    expect(i3x_leaf_id(rebuilt, DEV1, 'Spindle/Speed')).toBe(i3x_leaf_id(ORIGIN, DEV1, 'Spindle/Speed'))
    expect(i3x_leaf_id(rebuilt, DEV1, 'Status/Mode')).toBe(i3x_leaf_id(ORIGIN, DEV1, 'Status/Mode'))
  })

  it('keeps no connection details', () => {
    const rebuilt = origin_map_from_i3x(DEV1, OBJECTS, METRICS)
    expect(rebuilt.Spindle.Speed).toEqual({
      Instance_UUID: i3x_leaf_id(ORIGIN, DEV1, 'Spindle/Speed'), Sparkplug_Type: 'Double', Record_To_Historian: true, Eng_Unit: 'rpm',
    })
  })

  it('lists every metric as not recorded when Data Access gives no types', () => {
    const kids = object_children(origin_map_from_i3x(DEV1, OBJECTS, []), DEV1)
    expect(kids.flatMap(k => k.children).every(m => m.recorded === false)).toBe(true)
  })

  it('drops components with nothing under them, and objects that loop', () => {
    const objects = [
      { elementId: 'empty', displayName: 'Empty', parentId: DEV1, isComposition: true },
      { elementId: 'loop', displayName: 'Loop', parentId: DEV1, isComposition: true },
      { elementId: DEV1, displayName: 'Back', parentId: 'loop', isComposition: true },
    ]
    expect(origin_map_from_i3x(DEV1, objects, [])).toEqual({})
  })

  it('keeps a metric named like a metadata key, as i3X lists it', () => {
    const objects = [
      { elementId: 'sensor', displayName: 'Sensor', parentId: DEV1, isComposition: true },
      { elementId: 'value', displayName: 'Value', parentId: 'sensor', isComposition: false },
    ]
    const rebuilt = origin_map_from_i3x(DEV1, objects, [{ path: 'Sensor/Value', type: 'FloatLE', unit: 'mm' }])
    expect(with_device_objects([{ uuid: DEV1, in_i3x: true, originMap: null }], { [DEV1]: rebuilt })[0].metrics)
      .toEqual([{ path: 'Sensor/Value', name: 'Value', type: 'FloatLE', unit: 'mm' }])
  })

  it('needs objects only for an i3X device with no readable origin map', () => {
    expect(needs_device_objects({ in_i3x: true, originMap: null })).toBe(true)
    expect(needs_device_objects({ in_i3x: true, originMap: {} })).toBe(true)
    expect(needs_device_objects({ in_i3x: true, originMap: { Instance_UUID: DEV1 } })).toBe(true)
    expect(needs_device_objects({ in_i3x: true, originMap: ORIGIN })).toBe(false)
    expect(needs_device_objects({ in_i3x: false, originMap: null })).toBe(false)
    expect(has_origin_map(ORIGIN)).toBe(true)
  })

  it('fills in the device index without replacing a ConfigDB origin map', () => {
    const rebuilt = origin_map_from_i3x(DEV1, OBJECTS, METRICS)
    const devices = merge_device_index(
      [{ uuid: DEV1, name: 'Lathe', path: ['Works'] }, { uuid: DEV2, name: 'Meter', path: ['Works'] }],
      [{ uuid: DEV2, name: 'Meter', originMap: ORIGIN }], {})
    const out = with_device_objects(devices, { [DEV1]: rebuilt, [DEV2]: {} })
    const by = Object.fromEntries(out.map(d => [d.uuid, d]))
    expect(by[DEV1].originMap).toBe(rebuilt)
    expect(by[DEV1].metrics.map(m => m.path)).toEqual(['Spindle/Speed', 'Spindle/Running', 'Status/Mode'])
    expect(by[DEV2].originMap).toBe(ORIGIN)
    expect(with_device_objects(devices, {})).toBe(devices)
  })
})

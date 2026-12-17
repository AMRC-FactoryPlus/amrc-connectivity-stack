/*
 * ACS Admin
 * Lint of the Edge Agent showcase demo against the Manager's own
 * connection functions
 * Copyright 2026 University of Sheffield
 *
 * The demo's Cell 4 lives in acs-edge/tests/rig/demo/cell4.json. These
 * checks run the steps of its walkthrough that only the Manager decides
 * (B7, B8, B9 and F2 in the demo design) through the functions the
 * Manager calls, on Device Information built as the demo loader builds
 * it. A change to cell4.json or to those functions that would change
 * what the presenter sees fails here.
 */

import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'

/* The CSV composable imports only ISA95_HIERARCHY_KEY from the store,
 * which drags in the whole store stack. */
vi.mock('@/store/useISA95Store.js', () => ({
  ISA95_HIERARCHY_KEY: 'ISA95_Hierarchy',
}))

import {
  addConnectionPatch, connectionIsNewToNode, connectionUsers, connectionUsersText,
  deviceConnectionNames, metricConnectionState, metricCounts, moveMetrics,
  resolveCsvConnections,
} from '@/lib/device-connections.js'
import { applyCsvToModel, generateCsv, parseCsv } from '@/composables/useOriginMapCsv.js'

import spec from '../../acs-edge/tests/rig/demo/cell4.json'
import {
  demo_ids, device_information, find_device, schema_body, with_edit,
} from '../../acs-edge/tests/rig/demo/cell4.ts'

const CSV_FILE = new URL('../../acs-edge/tests/rig/demo/robot-bad-connection.csv', import.meta.url)

const ids = demo_ids(spec)
const CELL_NODE = ids.agents.Demo_Cell4_Edge
const conn = name => ids.connections[name]
const PLC = conn('Cell4-PLC')
const PLC_B = conn('Cell4-PLC-B')

/* A device store entry, as the Manager holds it. */
function store_entry (s, name) {
  const own = demo_ids(s)
  return {
    uuid: own.devices[name],
    name,
    deviceInformation: device_information(find_device(s, name), own, 'loaded'),
  }
}

const loaded_devices = () => spec.devices.map(d => store_entry(spec, d.name))
const by_name = (devices, name) => devices.find(d => d.name === name)

/* Apply a merge patch one level deep, as Device Information is
 * patched. */
function patch_info (dev, patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete dev.deviceInformation[k]
    else dev.deviceInformation[k] = v
  }
}

/* The device's connections as the origin map editor offers them, first
 * connection first. */
const connection_choices = info =>
  [info.connection, ...(info.connections ?? [])].map(uuid => ({
    uuid,
    name: spec.connections.find(c => conn(c.name) === uuid)?.name ?? uuid,
  }))

/* The CSV the Manager downloads for the loaded Robot_R1, with the
 * Gripper/Closed row naming a connection the device does not have. That
 * row has no quoted cell, so splitting it on commas is safe. */
function robot_bad_csv () {
  const robot = store_entry(spec, 'Robot_R1').deviceInformation
  const schema = schema_body(find_device(spec, 'Robot_R1'), ids.schemas.Demo_Six_Axis_Robot)
  const csv = generateCsv(robot.originMap, schema, 'Demo_Six_Axis_Robot', connection_choices(robot))
  const lines = csv.split('\r\n')
  const at = lines.findIndex(l => l.startsWith('Gripper/Closed,'))
  if (lines[at].includes('"')) throw new Error('The Gripper/Closed row has a quoted cell')
  const cells = lines[at].split(',')
  cells[3] = 'R1-Ctrl'
  lines[at] = cells.join(',')
  return lines.join('\r\n')
}

/* The state after B7: CNC_M1 lists Cell4-PLC and reads
 * Cell/Guard_Closed through it. */
function after_b7 () {
  const devices = loaded_devices()
  const cnc = by_name(devices, 'CNC_M1')
  patch_info(cnc, addConnectionPatch(cnc.deviceInformation, PLC))
  cnc.deviceInformation.originMap.Cell = {
    Guard_Closed: {
      Sparkplug_Type: 'Boolean', Method: 'GET', Record_To_Historian: true,
      Address: 'cell4/plc/state', Path: '$.guard_closed', Connection: PLC,
    },
  }
  return devices
}

describe('B7: adding an existing connection to CNC_M1', () => {
  it('needs no pod restart for Cell4-PLC and one for Cell4-PLC-B', () => {
    const devices = loaded_devices()
    expect(connectionIsNewToNode(PLC, devices, CELL_NODE)).toBe(false)
    expect(connectionIsNewToNode(PLC_B, devices, CELL_NODE)).toBe(true)
  })

  it('adds Cell4-PLC after the device\'s own connections and keeps M1-Controller required', () => {
    const cnc = by_name(loaded_devices(), 'CNC_M1')
    expect(addConnectionPatch(cnc.deviceInformation, PLC)).toEqual({
      connection: conn('M1-Controller'),
      connections: [conn('M1-Sensors'), PLC],
      requiredConnections: [conn('M1-Controller')],
    })
  })

  it('makes no patch for a connection the device already has', () => {
    const robot = by_name(loaded_devices(), 'Robot_R1')
    expect(addConnectionPatch(robot.deviceInformation, PLC)).toBeNull()
  })
})

describe('B8: deleting Cell4-PLC after B7', () => {
  it('names Robot_R1, CNC_M1 and Safety_PLC in the refusal', () => {
    const users = connectionUsers(PLC, after_b7())
    expect(users.map(u => u.name)).toEqual(['Robot_R1', 'CNC_M1', 'Safety_PLC'])
    expect(connectionUsersText(users)).toBe('This connection is used by '
      + 'Robot_R1 (1 metric), CNC_M1 (1 metric), Safety_PLC (4 metrics). '
      + 'Move or remove those devices\' use of it first.')
  })

  it('shows the injected connection as its UUID, with no metric reading through it', () => {
    const s = with_edit(spec, 'B8 missing connection')
    const dead = s.edits['B8 missing connection'].connections[0]
    const safety = store_entry(s, 'Safety_PLC').deviceInformation
    expect(deviceConnectionNames(safety, spec.connections.map(c => ({ uuid: conn(c.name), name: c.name }))))
      .toEqual(['Cell4-PLC', dead])
    expect(metricCounts(safety).get(dead)).toBeUndefined()
    expect(metricConnectionState(safety, safety.originMap.Safety.Guard_Closed))
      .toEqual({ uuid: PLC, missing: false })
  })
})

describe('B9: the Robot_R1 CSV', () => {
  const robot = store_entry(spec, 'Robot_R1').deviceInformation
  const choices = connection_choices(robot)
  const text = fs.readFileSync(CSV_FILE, 'utf8')

  it('is the Manager\'s download for the loaded Robot_R1 with one cell changed', () => {
    /* If cell4.json changes, write this file again from robot_bad_csv().
     * The download ends its lines in CRLF and git checks the file out
     * with LF, so compare the lines. */
    const lines = s => s.replace(/\r\n/g, '\n')
    expect(lines(text)).toBe(lines(robot_bad_csv()))
  })

  it('has the Connection and Preferred columns on download', () => {
    const { rows } = parseCsv(text, [])
    const guard = rows.find(r => r.tagPath === 'Cell/Guard_Closed').fields
    expect(guard.Connection).toBe('Cell4-PLC')
    const j1 = rows.find(r => r.tagPath === 'Axes/1/Position_rad').fields
    expect(j1).toMatchObject({
      Connection: '', Address: 'ns=2;s=R1.J1.Pos',
      Preferred_Connection: 'R1-Stream', Preferred_Address: 'cell4/r1/joints', Preferred_Path: '$.q[0]',
    })
  })

  it('reports the Gripper/Closed row and leaves it out', () => {
    const { rows: parsed } = parseCsv(text, [])
    const { rows, problems } = resolveCsvConnections(parsed, choices)
    expect(problems.map(p => p.message))
      .toEqual(['Gripper/Closed: the device has no connection called R1-Ctrl'])
    expect(rows).toHaveLength(parsed.length - 1)
    expect(rows.map(r => r.tagPath)).not.toContain('Gripper/Closed')
  })

  it('leaves the rest of the origin map as it was when applied', () => {
    const { rows } = resolveCsvConnections(parseCsv(text, []).rows, choices)
    const schema = schema_body(find_device(spec, 'Robot_R1'), ids.schemas.Demo_Six_Axis_Robot)
    const model = structuredClone(robot.originMap)
    const res = applyCsvToModel(rows, model, schema)
    expect(res).toMatchObject({ skipped: 0, ignored: 0, placeholders: 0 })
    expect(model).toEqual(robot.originMap)
  })
})

describe('F2: moving the metrics from Cell4-PLC to Cell4-PLC-B', () => {
  /* The state after F1, which runs after B7: Safety_PLC lists
   * Cell4-PLC-B. */
  function after_f1 () {
    const devices = after_b7()
    const safety = by_name(devices, 'Safety_PLC')
    const patch = addConnectionPatch(safety.deviceInformation, PLC_B)
    expect(patch).toEqual({ connection: PLC, connections: [PLC_B], requiredConnections: null })
    patch_info(safety, patch)
    return devices
  }

  /* Move metrics as the device page saves it: the moved origin map and
   * the connection keys in one patch. */
  function move (dev) {
    const map = structuredClone(dev.deviceInformation.originMap)
    const res = moveMetrics(map, dev.deviceInformation, PLC, PLC_B)
    patch_info(dev, { ...res.keys, originMap: map })
    return res
  }

  it('makes Cell4-PLC-B new to the node only until F1', () => {
    expect(connectionIsNewToNode(PLC_B, loaded_devices(), CELL_NODE)).toBe(true)
    expect(connectionIsNewToNode(PLC_B, after_f1(), CELL_NODE)).toBe(false)
  })

  it('leaves Safety_PLC with Cell4-PLC-B as its only connection', () => {
    const safety = by_name(after_f1(), 'Safety_PLC')
    const { moved, keys, rules } = move(safety)
    expect(moved).toBe(4)
    expect(rules).toBe(0)
    expect(keys).toEqual({ connection: PLC_B, connections: null, requiredConnections: null })
    const info = safety.deviceInformation
    expect(info.connection).toBe(PLC_B)
    expect(info).not.toHaveProperty('connections')
    expect(info).not.toHaveProperty('requiredConnections')
    /* Every metric is on the first connection, so none names one. */
    expect(JSON.stringify(info.originMap)).not.toContain('"Connection"')
    expect(info.originMap.Safety.Guard_Closed.Address).toBe('cell4/plc/state')
  })

  it('puts Cell4-PLC-B in Cell4-PLC\'s place on Robot_R1', () => {
    const robot = by_name(after_f1(), 'Robot_R1')
    const before = structuredClone(robot.deviceInformation.originMap)
    const { moved, keys } = move(robot)
    expect(moved).toBe(1)
    expect(keys).toEqual({
      connection: conn('R1-Controller'),
      connections: [PLC_B, conn('R1-Stream')],
      requiredConnections: null,
    })
    const om = robot.deviceInformation.originMap
    expect(om.Cell.Guard_Closed).toEqual({ ...before.Cell.Guard_Closed, Connection: PLC_B })
    expect(om.Gripper.Closed.Preferred_Connection).toBe(conn('R1-Stream'))
    expect(om.Axes).toEqual(before.Axes)
  })

  it('leaves CNC_M1 on Cell4-PLC after both moves', () => {
    const devices = after_f1()
    move(by_name(devices, 'Safety_PLC'))
    move(by_name(devices, 'Robot_R1'))
    expect(connectionUsers(PLC, devices).map(u => u.name)).toEqual(['CNC_M1'])
    expect(connectionUsers(PLC_B, devices).map(u => u.name)).toEqual(['Robot_R1', 'Safety_PLC'])
  })
})

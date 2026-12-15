/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The Manager's side of preferred sources: a metric's preferred source
 * in the metric form, the connection dialog's timeout, the device
 * page's uses and pause switch, the CSV columns, Edge Scout, the
 * warnings of a save and the rule revision. See section 11 of
 * docs/design/2026-12-10-preferred-source-design.md.
 */

import { describe, it, expect, vi } from 'vitest'

vi.mock('@/store/useISA95Store.js', () => ({
  ISA95_HIERARCHY_KEY: 'ISA95_Hierarchy',
}))

import {
  connectionUsers, connectionUsersText, metricCounts, moveMetrics, pausedPatch,
  preferredCounts, preferredMarker, preferredOnlyConnections, preferredTimeoutValue,
  removeConnectionPatch, resolveCsvConnections, savedPreferredTimeout,
} from '@/lib/device-connections.js'
import {
  addPreferred, hasPreferred, preferredStart, removePreferred, setPreferredConnection,
} from '@/lib/preferred-source.js'
import { agentPreferredState, deviceSpec, setMetricMode } from '@/lib/derived-rules.js'
import { preferredWarnings } from '@/lib/edge-agent-save.js'
import { applyCsvToModel, generateCsv, parseCsv } from '@/composables/useOriginMapCsv.js'
import { build_index, bulk_rows, has_source, mapped_but_missing, usage } from '@/lib/scout/model.js'
import { check_preferred_timeout } from '@amrc-factoryplus/service-client'

const C1 = '1a2b3c4d-0000-4000-8000-000000000001'
const C2 = '2a2b3c4d-0000-4000-8000-000000000002'
const C3 = '3a2b3c4d-0000-4000-8000-000000000003'

const metric = extra => ({ Sparkplug_Type: 'Double', Record_To_Historian: true, ...extra })
const pref = (conn, address, path) => ({
  Preferred_Connection: conn, Preferred_Address: address,
  ...(path === undefined ? {} : { Preferred_Path: path }),
})

/* A device that reads through C1 and has preferred sources on C2. */
const info = () => ({
  connection: C1,
  connections: [C2],
  originMap: {
    Angle: metric({ Address: 'j1', ...pref(C2, 'robot/joints', '$.j1') }),
    Speed: metric({ Address: 's', ...pref(C2, 'robot/speed') }),
    Count: metric({ Address: 'c' }),
  },
})

describe('the metric form', () => {
  it('starts a preferred source on a connection the metric does not read through', () => {
    expect(preferredStart([C1, C2], C1)).toBe(C2)
    expect(preferredStart([C1], C1)).toBe(C1)
    const m = metric({ Address: 'j1' })
    expect(hasPreferred(m)).toBe(false)
    addPreferred(m, C2)
    expect(m).toMatchObject({ Preferred_Connection: C2, Preferred_Address: '', Preferred_Path: '' })
    expect(hasPreferred(m)).toBe(true)
  })

  it('has no path field for a driver that takes none', () => {
    const m = addPreferred(metric({ Address: 'j1' }), C2, { hidePath: true })
    expect(m.Preferred_Path).toBeNull()
  })

  it('clears the address and path when the connection changes', () => {
    const m = metric({ Address: 'j1', ...pref(C2, 'a', '$.b') })
    setPreferredConnection(m, C2)
    expect(m.Preferred_Address).toBe('a')
    setPreferredConnection(m, C1)
    expect(m).toMatchObject({ Preferred_Connection: C1, Preferred_Address: '', Preferred_Path: '' })
  })

  it('sends explicit nulls on Remove, so the merge patch takes the keys away', () => {
    const m = removePreferred(metric({ Address: 'j1', ...pref(C2, 'a', '$.b') }))
    expect(m).toMatchObject({ Preferred_Connection: null, Preferred_Address: null, Preferred_Path: null })
    expect(hasPreferred(m)).toBe(false)
  })

  it('removes the preferred source when the metric gets a rule or a static value', () => {
    for (const mode of ['derived', 'static']) {
      const m = setMetricMode(metric({ Address: 'j1', ...pref(C2, 'a', '$.b') }), mode)
      expect(m).toMatchObject({ Preferred_Connection: null, Preferred_Address: null, Preferred_Path: null })
    }
    const read = setMetricMode(metric({ Value: '1', Address: null }), 'read')
    expect('Preferred_Connection' in read).toBe(false)
  })
})

describe('the connection dialog', () => {
  it('saves the timeout only when it is not 1000', () => {
    expect(savedPreferredTimeout('1000')).toBeUndefined()
    expect(savedPreferredTimeout('')).toBeUndefined()
    expect(savedPreferredTimeout(2500)).toBe(2500)
    expect(savedPreferredTimeout('250')).toBe(250)
  })

  it('checks the timeout as the shared library does', () => {
    expect(check_preferred_timeout(preferredTimeoutValue(''))).toBeNull()
    expect(check_preferred_timeout(preferredTimeoutValue('100'))).toBeNull()
    expect(check_preferred_timeout(preferredTimeoutValue('99'))).toMatch(/100/)
    expect(check_preferred_timeout(preferredTimeoutValue('60001'))).toMatch(/60000/)
    expect(check_preferred_timeout(preferredTimeoutValue('1.5'))).not.toBeNull()
  })
})

describe('the device page', () => {
  it('counts ordinary and preferred uses separately', () => {
    expect(Object.fromEntries(metricCounts(info()))).toEqual({ [C1]: 3 })
    expect(Object.fromEntries(preferredCounts(info()))).toEqual({ [C2]: 2 })
    expect(preferredOnlyConnections(info())).toEqual([C2])
  })

  it('offers no Remove for a connection with preferred uses', () => {
    expect(removeConnectionPatch(info(), C2).error).toMatch(/2 metrics have a preferred source/)
  })

  it('removes a connection from the paused list as it leaves the device', () => {
    const i = { ...info(), originMap: { A: metric({ Address: 'a' }) }, preferredPaused: [C2] }
    expect(removeConnectionPatch(i, C2).patch).toMatchObject({ connections: null, preferredPaused: null })
  })

  it('writes preferredPaused, absent when empty', () => {
    expect(pausedPatch(info(), C2, true)).toEqual({ preferredPaused: [C2] })
    expect(pausedPatch({ preferredPaused: [C2] }, C2, false)).toEqual({ preferredPaused: null })
  })

  it('marks a connection from the Edge Agent\'s metrics', () => {
    expect(preferredMarker({}, 'stream')).toEqual({ inUse: null, fault: null })
    const values = {
      'Preferred_Source/stream/In_Use': true,
      'Preferred_Source/stream/Fault': 'None',
    }
    expect(preferredMarker(values, 'stream')).toEqual({ inUse: true, fault: null })
    values['Preferred_Source/stream/Fault'] = 'Disagreement'
    expect(preferredMarker(values, 'stream')).toEqual({ inUse: true, fault: 'Disagreement' })
  })
})

describe('uses of a connection', () => {
  it('count a preferred source for the delete check', () => {
    const devices = [{ uuid: 'd', name: 'Robot', deviceInformation: info() }]
    const users = connectionUsers(C2, devices)
    expect(users).toEqual([{ uuid: 'd', name: 'Robot', metrics: 0, preferred: 2 }])
    expect(connectionUsersText(users)).toMatch(/Robot \(0 metrics, 2 preferred\)/)
  })

  it('move a preferred source with Move metrics, and keep the address', () => {
    const i = info()
    const map = structuredClone(i.originMap)
    const { moved, keys } = moveMetrics(map, i, C2, C3)
    expect(moved).toBe(2)
    expect(map.Angle).toMatchObject(pref(C3, 'robot/joints', '$.j1'))
    expect(keys).toMatchObject({ connection: C1, connections: [C3] })
  })

  it('keep a connection on the device while a preferred source is on it', () => {
    const i = info()
    const map = structuredClone(i.originMap)
    const { keys } = moveMetrics(map, i, C1, C3)
    expect(keys.connection).toBe(C3)
    expect(keys.connections).toEqual([C2])
  })

  it('takes a moved connection off the paused list', () => {
    const i = { ...info(), preferredPaused: [C2] }
    const { keys } = moveMetrics(structuredClone(i.originMap), i, C2, C3)
    expect(keys.preferredPaused).toBeNull()
  })
})

const METRIC_SCHEMA = types => ({
  allOf: [
    { properties: { Sparkplug_Type: { enum: types }, Address: { type: 'string' }, Path: { type: 'string' } } },
    { properties: { Sparkplug_Type: { enum: types } } },
  ],
})
const SCHEMA = { properties: { Angle: METRIC_SCHEMA(['Double']), Count: METRIC_SCHEMA(['Double']) } }
const DEVICE_CONNECTIONS = [{ uuid: C1, name: 'plc' }, { uuid: C2, name: 'stream' }]

describe('CSV', () => {
  const model = {
    Angle: { Sparkplug_Type: 'Double', Address: 'j1', ...pref(C2, 'robot/joints', '$.j1') },
    Count: { Sparkplug_Type: 'Double', Address: 'c' },
  }

  it('exports three more columns, the preferred connection by name', () => {
    const lines = generateCsv(model, SCHEMA, 'Test', DEVICE_CONNECTIONS).split(/\r?\n/)
    expect(lines[0]).toMatch(/,Address,Path,Preferred_Connection,Preferred_Address,Preferred_Path,Value,/)
    expect(lines[1]).toMatch(/^Angle,Double,Double,,j1,,stream,robot\/joints,\$\.j1,/)
    expect(lines[2]).toMatch(/^Count,Double,Double,,c,,,,,/)
  })

  it('round trips, and an emptied cell removes the preferred source', () => {
    const csv = generateCsv(model, SCHEMA, 'Test', DEVICE_CONNECTIONS)
    const { rows, problems } = resolveCsvConnections(parseCsv(csv, []).rows, DEVICE_CONNECTIONS)
    expect(problems).toEqual([])
    const into = { Count: { Sparkplug_Type: 'Double', Address: 'c', ...pref(C2, 'old') } }
    applyCsvToModel(rows, into, SCHEMA)
    expect(into.Angle).toMatchObject(pref(C2, 'robot/joints', '$.j1'))
    expect(hasPreferred(into.Count)).toBe(false)
  })

  it('changes nothing from a file without the columns', () => {
    const csv = 'Tag_Path,Sparkplug_Type,Address\nAngle,Double,j2\n'
    const { rows } = resolveCsvConnections(parseCsv(csv, []).rows, DEVICE_CONNECTIONS)
    const into = { Angle: { Sparkplug_Type: 'Double', Address: 'j1', ...pref(C2, 'robot/joints', '$.j1') } }
    applyCsvToModel(rows, into, SCHEMA)
    expect(into.Angle).toMatchObject({ Address: 'j2', ...pref(C2, 'robot/joints', '$.j1') })
  })

  it('reports a preferred address with no connection, and does not apply the row', () => {
    const csv = 'Tag_Path,Sparkplug_Type,Address,Preferred_Connection,Preferred_Address\nAngle,Double,j2,,robot/joints\nCount,Double,c,nowhere,x\n'
    const { rows, problems } = resolveCsvConnections(parseCsv(csv, []).rows, DEVICE_CONNECTIONS)
    expect(rows).toEqual([])
    expect(problems.map(p => p.message)).toEqual([
      'Angle: a preferred address needs a preferred connection',
      'Count: the device has no connection called nowhere',
    ])
  })
})

describe('Edge Scout', () => {
  const index = build_index([
    { id: '1', kind: 'value', address: 'robot/joints', path: '$.j1', name: 'j1', type: 'Double' },
  ])
  const meta = { root: null, exhaustive: true, truncated: false }

  it('offers the choice only for a metric that reads already', () => {
    expect(has_source(metric({ Address: 'j1' }))).toBe(true)
    expect(has_source(metric({ Address: '' }))).toBe(false)
    expect(has_source(metric({ Value: 3 }))).toBe(false)
    expect(has_source(metric({ Derived: '{}' }))).toBe(false)
    expect(has_source(null)).toBe(false)
  })

  it('sets a preferred source with a bulk mapping, and keeps the address', () => {
    const item = { address: 'robot/joints', path: '$.j1', type: 'Double' }
    const choices = [
      { item, path: ['Angle'], metric: metric({ Address: 'j1' }), allowed_types: ['Double'] },
      { item, path: ['Count'], metric: null, allowed_types: ['Double'] },
    ]
    const rows = bulk_rows(choices, { connection: C2, first: C1, preferred: true })
    expect(rows[0]).toEqual({ tagPath: 'Angle', fields: {
      Preferred_Connection: C2, Preferred_Address: 'robot/joints', Preferred_Path: '$.j1',
    } })
    expect(rows[1].fields).toMatchObject({ Address: 'robot/joints', Connection: C2 })
  })

  it('tests each source against the scan of its own connection', () => {
    const model = {
      Angle: metric({ Address: 'j1', ...pref(C2, 'robot/joints', '$.j1') }),
      Speed: metric({ Address: 's', ...pref(C2, 'robot/speed') }),
    }
    const own = mapped_but_missing(model, index, meta, 'exact', { connection: C2, first: C1 })
    expect(own.missing.map(m => [m.path.join('/'), m.preferred])).toEqual([['Speed', true]])
    /* The scan of C1 tests only the ordinary addresses. */
    const plc = mapped_but_missing(model, index, meta, 'exact', { connection: C1, first: C1 })
    expect(plc.missing.every(m => !m.preferred)).toBe(true)
    /* The metric itself is not changed. */
    expect(model.Angle.Address).toBe('j1')
  })

  it('counts a preferred source in "mapped to"', () => {
    const devices = [{ name: 'Robot', model: { Angle: metric({ Address: 'j1', ...pref(C2, 'robot/joints', '$.j1') }) }, first: C1 }]
    const users = [...usage(devices, 'exact', index, { connection: C2 }).values()].flat()
    expect(users).toEqual([{ device: 'Robot', path: ['Angle'] }])
  })
})

describe('a save', () => {
  const connections = [
    { uuid: C1, name: 'plc', configuration: { pollInt: 2000 } },
    { uuid: C2, name: 'stream', configuration: { preferredTimeout: 500, source: { payloadFormat: 'Buffer' } } },
  ]

  it('warns of an Edge Agent without the capability, a short timeout and a binary format', () => {
    const w = preferredWarnings(info(), connections, 'no')
    expect(w[0]).toMatch(/does not support preferred sources/)
    expect(w.some(x => /Angle: the preferred timeout of stream \(500 ms\) is shorter than the poll interval of plc \(2000 ms\)/.test(x))).toBe(true)
    expect(w.filter(x => /binary payload format/.test(x))).toHaveLength(1)
  })

  it('does not warn of the capability while the Manager cannot tell', () => {
    expect(preferredWarnings(info(), connections, 'unknown').some(x => /does not support/.test(x))).toBe(false)
  })

  it('reads the capability from the node birth', () => {
    expect(agentPreferredState({ online: true, birth: [{ name: 'Preferred_Sources', value: 1 }] })).toBe('yes')
    expect(agentPreferredState({ online: true, birth: [] })).toBe('no')
    expect(agentPreferredState({ online: false, birth: null })).toBe('unknown')
  })
})

describe('the rule library\'s view of the device', () => {
  it('gives a read metric its preferred source, as the Edge Agent does', () => {
    const spec = deviceSpec(info())
    expect(spec.metrics.Angle.preferred).toBe(`${C2}\nrobot/joints\n$.j1`)
    expect(spec.metrics.Speed.preferred).toBe(`${C2}\nrobot/speed\n`)
    expect(spec.metrics.Count.preferred).toBeUndefined()
  })
})

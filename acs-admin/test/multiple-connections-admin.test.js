/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The Manager's side of multiple connections per device: the device's
 * connection list, the save order of section 9.5 of
 * docs/design/2026-12-01-multiple-connections-design.md against a fake
 * ConfigDB, the origin map patch, the CSV Connection column, Edge Scout
 * by connection, the delete check and the refusal for an Edge Agent on
 * the earlier release.
 */

import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import * as rx from 'rxjs'

/* The CSV composable imports only ISA95_HIERARCHY_KEY from the store,
 * which drags in the whole store stack. */
vi.mock('@/store/useISA95Store.js', () => ({
  ISA95_HIERARCHY_KEY: 'ISA95_Hierarchy',
}))

import { UUIDs } from '@amrc-factoryplus/service-client'
import {
  AGENT_OLD_TEXT, addConnectionPatch, agentFormatState, connectionIsNewToNode,
  connectionRows, connectionUsers, connectionUsersText, deviceConnectionNames,
  metricCounts, moveMetrics, originMapPatch,
  removeConnectionPatch, requiredPatch, resolveCsvConnections,
} from '@/lib/device-connections.js'
import { SaveRefused, checkDeviceSave, saveConnection, saveDevice } from '@/lib/edge-agent-save.js'
import { applyCsvToModel, generateCsv, parseCsv } from '@/composables/useOriginMapCsv.js'
import { build_index, bulk_rows, mapped_but_missing, usage } from '@/lib/scout/model.js'
import { create_agent_format } from '@/composables/useEdgeAgentFormat.js'

const N = '0b8a3a4e-0000-4000-8000-00000000000a'
const S = '5c1d7e2f-0000-4000-8000-00000000000b'
const C1 = '1a2b3c4d-0000-4000-8000-000000000001'
const C2 = '2a2b3c4d-0000-4000-8000-000000000002'
const C3 = '3a2b3c4d-0000-4000-8000-000000000003'
const D1 = 'd1d1d1d1-0000-4000-8000-0000000000d1'
const D2 = 'd2d2d2d2-0000-4000-8000-0000000000d2'

const MODBUS = { image: { repository: 'edge-modbus' }, polled: true }
const OPCUA = { image: { repository: 'edge-opcua' }, metricPaths: false }

const connEntry = (uuid, name, driver, node = N) => ({
  uuid, name,
  configuration: {
    driver, driver_uuid: `${name}-driver`, edgeAgent: node,
    config: { host: name }, source: { payloadFormat: 'JSON' }, pollInt: 500,
  },
})

const CONNECTIONS = [
  connEntry(C1, 'plc', MODBUS),
  connEntry(C2, 'opc', OPCUA),
  connEntry(C3, 'other', MODBUS, 'another-node'),
]

/* A ConfigDB with ETags. `refuse` may throw for a put, as a
 * ConfigSchema would. */
function fakeConfigDB ({ refuse } = {}) {
  const store = new Map()
  let n = 0
  const key = (app, obj) => `${app}/${obj}`
  const db = {
    puts: [],
    get (app, obj) { return store.get(key(app, obj))?.json },
    set (app, obj, json) { store.set(key(app, obj), { json: structuredClone(json), etag: `e${++n}` }) },
    async get_config_with_etag (app, obj) {
      const e = store.get(key(app, obj))
      return e ? [structuredClone(e.json), e.etag] : []
    },
    async put_config (app, obj, json, opts) {
      db.puts.push({ app, obj, json: structuredClone(json), opts })
      const err = refuse?.(app, obj, json)
      if (err) throw err
      const e = store.get(key(app, obj))
      if (opts?.etag && e && e.etag !== opts.etag)
        throw Object.assign(new Error('Precondition failed'), { status: 412 })
      db.set(app, obj, json)
    },
  }
  return db
}

const Cfg = UUIDs.App.EdgeAgentConfig
const Dep = UUIDs.App.EdgeAgentDeployment

function setup ({ devices, agent = 'current', refuse } = {}) {
  const configdb = fakeConfigDB({ refuse })
  configdb.set(Dep, N, { chart: 'edge-agent', values: {} })
  const deps = {
    configdb,
    devices,
    connections: CONNECTIONS,
    nodes: [],
    vocab: null,
    agent_status: vi.fn(async () => agent),
  }
  return { configdb, deps }
}

const device = (info) => ({
  uuid: D1, name: 'Robot_1', placement: null,
  deviceInformation: { node: N, schema: S, ...info },
})

const metric = (extra) => ({ Sparkplug_Type: 'Double', Record_To_Historian: true, ...extra })

/* Apply a merge patch one level deep, as Device Information is patched. */
function patchInfo (dev, patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete dev.deviceInformation[k]
    else dev.deviceInformation[k] = v
  }
}

describe('a device set up to its first mapped metric', () => {
  it('with one connection: the device is in the stored config once it has a connection', async () => {
    const dev = device({})
    const { configdb, deps } = setup({ devices: [dev] })

    /* With a schema and no connection the device is not in the config. */
    await saveDevice(deps, D1)
    expect(configdb.get(Cfg, N)).toBeUndefined()

    const patch = addConnectionPatch(dev.deviceInformation, C1)
    expect(patch).toEqual({ connection: C1, connections: null, requiredConnections: null })
    await checkDeviceSave(deps, { ...dev.deviceInformation, ...patch })
    patchInfo(dev, patch)
    await saveDevice(deps, D1)

    const cfg = configdb.get(Cfg, N)
    expect(cfg.version).toBe(2)
    expect(cfg.deviceConnections).toBeUndefined()
    expect(cfg.connections.map(c => [c.uuid, c.name, c.polled])).toEqual([[C1, 'plc', true]])
    expect(cfg.devices).toHaveLength(1)
    expect(cfg.devices[0]).toMatchObject({ deviceId: 'Robot_1', deviceType: S, connection: C1 })
    expect(cfg.devices[0].connections).toBeUndefined()

    /* The first mapped metric. */
    dev.deviceInformation.originMap = {
      Schema_UUID: S, Instance_UUID: D1,
      Speed: metric({ Address: '40001' }),
    }
    await checkDeviceSave(deps, dev.deviceInformation)
    await saveDevice(deps, D1)

    const tags = configdb.get(Cfg, N).devices[0].tags
    const speed = tags.find(t => t.Name === 'Speed')
    expect(speed).toMatchObject({ address: '40001', type: 'Double' })
    expect(speed.connection).toBeUndefined()

    /* The driver values follow, with the version check. */
    expect(configdb.get(Dep, N).values.drivers).toEqual({ plc: { image: MODBUS.image } })
    const depPut = configdb.puts.filter(p => p.app === Dep).at(-1)
    expect(depPut.opts?.etag).toBeTruthy()
  })

  it('with two connections: a metric on the second carries its connection', async () => {
    const dev = device({ connection: C1 })
    const { configdb, deps } = setup({ devices: [dev] })

    patchInfo(dev, addConnectionPatch(dev.deviceInformation, C2))
    expect(dev.deviceInformation.connections).toEqual([C2])
    patchInfo(dev, requiredPatch(dev.deviceInformation, C2, true))
    dev.deviceInformation.originMap = {
      Schema_UUID: S, Instance_UUID: D1,
      Speed: metric({ Address: '40001' }),
      Door: metric({ Sparkplug_Type: 'Boolean', Address: 'ns=3;s=Door', Path: 'value', Connection: C2 }),
    }
    await checkDeviceSave(deps, dev.deviceInformation)
    await saveDevice(deps, D1)

    const cfg = configdb.get(Cfg, N)
    expect(cfg.connections.map(c => c.uuid)).toEqual([C1, C2])
    const d = cfg.devices[0]
    expect(d).toMatchObject({ connection: C1, connections: [C2], requiredConnections: [C2] })
    const door = d.tags.find(t => t.Name === 'Door')
    expect(door).toMatchObject({ address: 'ns=3;s=Door', connection: C2 })
    /* The OPC UA driver takes no paths, so the tag has none. */
    expect(door.path).toBeUndefined()
    expect(d.tags.find(t => t.Name === 'Speed').connection).toBeUndefined()
    expect(configdb.get(Dep, N).values.drivers).toEqual({
      plc: { image: MODBUS.image },
      opc: { image: OPCUA.image },
    })
  })

  it('keeps what central data does not hold, and drops a connection no device lists', async () => {
    const dev = device({ connection: C1, originMap: { Speed: metric({ Address: '1' }) } })
    const { configdb, deps } = setup({ devices: [dev] })
    configdb.set(Cfg, N, {
      version: 2,
      sparkplug: { asyncPubMode: true, extra: 1 },
      connections: [
        { uuid: C1, name: 'plc', delimiter: ';', unknown: 'kept' },
        { uuid: C2, name: 'opc' },
      ],
      devices: [{ deviceId: 'Robot_1', connection: C1, pubInterval: 250, templates: ['t'], tags: [] }],
    })
    await saveDevice(deps, D1)
    const cfg = configdb.get(Cfg, N)
    expect(cfg.sparkplug).toEqual({ asyncPubMode: true, extra: 1 })
    expect(cfg.connections.map(c => c.uuid)).toEqual([C1])
    expect(cfg.connections[0]).toMatchObject({ delimiter: ';', unknown: 'kept' })
    expect(cfg.devices[0]).toMatchObject({ pubInterval: 250, templates: ['t'] })
  })

  it('takes the device out of the config when its last connection goes', async () => {
    const dev = device({ connection: C1 })
    const { configdb, deps } = setup({ devices: [dev] })
    await saveDevice(deps, D1)
    const { patch, error } = removeConnectionPatch(dev.deviceInformation, C1)
    expect(error).toBeNull()
    patchInfo(dev, patch)
    await saveDevice(deps, D1)
    expect(configdb.get(Cfg, N)).toMatchObject({ connections: [], devices: [] })
  })

  it('applies the change again when someone else saved first', async () => {
    const dev = device({ connection: C1 })
    let clashes = 1
    const { configdb, deps } = setup({ devices: [dev] })
    configdb.set(Cfg, N, { version: 2, connections: [], devices: [] })
    const put = configdb.put_config
    configdb.put_config = async (app, obj, json, opts) => {
      if (app === Cfg && clashes-- > 0) configdb.set(Cfg, N, { version: 2, connections: [], devices: [], other: 1 })
      return put(app, obj, json, opts)
    }
    await saveDevice(deps, D1)
    expect(configdb.get(Cfg, N)).toMatchObject({ other: 1, devices: [{ deviceId: 'Robot_1' }] })
  })

  it('shows a failure to write the driver values', async () => {
    const dev = device({ connection: C1 })
    const { deps } = setup({
      devices: [dev],
      refuse: app => app === Dep ? Object.assign(new Error('Forbidden'), { status: 403 }) : null,
    })
    await expect(saveDevice(deps, D1)).rejects.toMatchObject({ status: 403 })
  })

  it('updates the entries of the devices that list a changed connection', async () => {
    const dev = device({ connection: C1, connections: [C2], originMap: {
      Door: metric({ Address: 'a', Path: 'p', Connection: C2 }),
    } })
    const other = { ...device({ connection: C2 }), uuid: D2, name: 'Robot_2' }
    const { configdb, deps } = setup({ devices: [dev, other] })
    await saveDevice(deps, D1)
    await saveDevice(deps, D2)

    /* The OPC UA connection moves to a driver that takes paths. */
    deps.connections = CONNECTIONS.map(c => c.uuid === C2
      ? { ...c, configuration: { ...c.configuration, driver: MODBUS } } : c)
    await saveConnection(deps, C2)
    const door = configdb.get(Cfg, N).devices.find(d => d.deviceId === 'Robot_1').tags.find(t => t.Name === 'Door')
    expect(door.path).toBe('p')
  })
})

describe('the checks before a save', () => {
  it('refuse a metric that reads through a connection the device does not have', async () => {
    const dev = device({ connection: C1, originMap: { Door: metric({ Address: 'x', Connection: C2 }) } })
    const { configdb, deps } = setup({ devices: [dev] })
    const err = await checkDeviceSave(deps, dev.deviceInformation).catch(e => e)
    expect(err).toBeInstanceOf(SaveRefused)
    expect(err.problems).toEqual([expect.objectContaining({ metric: 'Door', connection: C2 })])
    expect(configdb.puts).toHaveLength(0)
  })

  it('refuse a connection of another node', async () => {
    const dev = device({ connection: C3 })
    const { deps } = setup({ devices: [dev] })
    await expect(checkDeviceSave(deps, dev.deviceInformation)).rejects.toThrow(/another node/)
  })
})

describe('an Edge Agent on the earlier release', () => {
  it('is refused before Device Information is written, with the needs upgrading message', async () => {
    const dev = device({ connection: C1 })
    const { configdb, deps } = setup({ devices: [dev], agent: 'old' })
    const err = await checkDeviceSave(deps, dev.deviceInformation).catch(e => e)
    expect(err).toBeInstanceOf(SaveRefused)
    expect(err.message).toContain(AGENT_OLD_TEXT)
    expect(deps.agent_status).toHaveBeenCalledWith(N)
    expect(configdb.puts).toHaveLength(0)
  })

  it('gets no config written, even when the save goes ahead', async () => {
    const dev = device({ connection: C1 })
    const { configdb, deps } = setup({ devices: [dev], agent: 'old' })
    await expect(saveDevice(deps, D1)).rejects.toThrow(AGENT_OLD_TEXT)
    expect(configdb.puts).toHaveLength(0)
    expect(configdb.get(Cfg, N)).toBeUndefined()
  })

  it('is refused when the Manager cannot tell its release', async () => {
    const dev = device({ connection: C1 })
    const { configdb, deps } = setup({ devices: [dev], agent: 'unknown' })
    await expect(saveDevice(deps, D1)).rejects.toBeInstanceOf(SaveRefused)
    expect(configdb.puts).toHaveLength(0)
  })

  it('has a form 1 config converted only when the agent reports Config_Format', async () => {
    const form1 = {
      sparkplug: { asyncPubMode: true },
      deviceConnections: [{ uuid: C1, name: 'plc', devices: [{ deviceId: 'Robot_1', payloadFormat: 'JSON', tags: [] }] }],
    }
    const dev = device({ connection: C1 })

    const offline = setup({ devices: [dev], agent: 'offline' })
    offline.configdb.set(Cfg, N, form1)
    await expect(saveDevice(offline.deps, D1)).rejects.toThrow(/old form/)
    expect(offline.configdb.puts).toHaveLength(0)

    const current = setup({ devices: [dev], agent: 'current' })
    current.configdb.set(Cfg, N, form1)
    await saveDevice(current.deps, D1)
    const cfg = current.configdb.get(Cfg, N)
    expect(cfg.version).toBe(2)
    expect(cfg.deviceConnections).toBeUndefined()
    expect(cfg.connections[0]).toMatchObject({ uuid: C1, polled: true })
    expect(cfg.devices[0].payloadFormat).toBeUndefined()
  })
})

describe('the Edge Agent release from its births', () => {
  it('reads Config_Format from the node birth', () => {
    expect(agentFormatState({ online: false, birth: null })).toBe('offline')
    expect(agentFormatState({ online: true, birth: null })).toBe('unknown')
    expect(agentFormatState({ online: true, birth: [{ name: 'Config_Revision', value: 'x' }] })).toBe('old')
    expect(agentFormatState({ online: true, birth: [{ name: 'Config_Format', value: 2 }] })).toBe('current')
  })

  it('asks for one rebirth when a save finds no birth yet', async () => {
    const births = new rx.Subject()
    const rebirth = vi.fn(async () => births.next({ type: 'BIRTH', metrics: [{ name: 'Config_Revision', value: 'r' }] }))
    const f = create_agent_format({
      address: async () => 'G/N',
      online: async () => true,
      watch: () => births,
      rebirth,
      wait: 1000,
    })
    expect(await f.status(N)).toBe('old')
    expect(rebirth).toHaveBeenCalledTimes(1)
    births.next({ type: 'BIRTH', metrics: [{ name: 'Config_Format', value: 2 }] })
    expect(await f.status(N)).toBe('current')
    expect(rebirth).toHaveBeenCalledTimes(1)
    expect(f.state(N).value).toBe('current')
  })
})

describe('the device\'s connection list', () => {
  const info = {
    node: N,
    connection: C1,
    connections: [C2],
    requiredConnections: [C1],
    originMap: {
      A: metric({ Address: '1' }),
      B: metric({ Address: '2', Connection: C2 }),
      C: metric({ Address: '3', Connection: C1 }),
      D: metric({ Value: 5 }),
    },
  }

  it('counts the metrics read through each connection', () => {
    expect(Object.fromEntries(metricCounts(info))).toEqual({ [C1]: 2, [C2]: 1 })
  })

  it('removes a connection only when no metric uses it', () => {
    expect(removeConnectionPatch(info, C2).error).toMatch(/1 metric reads/)
    const unused = { ...info, originMap: { A: metric({ Address: '1', Connection: C2 }) } }
    /* Removing the first makes the next one first. */
    expect(removeConnectionPatch(unused, C1)).toEqual({
      patch: { connection: C2, connections: null, requiredConnections: null },
      error: null,
    })
  })

  it('says when a connection is new to the node', () => {
    const devices = [{ deviceInformation: { node: N, connection: C1 } }]
    expect(connectionIsNewToNode(C1, devices, N)).toBe(false)
    expect(connectionIsNewToNode(C2, devices, N)).toBe(true)
  })

  it('moves the metrics of one connection to another', () => {
    const map = structuredClone(info.originMap)
    const { moved, keys } = moveMetrics(map, info, C2, C1)
    expect(moved).toBe(1)
    expect(map.B.Connection).toBeUndefined()
    expect(keys).toEqual({ connection: C1, connections: null, requiredConnections: [C1] })
  })

  it('changes the connection of a device with one connection', () => {
    const one = { connection: C1, requiredConnections: [C1], originMap: { A: metric({ Address: '1' }) } }
    const map = structuredClone(one.originMap)
    const { keys } = moveMetrics(map, one, C1, C2)
    expect(keys).toEqual({ connection: C2, connections: null, requiredConnections: [C2] })
    expect(map.A.Connection).toBeUndefined()
  })
})

describe('saving the origin map', () => {
  it('sends an explicit null for every key that has gone, Connection included', () => {
    const loaded = {
      Schema_UUID: S,
      Door: metric({ Address: 'x', Connection: C2, Eng_Unit: 'mm' }),
      Old: metric({ Address: 'y' }),
      Group: { Inner: metric({ Address: 'z', Path: 'p' }) },
    }
    const current = {
      Schema_UUID: S,
      Door: metric({ Address: 'x' }),
      Group: { Inner: metric({ Address: 'z' }) },
      New: metric({ Address: 'n' }),
    }
    expect(originMapPatch(loaded, current)).toEqual({
      Schema_UUID: S,
      Door: { ...metric({ Address: 'x' }), Connection: null, Eng_Unit: null },
      Old: null,
      Group: { Inner: { ...metric({ Address: 'z' }), Path: null } },
      New: metric({ Address: 'n' }),
    })
  })

  it('sends the whole map the first time', () => {
    const current = { A: metric({ Address: '1' }) }
    expect(originMapPatch(null, current)).toBe(current)
  })
})

/* A schema with two metrics, as the editor dereferences it. */
const METRIC_SCHEMA = (types) => ({
  allOf: [
    { properties: { Sparkplug_Type: { enum: types }, Address: { type: 'string' }, Path: { type: 'string' } } },
    { properties: { Sparkplug_Type: { enum: types } } },
  ],
})
const SCHEMA = {
  properties: {
    Schema_UUID: { const: S },
    Speed: METRIC_SCHEMA(['Double']),
    Door: METRIC_SCHEMA(['Boolean']),
  },
}
const DEVICE_CONNECTIONS = [{ uuid: C1, name: 'plc' }, { uuid: C2, name: 'opc' }]

const reads = m => ({ Address: m.Address, Path: m.Path, Connection: m.Connection, Sparkplug_Type: m.Sparkplug_Type })

describe('CSV with a Connection column', () => {
  const model = {
    Speed: { Sparkplug_Type: 'Double', Address: '40001' },
    Door: { Sparkplug_Type: 'Boolean', Address: 'ns=3;s=Door', Connection: C2 },
  }

  it('exports Address and Path for every driver, and the connection by name', () => {
    const csv = generateCsv(model, SCHEMA, 'Test', DEVICE_CONNECTIONS)
    const lines = csv.split(/\r?\n/)
    expect(lines[0]).toBe('Tag_Path,Sparkplug_Type,Allowed_Sparkplug_Types,Connection,Address,Path,Preferred_Connection,Preferred_Address,Preferred_Path,Value,Derived,Eng_Unit,Eng_Low,Eng_High,Deadband,Record_To_Historian,Schema_Type')
    expect(lines[1]).toMatch(/^Speed,Double,Double,,40001,/)
    expect(lines[2]).toMatch(/^Door,Boolean,Boolean,opc,ns=3;s=Door,/)
  })

  it('round trips', () => {
    const csv = generateCsv(model, SCHEMA, 'Test', DEVICE_CONNECTIONS)
    const { rows, problems } = resolveCsvConnections(parseCsv(csv, []).rows, DEVICE_CONNECTIONS)
    expect(problems).toEqual([])
    const into = {}
    applyCsvToModel(rows, into, SCHEMA)
    expect(reads(into.Speed)).toEqual(reads(model.Speed))
    expect(reads(into.Door)).toEqual(reads(model.Door))
  })

  it('reads Schema_Type once for the file and never writes it onto a metric', () => {
    const csv = generateCsv(model, SCHEMA, 'Test', DEVICE_CONNECTIONS)
    const parsed = parseCsv(csv, [])
    expect(parsed.schemaType).toBe('Test')
    expect(parsed.rows.every(r => !('Schema_Type' in r.fields))).toBe(true)

    const { rows } = resolveCsvConnections(parsed.rows, DEVICE_CONNECTIONS)
    const into = {}
    applyCsvToModel(rows, into, SCHEMA)
    expect(into.Speed).not.toHaveProperty('Schema_Type')
    expect(into.Door).not.toHaveProperty('Schema_Type')
    /* Export, import and export again gives the same file. */
    expect(generateCsv(into, SCHEMA, 'Test', DEVICE_CONNECTIONS)).toBe(csv)
  })

  it('removes a Schema_Type an earlier import left on a metric', () => {
    const csv = generateCsv(model, SCHEMA, 'Test', DEVICE_CONNECTIONS)
    const { rows } = resolveCsvConnections(parseCsv(csv, []).rows, DEVICE_CONNECTIONS)
    const into = structuredClone(model)
    into.Speed.Schema_Type = 'Test'
    applyCsvToModel(rows, into, SCHEMA)
    expect(into.Speed).not.toHaveProperty('Schema_Type')
  })

  it('has no Schema_Type for a file without the column', () => {
    const csv = 'Tag_Path,Sparkplug_Type,Address\nSpeed,Double,40001\n'
    expect(parseCsv(csv, []).schemaType).toBe('')
  })

  it('moves a metric back to the first connection when its cell is emptied', () => {
    const csv = generateCsv(model, SCHEMA, 'Test', DEVICE_CONNECTIONS).replace(',opc,', ',plc,')
    const { rows } = resolveCsvConnections(parseCsv(csv, []).rows, DEVICE_CONNECTIONS)
    const into = structuredClone(model)
    applyCsvToModel(rows, into, SCHEMA)
    expect(into.Door.Connection).toBeUndefined()
  })

  it('loads a file from before the Connection column, headed with the driver\'s titles', () => {
    const old = [
      'Tag_Path,Sparkplug_Type,Allowed_Sparkplug_Types,OPC UA Node,Value',
      'Door,Boolean,Boolean,ns=3;s=Other,',
    ].join('\n')
    const presentation = { address: { title: 'OPC UA Node' } }
    const { rows, problems } = resolveCsvConnections(parseCsv(old, [presentation]).rows, DEVICE_CONNECTIONS)
    expect(problems).toEqual([])
    const into = structuredClone(model)
    applyCsvToModel(rows, into, SCHEMA)
    expect(into.Door.Address).toBe('ns=3;s=Other')
    /* No column, so the connection is left as it was. */
    expect(into.Door.Connection).toBe(C2)
  })

  it('reports a name matching none or several connections, and does not apply that row', () => {
    const rows = [
      { tagPath: 'Speed', fields: { Address: '1', Connection: 'nope' } },
      { tagPath: 'Door', fields: { Address: '2', Connection: 'twin' } },
      { tagPath: 'Door', fields: { Address: '3', Connection: 'opc' } },
    ]
    const conns = [...DEVICE_CONNECTIONS, { uuid: 'x', name: 'twin' }, { uuid: 'y', name: 'twin' }]
    const res = resolveCsvConnections(rows, conns)
    expect(res.problems.map(p => p.tagPath)).toEqual(['Speed', 'Door'])
    expect(res.rows).toEqual([{ tagPath: 'Door', fields: { Address: '3', Connection: C2 } }])
  })
})

describe('Edge Scout by connection', () => {
  /* A scan of the OPC UA connection, which finds only `ns=3;s=Door`. */
  const index = build_index([
    { id: '1', kind: 'value', address: 'ns=3;s=Door', name: 'Door', type: 'Boolean' },
  ])
  const meta = { root: null, exhaustive: true, truncated: false }
  const model = {
    Speed: { Sparkplug_Type: 'Double', Address: '40001' },
    Door: { Sparkplug_Type: 'Boolean', Address: 'ns=3;s=Door', Connection: C2 },
    Gone: { Sparkplug_Type: 'Boolean', Address: 'ns=3;s=Gone', Connection: C2 },
  }

  it('tests a metric only against the scan of its own connection', () => {
    const all = mapped_but_missing(model, index, meta, 'exact')
    expect(all.missing.map(m => m.path.join('/')).sort()).toEqual(['Gone', 'Speed'])
    const own = mapped_but_missing(model, index, meta, 'exact', { connection: C2, first: C1 })
    expect(own.missing.map(m => m.path.join('/'))).toEqual(['Gone'])
  })

  it('counts "mapped to" over every device of the node, through the connection shown', () => {
    const devices = [
      { name: 'Robot_1', model, first: C1 },
      /* On this device the OPC UA connection is the first. */
      { name: 'Robot_2', model: { Door: { Sparkplug_Type: 'Boolean', Address: 'ns=3;s=Door' } }, first: C2 },
      { name: 'Robot_3', model: { Door: { Sparkplug_Type: 'Boolean', Address: 'ns=3;s=Door' } }, first: C1 },
    ]
    const map = usage(devices, 'exact', index, { connection: C2 })
    const users = [...map.values()].flat().map(u => u.device).sort()
    expect(users).toEqual(['Robot_1', 'Robot_1', 'Robot_2'])
  })

  it('writes the chosen connection with a bulk mapping', () => {
    const item = { address: 'ns=3;s=Door', path: null, type: 'Boolean' }
    const choice = { item, path: ['Door'], metric: null, allowed_types: ['Boolean'] }
    expect(bulk_rows([choice], { connection: C2, first: C1 })[0].fields.Connection).toBe(C2)
    expect(bulk_rows([choice], { connection: C1, first: C1 })[0].fields.Connection).toBe('')
    expect(bulk_rows([choice])[0].fields).not.toHaveProperty('Connection')
  })
})

describe('deleting a connection', () => {
  it('is refused while a device lists it, naming the devices and their metrics', () => {
    const devices = [
      { uuid: D1, name: 'Robot_1', deviceInformation: { connection: C1, connections: [C2], originMap: {
        A: metric({ Address: '1', Connection: C2 }), B: metric({ Address: '2', Connection: C2 }),
      } } },
      { uuid: D2, name: 'Robot_2', deviceInformation: { connection: C2 } },
      { uuid: 'd3', name: 'Robot_3', deviceInformation: { connection: C1 } },
    ]
    const users = connectionUsers(C2, devices)
    expect(users).toEqual([
      { uuid: D1, name: 'Robot_1', metrics: 2, preferred: 0 },
      { uuid: D2, name: 'Robot_2', metrics: 0, preferred: 0 },
    ])
    expect(connectionUsersText(users)).toContain('Robot_1 (2 metrics), Robot_2 (0 metrics)')
    expect(connectionUsers(C3, devices)).toEqual([])
  })
})

describe('the node page tables', () => {
  const conns = [
    { uuid: C1, name: 'controller', configuration: { driver_uuid: 'drv-opcua' } },
    { uuid: C2, name: 'plc', configuration: { driver_uuid: 'drv-modbus' } },
    { uuid: C3, name: 'spare', configuration: {} },
  ]
  const devices = [
    { uuid: D1, deviceInformation: { connection: C1, connections: [C2] } },
    { uuid: D2, deviceInformation: { connection: C2 } },
    { uuid: 'd3', deviceInformation: {} },
  ]
  const names = { 'drv-opcua': 'OPC UA', 'drv-modbus': 'Modbus' }

  it('gives each connection its driver and the number of devices that list it', () => {
    const rows = connectionRows(conns, devices, u => names[u] ?? '')
    expect(rows.map(r => [r.name, r._driver, r._devices])).toEqual([
      ['controller', 'OPC UA', 1],
      ['plc', 'Modbus', 2],
      ['spare', '', 0],
    ])
    /* The row keeps the connection, so a click still opens it. */
    expect(rows[0].configuration).toBe(conns[0].configuration)
  })

  it('lists each device\'s connections by name, first connection first', () => {
    expect(deviceConnectionNames(devices[0].deviceInformation, conns))
      .toEqual(['controller', 'plc'])
    expect(deviceConnectionNames(devices[2].deviceInformation, conns)).toEqual([])
  })

  it('shows a connection the node does not have by its UUID', () => {
    expect(deviceConnectionNames({ connection: C1, connections: ['gone'] }, conns))
      .toEqual(['controller', 'gone'])
  })

  it('has a Driver and a Devices column on connections and a Connections column on devices', async () => {
    const { connectionColumns } = await import('@/pages/EdgeManager/Nodes/connectionColumns.ts')
    expect(connectionColumns.map(c => c.id ?? c.accessorKey)).toEqual(['name', 'driver', 'devices'])
    const row = { _driver: 'Modbus', _devices: 2 }
    expect(connectionColumns[1].accessorFn(row)).toBe('Modbus')
    expect(connectionColumns[2].accessorFn(row)).toBe(2)

    const source = fs.readFileSync(new URL(
      '../src/pages/EdgeManager/Nodes/deviceColumns.ts', import.meta.url), 'utf8')
    expect(source).toMatch(/id: 'connections'/)
    expect(source).toMatch(/row\._connections \?\? \[\]\)\.join\(', '\)/)
  })
})

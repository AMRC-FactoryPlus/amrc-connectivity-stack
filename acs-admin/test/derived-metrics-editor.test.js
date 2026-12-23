/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The origin map editor's side of derived metrics (section 13.3 of
 * docs/design/2026-12-01-derived-metrics-design.md): how a rule is
 * stored and removed, the rule check on save against a fake ConfigDB,
 * direct reads in Move metrics and the delete check, the CSV Derived
 * column, the editor's two trigger tables, the test panel, the mark for
 * a rule missing from the Edge Agent config, the Derived_Metrics
 * warning and the populated checks.
 */

import { describe, it, expect, vi } from 'vitest'
import * as rx from 'rxjs'

/* The CSV composable imports only ISA95_HIERARCHY_KEY from the store,
 * which drags in the whole store stack. */
vi.mock('@/store/useISA95Store.js', () => ({
  ISA95_HIERARCHY_KEY: 'ISA95_Hierarchy',
}))

import { UUIDs } from '@amrc-factoryplus/service-client'
import { engine_options, replay } from '@amrc-factoryplus/derived-metrics'
import {
  TRIGGER_CHOICES, agentRulesState, checkRules, chooseTrigger, copyFormula, deviceSpec,
  directReadCounts, ensureTrigger, hasRule, inputSources, isPopulated, issuesByField,
  metricMode, preselectTrigger, ruleCheck, ruleOf, ruleText, rulesMissingFromConfig, rulesUsing,
  rulesUsingUnder, setMetricMode, staticValue, triggerChoice, triggerFor,
} from '@/lib/derived-rules.js'
import {
  connectionUsers, metricCounts, moveMetrics, originMapPatch, removeConnectionPatch,
} from '@/lib/device-connections.js'
import { SaveRefused, checkDeviceSave, connectionRecords, saveDevice } from '@/lib/edge-agent-save.js'
import { applyCsvToModel, generateCsv, parseCsv } from '@/composables/useOriginMapCsv.js'
import { runTest } from '@/lib/derived-test-panel.js'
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

const connEntry = (uuid, name, driver, pollInt = 500, node = N) => ({
  uuid, name,
  configuration: {
    driver, driver_uuid: `${name}-driver`, edgeAgent: node,
    config: { host: name }, source: { payloadFormat: 'JSON' }, pollInt,
  },
})

const CONNECTIONS = [
  connEntry(C1, 'plc', MODBUS, 500),
  connEntry(C2, 'opc', OPCUA),
  connEntry(C3, 'plc2', MODBUS, 2000),
]
const RECORDS = connectionRecords(CONNECTIONS)

const metric = extra => ({ Sparkplug_Type: 'Double', Record_To_Historian: true, ...extra })
const clone = v => JSON.parse(JSON.stringify(v))

/* RFC 7386, as ConfigDB applies a merge patch. */
function mergePatch (target, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch
  const out = target && typeof target === 'object' && !Array.isArray(target) ? { ...target } : {}
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k]
    else out[k] = mergePatch(out[k], v)
  }
  return out
}

/* A ConfigDB with ETags, as in multiple-connections-admin.test.js. */
function fakeConfigDB () {
  const store = new Map()
  let n = 0
  const key = (app, obj) => `${app}/${obj}`
  const db = {
    get (app, obj) { return store.get(key(app, obj))?.json },
    set (app, obj, json) { store.set(key(app, obj), { json: structuredClone(json), etag: `e${++n}` }) },
    async get_config_with_etag (app, obj) {
      const e = store.get(key(app, obj))
      return e ? [structuredClone(e.json), e.etag] : []
    },
    async put_config (app, obj, json, opts) {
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

function setup (devices) {
  const configdb = fakeConfigDB()
  configdb.set(Dep, N, { chart: 'edge-agent', values: {} })
  return {
    configdb,
    deps: {
      configdb, devices, connections: CONNECTIONS, nodes: [], vocab: null,
      agent_status: vi.fn(async () => 'current'),
    },
  }
}

const SPEED_RULE = { Kind: 'Scale', Inputs: { x: { Metric: 'Raw/Speed' } }, Scale: 0.1 }

describe('a rule in the origin map', () => {
  it('is stored exactly as last edited, and the keys it replaces are written as null', () => {
    const loaded = {
      Schema_UUID: S,
      Raw: { Speed: metric({ Address: '40001' }) },
      Speed: metric({ Address: '40002', Path: 'p', Connection: C2 }),
    }
    const model = clone(loaded)

    setMetricMode(model.Speed, 'derived')
    const first = ruleText({ ...SPEED_RULE, Scale: 0.5 })
    model.Speed.Derived = first
    /* The second edit has its own spacing, which must survive. */
    const second = '{"Kind":"Scale", "Inputs":{"x":{"Metric":"Raw/Speed"}}, "Scale":0.1}'
    model.Speed.Derived = second

    const patch = originMapPatch(loaded, clone(model))
    expect(patch.Speed.Derived).toBe(second)
    expect(patch.Speed).toMatchObject({ Address: null, Path: null, Value: null, Connection: null })

    const stored = mergePatch(loaded, patch)
    expect(stored.Speed.Derived).toBe(second)
    for (const k of ['Address', 'Path', 'Value', 'Connection'])
      expect(stored.Speed).not.toHaveProperty(k)
    expect(stored.Raw).toEqual(loaded.Raw)
  })

  it('removed is written as Derived: null, and the stored map no longer has it', () => {
    const loaded = {
      Raw: { Speed: metric({ Address: '40001' }) },
      Speed: metric({ Derived: ruleText(SPEED_RULE) }),
    }
    const model = clone(loaded)

    setMetricMode(model.Speed, 'read')
    model.Speed.Address = '40002'

    const patch = originMapPatch(loaded, clone(model))
    expect(patch.Speed.Derived).toBeNull()
    expect(patch.Speed.Address).toBe('40002')

    const stored = mergePatch(loaded, patch)
    expect(stored.Speed).not.toHaveProperty('Derived')
    expect(stored.Speed.Address).toBe('40002')
  })

  it('made static clears its rule, and made derived starts with a rule', () => {
    const m = metric({ Derived: ruleText(SPEED_RULE) })
    setMetricMode(m, 'static')
    expect(m).toMatchObject({ Derived: null, Value: '', Address: null, Path: null })
    expect(metricMode(m)).toBe('static')

    const r = metric({ Address: 'a' })
    setMetricMode(r, 'derived')
    expect(hasRule(r)).toBe(true)
    expect(ruleOf(r)).toEqual({ Kind: 'Scale', Inputs: { x: { Metric: '' } } })
  })
})

describe('the rule check on save', () => {
  const good = {
    Raw: { Speed: metric({ Address: '40001' }) },
    Speed: metric({ Derived: ruleText(SPEED_RULE) }),
  }
  /* The input metric does not exist. */
  const faulty = {
    Raw: { Speed: metric({ Address: '40001' }) },
    Speed: metric({ Derived: ruleText({ ...SPEED_RULE, Inputs: { x: { Metric: 'Raw/Nothing' } } }) }),
  }
  const dev = (uuid, name, originMap) => ({
    uuid, name, placement: null,
    deviceInformation: { node: N, schema: S, connection: C1, originMap },
  })

  it('refuses the device with the faulty rule, by its metric path, and saves another of the same node', async () => {
    const d1 = dev(D1, 'Robot_1', faulty)
    const d2 = dev(D2, 'Robot_2', good)
    const { configdb, deps } = setup([d1, d2])

    const err = await checkDeviceSave(deps, d1.deviceInformation).catch(e => e)
    expect(err).toBeInstanceOf(SaveRefused)
    expect(err.problems).toHaveLength(1)
    expect(err.problems[0].metric).toBe('Speed')
    expect(err.problems[0].field).toBe('Inputs.x')
    expect(err.problems[0].message).toMatch(/^Speed: the device has no metric Raw\/Nothing/)

    /* The other device saves, though the first is stored faulty. */
    await expect(checkDeviceSave(deps, d2.deviceInformation)).resolves.toBeUndefined()
    await saveDevice(deps, D2)
    const cfg = configdb.get(Cfg, N)
    const entry = cfg.devices.find(d => d.deviceId === 'Robot_2')
    const tag = entry.tags.find(t => t.Name === 'Speed')
    expect(tag.derived).toEqual(SPEED_RULE)
    expect(tag).not.toHaveProperty('address')
  })

  it('checks a rule that came from a CSV file', async () => {
    const d = dev(D1, 'Robot_1', { Raw: { Speed: metric({ Address: '40001' }) } })
    const { deps } = setup([d])
    const csv = 'Tag_Path,Sparkplug_Type,Derived\n'
      + `Speed,Double,"${ruleText({ Kind: 'Scale', Inputs: { x: { Metric: 'Raw/Speed' } }, Scale: 'ten' }).replace(/"/g, '""')}"\n`
    const { rows } = parseCsv(csv, null)
    const schema = { properties: {
      Raw: { properties: { Speed: { allOf: [{ properties: {} }, { properties: { Sparkplug_Type: { enum: ['Double'] } } }] } } },
      Speed: { allOf: [{ properties: {} }, { properties: { Sparkplug_Type: { enum: ['Double'] } } }] },
    } }
    const model = clone(d.deviceInformation.originMap)
    applyCsvToModel(rows, model, schema)
    const err = await checkDeviceSave(deps, { ...d.deviceInformation, originMap: model }).catch(e => e)
    expect(err).toBeInstanceOf(SaveRefused)
    expect(err.problems.map(p => [p.metric, p.field])).toEqual([['Speed', 'Scale']])
  })

  it('has nothing to say about a device with no rules', () => {
    expect(checkRules({ connection: C1, originMap: { A: metric({ Address: 'a' }) } }, { connections: RECORDS })).toEqual([])
  })

  it('reads a static value by the metric type, as the Edge Agent holds it', () => {
    expect(staticValue('12.5', 'Double')).toBe(12.5)
    expect(staticValue('7', 'UInt16BE')).toBe(7)
    expect(staticValue('true', 'Boolean')).toBe(true)
    expect(staticValue('7', 'String')).toBe('7')
    expect(staticValue('x', 'Double')).toBe('x')
  })
})

describe('direct reads and the device\'s connections', () => {
  /* Two rules. The first reads through C2 by name and C1 as the first
   * connection. The second names no connection, with its own spacing. */
  const ruleA = { Kind: 'Formula', Inputs: {
    a: { Address: 'ns=2;s=A', Type: 'Double', Connection: C2 },
    b: { Address: '40010', Type: 'Double' },
  }, Formula: 'a + b', Trigger: { On: 'Change', Wait: 20 } }
  const ruleBText = '{"Kind":"Scale",  "Inputs":{"x":{"Metric":"Raw"}}}'
  const info = () => ({
    node: N, connection: C1, connections: [C2],
    originMap: {
      Raw: metric({ Address: '40001' }),
      A: metric({ Derived: ruleText(ruleA) }),
      B: metric({ Derived: ruleBText }),
    },
  })

  it('counts each direct read as a metric of its connection', () => {
    const i = info()
    expect(directReadCounts(i)).toEqual(new Map([[C2, 1], [C1, 1]]))
    expect(metricCounts(i)).toEqual(new Map([[C1, 2], [C2, 1]]))
  })

  it('refuses to remove a connection a direct read uses, and lists the device as a user', () => {
    const i = info()
    expect(removeConnectionPatch(i, C2).error).toBe('1 metric reads through this connection. Move it first.')
    expect(connectionUsers(C2, [{ uuid: D1, name: 'Robot_1', deviceInformation: i }]))
      .toEqual([{ uuid: D1, name: 'Robot_1', metrics: 1, preferred: 0 }])
  })

  it('moves direct reads and rewrites only the rules that changed, whole', () => {
    const i = info()
    const map = i.originMap
    const { moved, keys, rules } = moveMetrics(map, i, C2, C3)
    expect(moved).toBe(1)
    expect(rules).toBe(1)
    expect(keys).toMatchObject({ connection: C1, connections: [C3] })
    expect(JSON.parse(map.A.Derived).Inputs).toEqual({
      a: { Address: 'ns=2;s=A', Type: 'Double', Connection: C3 },
      b: { Address: '40010', Type: 'Double' },
    })
    expect(map.B.Derived).toBe(ruleBText)
    expect(metricCounts({ ...i, ...keys }, map)).toEqual(new Map([[C1, 2], [C3, 1]]))
  })

  it('stamps direct reads again when the first connection changes', () => {
    const i = info()
    const map = i.originMap
    /* C1 goes, so C3 takes its place as first. */
    const { moved, keys } = moveMetrics(map, i, C1, C3)
    expect(moved).toBe(2)
    expect(keys).toMatchObject({ connection: C3, connections: [C2] })
    expect(map.Raw.Connection).toBeUndefined()
    expect(JSON.parse(map.A.Derived).Inputs).toEqual({
      a: { Address: 'ns=2;s=A', Type: 'Double', Connection: C2 },
      b: { Address: '40010', Type: 'Double' },
    })
  })
})

describe('the CSV Derived column', () => {
  const schema = { properties: {
    Raw: { allOf: [{ properties: {} }, { properties: { Sparkplug_Type: { enum: ['Double'] } } }] },
    Speed: { allOf: [{ properties: {} }, { properties: { Sparkplug_Type: { enum: ['Double'] } } }] },
  } }

  it('returns a rule unchanged through export and import, and is checked by validate_device', () => {
    const text = '{"Kind":"Formula","Inputs":{"x":{"Metric":"Raw"}},"Formula":"x * 2, \\"q\\""}'
    const model = { Raw: metric({ Address: '40001' }), Speed: metric({ Derived: text }) }
    const csv = generateCsv(model, schema, 'Robot', [{ uuid: C1, name: 'plc' }])
    expect(csv.split('\n')[0]).toContain('Derived')

    const { rows } = parseCsv(csv, null)
    const back = {}
    applyCsvToModel(rows, back, schema)
    expect(back.Speed.Derived).toBe(text)
    expect(back.Raw).not.toHaveProperty('Derived')

    /* The formula is not valid, which the check reports. */
    const problems = checkRules({ connection: C1, originMap: back }, { connections: RECORDS })
    expect(problems.map(p => [p.metric, p.field])).toEqual([['Speed', 'Formula']])
  })

  it('removes a rule whose cell is empty', () => {
    const model = { Raw: metric({ Address: '40001' }), Speed: metric({ Derived: ruleText(SPEED_RULE) }) }
    applyCsvToModel([{ tagPath: 'Speed', fields: { Derived: '', Address: '40002' } }], model, schema)
    expect(model.Speed).not.toHaveProperty('Derived')
    expect(model.Speed.Address).toBe('40002')
  })
})

/* Section 13.3, the trigger the editor preselects. One case per row. */
describe('the trigger preselection table', () => {
  const polled = (connection, poll_interval) => ({ connection, polled: true, poll_interval })
  const notPolled = connection => ({ connection, polled: false })
  const rows = [
    {
      row: 'All polled at one interval, on one connection',
      sources: [polled(C1, 500), polled(C1, 500)],
      want: { choice: 'all', Trigger: { On: 'All' }, Stale_After: 1500 },
    },
    {
      row: 'All polled at one interval, on several connections',
      sources: [polled(C1, 1000), polled(C3, 1000)],
      want: { choice: 'all', Trigger: { On: 'All' }, Stale_After: 3000 },
    },
    {
      row: 'Polled at different intervals',
      sources: [polled(C1, 500), polled(C3, 2000)],
      want: { choice: 'interval', Trigger: { On: 'Interval', Every: 2000 } },
    },
    {
      row: 'Anything else',
      sources: [polled(C1, 500), notPolled(C2)],
      want: { choice: 'wait', Trigger: { On: 'Change', Wait: 20 } },
    },
  ]
  for (const { row, sources, want } of rows)
    it(row, () => expect(preselectTrigger(sources)).toEqual(want))

  it('comes from the sources of a rule\'s inputs, and is given to a rule with a second input', () => {
    const info = { connection: C1, connections: [C3], originMap: {
      A: metric({ Address: '1' }), B: metric({ Address: '2', Connection: C3 }),
    } }
    const spec = deviceSpec(info, RECORDS)
    const rule = { Kind: 'Formula', Inputs: { a: { Metric: 'A' }, b: { Metric: 'B' } }, Formula: 'a + b' }
    expect(inputSources(rule, spec).map(s => [s.connection, s.poll_interval])).toEqual([[C1, 500], [C3, 2000]])
    expect(ensureTrigger(rule, spec)).toBe(true)
    expect(rule.Trigger).toEqual({ On: 'Interval', Every: 2000 })
    /* One that has a trigger keeps it. */
    expect(ensureTrigger(rule, spec)).toBe(false)
  })
})

/* Section 13.3, the editor's trigger choices. One case per row. */
describe('the trigger choices table', () => {
  const spec = deviceSpec({ connection: C1, originMap: {
    A: metric({ Address: '1' }), B: metric({ Address: '2' }),
  } }, RECORDS)
  const base = () => ({ Kind: 'Formula', Inputs: { a: { Metric: 'A' }, b: { Metric: 'B' } }, Formula: 'a + b' })
  const rows = [
    { row: 'When any input updates', choice: 'change', opts: {}, want: { On: 'Change' } },
    { row: 'When these inputs update', choice: 'from', opts: { from: ['a'] }, want: { On: 'Change', From: ['a'] } },
    {
      row: 'When any input updates, then wait up to N ms for the rest',
      choice: 'wait', opts: { wait: 50 }, want: { On: 'Change', Wait: 50 },
    },
    { row: 'When a full set has arrived', choice: 'all', opts: {}, want: { On: 'All' }, stale: 1500 },
    { row: 'Every N ms', choice: 'interval', opts: { every: 250 }, want: { On: 'Interval', Every: 250 } },
    {
      row: 'When these inputs update, with the wait',
      choice: 'from', opts: { from: ['b'], wait: 30 }, want: { On: 'Change', From: ['b'], Wait: 30 },
    },
  ]
  for (const { row, choice, opts, want, stale } of rows)
    it(row, () => {
      expect(TRIGGER_CHOICES.map(c => c.id)).toContain(choice)
      const trigger = triggerFor(choice, opts)
      expect(trigger).toEqual(want)
      expect(triggerChoice(trigger)).toBe(choice)

      /* The rule passes the library's check. The full set takes
       * Stale_After, which the form fills when it is chosen. */
      const rule = { ...base(), Trigger: trigger }
      if (stale !== undefined) {
        chooseTrigger(rule, choice, spec)
        expect(rule.Trigger).toEqual(want)
        expect(rule.Stale_After).toBe(stale)
      }
      expect(ruleCheck(spec, 'C', ruleText(rule), 'Double').problems).toEqual([])
    })

  it('lists the choices in the design\'s words and order', () => {
    expect(TRIGGER_CHOICES.map(c => c.label)).toEqual([
      'When any input updates',
      'When these inputs update',
      'When any input updates, then wait',
      'When a full set has arrived',
      'Every N ms',
    ])
  })
})

describe('the rule form\'s checks', () => {
  it('puts each issue beside its field, and the rest together', () => {
    const issues = [
      { field: 'Trigger.Wait', message: 'w' },
      { field: 'Inputs.x.Type', message: 't' },
      { field: 'Inputs', message: 'i' },
      { field: '', message: 'r' },
    ]
    const by = issuesByField(issues, ['Trigger', 'Inputs', 'Inputs.x'])
    expect(by.at('Trigger')).toEqual(['w'])
    expect(by.at('Inputs.x')).toEqual(['t'])
    expect(by.at('Inputs')).toEqual(['i'])
    expect(by.rest).toEqual(['r'])
  })

  it('finds the rules that take a metric, for the warnings before it changes', () => {
    const map = {
      Raw: { Speed: metric({ Address: '1' }) },
      Speed: metric({ Derived: ruleText(SPEED_RULE) }),
      Other: metric({ Address: '2' }),
    }
    expect(rulesUsing(map, ['Raw', 'Speed'])).toEqual(['Speed'])
    expect(rulesUsing(map, 'Other')).toEqual([])
    expect(rulesUsingUnder(map, ['Raw'])).toEqual(['Speed'])
  })

  it('copies another metric\'s formula into Of, unlinked', () => {
    const from = { Kind: 'Formula', Inputs: { p: { Metric: 'P' } }, Formula: 'p > 3' }
    const rule = { Kind: 'Count', Inputs: {} }
    expect(copyFormula(rule, from)).toBe(true)
    expect(rule).toEqual({ Kind: 'Count', Inputs: { p: { Metric: 'P' } }, Of: 'p > 3' })
    rule.Inputs.p.Metric = 'Q'
    expect(from.Inputs.p.Metric).toBe('P')
  })
})

describe('the test panel', () => {
  const info = { connection: C1, connections: [C3], originMap: {
    A: metric({ Address: '1' }),
    B: metric({ Address: '2', Connection: C3 }),
    Flag: metric({ Sparkplug_Type: 'Boolean', Address: '3' }),
  } }
  const cases = [
    {
      name: 'a formula with a wait',
      rule: { Kind: 'Formula', Inputs: { a: { Metric: 'A' }, b: { Metric: 'B' } }, Formula: 'a + b',
        Trigger: { On: 'Change', Wait: 20 } },
      samples: [
        { t: 0, input: 'a', value: '1' }, { t: 0, input: 'b', value: '2' },
        { t: 100, input: 'a', value: '5' }, { t: 110, input: 'b', value: '7' },
      ],
    },
    {
      name: 'a window on an interval',
      rule: { Kind: 'Window', Function: 'Mean', Period: 1000, Inputs: { a: { Metric: 'A' } } },
      samples: [
        { t: 0, input: 'a', value: '2' }, { t: 400, input: 'a', value: '4' }, { t: 1500, input: 'a', value: '6' },
      ],
    },
    {
      name: 'a count of a direct read',
      rule: { Kind: 'Count', Inputs: { d: { Address: '9', Type: 'Boolean', Connection: C3 } } },
      samples: [
        { t: 0, input: 'd', value: 'false' }, { t: 10, input: 'd', value: 'true' },
        { t: 20, input: 'd', value: 'false' }, { t: 30, input: 'd', value: 'true' },
      ],
    },
  ]

  for (const c of cases)
    it(`gives what the library's replay gives: ${c.name}`, () => {
      const map = { ...info.originMap, Out: metric({ Derived: ruleText(c.rule) }) }
      const spec = deviceSpec({ ...info, originMap: map }, RECORDS)
      const got = runTest(spec, 'Out', c.samples, { until: 5000 })
      expect(got.error).toBeNull()

      /* The same samples as replay lines, a batch per time. */
      const events = []
      const times = [...new Set(c.samples.map(s => s.t))]
      for (const t of times) {
        for (const s of c.samples.filter(x => x.t === t))
          events.push({ t, input: s.input, value: staticValue(s.value, s.input === 'd' ? 'Boolean' : 'Double') })
        events.push({ end_batch: true })
      }
      events.push({ at: 5000 })
      const sources = {}
      for (const [n, def] of Object.entries(c.rule.Inputs)) {
        const conn = def.Connection ?? (def.Metric === 'B' ? C3 : C1)
        sources[n] = { connection: conn, polled: true, poll_interval: conn === C3 ? 2000 : 500, name: conn === C3 ? 'plc2' : 'plc' }
      }
      const want = replay({ Out: engine_options(spec).rules.Out }, events, { sources, name: 'test' })
        .map(({ at, t, value, reason }) => (reason === undefined ? { at, t, value } : { at, t, value, reason }))
      expect(got.results).toEqual(want)
      expect(got.results.length).toBeGreaterThan(0)
    })

  it('says when there is no rule', () => {
    const spec = deviceSpec(info, RECORDS)
    expect(runTest(spec, 'A', [])).toEqual({ results: [], nulls: [], error: 'No rule' })
  })
})

describe('a rule missing from the Edge Agent config', () => {
  const info = { connection: C1, originMap: {
    Raw: metric({ Address: '1' }),
    Speed: metric({ Derived: ruleText(SPEED_RULE) }),
    Torque: metric({ Derived: ruleText(SPEED_RULE) }),
  } }
  const device = { uuid: D1, name: 'Robot_1' }
  const config = tags => ({ version: 2, connections: [], devices: [
    { deviceId: 'Robot_1', tags: [{ Name: 'Instance_UUID', value: D1 }, ...tags] },
  ] })

  it('marks each rule the device\'s tags do not hold', () => {
    const cfg = config([
      { Name: 'Raw', address: '1' },
      { Name: 'Speed', derived: SPEED_RULE },
      { Name: 'Torque', type: 'Double' },
    ])
    expect(rulesMissingFromConfig(info, cfg, device)).toEqual(['Torque'])
  })

  it('marks every rule of a device the config does not hold', () => {
    expect(rulesMissingFromConfig(info, { version: 2, devices: [] }, device)).toEqual(['Speed', 'Torque'])
  })

  it('marks nothing with no config to compare with, or no rules', () => {
    expect(rulesMissingFromConfig(info, null, device)).toEqual([])
    expect(rulesMissingFromConfig({ originMap: { Raw: metric({ Address: '1' }) } }, config([]), device)).toEqual([])
  })
})

describe('the Derived_Metrics node metric', () => {
  const rows = [
    { row: 'a birth with Derived_Metrics 1 runs rules', s: { online: true, birth: [{ name: 'Derived_Metrics', value: 1 }] }, want: 'yes' },
    { row: 'a birth without it does not', s: { online: true, birth: [{ name: 'Config_Format', value: 2 }] }, want: 'no' },
    { row: 'a birth with 0 does not', s: { online: true, birth: [{ name: 'Derived_Metrics', value: 0 }] }, want: 'no' },
    { row: 'no birth yet is unknown', s: { online: true, birth: null }, want: 'unknown' },
    { row: 'offline is unknown', s: { online: false, birth: null }, want: 'unknown' },
  ]
  for (const { row, s, want } of rows)
    it(row, () => expect(agentRulesState(s)).toBe(want))

  it('is followed from the node\'s births', async () => {
    const births = new rx.Subject()
    let watching
    const watched = new Promise(r => { watching = r })
    const f = create_agent_format({
      address: async () => 'G/N',
      online: async () => true,
      watch: () => {
        watching()
        return births
      },
      rebirth: async () => {},
    })
    const rules = f.rules(N)
    expect(rules.value).toBe('unknown')
    await watched
    births.next({ type: 'BIRTH', metrics: [{ name: 'Config_Format', value: 2 }] })
    expect(rules.value).toBe('no')
    births.next({ type: 'BIRTH', metrics: [{ name: 'Config_Format', value: 2 }, { name: 'Derived_Metrics', value: 1 }] })
    expect(rules.value).toBe('yes')
    births.next({ type: 'DEATH' })
    expect(rules.value).toBe('unknown')
  })
})

describe('a metric with a rule is populated', () => {
  const rows = [
    { row: 'an address', m: metric({ Address: 'a' }), want: true },
    { row: 'a path', m: metric({ Path: 'p' }), want: true },
    { row: 'a static value', m: metric({ Value: '3' }), want: true },
    { row: 'a rule', m: metric({ Derived: ruleText(SPEED_RULE) }), want: true },
    { row: 'nothing but a type', m: metric({}), want: false },
    { row: 'an empty rule', m: metric({ Derived: '' }), want: false },
  ]
  for (const { row, m, want } of rows)
    it(row, () => expect(isPopulated(m)).toBe(want))

  it('and is not a read metric for the connection counts', () => {
    const info = { connection: C1, originMap: { D: metric({ Derived: ruleText(SPEED_RULE), Address: 'left' }) } }
    expect(metricCounts(info)).toEqual(new Map())
  })
})

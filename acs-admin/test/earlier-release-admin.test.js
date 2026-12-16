/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * An Admin UI on the release before Edge Agent config form 2 must not
 * damage a converted config. Service-setup registers a ConfigSchema on
 * the Edge Agent config app that refuses a config holding both
 * "version" and "deviceConnections". The earlier release's save, given
 * form 2, writes exactly such a hybrid, so ConfigDB refuses it; the
 * earlier code logs the error and never writes the Edge Agent
 * Deployment. This runs that code, kept verbatim as a fixture, against
 * a fake ConfigDB that refuses the same way.
 */

import { describe, it, expect, vi } from 'vitest'
import { UUIDs } from '@amrc-factoryplus/service-client'

const N = '0b8a3a4e-0000-4000-8000-00000000000a'
const S = '5c1d7e2f-0000-4000-8000-00000000000b'
const C1 = '1a2b3c4d-0000-4000-8000-000000000001'
const D1 = 'd1d1d1d1-0000-4000-8000-0000000000d1'

/* The mocks are hoisted above the rest of the file, so what they use
 * is too. */
const { state, store } = vi.hoisted(() => ({
  state: { devices: [], connections: [], client: null },
  store: data => () => ({
    get data () { return data() },
    ready: true,
    synchronise: async () => {},
    start: async () => {},
  }),
}))

vi.mock('@/store/useDeviceStore', () => ({ useDeviceStore: store(() => state.devices) }))
vi.mock('@/store/useConnectionStore', () => ({ useConnectionStore: store(() => state.connections) }))
vi.mock('@/store/useDriverStore.js', () => ({ useDriverStore: store(() => []) }))
vi.mock('@/store/useISA95Store.js', () => ({ useISA95Store: store(() => []) }))
vi.mock('@/store/useNodeStore.js', () => ({ useNodeStore: store(() => []) }))
vi.mock('@/store/serviceClientStore.js', () => ({ useServiceClientStore: () => ({ client: state.client }) }))

const { updateEdgeAgentConfig } = await import('./fixtures/earlier-release/edgeAgentConfigUpdater.js')

/* The ConfigSchema's refusal, as the ConfigDB client throws it. */
class ServiceError extends Error {
  constructor (message, status) {
    super(message)
    this.name = 'ServiceError'
    this.status = status
  }
}

function fakeConfigDB (entries) {
  const store = new Map(Object.entries(entries).map(([k, v]) => [k, { json: structuredClone(v), etag: 'e1' }]))
  const db = {
    puts: [],
    refused: [],
    get: k => store.get(k)?.json,
    async get_config_with_etag (app, obj) {
      const e = store.get(`${app}/${obj}`)
      return e ? [structuredClone(e.json), e.etag] : []
    },
    async put_config (app, obj, json) {
      if (app === UUIDs.App.EdgeAgentConfig && 'version' in json && 'deviceConnections' in json) {
        db.refused.push(json)
        throw new ServiceError(`Can't set ${app} for ${obj}`, 422)
      }
      db.puts.push({ app, obj, json })
      store.set(`${app}/${obj}`, { json: structuredClone(json), etag: 'e2' })
    },
  }
  return db
}

describe('the earlier release\'s Admin UI on a converted site', () => {
  const FORM_2 = {
    version: 2,
    sparkplug: { asyncPubMode: true },
    connections: [{ uuid: C1, name: 'plc', connType: 'Driver', DriverDetails: {}, polled: true }],
    devices: [{
      deviceId: 'Robot_1', connection: C1, pubInterval: 0, templates: [],
      tags: [{ Name: 'Speed', type: 'Double', method: 'GET', address: '40001' }],
    }],
  }
  const DEPLOYMENT = { chart: 'edge-agent', values: { drivers: { plc: { image: { repository: 'edge-modbus' } } } } }

  it('writes nothing to the Edge Agent config or the Edge Agent Deployment', async () => {
    const cfgKey = `${UUIDs.App.EdgeAgentConfig}/${N}`
    const depKey = `${UUIDs.App.EdgeAgentDeployment}/${N}`
    const db = fakeConfigDB({ [cfgKey]: FORM_2, [depKey]: DEPLOYMENT })
    state.client = { ConfigDB: db }
    state.connections = [{
      uuid: C1, name: 'plc',
      configuration: {
        driver: { image: { repository: 'edge-modbus' } }, edgeAgent: N,
        config: {}, source: { payloadFormat: 'JSON' }, pollInt: 500,
      },
    }]
    state.devices = [{
      uuid: D1, name: 'Robot_1', placement: null,
      deviceInformation: {
        node: N, schema: S, connection: C1,
        originMap: { Speed: { Sparkplug_Type: 'Double', Address: '40002' } },
      },
    }]
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    await updateEdgeAgentConfig({ deviceId: D1 })

    /* It tried to write the hybrid, and ConfigDB refused it. */
    expect(db.refused).toHaveLength(1)
    expect(db.refused[0]).toHaveProperty('version', 2)
    expect(db.refused[0]).toHaveProperty('deviceConnections')
    /* Nothing was written anywhere. */
    expect(db.puts).toEqual([])
    expect(db.get(cfgKey)).toEqual(FORM_2)
    expect(db.get(depKey)).toEqual(DEPLOYMENT)
    /* The earlier code only logged the refusal. */
    expect(logged).toHaveBeenCalledWith('Error updating edge agent config:', expect.objectContaining({ status: 422 }))
    logged.mockRestore()
  })
})

/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { describe, it, expect } from 'vitest'
import { UUIDs } from '@amrc-factoryplus/service-client'

import {
  cluster_monitor, cluster_status_text, host_status, monitor_online,
} from '@/lib/cluster-online.js'

const CLUSTER = 'c1'
const MONITOR = 'm1'

const client = ({ addr = { group_id: 'Site-Line1' }, found = [MONITOR], device } = {}) => ({
  ConfigDB: {
    get_config: async (app, obj) => {
      client.got = [app, obj]
      return obj === CLUSTER ? addr : undefined
    },
    search: async opts => {
      client.searched = opts
      if (found instanceof Error) throw found
      return found
    },
  },
  Directory: {
    fetch: async opts => {
      client.fetched = opts
      if (device instanceof Error) throw device
      return device === undefined ? [404, null] : [200, device]
    },
  },
})

describe('cluster_monitor', () => {
  it('finds the Monitor node in the cluster\'s group', async () => {
    expect(await cluster_monitor(client(), CLUSTER)).toBe(MONITOR)
    expect(client.got).toEqual([UUIDs.App.SparkplugAddress, CLUSTER])
    expect(client.searched).toEqual({
      app: UUIDs.App.SparkplugAddress,
      query: { group_id: 'Site-Line1', node_id: 'Monitor' },
    })
  })

  it('finds nothing for a cluster with no group, or no single monitor', async () => {
    expect(await cluster_monitor(client({ addr: null }), CLUSTER)).toBe(null)
    expect(await cluster_monitor(client({ addr: { group_id: 'G', node_id: 'N' } }), CLUSTER)).toBe(null)
    expect(await cluster_monitor(client({ found: [] }), CLUSTER)).toBe(null)
    expect(await cluster_monitor(client({ found: ['a', 'b'] }), CLUSTER)).toBe(null)
    expect(await cluster_monitor(client({ found: new Error('403') }), CLUSTER)).toBe(null)
  })
})

describe('monitor_online', () => {
  it('reads whether the monitor is online', async () => {
    expect(await monitor_online(client({ device: { online: false } }), MONITOR)).toBe(false)
    expect(await monitor_online(client({ device: { online: true } }), MONITOR)).toBe(true)
    expect(client.fetched.url).toBe(`v1/device/${MONITOR}`)
  })

  it('knows nothing when the Directory has no answer', async () => {
    expect(await monitor_online(client(), null)).toBe(null)
    expect(await monitor_online(client(), MONITOR)).toBe(null)
    expect(await monitor_online(client({ device: new Error('offline') }), MONITOR)).toBe(null)
    expect(await monitor_online(client({ device: {} }), MONITOR)).toBe(null)
  })
})

describe('host_status', () => {
  it('shows Kubernetes Ready while the cluster reports', () => {
    expect(host_status({ ready: true }, true)).toBe('online')
    expect(host_status({ ready: false }, true)).toBe('offline')
  })

  it('is unknown for every host once the cluster stops reporting', () => {
    expect(host_status({ ready: true }, false)).toBe('unknown')
    expect(host_status({ ready: false }, false)).toBe('unknown')
  })

  it('falls back to Ready when we cannot tell whether the cluster reports', () => {
    expect(host_status({ ready: true }, null)).toBe('online')
    expect(host_status({ ready: false }, null)).toBe('offline')
  })
})

describe('cluster_status_text', () => {
  it('sums up the cluster for its side panel', () => {
    expect(cluster_status_text(null)).toBe(null)
    expect(cluster_status_text(true)).toBe('Reporting')
    expect(cluster_status_text(false)).toBe('Stopped reporting')
  })
})

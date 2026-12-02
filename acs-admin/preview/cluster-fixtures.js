/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* An edge cluster with two nodes, and a Cluster Manager that answers
 * the delete plan and the platform routes. With `platform` the cluster
 * takes the name and hosts of that Platform tab fixture
 * (platform-fixtures.js). Not part of the shipped application. */

import { platform_cluster, platform_fetch } from './platform-fixtures.js'

export const CLUSTER = 'c0000000-0000-4000-8000-0000000000a1'

export const clusters = [{
  uuid: CLUSTER,
  name: 'Cell 4 gateway',
  sparkplug: 'Cell_4_Gateway',
  createdAt: '2026-10-02T09:30:00Z',
  status: {
    hosts: [
      { hostname: 'gateway-1', arch: 'arm64', os_version: 'Ubuntu 24.04', k8s_version: 'v1.31.4+k3s1', control_plane: true, ready: true },
    ],
  },
}]

const node = (uuid, name, hostname = 'gateway-1') => ({
  uuid, name,
  deployment: { cluster: CLUSTER, hostname, name },
  sparkplugAddress: null,
})

export const nodes = [
  node('n0000000-0000-4000-8000-0000000000a1', 'Press_Line'),
  node('n0000000-0000-4000-8000-0000000000a2', 'Energy_Meters'),
]

/** The cluster list and nodes for the page, as the Platform tab
 * fixture `platform` if there is one. */
export function page_fixtures (platform) {
  if (!platform) return { clusters, nodes }
  const p = platform_cluster(platform)
  const first = p.hosts[0].hostname
  return {
    clusters: [{ ...clusters[0], name: p.name, status: { hosts: p.hosts } }],
    nodes: [
      node('n0000000-0000-4000-8000-0000000000a1', 'Press_Line', first),
      node('n0000000-0000-4000-8000-0000000000a2', 'Energy_Meters', first),
    ],
  }
}

/* `delete` is `offline` (may delete), `online` (may, but the cluster is
 * still running), `none` (no Delete clusters permission), `running` (a
 * delete is under way) or `failed` (a delete stopped part way).
 *
 * After a Delete or Retry the fake Cluster Manager reports two steps,
 * then, from `failed`, the cluster as gone, and from anything else a
 * failure, so both endings can be walked through. */
const FAILED = { state: 'failed', step: 'Removing repository', error: 'The Git service did not answer' }

/* `reporting` is `yes` (the cluster's monitor is online), `no` (it
 * has stopped reporting, so its hosts are Unknown) or `unknown` (the
 * Directory has no monitor for it). */
const MONITOR = 'm0000000-0000-4000-8000-0000000000a1'

export function make_client (mode, reporting = 'yes', platform = null, manage = true) {
  const plan = job => ({
    allowed: mode !== 'none',
    name: 'Cell 4 gateway',
    online: mode === 'online' ? ['m0000000-0000-4000-8000-0000000000a1'] : [],
    nodes: nodes.map(({ uuid, name }) => ({ uuid, name })),
    deployments: [],
    job,
  })
  const start = {
    running: { state: 'running', step: 'Removing accounts', error: null },
    failed: FAILED,
  }[mode] ?? null
  const after = [
    { state: 'running', step: 'Removing configuration', error: null },
    { state: 'running', step: 'Removing repository', error: null },
    mode === 'failed' ? 'gone' : FAILED,
  ]
  let script = null
  const answer = () => {
    if (!script) return start
    return script.length > 1 ? script.shift() : script[0]
  }
  return {
    Fetch: {
      fetch: async opts => {
        const { method } = opts
        const reply = await platform_fetch(opts, { manage, key: platform })
        if (reply) return reply
        if (method === 'DELETE') {
          script = [...after]
          return { status: 202, json: async () => null }
        }
        if (mode === 'none') return { status: 200, json: async () => ({ allowed: false }) }
        const job = answer()
        if (job === 'gone') return { status: 404, json: async () => null }
        return { status: 200, json: async () => plan(job) }
      },
    },
    ConfigDB: {
      get_config: async () => ({ group_id: 'Site-Cell_4_Gateway' }),
      search: async () => reporting === 'unknown' ? [] : [MONITOR],
    },
    Directory: {
      fetch: async () => [200, { uuid: MONITOR, online: reporting !== 'no' }],
    },
  }
}

/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* An edge cluster with two hosts and two nodes, and a Cluster Manager
 * that answers the delete plan. Not part of the shipped application. */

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

const node = (uuid, name) => ({
  uuid, name,
  deployment: { cluster: CLUSTER, hostname: 'gateway-1', name },
  sparkplugAddress: null,
})

export const nodes = [
  node('n0000000-0000-4000-8000-0000000000a1', 'Press_Line'),
  node('n0000000-0000-4000-8000-0000000000a2', 'Energy_Meters'),
]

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

/* What the fake Cluster Manager says about k3s on the cluster.
 * `platform` is a state the Cluster Manager writes (upgrading,
 * pulling, pull-failed, ring, held, done, off, no-controller). */
const PIN = 'v1.34.13+k3s1'
const step = { version: 'v1.32.13+k3s1', servers: ['gateway-1'], agents: [],
  images: ['rancher/k3s-upgrade:v1.32.13-k3s1'] }
const K3S = {
  upgrading: { state: 'upgrading', ...step },
  pulling: { state: 'pulling', ...step },
  'pull-failed': { state: 'pull-failed', ...step,
    reason: "gateway-1 can't pull the upgrade images: rancher/k3s-upgrade:v1.32.13-k3s1: failed to resolve reference: dial tcp: i/o timeout" },
  ring: { state: 'ring', ...step, reason: 'waiting for 2 cluster(s) in lower rings to reach v1.32.13+k3s1' },
  held: { state: 'held' },
  done: { state: 'done' },
  off: { state: 'off' },
  'no-controller': { state: 'no-controller' },
}
const SETTINGS = {
  off: {},
  'no-controller': { k3s: 'follow' },
  held: { k3s: 'follow', hold: true, ring: 1 },
}
const FOLLOW = { k3s: 'follow', ring: 1,
  window: { days: ['sat', 'sun'], start: '22:00', end: '04:00', timezone: 'Europe/London' } }

export function platform_of (platform = 'upgrading', manage = true) {
  return {
    settings: SETTINGS[platform] ?? FOLLOW,
    state: { k3s: { ...(K3S[platform] ?? K3S.upgrading), pin: PIN, since: '2026-12-02T13:00:00Z' } },
    manage,
  }
}

const host = (hostname, k8s_version, control_plane = true) =>
  ({ hostname, k8s_version, control_plane, ready: true })

/* The estate view: one cluster in each state that needs a person or
 * shows progress. */
export const estate_names = [
  ['e0000000-0000-4000-8000-000000000001', 'Assembly hall', 'done', 0],
  ['e0000000-0000-4000-8000-000000000002', 'Cell 4 gateway', 'upgrading', 1],
  ['e0000000-0000-4000-8000-000000000003', 'Composites line', 'ring', 2],
  ['e0000000-0000-4000-8000-000000000004', 'Machining cell 2', 'pull-failed', 1],
  ['e0000000-0000-4000-8000-000000000005', 'Paint shop', 'off', 0],
  ['e0000000-0000-4000-8000-000000000006', 'Test rig', 'held', 1],
]
const VERSIONS = {
  done: [host('hall-cp', PIN), host('hall-2', PIN, false)],
  upgrading: [host('gateway-1', 'v1.31.14+k3s1')],
  ring: [host('comp-cp', 'v1.31.14+k3s1'), host('comp-gw', 'v1.28.4+k3s2', false)],
  'pull-failed': [host('mc2-gw', 'v1.31.14+k3s1')],
  off: [host('paint-gw', 'v1.30.6+k3s1')],
  held: [host('rig-gw', 'v1.33.13+k3s2')],
}
export const estate_clusters = estate_names.map(([uuid, name]) => ({ uuid, name, status: { hosts: [] } }))
export const estate = estate_names.map(([uuid, , state, ring]) => {
  const p = platform_of(state)
  const window = ring === 1 ? FOLLOW.window : undefined
  return {
    uuid, hosts: VERSIONS[state], upgrade_controller: true,
    settings: p.settings.k3s ? { ...p.settings, ring, ...(window ? { window } : {}) } : {},
    state: p.state, manage: true,
  }
})

export function make_client (mode, reporting = 'yes', platform = 'upgrading', manage = true) {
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
      fetch: async ({ method, url }) => {
        if (url === 'v1/platform') return { status: 200, json: async () => estate }
        if (url?.endsWith('/platform')) {
          if (method === 'PUT') return { status: 204, json: async () => null }
          return { status: 200, json: async () => platform_of(platform, manage) }
        }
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

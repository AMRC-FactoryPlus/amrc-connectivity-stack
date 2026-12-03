/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* A made-up estate for the Platform Manager and the edge cluster
 * Platform tab, from the design handover's mock data: the pin is k3s
 * 1.37.2 and Flux 2.10.1 from ACS 8.0.0, and ACS 8.1.0 is out. Every
 * name is invented. The fake Cluster Manager keeps changes in memory,
 * so Save, Hold, Resume and Approve can be walked through. Not part of
 * the shipped application. */

const NOW = Date.now()
const min = n => new Date(NOW - n * 60000).toISOString()
const hours = n => min(n * 60)
const days = n => min(n * 24 * 60)

export const PIN = { k3s: 'v1.37.2+k3s1', flux: '2.10.1', release: '8.0.0' }

/* The ladder from Flux 2.7.5 and k3s 1.35.1 to the pin. */
const LADDER = [
  { id: 'flux-2.9.6', kind: 'flux', from: '2.7.5', to: '2.9.6' },
  { id: 'k3s-v1.35.10+k3s1', kind: 'k3s', from: 'v1.35.1+k3s1', to: 'v1.35.10+k3s1' },
  { id: 'flux-2.10.1', kind: 'flux', from: '2.9.6', to: '2.10.1' },
  { id: 'k3s-v1.36.6+k3s1', kind: 'k3s', from: 'v1.35.10+k3s1', to: 'v1.36.6+k3s1' },
  { id: 'k3s-v1.37.2+k3s1', kind: 'k3s', from: 'v1.36.6+k3s1', to: 'v1.37.2+k3s1' },
]
/* When each step finished, for clusters that took it: 10 Nov onwards. */
const FINISHED = ['2026-11-12T09:44:00Z', '2026-11-14T22:13:00Z', '2026-11-21T10:18:00Z', '2026-11-28T22:17:00Z', '2026-11-30T22:12:00Z']

/* The state of a cluster that has done the first `done` steps, with
 * `by` as who started each one. */
function ladder (done, { by = 'follow', current = true } = {}) {
  const history = LADDER.slice(0, done).map((s, i) => ({
    ...s,
    started: new Date(Date.parse(FINISHED[i]) - (s.kind === 'k3s' ? 12 : 3) * 60000).toISOString(),
    finished: FINISHED[i],
    result: 'done',
    by,
  })).reverse()
  const path = LADDER.slice(done).map((s, i) => ({ id: s.id, kind: s.kind, to: s.to, state: i === 0 && current ? 'current' : 'pending' }))
  const step = done < LADDER.length ? { ...LADDER[done] } : null
  return { history, path, step }
}

const host = (hostname, k8s_version, control_plane = false, ready = true) =>
  ({ hostname, k8s_version, control_plane, ready, arch: 'amd64', os_version: 'Ubuntu 24.04' })

const pulled = (hostnames, state = 'ok', reason = null) => ({
  version: null,
  checked: min(12),
  hosts: Object.fromEntries(hostnames.map(h => [h, { state, reason }])),
})

const ANY = 'any'
const SAT = { days: ['sat'], start: '22:00', end: '02:00', timezone: 'Europe/London' }
const SUN = { days: ['sun'], start: '01:00', end: '05:00', timezone: 'Europe/London' }

/* Each cluster: its preview key, name, ring, settings, hosts, Flux,
 * and the state the Cluster Manager reports. */
const make = (n, key, name, { ring = 'main', mode = 'follow', window = ANY, hold, hosts, flux = '2.10.1', state, reported = min(1) }) => ({
  key, name,
  uuid: `e0000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  settings: { mode, ring, window, ...(hold ? { hold } : {}) },
  hosts, flux: { version: flux }, reported,
  state: { pin: PIN, current: { k3s: [...new Set(hosts.map(h => h.k8s_version))], flux }, waiting_for: [], ...state },
})

function stepping_k3s () {
  const l = ladder(4)
  return {
    status: 'stepping', ...l,
    step: { ...l.step, phase: 'plans', servers: ['wc-node-1'], agents: ['wc-node-2', 'wc-node-3'], started: min(6) },
    pull: { ...pulled(['wc-node-1', 'wc-node-2', 'wc-node-3']), version: 'v1.37.2+k3s1' },
    detail: 'wc-node-2 is restarting. Edge agents on a node stop for a few minutes while it restarts.',
  }
}

const PLATFORM = [
  make(1, 'on-pin', 'press-shop-a', {
    ring: 'canary',
    hosts: [host('ps-node-1', PIN.k3s, true), host('ps-node-2', PIN.k3s), host('ps-node-3', PIN.k3s)],
    state: { status: 'on-pin', ...ladder(5), step: null, since: '2026-11-24T10:00:00Z' },
  }),
  make(2, 'stepping-k3s', 'weld-cell-3', {
    ring: 'canary',
    hosts: [host('wc-node-1', PIN.k3s, true), host('wc-node-2', 'v1.36.6+k3s1', false, false), host('wc-node-3', 'v1.36.6+k3s1')],
    state: stepping_k3s(),
  }),
  make(3, 'on-pin-2', 'cmm-room', {
    ring: 'early',
    hosts: [host('cmm-gw-1', PIN.k3s, true)],
    state: { status: 'on-pin', ...ladder(5), step: null, since: '2026-11-26T10:00:00Z' },
  }),
  make(4, 'stepping-flux', 'paint-line', {
    ring: 'early', window: SAT, flux: '2.9.6',
    hosts: [host('pl-node-1', 'v1.35.10+k3s1', true), host('pl-node-2', 'v1.35.10+k3s1')],
    state: (() => {
      const l = ladder(2)
      return { status: 'stepping', ...l, step: { ...l.step, phase: 'migrate', started: min(17) } }
    })(),
  }),
  make(5, 'waiting-window', 'machining-east', {
    ring: 'early', window: SAT,
    hosts: [host('me-cp-1', 'v1.35.10+k3s1', true), host('me-node-2', 'v1.35.10+k3s1')],
    state: (() => {
      const l = ladder(3)
      return {
        status: 'waiting-window', ...l,
        step: { ...l.step, phase: 'pull', servers: ['me-cp-1'], agents: ['me-node-2'] },
        pull: { ...pulled(['me-cp-1', 'me-node-2']), version: 'v1.36.6+k3s1' },
      }
    })(),
  }),
  make(6, 'blocked-pull', 'metrology-lab', {
    ring: 'early',
    hosts: [host('ml-gw-1', 'v1.35.10+k3s1', true)],
    state: (() => {
      const l = ladder(3)
      return {
        status: 'blocked', reason: 'image-pull', ...l,
        step: { ...l.step, phase: 'pull', servers: ['ml-gw-1'], agents: [] },
        pull: { ...pulled(['ml-gw-1'], 'failed', 'manifest unknown'), version: 'v1.36.6+k3s1' },
        detail: "ml-gw-1 can't pull the upgrade image for k3s 1.36.6.",
        error: 'Failed to pull image "registry.example/rancher/k3s-upgrade:v1.36.6-k3s1": rpc error: code = NotFound desc = manifest unknown',
      }
    })(),
  }),
  make(7, 'blocked-failed', 'composites-bay', {
    window: SAT,
    hosts: [host('cb-node-1', 'v1.36.6+k3s1', true), host('cb-node-2', 'v1.35.10+k3s1', false, false)],
    state: (() => {
      const l = ladder(3)
      const step = { ...l.step, phase: 'verify', servers: ['cb-node-1'], agents: ['cb-node-2'], started: '2026-11-29T22:01:00Z' }
      return {
        status: 'blocked', reason: 'step-failed', ...l, step,
        history: [{ ...LADDER[3], started: step.started, finished: '2026-11-29T22:31:00Z', result: 'failed', by: 'follow' }, ...l.history],
        detail: 'k3s 1.35.10 to 1.36.6 failed on cb-node-2. The node did not return Ready within 30 minutes.',
        error: 'upgrade job apply-k3s-agent-on-cb-node-2 failed: node cb-node-2 not Ready after 30m0s',
      }
    })(),
  }),
  make(8, 'blocked-not-ready', 'logistics-dock', {
    window: SUN,
    hosts: [host('ld-cp-1', 'v1.36.6+k3s1', true), host('ld-cp-2', 'v1.36.6+k3s1', true, false), host('ld-node-3', 'v1.36.6+k3s1')],
    state: {
      status: 'blocked', reason: 'node-not-ready', ...ladder(4),
      detail: 'Control-plane node ld-cp-2 has been NotReady for 4 hours.',
    },
  }),
  make(9, 'blocked-no-report', 'tooling-store-gw', {
    flux: '2.9.6', reported: days(3),
    hosts: [host('ts-gw-1', 'v1.35.10+k3s1', true)],
    state: { status: 'blocked', reason: 'no-report', ...ladder(2), detail: 'No report for 3 days.' },
  }),
  make(10, 'waiting-approval', 'assembly-hall-2', {
    mode: 'approve', window: SUN, flux: '2.9.6',
    hosts: [host('ah-cp-1', 'v1.35.1+k3s1', true), host('ah-node-2', 'v1.35.1+k3s1'), host('ah-node-3', 'v1.35.1+k3s1')],
    state: (() => {
      const l = ladder(1, { by: 'r.patel' })
      return {
        status: 'waiting-approval', ...l,
        step: { ...l.step, phase: 'pull', servers: ['ah-cp-1'], agents: ['ah-node-2', 'ah-node-3'] },
        pull: { ...pulled(['ah-cp-1', 'ah-node-2', 'ah-node-3']), version: 'v1.35.10+k3s1' },
      }
    })(),
  }),
  make(11, 'held', 'foundry-gw-01', {
    hold: { reason: 'Customer trial runs until 12 Dec.', by: 'r.patel', at: '2026-11-28T16:20:00Z' },
    hosts: [host('fg-gw-1', 'v1.36.6+k3s1', true)],
    state: (() => {
      const l = ladder(4)
      return { status: 'held', ...l, step: { ...l.step, servers: ['fg-gw-1'], agents: [] } }
    })(),
  }),
  make(12, 'below-floor', 'heat-treat-gw', {
    flux: '2.5.4',
    hosts: [host('ht-gw-1', 'v1.33.7+k3s1', true)],
    state: { status: 'below-floor', history: [], path: [], step: null, detail: "Flux 2.5.4 is older than 2.7, so central ACS can't step this cluster." },
  }),
  make(13, 'reinstall', 'packing-line', {
    hosts: [host('pl-cp-1', 'v1.36.6+k3s1', true), host('pl-gw-2', 'v1.33.9+k3s1')],
    state: {
      status: 'reinstall', step: null,
      history: [LADDER[0], LADDER[2]].map((s, i) => ({ ...s, started: FINISHED[i * 2], finished: FINISHED[i * 2], result: 'done', by: 'follow' })).reverse(),
      path: [{ ...LADDER[4], state: 'pending' }],
    },
  }),
  make(14, 'reported-only', 'test-rig-07', {
    mode: 'off', flux: '2.8.3',
    hosts: [host('tr-node-1', 'v1.33.5', true)],
    state: { status: 'reported-only', history: [], path: [], step: null },
  }),
  make(15, 'on-pin-3', 'kitting-gw', {
    window: SAT, hosts: [host('kg-gw-1', PIN.k3s, true)],
    state: { status: 'on-pin', ...ladder(5), step: null, since: '2026-11-29T10:00:00Z' },
  }),
  make(16, 'on-pin-4', 'dispatch-gw', {
    hosts: [host('dg-gw-1', PIN.k3s, true)],
    state: { status: 'on-pin', ...ladder(5), step: null, since: '2026-11-29T12:00:00Z' },
  }),
  make(17, 'on-pin-5', 'anodising-gw', {
    hosts: [host('an-gw-1', PIN.k3s, true)],
    state: { status: 'on-pin', ...ladder(5), step: null, since: '2026-11-30T10:00:00Z' },
  }),
  /* Two states the handover didn't draw. */
  make(18, 'waiting-ring', 'spray-booth', {
    hosts: [host('sb-gw-1', 'v1.36.6+k3s1', true)],
    state: (() => {
      const l = ladder(4)
      return {
        status: 'waiting-ring', reason: 'ring', ...l,
        step: { ...l.step, servers: ['sb-gw-1'], agents: [] },
        waiting_for: ['e0000000-0000-4000-8000-000000000002', 'e0000000-0000-4000-8000-000000000008'],
      }
    })(),
  }),
  make(19, 'off', 'packaging-2', {
    mode: 'off',
    hosts: [host('pk-gw-1', 'v1.36.6+k3s1', true)],
    state: { status: 'off', ...ladder(4), path: [], step: null },
  }),
]

/** The preview keys of the Platform tab's states. */
export const PLATFORM_KEYS = PLATFORM.map(c => c.key).filter(k => !/^on-pin-\d/.test(k))

/** The edge cluster store's view of every cluster, for the names. */
export const platform_clusters = PLATFORM.map(c => ({
  uuid: c.uuid, name: c.name, status: { hosts: c.hosts },
}))

/** The cluster with this preview key, or the stepping one. */
export const platform_cluster = key => PLATFORM.find(c => c.key === key) ?? PLATFORM[1]

const RELEASE = {
  running: '8.0.0',
  newest: '8.1.0',
  checked: hours(2),
  error: null,
  next: { k3s: 'v1.38.1+k3s1', flux: '2.11.0', kubernetes: ['1.35', '1.38'] },
  checks: [
    { id: 'edges-on-pin', ok: false, detail: '5 of 17 are on k3s 1.37.2 and Flux 2.10.1.' },
    { id: 'no-stuck-steps', ok: false, detail: '4 blocked, 1 held.' },
    { id: 'flux-migrated', ok: true, detail: 'All 17 edge clusters report migrated.' },
    { id: 'central-kubernetes', ok: false, detail: 'Central is on 1.34.4. ACS 8.1.0 needs 1.35 to 1.38.' },
  ],
  change: { kind: 'flux', name: 'acs', namespace: 'factory-plus', from: '8.0.0', to: '8.1.0' },
}

const CENTRAL = {
  kubernetes: { version: 'v1.34.4+rke2r1', distribution: 'rke2' },
  flux: { installed: true, version: '2.9.6' },
  acs_by_flux: { name: 'acs', namespace: 'factory-plus' },
  warnings: [
    'Kubernetes 1.34 reaches end of support on 28 Feb 2027.',
    'ACS 8.1.0 needs Kubernetes 1.35 to 1.38. Upgrade the central cluster before you upgrade ACS.',
  ],
}

/* `state` is the Platform Manager variant: '' (as drawn), calm
 * (nothing needs attention), empty (no clusters), unreachable (the
 * release list can't be read), ready, newest, helm, nomanage. */
function estate_of (state) {
  const calm = ['on-pin', 'stepping', 'waiting-window', 'waiting-ring', 'reported-only']
  let clusters = PLATFORM
  if (state === 'empty') clusters = []
  if (state === 'calm') clusters = PLATFORM.filter(c => calm.includes(c.state.status))
  let release = RELEASE
  let central = CENTRAL
  if (state === 'unreachable') {
    release = { running: '8.0.0', newest: null, checked: min(5),
      error: 'Get "https://charts.example/index.yaml": dial tcp: lookup charts.example: no such host' }
  }
  if (state === 'ready' || state === 'helm') {
    release = {
      ...RELEASE,
      checks: [
        { id: 'edges-on-pin', ok: true, detail: '16 of 16 k3s clusters are on k3s 1.37.2 and Flux 2.10.1. 1 cluster is reported only.' },
        { id: 'no-stuck-steps', ok: true, detail: 'None blocked, none held.' },
        { id: 'flux-migrated', ok: true, detail: 'All 17 edge clusters report migrated.' },
        { id: 'central-kubernetes', ok: true, detail: 'Central is on 1.36.4. ACS 8.1.0 needs 1.35 to 1.38.' },
      ],
      change: state === 'helm'
        ? { kind: 'helm', release: 'acs', namespace: 'factory-plus', chart: 'amrc-connectivity-stack/amrc-connectivity-stack', to: '8.1.0' }
        : RELEASE.change,
    }
    central = { ...CENTRAL, kubernetes: { version: 'v1.36.4+rke2r1', distribution: 'rke2' }, flux: { installed: true, version: '2.10.1' }, warnings: [] }
  }
  if (state === 'newest') release = { running: '8.0.0', newest: '8.0.0', checked: hours(2), checks: [] }
  return {
    pin: PIN, release, central,
    clusters: clusters.map(c => ({
      uuid: c.uuid, hosts: c.hosts, flux: c.flux, settings: c.settings,
      state: c.state, manage: state !== 'nomanage', reported: c.reported,
    })),
  }
}

const json = (status, body) => ({ status, json: async () => body })

/**
 * Answer the Cluster Manager's platform routes, or return undefined
 * for any other URL. `state` is the Platform Manager variant (and
 * `loading` never answers, `failed` refuses), `manage` whether the
 * viewer may change a cluster, and `key` the fixture an unknown
 * cluster UUID stands for.
 */
export async function platform_fetch ({ method = 'GET', url, body }, { state = '', manage = true, key } = {}) {
  if (url === 'v1/platform') {
    if (state === 'loading') return new Promise(() => {})
    if (state === 'failed') return json(503, null)
    return json(200, estate_of(state))
  }
  const m = /^v1\/cluster\/([^/]+)\/platform(?:\/(hold|resume|approve))?$/.exec(url ?? '')
  if (!m) return undefined
  const c = PLATFORM.find(x => x.uuid === m[1]) ?? platform_cluster(key)
  if (method === 'GET') return json(200, { settings: c.settings, state: c.state, manage })
  if (!manage) return json(403, null)
  const args = body ? JSON.parse(body) : {}
  switch (m[2]) {
    case 'hold':
      c.settings = { ...c.settings, hold: { reason: args.reason, by: 'preview', at: new Date().toISOString() } }
      c.state = { ...c.state, status: 'held', reason: undefined, detail: undefined, error: undefined }
      break
    case 'resume': {
      const { hold, ...rest } = c.settings
      c.settings = rest
      c.state = { ...c.state, status: c.state.step ? 'stepping' : 'on-pin', reason: undefined, detail: undefined, error: undefined }
      if (c.state.step) c.state.step = { ...c.state.step, phase: 'pull', started: new Date().toISOString() }
      break
    }
    case 'approve':
      c.settings = { ...c.settings, approved: { step: args.step, by: 'preview', at: new Date().toISOString() } }
      c.state = { ...c.state, status: 'waiting-window' }
      break
    default:
      c.settings = { ...c.settings, ...args }
  }
  return json(204, null)
}

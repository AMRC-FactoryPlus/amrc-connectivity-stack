/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The Platform Manager's logic: talking to the Cluster Manager, the
 * status vocabulary, the path to the pin, the settings form, the
 * attention order and the release check. Every name is made up.
 */

/* Times in the copy are the browser's own, so fix them here. */
process.env.TZ = 'UTC'

import { describe, it, expect } from 'vitest'

import {
  approve_step, get_cluster_platform, get_estate, hold_cluster, put_settings, resume_cluster,
} from '@/lib/platform-manager/api.js'
import {
  DEFAULT_WINDOW, attention_list, card_view, change_text, counts, estate_rows, form_of,
  form_problem, hold_problem, history_rows, k3s_text, laggard, next_window, node_rows,
  path_text, path_view, rank, release_view, resume_text, segments, settings_of, short,
  status_view, window_text,
} from '@/lib/platform-manager/model.js'

const client = (status, body, fail = false) => ({
  Fetch: {
    fetch: async opts => {
      client.last = opts
      if (fail) throw new Error('offline')
      return { status, json: async () => body }
    },
  },
})

const NOW = new Date('2026-12-02T14:08:00Z')
const PIN = { k3s: 'v1.37.2+k3s1', flux: '2.10.1' }
const host = (hostname, k8s_version, control_plane = false, ready = true) =>
  ({ hostname, k8s_version, control_plane, ready })

const K3S_STEP = {
  id: 'k3s-v1.37.2+k3s1', kind: 'k3s', from: 'v1.36.6+k3s1', to: 'v1.37.2+k3s1',
  phase: 'plans', servers: ['wc-node-1'], agents: ['wc-node-2', 'wc-node-3'], started: '2026-12-02T14:02:00Z',
}
const WELD = [host('wc-node-1', 'v1.37.2+k3s1', true), host('wc-node-2', 'v1.36.6+k3s1', false, false), host('wc-node-3', 'v1.36.6+k3s1')]
const PATH = [
  { id: 'flux-2.9.6', kind: 'flux', to: '2.9.6', state: 'done' },
  { id: 'k3s-v1.35.10+k3s1', kind: 'k3s', to: 'v1.35.10+k3s1', state: 'done' },
  { id: 'k3s-v1.37.2+k3s1', kind: 'k3s', to: 'v1.37.2+k3s1', state: 'current' },
]

describe('talking to the Cluster Manager', () => {
  it('reads the estate, or null if it can\'t', async () => {
    const body = { pin: PIN, release: {}, central: {}, clusters: [] }
    expect(await get_estate(client(200, body))).toEqual(body)
    expect(client.last.url).toBe('v1/platform')
    expect(client.last.cache).toBe('no-store')
    expect(await get_estate(client(500))).toBe(null)
    expect(await get_estate(client(200, [{ uuid: 'c' }]))).toBe(null)
    expect(await get_estate(client(200, {}, true))).toBe(null)
  })

  it('reads one cluster, and says when it is refused', async () => {
    const body = { settings: {}, state: {}, manage: true }
    expect(await get_cluster_platform(client(200, body), 'c1')).toEqual(body)
    expect(client.last.url).toBe('v1/cluster/c1/platform')
    expect(await get_cluster_platform(client(403), 'c1')).toEqual({ refused: true })
    expect(await get_cluster_platform(client(502), 'c1')).toBe(null)
  })

  it('sends each change to its route', async () => {
    await put_settings(client(204), 'c1', { mode: 'follow' })
    expect(client.last).toMatchObject({ method: 'PUT', url: 'v1/cluster/c1/platform' })
    expect(JSON.parse(client.last.body)).toEqual({ mode: 'follow' })
    await hold_cluster(client(204), 'c1', 'Trial')
    expect(client.last).toMatchObject({ method: 'POST', url: 'v1/cluster/c1/platform/hold' })
    expect(JSON.parse(client.last.body)).toEqual({ reason: 'Trial' })
    await resume_cluster(client(204), 'c1')
    expect(client.last.url).toBe('v1/cluster/c1/platform/resume')
    await approve_step(client(200), 'c1', 'k3s-v1.37.2+k3s1')
    expect(JSON.parse(client.last.body)).toEqual({ step: 'k3s-v1.37.2+k3s1' })
  })

  it('says why a change failed', async () => {
    await expect(hold_cluster(client(403), 'c1', 'x')).rejects.toThrow('Manage platform')
    await expect(put_settings(client(422), 'c1', {})).rejects.toThrow('refused')
    await expect(approve_step(client(409), 'c1', 's')).rejects.toThrow('moved on')
    await expect(resume_cluster(client(204, null, true), 'c1')).rejects.toThrow("Couldn't reach")
  })
})

describe('the status vocabulary', () => {
  const label = state => status_view(state).label

  it('maps every API status to its label', () => {
    expect(label({ status: 'on-pin' })).toBe('On pin')
    expect(label({ status: 'stepping' })).toBe('Stepping')
    expect(label({ status: 'waiting-window' })).toBe('Waiting for window')
    expect(label({ status: 'waiting-approval' })).toBe('Waiting for approval')
    expect(label({ status: 'waiting-ring' })).toBe('Waiting for ring')
    expect(label({ status: 'held' })).toBe('Held')
    expect(label({ status: 'blocked', reason: 'image-pull' })).toBe('Blocked')
    expect(label({ status: 'below-floor' })).toBe('Below the floor')
    expect(label({ status: 'reinstall' })).toBe('Reinstall needed')
    expect(label({ status: 'reported-only' })).toBe('Reported only')
    expect(label({ status: 'off' })).toBe('Off')
    expect(label(null)).toBe('No report yet')
    expect(label({ status: 'something-new' })).toBe('No report yet')
  })

  it('spells out why a cluster is blocked on the Platform Manager page', () => {
    const r = reason => status_view({ status: 'blocked', reason }, { reason: true }).label
    expect(r('step-failed')).toBe('Blocked: step failed')
    expect(r('image-pull')).toBe('Blocked: image pull')
    expect(r('node-not-ready')).toBe('Blocked: node NotReady')
    expect(r('no-report')).toBe('Blocked: no report')
    expect(r('repo-check')).toBe('Blocked: repo check')
    expect(r('no-controller')).toBe('Blocked: no upgrade controller')
  })

  it('puts the colour on the icon, and mutes Off and Reported only', () => {
    expect(status_view({ status: 'blocked' }).colour).toBe('text-red-500')
    expect(status_view({ status: 'waiting-ring' }).colour).toBe('text-amber-600')
    expect(status_view({ status: 'off' }).muted).toBe(true)
    expect(status_view({ status: 'on-pin' }).muted).toBeUndefined()
  })
})

describe('versions', () => {
  it('shortens versions', () => {
    expect(short('v1.37.2+k3s1')).toBe('1.37.2')
    expect(short('2.10.1')).toBe('2.10.1')
    expect(short(null)).toBe(null)
  })

  it('shows two versions when nodes differ, and the distribution when it is not k3s', () => {
    expect(k3s_text([host('a', 'v1.37.2+k3s1'), host('b', 'v1.37.2+k3s1')])).toBe('1.37.2')
    expect(k3s_text([host('a', 'v1.33.9+k3s1'), host('b', 'v1.36.6+k3s1')])).toBe('1.36.6 and 1.33.9')
    expect(k3s_text([host('a', 'v1.33.5')])).toBe('Kubernetes 1.33.5')
    expect(k3s_text([host('a', 'v1.33.5+rke2r1')])).toBe('RKE2 1.33.5')
    expect(k3s_text([])).toBe('-')
  })

  it('finds the gateway too far behind its control plane', () => {
    expect(laggard([host('pl-cp-1', 'v1.36.6+k3s1', true), host('pl-gw-2', 'v1.33.9+k3s1')]))
      .toEqual({ hostname: 'pl-gw-2', version: '1.33.9', behind: 3, plane: '1.36.6' })
    expect(laggard([host('cp', 'v1.36.6+k3s1', true), host('gw', 'v1.36.6+k3s1')])).toBe(null)
  })
})

describe('the settings form', () => {
  it('fills in the defaults for a cluster with no entry', () => {
    const f = form_of(undefined)
    expect(f).toMatchObject({ mode: 'follow', ring: 'main', windowed: true })
    expect(f.days).toEqual(DEFAULT_WINDOW.days)
    expect(window_text(DEFAULT_WINDOW, { zone: true })).toBe('Every day 05:00 to 03:30 (UTC)')
  })

  it('round-trips saved settings', () => {
    const saved = {
      mode: 'approve', ring: 'canary',
      window: { days: ['sun'], start: '01:00', end: '05:00', timezone: 'Europe/London' },
    }
    expect(settings_of(form_of(saved))).toEqual(saved)
    expect(settings_of(form_of({ mode: 'off', ring: 'early', window: 'any' })))
      .toEqual({ mode: 'off', ring: 'early', window: 'any' })
  })

  it('sends days in week order and trims the time zone', () => {
    const f = { ...form_of({}), days: ['sun', 'sat'], timezone: ' UTC ' }
    expect(settings_of(f).window).toEqual({ days: ['sat', 'sun'], start: '05:00', end: '03:30', timezone: 'UTC' })
  })

  it('says why the form can\'t be saved', () => {
    const ok = { mode: 'follow', ring: 'main', windowed: true, days: ['sat'], start: '22:00', end: '02:00', timezone: 'UTC' }
    expect(form_problem(ok)).toBe(null)
    expect(form_problem({ ...ok, windowed: false, days: [] })).toBe(null)
    expect(form_problem({ ...ok, mode: 'sometimes' })).toBe('Pick a mode.')
    expect(form_problem({ ...ok, ring: '2' })).toBe('Pick a ring.')
    expect(form_problem({ ...ok, days: [] })).toMatch('at least one day')
    expect(form_problem({ ...ok, start: '25:00' })).toMatch('HH:MM')
    expect(form_problem({ ...ok, end: '22:00' })).toMatch('different times')
    expect(form_problem({ ...ok, timezone: 'Not/AZone' })).toMatch('time zone')
  })

  it('needs a reason to hold', () => {
    expect(hold_problem('  ')).toMatch('Give a reason')
    expect(hold_problem('x'.repeat(501))).toMatch('500')
    expect(hold_problem('Customer trial runs until 12 Dec.')).toBe(null)
  })

  it('shows windows as people read them', () => {
    expect(window_text('any')).toBe('Any time')
    expect(window_text({ days: ['sat'], start: '22:00', end: '02:00' })).toBe('Sat 22:00 to 02:00')
    expect(window_text({ days: ['sun', 'sat'], start: '22:00', end: '02:00', timezone: 'Europe/London' }, { zone: true }))
      .toBe('Sat, Sun 22:00 to 02:00 (Europe/London)')
  })

  it('works out when a closed window next opens', () => {
    /* 2 Dec 2026 is a Wednesday. */
    expect(next_window({ days: ['sat'], start: '22:00', end: '02:00', timezone: 'UTC' }, NOW)).toBe('Sat 5 Dec 22:00')
    expect(next_window({ days: ['wed'], start: '22:00', end: '02:00', timezone: 'UTC' }, NOW)).toBe('Wed 2 Dec 22:00')
    expect(next_window({ days: ['wed'], start: '05:00', end: '06:00', timezone: 'UTC' }, NOW)).toBe('Wed 9 Dec 05:00')
    expect(next_window('any', NOW)).toBe(null)
  })
})

describe('the path to the pin', () => {
  const stepping = {
    status: 'stepping', pin: PIN, step: K3S_STEP, path: PATH,
    history: [{ id: 'k3s-v1.35.10+k3s1', kind: 'k3s', from: 'v1.35.1+k3s1', to: 'v1.35.10+k3s1', started: '2026-11-14T22:01:00Z', finished: '2026-11-14T22:13:00Z', result: 'done', by: 'follow' }],
  }

  it('draws one segment per step', () => {
    expect(segments(stepping)).toEqual(['done', 'done', 'current'])
    expect(segments({ ...stepping, status: 'blocked' })).toEqual(['done', 'done', 'blocked'])
    expect(segments({ ...stepping, status: 'held' })).toEqual(['done', 'done', 'pending'])
    expect(segments({ status: 'reported-only' })).toEqual([])
    expect(segments({ status: 'below-floor', path: PATH })).toEqual([])
  })

  it('says where a stepping cluster has got to', () => {
    expect(path_text({ state: stepping, hosts: WELD }, NOW)).toBe('k3s 1.37.2, node 2 of 3')
    const flux = { ...stepping, step: { id: 'flux-2.10.1', kind: 'flux', from: '2.9.6', to: '2.10.1', phase: 'migrate' } }
    expect(path_text({ state: flux, hosts: WELD }, NOW)).toBe('Flux 2.10.1, migrate running')
  })

  it('says why a blocked cluster is stuck', () => {
    const blocked = reason => ({ status: 'blocked', reason, step: { kind: 'k3s', to: 'v1.36.6+k3s1' } })
    expect(path_text({ state: blocked('image-pull') }, NOW)).toBe("k3s 1.36.6 can't pull")
    expect(path_text({ state: blocked('step-failed') }, NOW)).toBe('k3s 1.36.6 failed')
    expect(path_text({ state: blocked('node-not-ready'), hosts: [host('ld-cp-2', 'v1.36.6+k3s1', true, false)] }, NOW)).toBe('ld-cp-2 NotReady')
    expect(path_text({ state: blocked('no-report'), reported: '2026-11-29T09:14:00Z' }, NOW)).toBe('no report for 3 days')
    expect(path_text({ state: { status: 'on-pin', since: '2026-11-24T10:00:00Z' } }, NOW)).toBe('since 24 Nov 2026')
    expect(path_text({ state: { status: 'reported-only' } }, NOW)).toBe('not k3s, never upgraded')
  })

  it('builds the stepper with dates from the history and the pin last', () => {
    const items = path_view(stepping, { hosts: WELD, now: NOW })
    expect(items.map(i => [i.label, i.mark, i.sub])).toEqual([
      ['Flux 2.9.6', 'done', 'Done'],
      ['k3s 1.35.10', 'done', 'Done 14 Nov'],
      ['k3s 1.37.2', 'running', 'Pin. Node 2 of 3'],
    ])
  })

  it('takes finished steps from the history when the path is empty', () => {
    const items = path_view({ status: 'on-pin', path: [], history: stepping.history })
    expect(items).toEqual([{ label: 'k3s 1.35.10', mark: 'done', sub: 'Pin. Done 14 Nov' }])
  })

  it('reshapes the path for a cluster below the floor or needing a reinstall', () => {
    expect(path_view({ status: 'below-floor', pin: PIN }).map(i => i.label))
      .toEqual(['Flux and k3s by hand', 'Steps by central ACS', 'k3s 1.37.2'])
    const items = path_view({ status: 'reinstall', path: [{ ...PATH[2], state: 'pending' }], history: stepping.history },
      { hosts: [host('pl-cp-1', 'v1.36.6+k3s1', true), host('pl-gw-2', 'v1.33.9+k3s1')] })
    expect(items.map(i => [i.label, i.mark])).toEqual([
      ['k3s 1.35.10', 'done'], ['Reinstall pl-gw-2', 'blocked'], ['k3s 1.37.2', 'pending'],
    ])
    expect(path_view({ status: 'reported-only' })).toEqual([])
  })

  it('marks the step waiting for approval or the window', () => {
    const waiting = { ...stepping, status: 'waiting-approval', path: [...PATH.slice(0, 2), { ...PATH[2] }, { id: 'x', kind: 'k3s', to: 'v1.38.0+k3s1', state: 'pending' }] }
    expect(path_view(waiting).slice(2).map(i => [i.mark, i.sub])).toEqual([['waiting', 'Needs approval'], ['pending', 'Pin']])
    const windowed = { ...stepping, status: 'waiting-window' }
    expect(path_view(windowed, { settings: { window: { days: ['sat'], start: '22:00', end: '02:00', timezone: 'UTC' } }, now: NOW })[2].sub)
      .toBe('Pin. Sat 5 Dec 22:00')
  })
})

describe('the nodes and the history', () => {
  it('shows each node\'s pull test and part in the step', () => {
    const state = {
      status: 'stepping', step: K3S_STEP,
      pull: { checked: '2026-12-02T13:58:00Z', hosts: { 'wc-node-1': { state: 'ok' }, 'wc-node-2': { state: 'failed', reason: 'manifest unknown' } } },
    }
    const rows = node_rows(WELD, state)
    expect(rows.map(r => r.part.label)).toEqual(['Done', 'Restarting', 'Next'])
    expect(rows[2].part.detail).toBe('after wc-node-2')
    expect(rows.map(r => r.pull.state)).toEqual(['passed', 'failed', 'none'])
    expect(rows[1].target).toBe('1.37.2')
    expect(node_rows(WELD, { status: 'on-pin' })[0].part).toBe(null)
  })

  it('lists the steps newest first, with the one under way on top', () => {
    const state = {
      status: 'stepping', step: K3S_STEP,
      history: [{ id: 'flux-2.10.1', kind: 'flux', from: '2.9.6', to: '2.10.1', started: '2026-11-21T10:15:00Z', finished: '2026-11-21T10:18:00Z', result: 'done', by: 'r.patel' }],
    }
    expect(history_rows(state, { now: NOW })).toEqual([
      { id: K3S_STEP.id, started: 'Today 14:02', step: 'k3s 1.36.6 to 1.37.2', result: 'running', took: '6 min so far', by: 'Follow' },
      { id: 'flux-2.10.1', started: '21 Nov 2026 10:15', step: 'Flux 2.9.6 to 2.10.1', result: 'done', took: '3 min', by: 'Approved by r.patel' },
    ])
  })
})

describe('the status card', () => {
  it('names the step and its node while stepping', () => {
    const card = card_view({ state: { status: 'stepping', step: K3S_STEP }, hosts: WELD, manage: true, now: NOW })
    expect(card.headline).toBe('k3s 1.36.6 to 1.37.2, node 2 of 3')
    expect(card.detail).toContain('Started today 14:02.')
    expect(card.actions).toEqual(['hold'])
  })

  it('offers nothing to someone without Manage platform', () => {
    const card = card_view({ state: { status: 'waiting-approval', step: K3S_STEP }, hosts: WELD, manage: false })
    expect(card.headline).toBe('k3s 1.36.6 to 1.37.2 is ready to start')
    expect(card.actions).toEqual([])
    expect(card_view({ state: { status: 'waiting-approval', step: K3S_STEP }, hosts: WELD, manage: true }).actions)
      .toEqual(['approve', 'hold'])
  })

  it('shows the raw error and what to do when blocked', () => {
    const card = card_view({ state: { status: 'blocked', reason: 'image-pull', detail: "ml-gw-1 can't pull the upgrade image.", error: 'manifest unknown' } })
    expect(card.headline).toBe("ml-gw-1 can't pull the upgrade image.")
    expect(card.error).toBe('manifest unknown')
    expect(card.todo).toMatch('pull test passes')
  })

  it('says who held a cluster and why', () => {
    const settings = { hold: { reason: 'Customer trial runs until 12 Dec.', by: 'r.patel', at: '2026-11-28T16:20:00Z' } }
    const card = card_view({ state: { status: 'held', step: K3S_STEP }, settings, manage: true })
    expect(card.headline).toBe('Held by r.patel on 28 Nov 2026 16:20')
    expect(card.quote).toBe('Customer trial runs until 12 Dec.')
    expect(card.actions).toEqual(['resume'])
    expect(resume_text({ state: { status: 'held', step: { ...K3S_STEP, servers: ['fg-gw-1'], agents: [] } }, settings }))
      .toBe('Held by r.patel on 28 Nov 2026 16:20: "Customer trial runs until 12 Dec." The next step is k3s 1.36.6 to 1.37.2. It restarts 1 node, and its edge agents stop for a few minutes.')
  })

  it('counts the clusters an earlier ring is waiting for', () => {
    const card = card_view({ state: { status: 'waiting-ring', step: K3S_STEP, waiting_for: ['a', 'b'] }, settings: { ring: 'early' } })
    expect(card.detail).toBe('Waiting for 2 clusters in earlier rings to reach 1.37.2. This cluster is in ring early.')
  })
})

describe('the estate', () => {
  const c = (uuid, status, extra = {}) => ({ uuid, hosts: [host('h', 'v1.37.2+k3s1', true)], state: { status, ...extra }, settings: {}, manage: true })
  const estate = [
    c('a', 'on-pin'),
    c('b', 'held'),
    c('c', 'blocked', { reason: 'no-report' }),
    c('d', 'stepping', { step: K3S_STEP }),
    c('e', 'waiting-approval', { step: K3S_STEP }),
    c('f', 'blocked', { reason: 'step-failed' }),
    c('g', 'reinstall'),
    c('h', 'below-floor'),
    c('i', 'reported-only'),
    c('j', 'waiting-window', { step: K3S_STEP }),
  ]
  const names = new Map(estate.map(x => [x.uuid, `cluster-${x.uuid}`]))

  it('orders the attention list blocked first, then waiting for a person', () => {
    expect(attention_list(estate, names, NOW).map(a => a.uuid)).toEqual(['f', 'c', 'e', 'g', 'h', 'b'])
  })

  it('sorts the table by attention, then progress, then on the pin', () => {
    expect(estate_rows(estate, names, NOW).map(r => r.uuid)).toEqual(['f', 'c', 'e', 'g', 'h', 'b', 'd', 'j', 'a', 'i'])
    expect(rank({ status: 'blocked', reason: 'step-failed' })).toBeLessThan(rank({ status: 'blocked', reason: 'image-pull' }))
  })

  it('counts the filter tabs', () => {
    expect(counts(estate_rows(estate, names, NOW))).toEqual({ all: 10, attention: 6, progress: 2, 'on-pin': 1, reported: 1 })
  })

  it('offers Approve and Resume only to people who may manage the cluster', () => {
    const list = attention_list(estate, names, NOW)
    expect(list.find(a => a.uuid === 'e').action).toBe('approve')
    expect(list.find(a => a.uuid === 'b').action).toBe('resume')
    expect(list.find(a => a.uuid === 'g').action).toBe('depot')
    expect(list.find(a => a.uuid === 'h').action).toBe('guide')
    const locked = attention_list(estate.map(x => ({ ...x, manage: false })), names, NOW)
    expect(locked.find(a => a.uuid === 'e').action).toBe('open')
    expect(locked.find(a => a.uuid === 'b').action).toBe('open')
  })

  it('shows ring, mode and node count under the name', () => {
    expect(attention_list(estate, names, NOW)[0].meta).toBe('main · Follow · 1 node')
  })

  it('marks last-known versions for a cluster that stopped reporting', () => {
    const rows = estate_rows(estate, names, NOW)
    expect(rows.find(r => r.uuid === 'c').stale).toBe(true)
    expect(rows.find(r => r.uuid === 'a').stale).toBe(false)
  })
})

describe('the release check', () => {
  const release = {
    running: '8.0.0', newest: '8.1.0', checked: '2026-12-02T12:00:00Z',
    next: { k3s: 'v1.38.1+k3s1', flux: '2.11.0' },
    checks: [
      { id: 'central-kubernetes', ok: true },
      { id: 'edges-on-pin', ok: false, detail: '5 of 17' },
      { id: 'flux-migrated', ok: true },
      { id: 'no-stuck-steps', ok: true },
    ],
    change: { kind: 'flux', name: 'acs', namespace: 'factory-plus', from: '8.0.0', to: '8.1.0' },
  }

  it('is not ready while any check fails, with the checks in order', () => {
    const v = release_view(release)
    expect(v.state).toBe('not-ready')
    expect(v.checks.map(c => c.label)).toEqual([
      'Every edge cluster on the current pin', 'No step stuck or held',
      'Flux stored API versions migrated', 'Central Kubernetes inside the 8.1.0 range',
    ])
  })

  it('is ready when every check passes', () => {
    expect(release_view({ ...release, checks: release.checks.map(c => ({ ...c, ok: true })) }).state).toBe('ready')
  })

  it('knows when it is already on the newest release, or can\'t tell', () => {
    expect(release_view({ running: '8.1.0', newest: '8.1.0' }).state).toBe('newest')
    const v = release_view({ running: '8.0.0', newest: null, error: 'no such host' })
    expect(v).toMatchObject({ state: 'unreachable', error: 'no such host' })
    expect(release_view(null).state).toBe('unreachable')
  })

  it('writes the change for a Flux or a helm install', () => {
    expect(change_text(release.change).text).toBe('spec:\n  chart:\n    spec:\n      version: "8.1.0"   # was "8.0.0"')
    const helm = change_text({ kind: 'helm', release: 'acs', namespace: 'factory-plus', chart: 'amrc-connectivity-stack/amrc-connectivity-stack', to: '8.1.0' })
    expect(helm.text).toBe('helm upgrade acs \\\n  amrc-connectivity-stack/amrc-connectivity-stack \\\n  --namespace factory-plus \\\n  --version 8.1.0 \\\n  --values values.yaml')
    expect(change_text(null)).toBe(null)
  })
})

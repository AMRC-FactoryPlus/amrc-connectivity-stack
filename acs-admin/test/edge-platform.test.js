/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { describe, it, expect } from 'vitest'

import {
  form_of, form_problem, get_platform, list_platform, oldest_version,
  put_platform, row_of, settings_of, state_detail, state_view, window_text,
} from '@/lib/edge-platform.js'

const client = (status, body, fail = false) => ({
  Fetch: {
    fetch: async opts => {
      client.last = opts
      if (fail) throw new Error('offline')
      return { status, json: async () => body }
    },
  },
})

describe('talking to the Cluster Manager', () => {
  it('lists the estate, or null if it can\'t', async () => {
    expect(await list_platform(client(200, [{ uuid: 'c' }]))).toEqual([{ uuid: 'c' }])
    expect(client.last.url).toBe('v1/platform')
    expect(client.last.cache).toBe('no-store')
    expect(await list_platform(client(500))).toBe(null)
    expect(await list_platform(client(200, {}, true))).toBe(null)
  })

  it('reads one cluster', async () => {
    const body = { settings: {}, state: {}, manage: true }
    expect(await get_platform(client(200, body), 'c1')).toEqual(body)
    expect(client.last.url).toBe('v1/cluster/c1/platform')
    expect(await get_platform(client(403), 'c1')).toBe(null)
  })

  it('saves settings, and says why it couldn\'t', async () => {
    await put_platform(client(204), 'c1', { k3s: 'follow' })
    expect(client.last.method).toBe('PUT')
    expect(JSON.parse(client.last.body)).toEqual({ k3s: 'follow' })
    await expect(put_platform(client(403), 'c1', {})).rejects.toThrow(/can't change/)
    await expect(put_platform(client(422), 'c1', {})).rejects.toThrow(/refused/)
    await expect(put_platform(client(0, null, true), 'c1', {})).rejects.toThrow(/reach/)
  })
})

describe('the settings form', () => {
  it('round-trips settings', () => {
    const s = { k3s: 'follow', hold: true, ring: 2,
      window: { days: ['sat', 'sun'], start: '22:00', end: '04:00', timezone: 'Europe/London' } }
    expect(settings_of(form_of(s))).toEqual(s)
  })

  it('leaves defaults out', () => {
    expect(settings_of(form_of({}))).toEqual({ k3s: 'off' })
    expect(settings_of({ ...form_of({}), follow: true, windowed: true }))
      .toEqual({ k3s: 'follow', window: { days: ['sat', 'sun'], start: '22:00', end: '04:00' } })
  })

  it('keeps days in week order', () => {
    const f = { ...form_of({}), windowed: true, days: ['sun', 'mon'] }
    expect(settings_of(f).window.days).toEqual(['mon', 'sun'])
  })

  it('says what is wrong', () => {
    const ok = { ...form_of({}), windowed: true }
    expect(form_problem(ok)).toBe(null)
    expect(form_problem({ ...ok, ring: -1 })).toMatch(/ring/)
    expect(form_problem({ ...ok, ring: 1.5 })).toMatch(/ring/)
    expect(form_problem({ ...ok, days: [] })).toMatch(/day/)
    expect(form_problem({ ...ok, start: '25:00' })).toMatch(/HH:MM/)
    expect(form_problem({ ...ok, end: '22:00' })).toMatch(/different/)
    expect(form_problem({ ...ok, windowed: false, days: [] })).toBe(null)
  })
})

describe('showing state', () => {
  it('names every state the Cluster Manager writes', () => {
    for (const s of ['off', 'held', 'unknown', 'no-controller', 'unsupported',
      'blocked', 'waiting', 'ring', 'pulling', 'pull-failed', 'upgrading', 'done'])
      expect(state_view({ state: s }).label).not.toBe('Not checked yet')
    expect(state_view(undefined).label).toBe('Not checked yet')
  })

  it('explains the state', () => {
    expect(state_detail({ state: 'upgrading', version: 'v1.33.13+k3s2', servers: ['gw'], agents: [] }))
      .toBe('Moving gw to v1.33.13+k3s2, one host at a time.')
    expect(state_detail({ state: 'pull-failed', reason: "gw can't pull the upgrade images: timeout" }))
      .toBe("gw can't pull the upgrade images: timeout")
    expect(state_detail(undefined)).toBe(null)
  })

  it('shows a window', () => {
    expect(window_text(undefined)).toBe('Any time')
    expect(window_text({ days: ['sun', 'sat'], start: '22:00', end: '04:00' }))
      .toBe('Sat, Sun 22:00-04:00 UTC')
  })

  it('finds the oldest host, and shows a host that isn\'t k3s', () => {
    const h = v => ({ k8s_version: v })
    expect(oldest_version([h('v1.34.13+k3s1'), h('v1.9.1+k3s1'), h('v1.33.13+k3s2')]))
      .toBe('v1.9.1+k3s1')
    expect(oldest_version([h('v1.34.13+k3s1'), h('v1.30.4+rke2r1')])).toBe('v1.30.4+rke2r1')
    expect(oldest_version([])).toBe(null)
  })

  it('makes a table row', () => {
    const r = row_of({
      uuid: 'c1', manage: true,
      hosts: [{ k8s_version: 'v1.32.13+k3s1' }, { k8s_version: 'v1.33.13+k3s2' }],
      settings: { k3s: 'follow', ring: 1 },
      state: { k3s: { state: 'upgrading', version: 'v1.33.13+k3s2', pin: 'v1.34.13+k3s1', servers: [], agents: ['a'] } },
    }, new Map([['c1', 'Line 1']]))
    expect(r).toMatchObject({ name: 'Line 1', version: 'v1.32.13+k3s1', mixed: true,
      target: 'v1.33.13+k3s2', pin: 'v1.34.13+k3s1', label: 'Upgrading', tone: 'busy',
      follow: true, ring: 1, window: 'Any time', manage: true })
  })
})

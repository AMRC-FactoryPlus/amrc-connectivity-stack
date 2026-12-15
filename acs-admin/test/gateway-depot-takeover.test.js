/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/**
 * Taking the place of a host in an edge cluster the Gateway Depot did
 * not build: what the approve form offers and sends, and how the
 * gateway is then onboarded, with or without the cluster's sealing keys.
 */

import { describe, it, expect } from 'vitest'

import {
  TAKE_HOST, approve_body, erase_lines, host_options, new_approve_form, validate_approve,
} from '../src/lib/gateway-depot/approve.js'
import {
  count_sealing_keys, new_onboard_form, onboard_body, onboard_kind, takes_cluster,
} from '../src/lib/gateway-depot/onboard.js'
import { relation_of } from '../src/lib/gateway-depot/model.js'

const filled = over => ({
  ...new_approve_form('fplusadmin'),
  north: 'aa', south: '', disk: '/dev/sda', ...over,
})

describe('approving a gateway that takes the place of a host', () => {
  it('needs a cluster and a host', () => {
    expect(validate_approve(filled({ replaces: TAKE_HOST })).takeCluster).toBeTruthy()
    expect(validate_approve(filled({ replaces: TAKE_HOST, takeCluster: 'c1' })).takeHost).toBeTruthy()
    expect(validate_approve(filled({ replaces: TAKE_HOST, takeCluster: 'c1', takeHost: 'fpcgw-bd37' }))).toEqual({})
  })

  it('sends the host and whether to keep its name', () => {
    const body = approve_body(filled({ replaces: TAKE_HOST, takeCluster: 'c1', takeHost: 'fpcgw-bd37' }))
    expect(body.takes_over).toEqual({ cluster: 'c1', host: 'fpcgw-bd37' })
    expect(body.keep_hostname).toBe(true)
    expect(body.replaces).toBeUndefined()
    expect(approve_body(filled({})).takes_over).toBeUndefined()
  })

  it('names the host in the erase confirmation', () => {
    const gw = { inventory: { serial: 'S1', nics: [{ mac: 'aa' }], disks: [{ path: '/dev/sda', size: 1e11 }] } }
    const lines = erase_lines(filled({ replaces: TAKE_HOST, takeCluster: 'c1', takeHost: 'fpcgw-bd37' }), gw)
    expect(lines.map(l => l.text)).toContain('Takes the place of: fpcgw-bd37, keeping its hostname')
  })

  it('offers hosts that no gateway has taken, and says what each was', () => {
    const opts = host_options([
      { hostname: 'fpcgw-lead', control_plane: true, ready: true, reported: true, deployments: 2 },
      { hostname: 'fpcgw-gone', reported: false, deployments: 1 },
      { hostname: 'fpcgw-depot', reported: true, ready: true, gateway: 'g9' },
      { hostname: 'fpcgw-taken', reported: true, ready: true, taken_by: 'other' },
      { hostname: 'fpcgw-mine', reported: true, ready: true, taken_by: 'me' },
    ], 'me')
    expect(opts.map(o => o.disabled)).toEqual([false, false, true, true, false])
    expect(opts[0].detail).toBe('Control plane · 2 deployments pinned to it · Ready')
    expect(opts[1].detail).toBe('Worker · 1 deployment pinned to it · No longer reported by the cluster')
  })
})

describe('onboarding a gateway that took the place of a host', () => {
  const leader = { id: 'g1', takes_over: { cluster: { uuid: 'c1', name: 'Cell_7' }, host: 'fpcgw-lead', control_plane: true } }
  const worker = { id: 'g2', takes_over: { cluster: { uuid: 'c1', name: 'Cell_7' }, host: 'fpcgw-bd37', control_plane: false } }

  it('takes over the cluster for a control plane, and joins it for a worker', () => {
    expect(onboard_kind(leader)).toBe('leader')
    expect(onboard_kind(worker)).toBe('worker')
    expect(onboard_kind({ replaces: 'x' })).toBe('replace')
    expect(onboard_kind({})).toBe('new')
    expect(takes_cluster(leader)).toBe(true)
    expect(takes_cluster(worker)).toBe(false)
    expect(new_onboard_form(worker)).toMatchObject({ mode: 'join', server: 'c1' })
    expect(new_onboard_form(leader).mode).toBe('create')
  })

  it('sends the sealing keys only when there are some', () => {
    const F = new_onboard_form(leader)
    expect(onboard_body(F, '', [], true)).toEqual({ mode: 'create' })
    expect(onboard_body(F, '', [], true, '{"kind":"List"}')).toEqual({ mode: 'create', sealing_key: '{"kind":"List"}' })
  })

  it('counts the keys in a file before it is sent', () => {
    const list = JSON.stringify({ kind: 'List', items: [{ kind: 'Secret' }, { kind: 'Secret' }] })
    expect(count_sealing_keys(list)).toBe(2)
    expect(count_sealing_keys(JSON.stringify({ kind: 'Secret' }))).toBe(1)
    expect(count_sealing_keys('apiVersion: v1')).toBe(null)
    expect(count_sealing_keys('')).toBe(0)
  })

  it('says which host a gateway took the place of', () => {
    expect(relation_of({ ...worker, state: 'ready', settings: { hostname: 'fpcgw-bd37' } }, []).text)
      .toBe('Takes the place of fpcgw-bd37 in Cell_7, keeping its hostname')
    expect(relation_of({ ...leader, state: 'onboarded', settings: {} }, []).text)
      .toBe('Took the place of fpcgw-lead in Cell_7, with a new hostname')
  })
})

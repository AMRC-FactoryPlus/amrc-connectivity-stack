/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/**
 * The onboarding form: which edge clusters a gateway can join, what the
 * form refuses, and what it sends. Onboarding takes no Factory+
 * administrator login: the service asks the Cluster Manager itself.
 */

import { describe, it, expect } from 'vitest'

import {
  MANUAL, can_join, cluster_key, cluster_name_taken, default_update_time, even_control_planes, join_choices, join_options, needs_manual,
  new_onboard_form, onboard_body, takes_control_plane, valid_cluster_url, valid_pod_gc, valid_update_time, validate_onboard,
} from '../src/lib/gateway-depot/onboard.js'

const NOW = 1795090000000

const first = (id, cluster, over = {}) => ({
  id, state: 'onboarded', online: true, last_seen: NOW - 5 * 60 * 1000,
  report: { hostname: 'fpcgw-' + id },
  onboard: { mode: 'create', cluster: { uuid: cluster, name: cluster } },
  ...over,
})
const me = { id: 'me', state: 'ready', online: true, report: { hostname: 'fpcgw-me' } }

/* What GET v1/cluster returns. */
const cluster = (uuid, name, gateway = null, hosts = []) => ({ uuid, name, reported: true, hosts, gateway })

describe('cluster join candidates', () => {
  it('matches each cluster to the gateway the service names', () => {
    const a = first('a', 'c-a')
    const choices = join_choices([cluster('c-a', 'Cell01', 'a', ['h1', 'h2'])], [a, me], me)
    expect(choices).toEqual([{ key: 'c-a', name: 'Cell01', gateway: a, not_ready: false, hosts: 2, control_planes: 1, etcd: true, update_time: null }])
    expect(can_join(choices[0])).toBe(true)
  })

  it('lists a cluster the depot did not build, which needs an address and a token', () => {
    const [ch] = join_choices([cluster('c-x', 'Legacy')], [me], me)
    expect(ch).toMatchObject({ key: 'c-x', gateway: null, not_ready: false })
    expect(can_join(ch)).toBe(true)
    expect(needs_manual('c-x', ch)).toBe(true)
  })

  it('treats a cluster whose gateway record has been removed the same way', () => {
    const [ch] = join_choices([cluster('c-a', 'Cell01', 'removed')], [me], me)
    expect(ch.gateway).toBe(null)
    expect(needs_manual('c-a', ch)).toBe(true)
  })

  it('cannot join a cluster whose control plane is not in contact', () => {
    const [ch] = join_choices([cluster('c-a', 'Cell01', 'a')], [first('a', 'c-a', { online: false }), me], me)
    expect(can_join(ch)).toBe(false)
  })

  it('cannot join a cluster whose control plane has not finished onboarding', () => {
    const [ch] = join_choices([cluster('c-a', 'Cell01', 'a')], [first('a', 'c-a', { state: 'onboarding' }), me], me)
    expect(ch.not_ready).toBe(true)
    expect(can_join(ch)).toBe(false)
  })

  it('follows a replaced gateway to the one that took over its cluster', () => {
    const old = first('old', 'c-a', { state: 'replaced', online: false, replaced_by: 'new' })
    const fresh = first('new', 'c-a', { replaces: 'old' })
    const [ch] = join_choices([cluster('c-a', 'Cell01', 'old')], [old, fresh, me], me)
    expect(ch.gateway).toBe(fresh)
    expect(can_join(ch)).toBe(true)
  })

  it('does not offer the cluster this gateway made itself', () => {
    const retry = { ...me, state: 'failed', onboard: { mode: 'create', cluster: { uuid: 'c-me', name_given: 'Mine' } } }
    expect(join_choices([cluster('c-me', 'Mine', 'me'), cluster('c-a', 'Cell01', 'a')], [first('a', 'c-a'), retry], retry).map(c => c.key))
      .toEqual(['c-a'])
  })

  it('sorts by name, and accepts a host count as well as a host list', () => {
    const choices = join_choices([cluster('2', 'Weld', null, 3), cluster('1', 'Anodise', null, [])], [me], me)
    expect(choices.map(c => [c.name, c.hosts])).toEqual([['Anodise', 0], ['Weld', 3]])
  })

  it('falls back to the gateways when the cluster list has not answered', () => {
    const a = first('a', 'c-a')
    const joiner = { id: 'j', state: 'onboarded', online: true, onboard: { mode: 'join', server: 'a' } }
    const choices = join_choices(null, [a, joiner, first('b', 'c-b', { state: 'onboarding' }), me], me)
    expect(choices.map(c => [c.key, c.gateway.id])).toEqual([['c-a', 'a']])
  })

  it('describes each choice, and always offers a cluster that is not listed', () => {
    const list = [
      cluster('1', 'Anodise', 'up', ['h1']),
      cluster('2', 'Bond', 'down', ['h1', 'h2']),
      cluster('3', 'Cure', 'busy'),
      cluster('4', 'Legacy'),
    ]
    const gateways = [first('up', '1'), first('down', '2', { online: false }), first('busy', '3', { state: 'onboarding' }), me]
    expect(join_options(join_choices(list, gateways, me), NOW)).toEqual([
      { value: '1', title: 'Anodise', disabled: false, detail: '1 host · Control plane fpcgw-up, in contact' },
      { value: '2', title: 'Bond', disabled: true, detail: '2 hosts · Its control plane, fpcgw-down, is not in contact (last seen 5 minutes ago), so it cannot make a join token' },
      { value: '3', title: 'Cure', disabled: true, detail: 'Its control plane, fpcgw-busy, has not finished onboarding' },
      { value: '4', title: 'Legacy', disabled: false, detail: 'Not built with Gateway Depot' },
      { value: MANUAL, title: 'A cluster that is not listed', detail: 'Needs the cluster’s address and its join token.' },
    ])
  })
})

describe('the cluster name', () => {
  const clusters = [cluster('1', 'Cell 01 B'), cluster('2', 'Weld')]

  it('compares names the way Factory+ does', () => {
    expect(cluster_key(' Cell-01  B ')).toBe('cell_01_b')
    expect(cluster_name_taken('cell_01-B', clusters, me)).toBe(true)
    expect(cluster_name_taken('Cell01', clusters, me)).toBe(false)
  })

  it('does not warn about the name this gateway already gave', () => {
    const retry = { ...me, state: 'failed', onboard: { mode: 'create', cluster: { uuid: '2', name: 'Weld', name_given: 'Weld' } } }
    expect(cluster_name_taken('Weld', clusters, retry)).toBe(false)
    expect(cluster_name_taken('Weld', clusters, me)).toBe(true)
  })

  it('says nothing until there is a name and a cluster list', () => {
    expect(cluster_name_taken('', clusters, me)).toBe(false)
    expect(cluster_name_taken('Weld', null, me)).toBe(false)
  })

  it('starts from the gateway\'s hostname', () => {
    expect(new_onboard_form(me)).toEqual({ mode: 'create', cluster: 'fpcgw-me', server: null, role: 'worker', url: '', podGc: '', updateTime: '', touchedCluster: false })
  })
})

describe('validating and sending', () => {
  const a = first('a', 'c-a')
  const choices = join_choices([cluster('c-a', 'Cell01', 'a'), cluster('c-x', 'Legacy'), cluster('c-d', 'Down', 'd')],
    [a, first('d', 'c-d', { online: false }), me], me)
  const form = over => ({ ...new_onboard_form(me), ...over })

  it('creating a cluster needs only its name', () => {
    expect(validate_onboard(form({ cluster: ' ' }), '', choices, false)).toEqual({ cluster: 'Enter a name for the cluster.' })
    expect(validate_onboard(form({ cluster: 'Cell01' }), '', choices, false)).toEqual({})
    expect(onboard_body(form({ cluster: ' Cell01 ' }), '', choices, false)).toEqual({ mode: 'create', cluster_name: 'Cell01' })
  })

  it('sends the finished pod limit for a new cluster only when it is set', () => {
    expect(onboard_body(form({ cluster: 'Cell01', podGc: ' 500 ' }), '', choices, false))
      .toEqual({ mode: 'create', cluster_name: 'Cell01', terminated_pod_gc_threshold: '500' })
    expect(onboard_body(form({ podGc: '500' }), '', choices, true)).toEqual({ mode: 'create', terminated_pod_gc_threshold: '500' })
    expect(onboard_body(form({ mode: 'join', server: 'c-a', podGc: '500' }), '', choices, false)).toEqual({ mode: 'join', server: 'a', role: 'worker' })
  })

  it('checks the finished pod limit', () => {
    for (const ok of ['', ' ', '1', '500', '9999999']) expect(valid_pod_gc(ok), ok).toBe(true)
    for (const bad of ['0', '-1', '12.5', 'lots', '10000000']) expect(valid_pod_gc(bad), bad).toBe(false)
    expect(validate_onboard(form({ cluster: 'Cell01', podGc: 'lots' }), '', choices, false))
      .toEqual({ podGc: 'Enter a whole number from 1 to 9999999, or leave this empty.' })
    expect(validate_onboard(form({ mode: 'join', server: 'c-a', podGc: 'lots' }), '', choices, false)).toEqual({})
  })

  it('a replacement gateway needs nothing but the button', () => {
    expect(validate_onboard(form({ cluster: '', mode: 'join' }), '', choices, true)).toEqual({})
    expect(onboard_body(form({ cluster: 'ignored', mode: 'join', server: 'c-a' }), 'secret', choices, true)).toEqual({ mode: 'create' })
  })

  it('never sends a username or a password', () => {
    for (const body of [
      onboard_body(form({ cluster: 'Cell01' }), '', choices, false),
      onboard_body(form({}), '', choices, true),
      onboard_body(form({ mode: 'join', server: 'c-a' }), '', choices, false),
    ]) {
      expect(body).not.toHaveProperty('username')
      expect(body).not.toHaveProperty('password')
    }
  })

  it('joining a cluster the depot built sends its first gateway', () => {
    expect(validate_onboard(form({ mode: 'join', server: 'c-a' }), '', choices, false)).toEqual({})
    expect(onboard_body(form({ mode: 'join', server: 'c-a' }), '', choices, false)).toEqual({ mode: 'join', server: 'a', role: 'worker' })
  })

  it('joining needs a cluster to be chosen, and one that can make a token', () => {
    expect(validate_onboard(form({ mode: 'join' }), '', choices, false)).toEqual({ server: 'Choose the edge cluster to join.' })
    expect(validate_onboard(form({ mode: 'join', server: 'c-gone' }), '', choices, false)).toEqual({ server: 'Choose the edge cluster to join.' })
    expect(validate_onboard(form({ mode: 'join', server: 'c-d' }), '', choices, false)).toEqual({
      server: 'The control plane of that cluster cannot make a join token yet, so wait or choose another cluster.',
    })
  })

  it('joining a cluster the depot did not build needs its address and token', () => {
    for (const server of ['c-x', MANUAL]) {
      expect(validate_onboard(form({ mode: 'join', server }), ' ', choices, false)).toEqual({
        url: 'Enter the address in the form https://host:6443.',
        token: 'Enter the join token.',
      })
      const full = form({ mode: 'join', server, url: ' https://192.0.2.9:6443 ' })
      expect(validate_onboard(full, 'K10abc::server:xyz', choices, false)).toEqual({})
      expect(onboard_body(full, ' K10abc::server:xyz ', choices, false))
        .toEqual({ mode: 'join', k3s_url: 'https://192.0.2.9:6443', k3s_token: 'K10abc::server:xyz' })
    }
  })

  it('checks the cluster address', () => {
    expect(valid_cluster_url('https://host:6443')).toBe(true)
    for (const bad of ['', 'host:6443', 'http://host:6443', 'https://', 'https://ho st'])
      expect(valid_cluster_url(bad), bad).toBe(false)
  })
})

describe('joining as a control plane', () => {
  const a = first('a', 'c-a')
  const choices = join_choices([
    cluster('c-a', 'Cell01', 'a'),
    { ...cluster('c-3', 'Three', 'a'), control_planes: 3, etcd: true },
    cluster('c-x', 'Legacy'),
  ], [a, me], me)
  const pick = key => choices.find(c => c.key === key)
  const form = over => ({ ...new_onboard_form(me), mode: 'join', ...over })

  it('is offered only for a cluster the depot created', () => {
    expect(takes_control_plane(pick('c-a'))).toBe(true)
    expect(takes_control_plane(pick('c-x'))).toBe(false)
    expect(takes_control_plane(null)).toBe(false)
    expect(validate_onboard(form({ server: MANUAL, role: 'control-plane', url: 'https://h:6443' }), 't', choices, false))
      .toEqual({ role: 'Only a cluster the Gateway Depot created can take another control plane.' })
  })

  it('sends the role with the control plane gateway to join through', () => {
    expect(validate_onboard(form({ server: 'c-a', role: 'control-plane' }), '', choices, false)).toEqual({})
    expect(onboard_body(form({ server: 'c-a', role: 'control-plane' }), '', choices, false))
      .toEqual({ mode: 'join', server: 'a', role: 'control-plane' })
    /* A manual join is always a worker. */
    expect(onboard_body(form({ server: MANUAL, role: 'control-plane', url: 'https://h:6443' }), 't', choices, false))
      .toEqual({ mode: 'join', k3s_url: 'https://h:6443', k3s_token: 't' })
  })

  it('warns when the cluster would have an even number of control planes', () => {
    expect(even_control_planes(form({ role: 'control-plane' }), pick('c-a'))).toBe(2)
    expect(even_control_planes(form({ role: 'control-plane' }), pick('c-3'))).toBe(4)
    expect(even_control_planes(form({ role: 'worker' }), pick('c-a'))).toBe(0)
    const two = { ...pick('c-a'), control_planes: 2 }
    expect(even_control_planes(form({ role: 'control-plane' }), two)).toBe(0)
  })

  it('counts control planes from the gateways when the cluster list has not answered', () => {
    const b = first('b', 'c-a', { onboard: { mode: 'join', role: 'control-plane', cluster: { uuid: 'c-a', name: 'c-a' } } })
    const w = first('w', 'c-a', { onboard: { mode: 'join', role: 'worker', cluster: { uuid: 'c-a', name: 'c-a' } } })
    const [ch] = join_choices(null, [{ ...a, online: false }, b, w, me], me)
    expect(ch.control_planes).toBe(2)
    expect(ch.etcd).toBe(true)
    /* Through the control plane that is in contact. */
    expect(ch.gateway.id).toBe('b')
  })

  it('a replacement that rejoins through another control plane sends nothing else', () => {
    expect(onboard_body(form({ podGc: '500' }), '', choices, true, 'keys', true)).toEqual({ mode: 'create' })
  })
})

describe('update time', () => {
  const a = first('a', 'c-a')
  const choices = join_choices([{ ...cluster('c-a', 'Cell01', 'a'), control_planes: 2, etcd: true, update_time: '05:00' }, cluster('c-x', 'Legacy')],
    [a, me], me)
  const form = over => ({ ...new_onboard_form(me), ...over })

  it('checks the time, and allows it to be left empty', () => {
    for (const ok of ['', ' ', '04:00', '4:30', '23:59', '00:00']) expect(valid_update_time(ok), ok).toBe(true)
    for (const bad of ['24:00', '04:60', '0400', 'noon', '04:00:00', '4']) expect(valid_update_time(bad), bad).toBe(false)
    expect(validate_onboard(form({ cluster: 'Cell01', updateTime: '25:00' }), '', choices, false))
      .toEqual({ updateTime: 'Enter a time from 00:00 to 23:59, or leave this empty.' })
    expect(validate_onboard(form({ updateTime: 'soon' }), '', choices, true))
      .toEqual({ updateTime: 'Enter a time from 00:00 to 23:59, or leave this empty.' })
  })

  it('sends a time only when one is typed, whichever way the gateway is onboarded', () => {
    expect(onboard_body(form({ cluster: 'Cell01' }), '', choices, false)).not.toHaveProperty('update_time')
    expect(onboard_body(form({ cluster: 'Cell01', updateTime: ' 02:30 ' }), '', choices, false))
      .toEqual({ mode: 'create', cluster_name: 'Cell01', update_time: '02:30' })
    expect(onboard_body(form({ mode: 'join', server: 'c-a', role: 'control-plane', updateTime: '02:30' }), '', choices, false))
      .toEqual({ mode: 'join', server: 'a', role: 'control-plane', update_time: '02:30' })
    expect(onboard_body(form({ updateTime: '02:30' }), '', choices, true)).toEqual({ mode: 'create', update_time: '02:30' })
    expect(onboard_body(form({ updateTime: '02:30' }), '', choices, true, '', true)).toEqual({ mode: 'create', update_time: '02:30' })
  })

  it('shows the time the service would choose for a control plane', () => {
    const cell = choices.find(c => c.key === 'c-a')
    expect(cell.update_time).toBe('05:00')
    expect(default_update_time(form({ mode: 'join', server: 'c-a', role: 'control-plane' }), cell, me, false)).toBe('05:00')
    /* A worker and a new cluster keep 04:00. */
    expect(default_update_time(form({ mode: 'join', server: 'c-a', role: 'worker' }), cell, me, false)).toBe('04:00')
    expect(default_update_time(form({}), null, me, false)).toBe('04:00')
    /* A replacement keeps the time of the gateway it replaces. */
    expect(default_update_time(form({}), null, { ...me, settings: { update_time: '04:30' } }, true)).toBe('04:30')
  })
})

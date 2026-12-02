/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/**
 * What the Home page shows, from the user's own ACL. A block shows
 * only when the user can read what it is built from.
 */

import { describe, it, expect } from 'vitest'
import { UUIDs } from '@amrc-factoryplus/service-client'

import { make_checker, Status } from '../src/lib/access/acl.js'
import { Auth, ConfigDB, Directory, MQTT } from '../src/lib/access/perms.js'
import { BUILD_DATASETS, READ_OBJECT } from '../src/lib/access/i3x-access.js'
import { home_blocks, home_connections } from '../src/lib/access/home-cards.js'

const { App, Class } = UUIDs
const DEVICE = '1a2b3c4d-0000-4000-8000-000000000001'

const ready = acl => make_checker({ status: Status.Ready, acl })
const read = (...apps) => apps.map(a => ({ permission: ConfigDB.ReadApp, target: a }))

const CLUSTERS = [
  { permission: ConfigDB.ReadMembers, target: Class.EdgeCluster },
  ...read(App.Info, App.Registration, App.EdgeClusterConfiguration, App.HelmChartTemplate,
    App.EdgeClusterStatus, App.EdgeClusterSetupStatus),
]

describe('Home blocks', () => {
  it('shows nothing but the loading state while the ACL loads', () => {
    const b = home_blocks(make_checker({ status: Status.Loading }))
    expect(b).toMatchObject({ loading: true, clusters: false, alerts: false, devices: false, access: false, areas: [] })
  })

  it('shows no block, and no pages, to a user with no grants', () => {
    const b = home_blocks(ready([]))
    expect(b).toMatchObject({ loading: false, clusters: false, alerts: false, devices: false, access: false, areas: [] })
    expect(b.reach.can).toBe(0)
  })

  it('lists only the pages Device data on one device opens', () => {
    const b = home_blocks(ready([
      { permission: READ_OBJECT, target: DEVICE },
      { permission: BUILD_DATASETS, target: DEVICE },
    ]))
    expect(b.areas.map(a => [a.key, a.items.map(i => i.key)])).toEqual([
      ['monitor', ['explorer']],
      ['data', ['datasets']],
    ])
    expect(b.clusters).toBe(false)
    expect(b.devices).toBe(true)
  })

  it('shows the clusters only with the reads the cluster list needs', () => {
    expect(home_blocks(ready(CLUSTERS)).clusters).toBe(true)
    expect(home_blocks(ready(CLUSTERS.slice(1))).clusters).toBe(false)
  })

  it('shows the alerts to someone who may read them', () => {
    expect(home_blocks(ready([{ permission: Directory.ReadAlertType, target: DEVICE }])).alerts).toBe(true)
  })

  it('links to Access Control only for someone who can open it', () => {
    expect(home_blocks(ready([{ permission: Auth.ReadACL, target: DEVICE }])).access).toBe(true)
    expect(home_blocks(ready([{ permission: MQTT.ReadWholeNamespace, target: DEVICE }])).access).toBe(false)
  })

  it('offers both live views to someone who may read the whole namespace', () => {
    const b = home_blocks(ready([{ permission: MQTT.ReadWholeNamespace, target: DEVICE }]))
    expect(b.areas.map(a => a.items.map(i => i.key))).toEqual([['visualiser', 'activity']])
  })

  it('shows every block to root, and when Auth is too old to say', () => {
    for (const c of [make_checker({ status: Status.Ready, root: true }), make_checker({ status: Status.Unknown })]) {
      const b = home_blocks(c)
      expect(b).toMatchObject({ clusters: true, alerts: true, devices: true, access: true })
      expect(b.reach.can).toBe(b.reach.of)
    }
  })
})

describe('Home connections', () => {
  it('lists the broker, the Directory and the standalone visualiser', () => {
    const s = { scheme: 'https', baseUrl: 'example.test', urls: { MQTT: ['mqtts://mqtt.example.test'] } }
    expect(home_connections(s).map(c => [c.label, c.value])).toEqual([
      ['MQTT broker', 'mqtts://mqtt.example.test'],
      ['Directory', 'https://directory.example.test'],
      ['Visualiser', 'https://visualiser.example.test'],
    ])
  })

  it('leaves out what it does not know', () => {
    expect(home_connections({ urls: {} })).toEqual([])
  })
})

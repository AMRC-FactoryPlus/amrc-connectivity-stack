// @vitest-environment jsdom
/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The Connections panel of the device page: the summary under its
 * header, each row's status and second line, and each row's menu. The
 * summary follows the alive rule of section 8.2 of
 * docs/design/2026-12-01-multiple-connections-design.md, in which a
 * preferred-only connection never counts (section 8.3 of
 * docs/design/2026-12-10-preferred-source-design.md).
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { createApp, nextTick } from 'vue'

/* The service client's entry loads Kerberos, which jsdom cannot; the
 * Edge Agent config helpers have no imports of their own. */
vi.mock('@amrc-factoryplus/service-client', async () => ({
  ...await import('../../lib/js-service-client/lib/edge-config.js'),
  ...await import('../../lib/js-service-client/lib/edge-connection.js'),
}))
vi.mock('@/store/useISA95Store.js', () => ({
  ISA95_HIERARCHY_KEY: 'ISA95_Hierarchy',
}))

import {
  connectionLive, connectionMenu, connectionMeta, connectionMetricPaths, connectionPanelRows,
  connectionStatus, connectionSummary,
} from '@/lib/device-connections.js'

const C1 = '1a2b3c4d-0000-4000-8000-000000000001'
const C2 = '2a2b3c4d-0000-4000-8000-000000000002'
const C3 = '3a2b3c4d-0000-4000-8000-000000000003'

/* A row as connectionPanelRows gives it. */
const row = extra => ({
  uuid: C1, name: 'Controller', driver: 'OPC UA', driverId: 'controller',
  metrics: 9, preferred: 0, preferredOnly: false, required: false, paused: false,
  inUse: null, fault: null, missing: false, live: null, connection: { uuid: C1 },
  ...extra,
})
const stream = extra => row({
  uuid: C3, name: 'Stream', driver: 'MQTT', driverId: 'stream',
  metrics: 0, preferred: 7, preferredOnly: true, ...extra,
})

describe('the summary', () => {
  it('online with one required connection', () => {
    const rows = [row({ required: true, live: 'up' }), row({ uuid: C2, name: 'PLC', live: 'up' })]
    expect(connectionSummary(rows, true)).toEqual({
      offline: false, label: 'Device goes offline when',
      text: 'Controller is down, or every connection is down',
    })
  })

  it('online with two required connections joins them with or', () => {
    const rows = [row({ required: true }), row({ uuid: C2, name: 'PLC', required: true })]
    expect(connectionSummary(rows, true).text).toBe('Controller or PLC is down, or every connection is down')
  })

  it('online with nothing required', () => {
    expect(connectionSummary([row(), row({ uuid: C2, name: 'PLC' })], true)).toEqual({
      offline: false, label: 'Device goes offline when', text: 'Every connection is down',
    })
  })

  it('stays online while an optional connection is down', () => {
    const rows = [row({ required: true, live: 'up' }), row({ uuid: C2, name: 'PLC', live: 'down' })]
    expect(connectionSummary(rows, null).offline).toBe(false)
  })

  it('offline: a required connection is down', () => {
    const rows = [row({ required: true, live: 'down' }), row({ uuid: C2, name: 'PLC', live: 'up' })]
    expect(connectionSummary(rows, null)).toEqual({
      offline: true, label: 'Device offline', text: 'Controller is down',
    })
  })

  it('offline: two required connections are down', () => {
    const rows = [row({ required: true, live: 'down' }), row({ uuid: C2, name: 'PLC', required: true, live: 'down' })]
    expect(connectionSummary(rows, false).text).toBe('Controller and PLC are down')
  })

  it('offline: the required connection is starting', () => {
    const rows = [row({ required: true, live: 'starting' }), row({ uuid: C2, name: 'PLC', live: 'up' })]
    expect(connectionSummary(rows, null)).toEqual({
      offline: true, label: 'Device offline', text: 'Controller is starting',
    })
  })

  it('offline: every connection is down', () => {
    const rows = [row({ live: 'down' }), row({ uuid: C2, name: 'PLC', live: 'down' })]
    expect(connectionSummary(rows, null)).toEqual({
      offline: true, label: 'Device offline', text: 'Every connection is down',
    })
  })

  it('offline with no state to name the cause lists what takes it offline', () => {
    expect(connectionSummary([row({ required: true }), row({ uuid: C2, name: 'PLC' })], false))
      .toEqual({ offline: true, label: 'Device offline', text: 'Controller is down, or every connection is down' })
    expect(connectionSummary([row()], false).text).toBe('Every connection is down')
  })

  it('never counts a preferred-only connection', () => {
    /* A stream that is required by mistake, and down, takes nothing
     * offline; nor does it keep the device up. */
    const rows = [row({ live: 'down' }), stream({ required: true, live: 'down' })]
    expect(connectionSummary([row({ live: 'up' }), stream({ required: true, live: 'down' })], true))
      .toEqual({ offline: false, label: 'Device goes offline when', text: 'Every connection is down' })
    expect(connectionSummary(rows, null).text).toBe('Every connection is down')
  })

  it('counts a connection with no metrics only when no connection has any', () => {
    const rows = [row({ live: 'up' }), row({ uuid: C2, name: 'Spare', metrics: 0, live: 'down' })]
    expect(connectionSummary(rows, null).offline).toBe(false)
  })
})

describe('a row\'s status', () => {
  const words = r => connectionStatus(r)
  it('shows the live state of an ordinary connection', () => {
    expect(words(row({ live: 'up' }))).toEqual({ word: 'Up', tone: 'up' })
    expect(words(row({ live: 'down' }))).toEqual({ word: 'Down', tone: 'down' })
    expect(words(row({ live: 'starting' }))).toEqual({ word: 'Starting', tone: 'starting' })
    expect(words(row({ live: null }))).toBeNull()
  })

  it('shows a preferred-only connection as in use, idle or paused', () => {
    expect(words(stream({ inUse: true }))).toEqual({ word: 'In use', tone: 'inUse' })
    expect(words(stream({ inUse: false }))).toEqual({ word: 'Idle', tone: 'idle' })
    expect(words(stream({ inUse: true, paused: true }))).toEqual({ word: 'Paused', tone: 'paused' })
    expect(words(stream())).toBeNull()
  })

  it('shows a fault in words, first', () => {
    expect(words(stream({ inUse: true, fault: 'Disagreement' }))).toEqual({ word: 'Sources disagree', tone: 'fault' })
    expect(words(stream({ fault: 'Clock' })).word).toBe('Clock out of step')
    expect(words(stream({ fault: 'Something_New' })).word).toBe('Something_New')
    expect(words(row({ preferred: 2, live: 'up', fault: 'Timeout' })).tone).toBe('fault')
  })

  it('shows a connection with both uses by its live state, then its preferred state', () => {
    expect(words(row({ preferred: 2, live: 'down', inUse: true }))).toEqual({ word: 'Down', tone: 'down' })
    expect(words(row({ preferred: 2, inUse: true }))).toEqual({ word: 'In use', tone: 'inUse' })
  })

  it('shows no status for a missing connection', () => {
    expect(words(row({ missing: true, live: 'up' }))).toBeNull()
  })
})

describe('a row\'s second line', () => {
  it('names the driver and counts the uses', () => {
    expect(connectionMeta(row())).toBe('OPC UA · 9 metrics')
    expect(connectionMeta(row({ metrics: 1 }))).toBe('OPC UA · 1 metric')
    expect(connectionMeta(stream())).toBe('MQTT · preferred for 7 metrics')
    expect(connectionMeta(stream({ preferred: 1 }))).toBe('MQTT · preferred for 1 metric')
    expect(connectionMeta(row({ preferred: 3 }))).toBe('OPC UA · 9 metrics, preferred for 3')
  })

  it('leaves out the driver of a missing connection', () => {
    expect(connectionMeta(row({ missing: true, metrics: 2 }))).toBe('2 metrics')
  })
})

describe('a row\'s menu', () => {
  const labels = items => items.map(i => (i.separator ? '---' : i.label))
  const can = { busy: false, canEdit: true }

  it('ordinary: the role, edit, metrics and Remove', () => {
    expect(labels(connectionMenu(row(), can)))
      .toEqual(['Mark as required', 'Edit connection', 'Show metrics', '---', 'Remove'])
    expect(labels(connectionMenu(row({ required: true }), can))[0]).toBe('Mark as optional')
  })

  it('preferred-only: the pause and no role', () => {
    expect(labels(connectionMenu(stream(), can)))
      .toEqual(['Pause preferred values', 'Edit connection', 'Show metrics', '---', 'Remove'])
    expect(labels(connectionMenu(stream({ paused: true }), can))[0]).toBe('Resume preferred values')
  })

  it('both uses: the role and the pause', () => {
    expect(labels(connectionMenu(row({ preferred: 2 }), can)))
      .toEqual(['Mark as required', 'Pause preferred values', 'Edit connection', 'Show metrics', '---', 'Remove'])
  })

  it('maps each item to its action', () => {
    expect(connectionMenu(row({ preferred: 2 }), can).map(i => i.action ?? null))
      .toEqual(['required', 'paused', 'edit', 'metrics', null, 'remove'])
  })

  it('disables Remove while the connection has uses, with their count', () => {
    const remove = r => connectionMenu(r, can).at(-1)
    expect(remove(row())).toMatchObject({ disabled: true, shortcut: '9 metrics' })
    expect(remove(stream())).toMatchObject({ disabled: true, shortcut: '7 metrics' })
    expect(remove(row({ metrics: 1 }))).toMatchObject({ disabled: true, shortcut: '1 metric' })
    expect(remove(row({ metrics: 0 }))).toMatchObject({ disabled: false, shortcut: null })
  })

  it('disables every item while busy or without permission', () => {
    for (const s of [{ busy: true, canEdit: true }, { busy: false, canEdit: false }])
      expect(connectionMenu(row({ metrics: 0 }), s).filter(i => !i.separator).every(i => i.disabled)).toBe(true)
  })

  it('has no Edit for a missing connection', () => {
    expect(labels(connectionMenu(row({ missing: true }), can))).not.toContain('Edit connection')
  })
})

describe('the rows and their live state', () => {
  const info = {
    connection: C1,
    connections: [C2, C3],
    requiredConnections: [C1],
    preferredPaused: [],
    originMap: {
      Speed: { Sparkplug_Type: 'Double', Address: 's' },
      Door: { Sparkplug_Type: 'Boolean', Address: 'd', Connection: C2 },
      Angle: {
        Sparkplug_Type: 'Double', Address: 'a',
        Preferred_Connection: C3, Preferred_Address: 'robot/joints', Preferred_Path: '$.a',
      },
    },
  }
  const connections = [
    { uuid: C1, name: 'Controller', configuration: { driver_uuid: 'opc' } },
    { uuid: C2, name: 'PLC', configuration: { driver_uuid: 'mqtt' } },
    { uuid: C3, name: 'Stream', configuration: { driver_uuid: 'mqtt' } },
  ]
  const driverName = u => ({ opc: 'OPC UA', mqtt: 'MQTT' })[u]
  const rows = (s = {}) => connectionPanelRows(info, { connections, ready: true, driverName, ...s })

  it('builds a row for each connection, first connection first', () => {
    expect(rows().map(r => [r.name, r.driver, r.metrics, r.preferred, r.required, r.preferredOnly]))
      .toEqual([
        ['Controller', 'OPC UA', 2, 0, true, false],
        ['PLC', 'MQTT', 1, 0, false, false],
        ['Stream', 'MQTT', 0, 1, false, true],
      ])
  })

  it('has no live state until the device is seen alive', () => {
    expect(rows({ online: null }).map(r => r.live)).toEqual([null, null, null])
    expect(rows({ online: false }).map(r => r.live)).toEqual([null, null, null])
  })

  it('reads an optional connection from its alert, and a required one from the alive rule', () => {
    const values = { 'Alerts/Connection/PLC/Active': true, 'Preferred_Source/Stream/In_Use': true }
    const r = rows({ online: true, values })
    expect(r.map(x => x.live)).toEqual(['up', 'down', null])
    expect(r[2].inUse).toBe(true)
    values['Alerts/Connection/PLC/Active'] = false
    expect(rows({ online: true, values })[1].live).toBe('up')
  })

  it('takes the driver id from the stored Edge Agent config', () => {
    const entries = [{ uuid: C2, name: 'PLC', driverId: 'plc-2a2b3c4d' }]
    const values = { 'Alerts/Connection/plc-2a2b3c4d/Active': true }
    expect(rows({ online: true, values, entries })[1].live).toBe('down')
  })

  it('shows the only active connection of a live device as up', () => {
    expect(connectionLive(row(), { online: true, values: {}, active: 1 })).toBe('up')
    expect(connectionLive(row(), { online: true, values: {}, active: 2 })).toBeNull()
  })

  it('marks a connection the node does not have as missing', () => {
    const r = connectionPanelRows(info, { connections: connections.slice(0, 2), ready: true, driverName })
    expect(r[2]).toMatchObject({ missing: true, name: C3 })
  })

  it('lists the metrics of a connection', () => {
    expect(connectionMetricPaths(info, C1)).toEqual({ metrics: ['Speed', 'Angle'], preferred: [] })
    expect(connectionMetricPaths(info, C3)).toEqual({ metrics: [], preferred: ['Angle'] })
  })
})

describe('the panel', () => {
  let app = null
  let el = null
  afterEach(() => {
    app?.unmount(); el?.remove(); app = el = null
  })

  async function mount (props) {
    const { default: Panel } = await import('../src/components/EdgeManager/Devices/DeviceConnectionsPanel.vue')
    el = document.createElement('div')
    document.body.appendChild(el)
    app = createApp(Panel, props)
    app.mount(el)
    await nextTick()
    return el
  }

  it('shows the summary once, and no switch or sentence on a row', async () => {
    const e = await mount({
      rows: [row({ required: true, live: 'down' }), stream({ inUse: true })],
      online: null, canRead: true, canEdit: true,
    })
    expect(e.querySelectorAll('[data-summary]')).toHaveLength(1)
    expect(e.querySelector('[data-summary]').textContent).toContain('Device offline')
    expect(e.querySelector('[data-summary]').className).toContain('bg-red-50')
    const rows = [...e.querySelectorAll('[data-connection-row]')]
    expect(rows).toHaveLength(2)
    expect(rows[0].className).toContain('bg-red-50')
    expect(rows[0].textContent).toContain('Required')
    expect(rows[0].textContent).toContain('Down')
    expect(rows[1].textContent).toContain('Preferred source')
    expect(rows[1].textContent).toContain('In use')
    expect(e.querySelector('[role="switch"]')).toBeNull()
    expect(e.textContent).not.toContain('whole device goes offline')
  })

  it('shows the empty states', async () => {
    let e = await mount({ rows: [], canRead: true, canEdit: true })
    expect(e.textContent).toContain('No connections')
    expect(e.textContent).toContain('Add connection')
    app.unmount(); el.remove()
    e = await mount({ rows: [], canRead: false, canEdit: true })
    expect(e.textContent).toContain('No access to connections')
  })
})

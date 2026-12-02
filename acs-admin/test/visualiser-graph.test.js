/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/**
 * The visualiser's graph, built from Sparkplug topics as they arrive.
 * Ported from acs-visualiser; here events go through mitt, so each
 * handler gets its arguments as one array.
 */

import { describe, it, expect } from 'vitest'

import SparkplugGraph from '../src/lib/visualiser/sparkplug-graph.js'

const make = () => {
  const root = SparkplugGraph.graph('Factory+')
  const g = new SparkplugGraph({ fplus: null, graph: root })
  /* No Directory here: a DATA without a BIRTH would look its schema up. */
  g.check_directory = () => {}
  const events = []
  for (const type of ['packet', 'graph', 'schema'])
    g.on(type, args => events.push([type, ...args]))
  return { root, g, events }
}

describe('visualiser graph', () => {
  it('adds a group, node and device for a DDATA, splitting names on dashes', () => {
    const { root, g, events } = make()
    g.on_message('spBv1.0/Site-Cell/DDATA/Edge/Robot', Buffer.alloc(0))
    expect(root.children.map(c => c.name)).toEqual(['Site'])
    const robot = root.children[0].children[0].children[0].children[0]
    expect(robot).toMatchObject({ name: 'Robot', path: 'Site/Cell/Edge/Robot', online: true })
    expect(events).toContainEqual(['packet', 'Site/Cell/Edge/Robot', 'DATA', false])
    expect(events.filter(e => e[0] === 'graph')).toHaveLength(1)
  })

  it('reuses the nodes it already knows', () => {
    const { g, events } = make()
    g.on_message('spBv1.0/G/DDATA/N/D', Buffer.alloc(0))
    g.on_message('spBv1.0/G/DDATA/N/D', Buffer.alloc(0))
    expect(events.filter(e => e[0] === 'graph')).toHaveLength(1)
    expect(events.filter(e => e[0] === 'packet')).toHaveLength(2)
  })

  it('marks a node and its devices offline on NDEATH', () => {
    const { root, g } = make()
    g.on_message('spBv1.0/G/DDATA/N/D', Buffer.alloc(0))
    g.on_message('spBv1.0/G/NDEATH/N', Buffer.alloc(0))
    const node = root.children[0].children[0]
    expect(node.online).toBe(false)
    expect(node.children[0].online).toBe(false)
  })

  it('does not connect after it is stopped', async () => {
    let ended = false
    const fplus = { MQTT: { mqtt_client: async () => ({ end: () => { ended = true } }) } }
    const g = new SparkplugGraph({ fplus, graph: SparkplugGraph.graph('x') })
    const running = g.run()
    g.stop()
    await running
    expect(ended).toBe(true)
    expect(g.mqtt).toBeUndefined()
  })
})

describe('visualiser theme', async () => {
  const { default: Style, set_theme } = await import('../src/lib/visualiser/style.js')

  it('swaps the colours in place, so the next frame draws in the new theme', () => {
    set_theme('light')
    expect(Style).toMatchObject({ theme: 'light', background: 'rgb(255, 255, 255)' })
    set_theme('dark')
    expect(Style).toMatchObject({ theme: 'dark', background: 'rgb(24,27,31)' })
  })

  it('falls back to dark for a theme it does not know', () => {
    set_theme('sepia')
    expect(Style.theme).toBe('dark')
  })
})

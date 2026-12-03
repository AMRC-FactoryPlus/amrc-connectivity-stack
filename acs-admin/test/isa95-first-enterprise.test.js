// @vitest-environment jsdom
/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The ISA-95 page with an empty hierarchy, mounted in jsdom with fake
 * stores: the Enterprise buttons open a name field for the first
 * Enterprise, and cancelling it brings the empty state back.
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { createApp, nextTick, reactive } from 'vue'
import mitt from 'mitt'

/* The ISA-95 functions without the Kerberos parts of the client. */
vi.mock('@amrc-factoryplus/service-client', async () => ({
  ...await import('../../lib/js-service-client/lib/isa95.js'),
  UUIDs: await import('../../lib/js-service-client/lib/uuids.js'),
}))

const { vocabulary_of } = await import('../src/lib/isa95-placement.js')

/* The ISA-95 store, with no nodes yet. */
const isa95 = reactive({
  data: [],
  ready: true,
  get vocabulary () { return vocabulary_of(this.data) },
  get enterprises () { return this.data.filter(n => n.level === 'Enterprise') },
  start: async () => {},
  stop () {},
  by_uuid (u) { return this.data.find(n => n.uuid === u) },
  parents_of () { return [] },
  children_of () { return [] },
})

vi.mock('@store/useISA95Store.js', async (orig) => ({
  ...await orig(),
  useISA95Store: () => isa95,
}))
vi.mock('@store/useDeviceStore.js', () => ({
  useDeviceStore: () => ({ data: [], ready: true, rxsub: {}, start () {} }),
}))
vi.mock('@store/useAccessStore.js', () => ({
  useAccessStore: () => ({
    check: { write_apps: () => true, create_in: () => true, delete_obj: () => true },
  }),
}))
vi.mock('@store/serviceClientStore', () => ({ useServiceClientStore: () => ({ client: {} }) }))
vi.mock('@store/serviceClientStore.js', () => ({ useServiceClientStore: () => ({ client: {} }) }))
vi.mock('@components/Containers/BridgesContainer.vue', () => ({
  default: { render () { return this.$slots.default?.() } },
}))
vi.mock('@components/Access/I3xAccessButton.vue', () => ({ default: { render: () => null } }))
vi.mock('@components/ui/data-table-searchable/DataTableSearchable.vue', () => ({ default: { render: () => null } }))

const { default: ISA95 } = await import('../src/pages/ISA95/ISA95.vue')

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe () {} unobserve () {} disconnect () {} }
  window.events = mitt()
})

let app = null
let el = null
afterEach(() => {
  app?.unmount(); el?.remove(); app = el = null
  document.body.innerHTML = ''
  isa95.data = []
})

const settle = async () => { for (let i = 0; i < 5; i++) await nextTick() }

async function mount () {
  el = document.createElement('div')
  document.body.appendChild(el)
  app = createApp(ISA95)
  app.mount(el)
  await settle()
}

const buttons = text => [...document.querySelectorAll('button')]
  .filter(b => b.textContent.trim() === text)
const nameField = () => document.querySelector('input[aria-label="Name of the new Enterprise"]')
const emptyState = () => document.body.textContent.includes('No ISA-95 hierarchy yet')

describe('the first Enterprise', () => {
  it('shows the empty state with two Enterprise buttons', async () => {
    await mount()
    expect(emptyState()).toBe(true)
    expect(buttons('Enterprise')).toHaveLength(2)
    expect(nameField()).toBeNull()
  })

  it('opens the name field from the empty state button', async () => {
    await mount()
    buttons('Enterprise').at(-1).click()
    await settle()
    expect(emptyState()).toBe(false)
    expect(nameField()).not.toBeNull()
  })

  it('opens the name field from the toolbar button', async () => {
    await mount()
    buttons('Enterprise')[0].click()
    await settle()
    expect(nameField()).not.toBeNull()
  })

  it('brings the empty state back on Cancel', async () => {
    await mount()
    buttons('Enterprise')[0].click()
    await settle()
    buttons('Cancel')[0].click()
    await settle()
    expect(nameField()).toBeNull()
    expect(emptyState()).toBe(true)
  })

  it('keeps the tree once the new Enterprise arrives', async () => {
    await mount()
    buttons('Enterprise')[0].click()
    await settle()
    isa95.data = [{ uuid: 'e1', name: 'Acme', level: 'Enterprise', aliases: [], children: [] }]
    await settle()
    expect(emptyState()).toBe(false)
    expect(document.querySelector('[role=tree]')).not.toBeNull()
  })
})

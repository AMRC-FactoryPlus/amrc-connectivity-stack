// @vitest-environment jsdom
/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The rail, its panel, the cluster tree and the page gate, mounted in jsdom with
 * the access store set by hand. The rules themselves are tested in
 * access-sections.test.js.
 */

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import { createPinia, defineStore } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'

import NavRail from '../src/components/Nav/NavRail.vue'
import NavPanel from '../src/components/Nav/NavPanel.vue'
import { useLayoutStore } from '../src/store/layoutStore.js'
import { usePlatformStore } from '../src/store/usePlatformStore.js'
import EdgeNav from '../src/components/Nav/EdgeNav.vue'
import PageGate from '../src/components/PageGate.vue'
import { SidebarProvider } from '../src/components/ui/sidebar'
import { useAccessStore } from '../src/store/useAccessStore.js'
import { useServiceClientStore } from '../src/store/serviceClientStore.js'

/* The service client needs Kerberos libraries jsdom can't load, and
 * these components use only its UUIDs. The menu reads only `loaded`
 * from the client store. */
vi.mock('@amrc-factoryplus/service-client', async () => ({
  UUIDs: await import('../../lib/js-service-client/lib/uuids.js'),
}))
/* The tree itself starts the edge stores; only whether it shows is
 * under test here. */
vi.mock('../src/components/Nav/EdgeClusterList.vue', () => ({
  default: { render: () => h('div', 'cluster tree') },
}))
vi.mock('../src/store/serviceClientStore.js', () => ({
  useServiceClientStore: defineStore('service-client', { state: () => ({ loaded: false, username: 'someone' }) }),
}))
import { make_checker, Status } from '../src/lib/access/acl.js'
import { BUILD_DATASETS, READ_OBJECT } from '../src/lib/access/i3x-access.js'

beforeAll(() => {
  globalThis.matchMedia ??= () => ({ matches: false, addEventListener () {}, removeEventListener () {} })
})

const DEVICE = '1a2b3c4d-0000-4000-8000-000000000001'
const DEVICE_DATA = [
  { permission: READ_OBJECT, target: DEVICE },
  { permission: BUILD_DATASETS, target: DEVICE },
]

let app = null
let el = null
afterEach(() => { app?.unmount(); el?.remove(); app = el = null })

/* Mounts `render` with the access store holding `check`. Returns the
 * element and the access store, to change the check afterwards. */
async function mount (render, check) {
  el = document.createElement('div')
  document.body.appendChild(el)
  const pinia = createPinia()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:any(.*)*', component: { render: () => null } }],
  })
  app = createApp({ render: () => h(SidebarProvider, null, { default: render }) })
  app.use(pinia).use(router)
  const access = useAccessStore(pinia)
  access.check = check
  useServiceClientStore(pinia).loaded = true
  await router.push('/')
  await router.isReady()
  app.mount(el)
  await nextTick()
  return { el, access, pinia, layout: useLayoutStore(pinia) }
}

const areas = el => [...el.querySelectorAll('nav button')].map(b => b.getAttribute('aria-label'))
  .filter(l => !l.startsWith('Account'))
const links = el => [...el.querySelectorAll('aside a')].map(a => a.textContent.trim())
const placeholders = el => el.querySelectorAll('nav [aria-hidden="true"]').length

describe('NavRail', () => {
  it('shows Home and placeholders while the ACL loads', async () => {
    const { el } = await mount(() => h(NavRail), make_checker({ status: Status.Loading }))
    expect(areas(el)).toEqual(['Home'])
    expect(placeholders(el)).toBeGreaterThan(0)
  })

  it('shows only Home to a user with no grants', async () => {
    const { el } = await mount(() => h(NavRail), make_checker({ status: Status.Ready, acl: [] }))
    expect(areas(el)).toEqual(['Home'])
    expect(placeholders(el)).toBe(0)
  })

  it('shows Monitor and Data for Device data on one device', async () => {
    const { el } = await mount(() => h(NavRail), make_checker({ status: Status.Ready, acl: DEVICE_DATA }))
    expect(areas(el)).toEqual(['Home', 'Monitor', 'Data'])
  })

  it('shows every area to root', async () => {
    const { el } = await mount(() => h(NavRail), make_checker({ status: Status.Ready, root: true }))
    expect(areas(el)).toEqual(['Home', 'Monitor', 'Data', 'Edge', 'Platform'])
  })

  it('adds areas when a grant arrives, without a reload', async () => {
    const { el, access } = await mount(() => h(NavRail), make_checker({ status: Status.Ready, acl: [] }))
    access.check = make_checker({ status: Status.Ready, acl: DEVICE_DATA })
    await nextTick()
    expect(areas(el)).toEqual(['Home', 'Monitor', 'Data'])
  })
})

describe('NavRail account menu', () => {
  it('names who is signed in and logs out from the avatar', async () => {
    let out = 0
    const { el } = await mount(() => h(NavRail, { onLogout: () => out++ }), make_checker({ status: Status.Ready, acl: [] }))
    const avatar = el.querySelector('button[aria-label="Account: someone"]')
    expect(avatar.textContent.trim()).toBe('s')
    avatar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await nextTick(); await nextTick()
    const menu = document.querySelector('[role="menu"]')
    expect(menu.textContent).toContain('Signed in as')
    expect(menu.textContent).toContain('someone')
    const item = [...menu.querySelectorAll('[role="menuitem"]')].find(i => i.textContent.includes('Log out'))
    item.click()
    await nextTick()
    expect(out).toBe(1)
  })
})

describe('NavPanel', () => {
  const panel = async (check, area) => {
    const m = await mount(() => h(NavPanel), check)
    m.layout.area = area
    m.layout.panel = true
    await nextTick()
    return m
  }

  it('lists only the pages in its area the user can open', async () => {
    const { el } = await panel(make_checker({ status: Status.Ready, acl: DEVICE_DATA }), 'monitor')
    expect(links(el)).toEqual(['Explorer'])
  })

  it('lists every page in its area to root', async () => {
    const { el } = await panel(make_checker({ status: Status.Ready, root: true }), 'monitor')
    expect(links(el)).toEqual(['Explorer', 'Visualiser', 'Live Activity', 'Alerts'])
  })

  it('holds the cluster tree in Edge', async () => {
    const { el } = await panel(make_checker({ status: Status.Ready, root: true }), 'edge')
    expect(links(el)).toEqual(['Gateway Depot', 'Bridges', 'Cassettes', 'Platform Manager'])
    expect(el.textContent).toContain('cluster tree')
  })

  it('counts blocked edge clusters on Platform Manager', async () => {
    const { el, pinia } = await panel(make_checker({ status: Status.Ready, root: true }), 'edge')
    usePlatformStore(pinia).estate = { clusters: [
      { state: { status: 'blocked', reason: 'image-pull' } }, { state: { status: 'on-pin' } }] }
    await nextTick()
    const badge = el.querySelector('[aria-label="1 edge cluster blocked"]')
    expect(badge?.textContent.trim()).toBe('1')
  })

  it('shows nothing for an area the user can not use, and nothing on Home', async () => {
    const none = await panel(make_checker({ status: Status.Ready, acl: DEVICE_DATA }), 'platform')
    expect(none.el.querySelector('aside')).toBe(null)
    app.unmount(); el.remove()
    const home = await panel(make_checker({ status: Status.Ready, root: true }), 'home')
    expect(home.el.querySelector('aside')).toBe(null)
  })

  it('hides when closed', async () => {
    const { el, layout } = await panel(make_checker({ status: Status.Ready, root: true }), 'data')
    layout.panel = false
    await nextTick()
    expect(el.querySelector('aside')).toBe(null)
  })
})

describe('EdgeNav', () => {
  it('shows to root', async () => {
    const { el } = await mount(() => h(EdgeNav), make_checker({ status: Status.Ready, root: true }))
    expect(el.textContent).toContain('Edge Clusters & Devices')
    expect(el.textContent).toContain('cluster tree')
  })

  it('is hidden while loading and from a user who can not read clusters', async () => {
    const loading = await mount(() => h(EdgeNav), make_checker({ status: Status.Loading }))
    expect(loading.el.textContent).not.toContain('Edge Clusters')
    app.unmount(); el.remove()
    const none = await mount(() => h(EdgeNav), make_checker({ status: Status.Ready, acl: DEVICE_DATA }))
    expect(none.el.textContent).not.toContain('Edge Clusters')
  })
})

describe('PageGate', () => {
  const page = section => () => h(PageGate, { section }, { default: () => h('p', 'page content') })

  it('says so when the user can not read the page', async () => {
    const { el } = await mount(page('configdb'), make_checker({ status: Status.Ready, acl: DEVICE_DATA }))
    expect(el.textContent).toContain("You don't have access to the ConfigDB.")
    expect(el.textContent).toContain('ask a Factory+ administrator')
    expect(el.textContent).not.toContain('page content')
  })

  it('shows the page when the user can read it', async () => {
    const { el } = await mount(page('explorer'), make_checker({ status: Status.Ready, acl: DEVICE_DATA }))
    expect(el.textContent).toContain('page content')
  })

  it('shows neither while the ACL loads', async () => {
    const { el } = await mount(page('configdb'), make_checker({ status: Status.Loading }))
    expect(el.textContent).not.toContain('page content')
    expect(el.textContent).not.toContain("don't have access")
    expect(el.querySelector('[role="status"]')).not.toBe(null)
  })

  it('always shows a page with no section', async () => {
    const { el } = await mount(page(null), make_checker({ status: Status.Ready, acl: [] }))
    expect(el.textContent).toContain('page content')
  })
})

describe('panel width', async () => {
  const { clamp_panel, PANEL_WIDTH, PANEL_MIN, PANEL_MAX } = await import('../src/store/layoutStore.js')

  it('keeps a dragged width inside the limits, and repairs a bad stored one', () => {
    expect(clamp_panel(320)).toBe(320)
    expect(clamp_panel(10)).toBe(PANEL_MIN)
    expect(clamp_panel(5000)).toBe(PANEL_MAX)
    expect(clamp_panel('junk')).toBe(PANEL_WIDTH)
  })
})

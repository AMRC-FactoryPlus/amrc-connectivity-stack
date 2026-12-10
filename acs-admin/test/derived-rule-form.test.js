// @vitest-environment jsdom
/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The derived metric form, mounted in jsdom. This checks the form
 * renders, gives the rule back as text on an edit, shows the library's
 * problems and the Edge Agent warning, and runs the test panel. The
 * logic behind it is tested in derived-metrics-editor.test.js.
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { createApp, nextTick } from 'vue'

const C1 = '1a2b3c4d-0000-4000-8000-000000000001'

/* The service client loads Kerberos libraries jsdom can't. The form
 * itself uses none of it. */
vi.mock('@amrc-factoryplus/service-client', () => ({
  UUIDs: { App: {}, Class: {}, Service: {} },
  device_connection_list: () => [],
  device_entries: () => [],
  direct_read_connection: () => null,
  origin_map_metrics: () => [],
}))
vi.mock('@store/serviceClientStore.js', () => ({ useServiceClientStore: () => ({ client: {} }) }))

vi.mock('@/store/useConnectionStore', () => ({
  useConnectionStore: () => ({
    data: [{ uuid: C1, name: 'plc', configuration: { driver: { polled: true }, pollInt: 500 } }],
  }),
}))

import DerivedRuleForm from '../src/components/EdgeManager/Devices/OriginMapEditor/DerivedRuleForm.vue'

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe () {} disconnect () {} }
})

const spec = {
  metrics: {
    Raw: { type: 'Double' },
    Speed: { type: 'Double', derived: '' },
  },
  connections: { [C1]: { polled: true, poll_interval: 500, name: 'plc' } },
  first_connection: C1,
}

let app = null
let el = null
afterEach(() => { app?.unmount(); el?.remove(); app = el = null })

async function mount (props) {
  el = document.createElement('div')
  document.body.appendChild(el)
  const updates = []
  app = createApp(DerivedRuleForm, {
    path: 'Speed', type: 'Double', spec,
    connections: [{ uuid: C1, name: 'plc' }],
    ...props,
    onUpdate: t => updates.push(t),
  })
  app.mount(el)
  await nextTick()
  return { el, updates }
}

const button = (root, text) => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === text)

describe('the derived metric form', () => {
  it('shows a good rule with no problems, and gives it back whole on an edit', async () => {
    const text = JSON.stringify({ Kind: 'Scale', Inputs: { x: { Metric: 'Raw' } }, Scale: 2 })
    const { el, updates } = await mount({ text })
    expect(el.textContent).toContain('Inputs')
    expect(el.querySelector('.text-red-700')).toBeNull()

    button(el, 'Input').click()
    await nextTick()
    expect(updates).toHaveLength(1)
    expect(JSON.parse(updates[0]).Inputs).toEqual({ x: { Metric: 'Raw' }, y: { Metric: '' } })
  })

  it('shows the library\'s problem beside the input', async () => {
    const text = JSON.stringify({ Kind: 'Scale', Inputs: { x: { Metric: 'Nothing' } } })
    const { el } = await mount({ text })
    expect(el.querySelector('.text-red-700')?.textContent).toContain('the device has no metric Nothing')
  })

  it('warns when the Edge Agent does not run rules', async () => {
    const text = JSON.stringify({ Kind: 'Scale', Inputs: { x: { Metric: 'Raw' } } })
    const { el } = await mount({ text, agentRules: 'no' })
    expect(el.textContent).toContain('Edge Agent does not run derived metrics')
  })

  it('shows text that is not a rule as it is', async () => {
    const { el } = await mount({ text: '{"Kind":' })
    expect(el.querySelector('textarea').value).toBe('{"Kind":')
    expect(el.textContent).toContain('not valid JSON')
  })

  it('runs the test panel', async () => {
    const text = JSON.stringify({ Kind: 'Scale', Inputs: { x: { Metric: 'Raw' } }, Scale: 2 })
    const { el } = await mount({ text })
    button(el, 'Test').click()
    await nextTick()
    button(el, 'Sample').click()
    await nextTick()
    const value = [...el.querySelectorAll('input')].at(-1)
    value.value = '21'
    value.dispatchEvent(new Event('input'))
    await nextTick()
    button(el, 'Run').click()
    await nextTick()
    const cells = [...el.querySelectorAll('tbody td')].map(td => td.textContent.trim())
    expect(cells.slice(0, 2)).toEqual(['0', '42'])
  })
})

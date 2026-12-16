// @vitest-environment jsdom
/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The derived metric form, mounted in jsdom. This checks the form
 * renders, gives the rule back as text on an edit, shows the library's
 * problems and the Edge Agent warning, and drives the kind cards, the
 * bit grid, the map, the trigger cards and the preview. The logic
 * behind it is tested in derived-metrics-editor.test.js and
 * derived-editor-preview.test.js.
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
    Raw2: { type: 'Double' },
    Word: { type: 'UInt16' },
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
  const last = () => JSON.parse(updates.at(-1))
  return { el, updates, last }
}

const button = (root, text) => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === text)
const q = sel => el.querySelector(sel)
const click = async (node, init = {}) => {
  node.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init }))
  await nextTick()
}
/* reka's tabs change on a left mouse button press. */
const pressTab = async name => {
  q(`[data-tab="${name}"]`).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  await settle()
}
const type = async (input, value) => {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await nextTick()
}
/* Let a resolved promise's handlers run. No real time passes. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
  await nextTick()
}

const scale = { Kind: 'Scale', Inputs: { x: { Metric: 'Raw' } }, Scale: 2 }
const two = { Kind: 'Formula', Inputs: { x: { Metric: 'Raw' }, y: { Metric: 'Raw2' } }, Formula: 'x + y',
  Trigger: { On: 'Change', Wait: 20 } }

describe('the derived metric form', () => {
  it('shows a good rule with no problems, and gives it back whole on an edit', async () => {
    const text = JSON.stringify({ Kind: 'Formula', Inputs: { x: { Metric: 'Raw' } }, Formula: 'x * 2' })
    const { el, updates } = await mount({ text })
    expect(el.textContent).toContain('Inputs')
    expect(el.querySelector('.text-red-700')).toBeNull()

    button(el, 'Input').click()
    await nextTick()
    expect(updates).toHaveLength(1)
    expect(JSON.parse(updates[0]).Inputs).toEqual({ x: { Metric: 'Raw' }, y: { Metric: '' } })
  })

  it('offers no second input to a kind of one input', async () => {
    const { el } = await mount({ text: JSON.stringify(scale) })
    expect(button(el, 'Input')).toBeUndefined()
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

  it('opens the rule as JSON, and takes an edit there', async () => {
    const { updates } = await mount({ text: JSON.stringify(scale) })
    expect(q('[data-json]')).toBeNull()
    await click(q('[data-json-toggle]'))
    const json = q('[data-json]')
    expect(JSON.parse(json.value)).toEqual(scale)
    await type(json, JSON.stringify({ ...scale, Scale: 3 }))
    expect(JSON.parse(updates.at(-1)).Scale).toBe(3)
    expect(q('[data-field="Scale"] input').value).toBe('3')
  })

  it('keeps the preview closed until its toggle is pressed', async () => {
    await mount({ text: JSON.stringify(scale) })
    const toggle = q('[data-preview-toggle]')
    const tab = q('[data-tab="manual"]')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(tab.closest('[style*="display: none"]')).not.toBeNull()
    await click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(tab.closest('[style*="display: none"]')).toBeNull()
  })
})

describe('the kind cards', () => {
  it('show the eight kinds in two groups', async () => {
    const { el } = await mount({ text: JSON.stringify(scale) })
    expect(el.textContent).toContain('From the latest values')
    expect(el.textContent).toContain('Over time')
    expect([...el.querySelectorAll('[data-kind]')].map(b => b.dataset.kind)).toEqual([
      'Scale', 'Bit', 'Map', 'Formula', 'Window', 'Count', 'Time_Between', 'Time_In_State',
    ])
    expect(q('[data-kind="Scale"]').getAttribute('aria-checked')).toBe('true')
  })

  it('keep the inputs when the kind changes, and set the new kind\'s defaults', async () => {
    const { last } = await mount({ text: JSON.stringify(two) })
    await click(q('[data-kind="Window"]'))
    expect(last()).toEqual({ Kind: 'Window', Inputs: two.Inputs, Trigger: two.Trigger, Function: 'Mean', Period: 60000 })

    await click(q('[data-kind="Bit"]'))
    expect(last()).toEqual({ Kind: 'Bit', Inputs: two.Inputs, Trigger: two.Trigger, Bit: 0 })

    await click(q('[data-kind="Map"]'))
    expect(last()).toMatchObject({ Kind: 'Map', Inputs: two.Inputs, Default: 'Unknown',
      Map: [{ From: 0, To: 'Off' }, { From: 1, To: 'On' }] })
  })
})

describe('the bit grid', () => {
  const bit = { Kind: 'Bit', Inputs: { w: { Metric: 'Word' } }, Bit: 1 }

  it('has a cell for each bit of the input type, highest first', async () => {
    const { el } = await mount({ text: JSON.stringify(bit), type: 'Boolean' })
    const cells = [...el.querySelectorAll('[data-bit]')]
    expect(cells).toHaveLength(16)
    expect(cells[0].dataset.bit).toBe('15')
    expect(q('[data-bit="1"]').getAttribute('aria-pressed')).toBe('true')
    expect(q('[data-bits-label]').textContent).toBe('bit 1')
  })

  it('picks a bit on a click and extends to a field on a shift-click', async () => {
    const { last } = await mount({ text: JSON.stringify(bit), type: 'Boolean' })
    await click(q('[data-bit="8"]'))
    expect(last()).toEqual({ ...bit, Bit: 8 })

    await click(q('[data-bit="11"]'), { shiftKey: true })
    expect(last()).toEqual({ ...bit, Bit: 8, Count: 4 })
    expect(q('[data-bits-label]').textContent).toBe('bits 8 to 11')

    /* Below the field extends it down. */
    await click(q('[data-bit="6"]'), { shiftKey: true })
    expect(last()).toEqual({ ...bit, Bit: 6, Count: 6 })

    await click(q('[data-bit="2"]'))
    expect(last()).toEqual({ ...bit, Bit: 2 })
  })

  it('shows the bits of the value typed into the preview', async () => {
    const { el } = await mount({ text: JSON.stringify(bit), type: 'Boolean' })
    await type(q('[data-manual="w"] input'), '770')
    expect(el.textContent).toContain('w = 770 = 0000 0011 0000 0010')
    expect(q('[data-bit="9"]').className).toContain('bg-gray-200')
    expect(q('[data-bit="1"]').className).toContain('bg-blue-800')
    expect(q('[data-result]').textContent).toBe('true')
  })
})

describe('the map', () => {
  const map = { Kind: 'Map', Inputs: { c: { Metric: 'Word' } }, Map: [{ From: 10, To: 'Idle' }] }

  it('has a pinned Anything else row that sets the default', async () => {
    const { el, last } = await mount({ text: JSON.stringify(map), type: 'String' })
    expect(el.querySelectorAll('[data-map-row]')).toHaveLength(1)
    const def = q('[data-map-default]')
    expect(def.textContent).toContain('Anything else')
    expect(def.nextElementSibling).toBeNull()

    await type(def.querySelector('input'), 'Unknown')
    expect(last()).toEqual({ ...map, Default: 'Unknown' })

    await click(button(el, 'Row'))
    expect(last().Map).toEqual([{ From: 10, To: 'Idle' }, { From: 1, To: '' }])
    /* A new row goes above the default. */
    expect(q('[data-map-default]').previousElementSibling.textContent).toContain('Row')
  })

  it('maps a field of bits in Bits mode, and the whole value again', async () => {
    const { last } = await mount({ text: JSON.stringify(map), type: 'String' })
    expect(q('[data-bit]')).toBeNull()
    await click(q('[data-map-mode="bits"]'))
    expect(last()).toEqual({ ...map, Bit: 0, Count: 3 })
    expect(q('[data-bit]')).not.toBeNull()
    await click(q('[data-map-mode="value"]'))
    expect(last()).toEqual(map)
  })
})

describe('the trigger cards', () => {
  it('switch the trigger, each showing only its own settings', async () => {
    const { last } = await mount({ text: JSON.stringify(two) })
    expect(q('[data-trigger="Change"]').getAttribute('aria-checked')).toBe('true')
    expect(q('[data-time="Wait"]')).not.toBeNull()
    expect(q('[data-from="x"]')).not.toBeNull()

    await click(q('[data-trigger="All"]'))
    expect(last().Trigger).toEqual({ On: 'All' })
    expect(last().Stale_After).toBe(1500)
    expect(q('[data-time="Within"]')).not.toBeNull()
    expect(q('[data-time="Wait"]')).toBeNull()
    expect(q('[data-from="x"]')).toBeNull()

    await click(q('[data-trigger="Interval"]'))
    expect(last().Trigger).toEqual({ On: 'Interval', Every: 1000 })
    await click(q('[data-every="10000"]'))
    expect(last().Trigger).toEqual({ On: 'Interval', Every: 10000 })
    expect(q('[data-time="Within"]')).toBeNull()

    /* Two inputs need a trigger, so Change keeps one. */
    await click(q('[data-trigger="Change"]'))
    expect(last().Trigger).toEqual({ On: 'Change' })
  })

  it('picks the inputs that start a Change trigger', async () => {
    const { last } = await mount({ text: JSON.stringify(two) })
    await click(q('[data-from="x"]'))
    expect(last().Trigger).toEqual({ On: 'Change', Wait: 20, From: ['y'] })
    /* The last input stays on. */
    await click(q('[data-from="y"]'))
    expect(last().Trigger).toEqual({ On: 'Change', Wait: 20, From: ['y'] })
    await click(q('[data-from="x"]'))
    expect(last().Trigger).toEqual({ On: 'Change', Wait: 20 })
  })

  it('has no trigger for Change on one input', async () => {
    const { last } = await mount({ text: JSON.stringify({ ...scale, Trigger: { On: 'Interval', Every: 1000 } }) })
    await click(q('[data-trigger="Change"]'))
    expect(last()).toEqual(scale)
  })

  it('shows the library\'s warning beside the trigger', async () => {
    const { el } = await mount({ text: JSON.stringify({ ...two, Trigger: { On: 'All' } }) })
    expect(el.querySelector('.text-red-700')?.textContent).toContain('Stale_After')
  })
})

describe('stale after and group', () => {
  it('sets Stale_After from a preset and clears it with Never', async () => {
    const { last } = await mount({ text: JSON.stringify(scale) })
    await click(q('[data-stale="5000"]'))
    expect(last().Stale_After).toBe(5000)
    /* jsdom's selector engine misreads [data-stale="null"]. */
    await click([...el.querySelectorAll('button')].find(b => b.dataset.stale === 'null'))
    expect(last()).toEqual(scale)
  })

  it('disables the group for a kind that keeps history', async () => {
    await mount({ text: JSON.stringify({ Kind: 'Count', Inputs: { x: { Metric: 'Raw' } } }) })
    expect(q('[data-field="Group"] input').disabled).toBe(true)
    app.unmount(); el.remove()
    await mount({ text: JSON.stringify(scale) })
    expect(q('[data-field="Group"] input').disabled).toBe(false)
  })
})

describe('the preview', () => {
  it('runs the rule on typed values in Manual', async () => {
    const { el } = await mount({ text: JSON.stringify(scale) })
    expect(q('[data-tab="manual"]').getAttribute('data-state')).toBe('active')
    expect(q('[data-result]').textContent).toBe('null')
    await type(q('[data-manual="x"] input'), '21')
    expect(q('[data-result]').textContent).toBe('42')
    expect(el.querySelector('[data-reading]')).toBeNull()
  })

  it('runs a rule with history on timed readings', async () => {
    const count = { Kind: 'Count', Inputs: { x: { Metric: 'Raw' } }, Of: 'x > 5' }
    const { el } = await mount({ text: JSON.stringify(count), type: 'UInt32' })
    const rows = () => [...el.querySelectorAll('[data-reading]')]
    expect(rows()).toHaveLength(2)
    await click(button(el, 'Reading'))
    expect(rows()).toHaveLength(3)
    const set = async (row, t, x) => {
      const [time, value] = rows()[row].querySelectorAll('input')
      await type(time, String(t))
      await type(value, String(x))
    }
    await set(0, 0, 1)
    await set(1, 5, 10)
    await set(2, 10, 1)
    expect(el.textContent).toContain('Result at 10 s')
    expect(q('[data-result]').textContent).toBe('1')
  })

  it('reads recent data only when Load is pressed', async () => {
    const now = Date.now()
    const readHistory = vi.fn(async () => new Map([['Raw', [
      { t: now - 120000, value: 5 }, { t: now - 60000, value: 7 },
    ]]]))
    const { el } = await mount({ text: JSON.stringify(scale), readHistory })
    await pressTab('recent')
    expect(q('[data-tab="recent"]').getAttribute('data-state')).toBe('active')
    expect(readHistory).not.toHaveBeenCalled()
    expect(el.textContent).toContain('Raw')

    const load = q('[data-load]')
    expect(load.textContent).toBe('Load last 5 min')
    await click(load)
    await settle()
    expect(readHistory).toHaveBeenCalledTimes(1)
    const [paths, from, to] = readHistory.mock.calls[0]
    expect(paths).toEqual(['Raw'])
    expect(to - from).toBe(5 * 60 * 1000)
    expect(q('[data-recent-result]').textContent).toBe('14')
    expect(q('[data-chart]')).not.toBeNull()
    expect(el.textContent).toContain('2 results')

    /* The newest values become the Manual values. */
    await pressTab('manual')
    expect(q('[data-manual="x"] input').value).toBe('7')
    expect(readHistory).toHaveBeenCalledTimes(1)
  })
})

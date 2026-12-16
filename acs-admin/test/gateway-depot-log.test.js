// @vitest-environment jsdom
/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The Gateway Depot log viewer. The depot starts each log line with
 * the UTC time it was written; the viewer puts the time in a column of
 * its own, and shows older lines with no time as they are.
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'

vi.mock('vue-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const { filter_rows, log_file_name, parse_log } = await import('../src/lib/gateway-depot/log.js')
const { default: GatewayLog } = await import('../src/components/GatewayDepot/GatewayLog.vue')

const LOG = '2026-12-16T08:16:54Z     start: configuring mount: mount-1\n'
  + '2026-12-16T08:17:02Z     finish: configuring mount: mount-1\n'
  + 'fplus-gw: a line from before the times\n'
  + '2026-12-16T08:20:11Z ==> Opening the firewall\n'

describe('parse_log', () => {
  it('splits the time from the message', () => {
    expect(parse_log(LOG)).toEqual([
      { at: '2026-12-16 08:16:54 UTC', clock: '08:16:54', text: '    start: configuring mount: mount-1' },
      { at: '2026-12-16 08:17:02 UTC', clock: '08:17:02', text: '    finish: configuring mount: mount-1' },
      { at: '', clock: '', text: 'fplus-gw: a line from before the times' },
      { at: '2026-12-16 08:20:11 UTC', clock: '08:20:11', text: '==> Opening the firewall' },
    ])
  })

  it('keeps a log with no times as it is', () => {
    expect(parse_log('start: installing system\nfinish: installing system')).toEqual([
      { at: '', clock: '', text: 'start: installing system' },
      { at: '', clock: '', text: 'finish: installing system' },
    ])
  })

  it('takes no time from a line that only looks like it has one', () => {
    expect(parse_log('2026-12-16 08:16:54 apt says\n2026-12-16T08:16:54Zno space\n').map(r => r.clock))
      .toEqual(['', ''])
  })

  it('gives no rows for no log', () => {
    expect(parse_log('')).toEqual([])
    expect(parse_log(undefined)).toEqual([])
  })
})

describe('filter_rows', () => {
  it('keeps the lines whose message holds the filter, ignoring case', () => {
    const rows = parse_log(LOG)
    expect(filter_rows(rows, 'MOUNT').map(r => r.clock)).toEqual(['08:16:54', '08:17:02'])
    expect(filter_rows(rows, '  ')).toBe(rows)
    /* The time is not part of the message. */
    expect(filter_rows(rows, '08:20')).toEqual([])
  })
})

describe('log_file_name', () => {
  it('names the file after the gateway and the log', () => {
    expect(log_file_name('fpcgw-abc12345', 'Installer log')).toBe('fpcgw-abc12345-installer-log.txt')
    expect(log_file_name('Line 1 / cell', 'Gateway log')).toBe('line-1-cell-gateway-log.txt')
    expect(log_file_name('', '')).toBe('log.txt')
  })
})

describe('GatewayLog', () => {
  let app = null
  let el = null
  afterEach(() => {
    app?.unmount(); el?.remove(); app = el = null
  })

  async function mount (text) {
    const log = ref(text)
    el = document.createElement('div')
    document.body.appendChild(el)
    app = createApp({ render: () => h(GatewayLog, { text: log.value, label: 'Installer log', name: 'gw-1' }) })
    app.mount(el)
    await nextTick()
    return log
  }

  const cells = () => [...el.querySelectorAll('[role=region] .flex')]
    .map(row => [...row.children].map(c => c.textContent))

  it('shows the time of each line in its own column, and none for an old line', async () => {
    await mount(LOG)
    expect(cells()).toEqual([
      ['08:16:54', '    start: configuring mount: mount-1'],
      ['08:17:02', '    finish: configuring mount: mount-1'],
      ['', 'fplus-gw: a line from before the times'],
      ['08:20:11', '==> Opening the firewall'],
    ])
    expect(el.querySelector('[title="2026-12-16 08:16:54 UTC"]')).not.toBeNull()
  })

  it('has no time column for a log with no times', async () => {
    await mount('E: Failed to fetch\nline two\n')
    expect(cells()).toEqual([['E: Failed to fetch'], ['line two']])
  })

  it('hides the lines the filter does not match', async () => {
    await mount(LOG)
    const input = el.querySelector('input[type=search]')
    input.value = 'firewall'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    expect(cells()).toEqual([['08:20:11', '==> Opening the firewall']])
    expect(el.textContent).toContain('1 / 4')
  })

  it('shows new lines as the log grows', async () => {
    const log = await mount(LOG)
    log.value = LOG + '2026-12-16T08:21:00Z fplus-gw: done\n'
    await nextTick()
    expect(cells().at(-1)).toEqual(['08:21:00', 'fplus-gw: done'])
  })

  it('downloads the log as text, times and all', async () => {
    await mount(LOG)
    const made = []
    URL.createObjectURL = vi.fn(blob => { made.push(blob); return 'blob:x' })
    URL.revokeObjectURL = vi.fn()
    let name = null
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { name = this.download })
    const button = [...el.querySelectorAll('button')].find(b => b.textContent.includes('Download'))
    button.click()
    expect(name).toBe('gw-1-installer-log.txt')
    const body = await new Promise(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.readAsText(made[0])
    })
    expect(body).toBe(LOG)
    click.mockRestore()
  })

  it('says so when there are no lines', async () => {
    await mount('')
    expect(el.textContent).toContain('No log lines yet')
    expect(el.querySelector('input')).toBeNull()
  })
})

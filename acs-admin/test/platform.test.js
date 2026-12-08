/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/**
 * Shortcuts are named and caught as this computer has them: ⌘ on a
 * Mac, Ctrl elsewhere.
 */

import { describe, it, expect } from 'vitest'
import { is_mac, mod_key, shortcut_label, mod_held } from '../src/lib/platform.js'

const mac = { platform: 'MacIntel' }
const win = { platform: 'Win32' }

describe('the shortcut key', () => {
  it('is ⌘ on a Mac and Ctrl elsewhere', () => {
    expect(is_mac(mac)).toBe(true)
    expect(is_mac({ userAgentData: { platform: 'macOS' } })).toBe(true)
    expect(is_mac(win)).toBe(false)
    expect(is_mac({ platform: 'Linux x86_64' })).toBe(false)
    expect(mod_key(mac)).toBe('⌘')
    expect(mod_key(win)).toBe('Ctrl')
  })

  it('labels a shortcut for the platform', () => {
    expect(shortcut_label('K', mac)).toBe('⌘K')
    expect(shortcut_label('K', win)).toBe('Ctrl K')
  })

  it('is held with ⌘ on a Mac, where Ctrl-click is a right click', () => {
    expect(mod_held({ metaKey: true }, mac)).toBe(true)
    expect(mod_held({ ctrlKey: true }, mac)).toBe(false)
    expect(mod_held({ ctrlKey: true }, win)).toBe(true)
    expect(mod_held({ metaKey: true }, win)).toBe(false)
    expect(mod_held({}, win)).toBe(false)
  })
})

import { describe, it, expect } from 'vitest'
import { isMac, shortcut } from './platform'

describe('shortcut names', () => {
  it('uses ⌘ on a Mac', () => {
    expect(isMac({ platform: 'MacIntel' })).toBe(true)
    expect(shortcut('K', { platform: 'MacIntel' })).toBe('⌘K')
    expect(shortcut('K', { userAgentData: { platform: 'macOS' } })).toBe('⌘K')
  })

  it('uses Ctrl elsewhere', () => {
    expect(isMac({ platform: 'Win32' })).toBe(false)
    expect(shortcut('K', { platform: 'Win32' })).toBe('Ctrl+K')
    expect(shortcut('N', { userAgentData: { platform: 'Windows' } })).toBe('Ctrl+N')
    expect(shortcut('K', { platform: 'Linux x86_64' })).toBe('Ctrl+K')
  })
})

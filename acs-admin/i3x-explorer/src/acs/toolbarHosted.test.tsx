// @vitest-environment jsdom
/*
 * ACS Admin
 * Tests the Explorer's toolbar when the Manager UI frames it
 * Copyright 2026 University of Sheffield
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useExplorerStore } from '../stores/explorer'

let on_theme_change: ((theme: 'light' | 'dark') => void) | null = null

vi.mock('./host', () => ({
  acsHost: {
    theme: () => 'light',
    onThemeChange: (cb: (theme: 'light' | 'dark') => void) => {
      on_theme_change = cb
      return () => { on_theme_change = null }
    },
    openNewWindow: () => {},
  },
}))

const { Toolbar } = await import('../components/layout/Toolbar')

beforeEach(() => {
  useExplorerStore.getState().reset()
})

afterEach(() => {
  cleanup()
})

describe('branding when hosted', () => {
  it('hides the i3X Explorer logo and name', () => {
    const { container } = render(<Toolbar />)
    expect(screen.queryByRole('button', { name: 'i3X Explorer' })).toBeNull()
    expect(screen.queryByText('i3X Explorer')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
  })

  it('keeps the About dialog and its credit, from the settings menu', () => {
    render(<Toolbar />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('button', { name: 'About i3X Explorer' }))
    const about = screen.getByRole('dialog')
    expect(about.textContent).toContain('MIT Licensed')
  })
})

describe('theme when hosted', () => {
  it('hides its own theme toggle, since the Manager UI drives it', () => {
    render(<Toolbar />)
    expect(screen.queryByRole('button', { name: /switch to (light|dark) theme/i })).toBeNull()
  })

  it('follows the Manager UI theme live', () => {
    render(<Toolbar />)
    expect(document.documentElement.dataset.theme).toBe('light')
    act(() => on_theme_change?.('dark'))
    expect(document.documentElement.dataset.theme).toBe('dark')
  })
})

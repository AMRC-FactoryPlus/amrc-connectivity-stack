/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/**
 * Display settings in the address: full screen and the theme.
 */

import { describe, it, expect } from 'vitest'

import { display_from_query, display_query, query_with } from '../src/lib/display-query.js'

describe('display_from_query', () => {
  it('reads full screen and the theme', () => {
    expect(display_from_query({ fullscreen: 'true', theme: 'dark' })).toEqual({ fullscreen: true, theme: 'dark' })
    expect(display_from_query({ fullscreen: 'false', theme: 'light' })).toEqual({ fullscreen: false, theme: 'light' })
  })

  it('leaves out what the query does not name, or names wrongly', () => {
    expect(display_from_query({})).toEqual({})
    expect(display_from_query({ fullscreen: 'yes', theme: 'blue' })).toEqual({})
    expect(display_from_query(undefined)).toEqual({})
  })
})

describe('display_query', () => {
  it('names only what differs from the default', () => {
    expect(display_query({ fullscreen: true, theme: 'dark' })).toEqual({ fullscreen: 'true', theme: 'dark' })
    expect(display_query({ fullscreen: false, theme: 'light' })).toEqual({ fullscreen: undefined, theme: undefined })
  })
})

describe('query_with', () => {
  it('sets and removes keys, keeping the rest', () => {
    expect(query_with({ view: 'table', theme: 'dark' }, { stream: 'hidden', theme: undefined }))
      .toEqual({ view: 'table', stream: 'hidden' })
  })

  it('is null when nothing changes, so no navigation is needed', () => {
    expect(query_with({ view: 'table' }, { view: 'table', site: null })).toBe(null)
  })
})

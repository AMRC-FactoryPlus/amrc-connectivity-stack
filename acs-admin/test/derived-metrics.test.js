/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* The derived metrics rule library is TypeScript in
 * lib/js-derived-metrics. The origin map editor will check rules with
 * it, so these tests fail if the Admin can no longer load it. */

import { describe, expect, it } from 'vitest'

import * as derived from '@amrc-factoryplus/derived-metrics'

describe('the derived metrics library', () => {
  it('loads with the engine version', () => {
    expect(derived.ENGINE_VERSION).toBe(1)
  })
})

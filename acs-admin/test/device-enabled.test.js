/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/**
 * Disabling a device: the Edge Agent config entry carries
 * `enabled: false` only for a disabled device.
 */

import { describe, it, expect } from 'vitest'

import { applyEnabled } from '../src/utils/edgeAgentConfigUpdater.js'

describe('applyEnabled', () => {
  it('marks a disabled device', () => {
    const entry = applyEnabled({ deviceId: 'd' }, { deviceInformation: { enabled: false } })
    expect(entry.enabled).toBe(false)
  })

  it('leaves no flag on a device that was never disabled', () => {
    const entry = applyEnabled({ deviceId: 'd' }, { deviceInformation: {} })
    expect(entry).toEqual({ deviceId: 'd' })
  })

  it('removes the flag when a device is enabled again', () => {
    const entry = applyEnabled({ deviceId: 'd', enabled: false },
      { deviceInformation: { enabled: true } })
    expect(entry).toEqual({ deviceId: 'd' })
  })
})

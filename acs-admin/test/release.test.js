/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/**
 * The console shows the installed release from the chart's
 * /release/version.json, because its own image can be older than the
 * release, and keeps its built-in version when there is no such file.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { acs_version, load_release, RELEASE_URL } from '../src/lib/release.js'
import { ACS_VERSION } from '../src/lib/version.js'

const answer = (status, body) => async (url, opts) => {
    answer.last = { url, opts }
    return {
        ok: status >= 200 && status < 300,
        json: async () => {
            if (typeof body == 'string') throw new SyntaxError('not JSON')
            return body
        },
    }
}

describe('load_release', () => {
    beforeEach(() => { acs_version.value = ACS_VERSION })

    it('shows the release the chart installed', async () => {
        await load_release(answer(200, { version: 'v7.20.0' }))
        expect(acs_version.value).toBe('v7.20.0')
    })

    it('asks for the file without a cached copy', async () => {
        await load_release(answer(200, { version: 'v7.20.0' }))
        expect(answer.last.url).toBe(RELEASE_URL)
        expect(answer.last.opts).toEqual({ cache: 'no-cache' })
    })

    it('keeps the built-in version when there is no file', async () => {
        await load_release(answer(404, {}))
        expect(acs_version.value).toBe(ACS_VERSION)
    })

    it('keeps the built-in version when nginx answers with the page instead', async () => {
        await load_release(answer(200, '<!doctype html>'))
        expect(acs_version.value).toBe(ACS_VERSION)
    })

    it('keeps the built-in version when the file has no version', async () => {
        await load_release(answer(200, { version: '' }))
        expect(acs_version.value).toBe(ACS_VERSION)
        await load_release(answer(200, {}))
        expect(acs_version.value).toBe(ACS_VERSION)
    })

    it('keeps the built-in version when the request fails', async () => {
        await load_release(async () => { throw new TypeError('offline') })
        expect(acs_version.value).toBe(ACS_VERSION)
    })
})

/*
 * ACS Admin
 * Tests for the raw value store and how raw values replace means
 * Copyright 2026 University of Sheffield
 */

import { describe, expect, it } from 'vitest'
import { RawStore, merge_points, raw_stats, splice_raw, thin_rows } from '../src/lib/datasets/raw-history.js'

describe('the raw store', () => {
    it('keeps the stretches it has read and what is still missing', () => {
        const s = new RawStore()
        s.add('a', 0, 100, [[10, 1], [50, 2]])
        s.add('a', 200, 300, [[250, 3]])
        expect(s.covered('a', 0, 400)).toEqual([[0, 100], [200, 300]])
        expect(s.missing('a', 50, 250)).toEqual([[100, 200]])
        s.add('a', 100, 200, [[150, 4]])
        expect(s.covered('a', 0, 400)).toEqual([[0, 300]])
        expect(s.points('a').map(p => p[0])).toEqual([10, 50, 150, 250])
    })

    it('drops the metric used longest ago when it holds too many values', () => {
        const s = new RawStore(4)
        s.add('a', 0, 10, [[1, 1], [2, 2], [3, 3]])
        s.add('b', 0, 10, [[1, 1], [2, 2]])
        expect(s.points('a')).toEqual([])
        expect(s.points('b').length).toBe(2)
    })

    it('merges values read twice, keeping each time once', () => {
        expect(merge_points([[1, 1], [3, 3]], [[2, 2], [3, 9]])).toEqual([[1, 1], [2, 2], [3, 9]])
    })
})

describe('raw values over means', () => {
    it('puts raw values in place of the means inside each covered stretch', () => {
        const rows = [[0, 5], [10, 6], [20, 7], [30, 8]]
        const raw = [[11, 1], [12, 2], [19, 3]]
        expect(splice_raw(rows, raw, [[10, 20]])).toEqual([[0, 5], [11, 1], [12, 2], [19, 3], [20, 7], [30, 8]])
    })

    it('keeps the first, lowest, highest and last value of each pixel', () => {
        const rows = Array.from({ length: 100 }, (_, i) => [i, i === 40 ? 99 : i % 7])
        const out = thin_rows(rows, 0, 100, 2)
        expect(out.length).toBeLessThanOrEqual(8)
        expect(out).toContainEqual([40, 99])
        expect(out[0]).toEqual([0, 0])
        expect(out.at(-1)).toEqual([99, 99 % 7])
    })

    it('measures the raw values in view', () => {
        expect(raw_stats([[0, 1], [5, 3], [10, 8]], 0, 10)).toEqual({ mean: 2, lo: 1, hi: 3, n: 2 })
        expect(raw_stats([], 0, 10)).toBe(null)
    })
})

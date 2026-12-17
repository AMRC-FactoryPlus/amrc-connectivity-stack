/*
 * ACS Data Access Service
 * Closed chunks: the pure parts of the closed-chunk cache.
 * Copyright 2026 University of Sheffield
 *
 * A chart that reaches now (the live day view) is asked for again every
 * time it refreshes, and nearly all of its range is history that will
 * not change. The series reader splits such a request's counts and
 * means into slices: chunks on an hourly grid that ended before the
 * settle point, then the open tail. A closed chunk's answer is kept, so
 * a refresh reads the tail and only the tail, and another window or
 * user whose query covers the same chunk gets it without InfluxDB.
 *
 * Every bucket lies inside one slice, because the grid falls on bucket
 * edges. So the answer of a range is its slices' answers side by side,
 * and the joined answer is the one a single read of the range gives.
 * The one value that is not per bucket is a metric's unit, which comes
 * from its newest point in the range: each slice keeps the unit of its
 * own newest point, with the point's time, when it knows it.
 *
 * This module plans the slices and splits and joins answers. It does
 * no I/O.
 */

import { calendar_step, step_ms } from "./series.js";

const HOUR = 3600 * 1000;

/** The chunk length for a step: an hour, or the step if longer. Chunk
 * edges are multiples of it from the epoch, so they fall on bucket
 * edges. Null for the calendar steps (1d, 1w), whose buckets follow the
 * site's time zone: they are not split. */
export function chunk_ms (every) {
    if (calendar_step(every)) return null;
    const step = step_ms(every);
    return step ? Math.max(HOUR, step) : null;
}

/** Splits [from, to) into closed chunks, which end at or before
 * `final_to`, and the open tail after them. The first chunk starts at
 * `from`, which need not be on the grid.
 * @returns `[{ a, b, closed }]` in time order, or null when no chunk is
 *   closed. */
export function chunk_plan ({ from, to, every, final_to }) {
    const size = chunk_ms(every);
    if (!size) return null;
    const end = Math.min(Math.floor(final_to / size) * size, to);
    if (!(end > from)) return null;

    const out = [];
    let a = from;
    for (let g = (Math.floor(from / size) + 1) * size; a < end; g += size) {
        const b = Math.min(g, end);
        out.push({ a, b, closed: true });
        a = b;
    }
    if (end < to) out.push({ a: end, b: to, closed: false });
    return out;
}

/* Which of the slices a time falls in. The first slice also takes a
 * bucket that starts before it (a partial first bucket), and the last
 * anything after it. */
function slice_of (slices, t) {
    let i = 0;
    while (i < slices.length - 1 && t >= slices[i].b) i++;
    return i;
}

/* Points as one Float64Array of [t, v, n, t, v, n, ...]: the same
 * numbers in a third of the memory, for the cache. */
function pack (points, width) {
    const out = new Float64Array(points.length * width);
    points.forEach((p, i) => {
        for (let k = 0; k < width; k++) out[i * width + k] = p[k];
    });
    return out;
}

function unpack (packed, width, into) {
    for (let i = 0; i < packed.length; i += width)
        into.push(width == 3
            ? [packed[i], packed[i + 1], packed[i + 2]]
            : [packed[i], packed[i + 1]]);
}

/** Splits counts (shape_counts' Map of device => [[t, n]]) into one
 * part per slice. */
export function split_counts (counts, slices) {
    const parts = slices.map(() => new Map());
    for (const [device, points] of counts) {
        const by = slices.map(() => []);
        for (const p of points) by[slice_of(slices, p[0])].push(p);
        by.forEach((list, i) => { if (list.length) parts[i].set(device, pack(list, 2)); });
    }
    return parts;
}

/** Joins counts parts, in time order, into shape_counts' Map. */
export function join_counts (parts) {
    const out = new Map();
    for (const part of parts)
        for (const [device, packed] of part) {
            const list = out.get(device) ?? [];
            unpack(packed, 2, list);
            out.set(device, list);
        }
    return out;
}

/** Splits means (collect_means' array) into one part per slice. Each
 * part has, per metric, null where the slice has no point, or
 * `{ points, unit, known }`. `known` says the unit is the one of the
 * slice's newest point: the read's newest point falls in the slice.
 * If it falls in a later slice, the slice's own unit is not known. */
export function split_means (means, slices) {
    const parts = slices.map(() => []);
    means.forEach((m, k) => {
        const by = slices.map(() => []);
        if (m) for (const p of m.points) by[slice_of(slices, p[0])].push(p);
        const home = m?.unit ? slice_of(slices, m.unit.t) : -1;
        by.forEach((list, i) => {
            parts[i][k] = list.length || home == i
                ? { points: pack(list, 3), unit: home == i ? m.unit : null, known: home == i }
                : null;
        });
    });
    return parts;
}

/** Joins means parts, in time order, into collect_means' array. A
 * metric's unit is the one of the newest slice holding a point of it.
 * @returns The array, or null if that slice does not know its unit:
 *   the caller must then read the range whole. */
export function join_means (parts, metrics) {
    const out = [];
    for (let k = 0; k < metrics.length; k++) {
        let unit = null, found = false, any = false;
        for (let i = parts.length - 1; i >= 0 && !found; i--) {
            const p = parts[i][k];
            if (!p) continue;
            any = true;
            if (!p.points.length && !p.known) continue;
            if (!p.known) return null;
            unit = p.unit;
            found = true;
        }
        if (!any) {
            out.push(null);
            continue;
        }
        const points = [];
        for (const part of parts)
            if (part[k]) unpack(part[k].points, 3, points);
        out.push({ points, unit });
    }
    return out;
}

/** Splits a piece's value into one part per slice. */
export function split_piece (kind, value, slices) {
    return kind == "counts" ? split_counts(value, slices) : split_means(value, slices);
}

/** Joins the parts of a piece, or null if they cannot be joined. */
export function join_piece (kind, parts, metrics) {
    return kind == "counts" ? join_counts(parts) : join_means(parts, metrics);
}

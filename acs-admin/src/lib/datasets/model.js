/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * Pure functions for the Datasets pages. Nothing here talks to a
 * service, so all of it is unit-tested in test/datasets-model.test.js.
 */

import { shallowRef } from 'vue'
import { v5 as uuidv5 } from 'uuid'
import { DA, STRUCTURE, KINDS, is_device_structure, is_metrics_structure } from './constants.js'

/* ------------------------------------------------------------------
 * The calendar time zone
 * ------------------------------------------------------------------ */

/** The browser's time zone, or UTC if it has none. */
export function browser_zone () {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }
    catch { return 'UTC' }
}

/** Whether `zone` is an IANA time zone this browser knows. */
export function valid_zone (zone) {
    if (typeof zone !== 'string' || !zone) return false
    try { new Intl.DateTimeFormat('en-GB', { timeZone: zone }); return true }
    catch { return false }
}

/* Days, weeks and the times people type are in the zone Data Access
 * uses for its calendar steps, so a day here is the day it sums. A ref,
 * so what was drawn before Data Access answered draws again. */
const zone = shallowRef(browser_zone())

/** The calendar time zone: Data Access's, or the browser's until it says. */
export function calendar_zone () {
    return zone.value
}

/**
 * Use `name` (GET v1/coverage/status's `timeZone`) for days, weeks and
 * typed times. A missing or unknown zone means the browser's. Returns
 * the zone now in use.
 */
export function set_calendar_zone (name) {
    zone.value = valid_zone(name) ? name : browser_zone()
    return zone.value
}

/* ------------------------------------------------------------------
 * Merging what Data Access returns
 * ------------------------------------------------------------------ */

/**
 * Merge the two Data Access searches into one record per dataset.
 *
 * `metadata` comes from search_metadata (datasets you can read, valid
 * ones only). `structures` comes from search_structure (datasets you can
 * edit, including invalid ones). Either may be missing a dataset the
 * other has. `owners` maps a dataset UUID to the name of its ConfigDB
 * owner, the author shown when the dataset has no run details.
 *
 * @returns {Object<string, DatasetRecord>} keyed by UUID
 */
export function merge_datasets (metadata = [], structures = [], owners = {}) {
    const out = {}
    for (const m of metadata) {
        if (!m?.uuid) continue
        out[m.uuid] = base_record(m.uuid)
        Object.assign(out[m.uuid], {
            name:      m.name && m.name !== 'UNKNOWN' ? m.name : null,
            from:      m.from ?? null,
            to:        m.to ?? null,
            functions: m.function ?? [],
            meta:      m.metadata ?? {},
            parts:     m.parts ?? [],
            readable:  true,
            // A default dataset whose device has been deleted. Data
            // Access keeps it for its history and says so here.
            device_deleted: m.device_deleted === true,
        })
    }
    for (const s of structures) {
        if (!s?.uuid) continue
        const r = out[s.uuid] ?? (out[s.uuid] = base_record(s.uuid))
        r.structure = s.structure ?? null
        r.config = s.config ?? null
        r.invalid = s.structure === STRUCTURE.INVALID
        // Data Access keeps a default dataset: nobody edits it.
        r.is_default = is_default_dataset(r)
        r.editable = !r.is_default
    }
    for (const r of Object.values(out)) decorate(r, owners)
    return out
}

function base_record (uuid) {
    return {
        uuid,
        name: null,
        from: null,
        to: null,
        functions: [],
        meta: {},
        parts: [],
        structure: null,
        config: null,
        readable: false,
        editable: false,
        invalid: false,
        is_default: false,
        device_deleted: false,
    }
}

/**
 * The datasets the pages list: every one but the default datasets of
 * deleted devices. Those stay in `byUuid`, so a direct link to one
 * still opens it, and the unions and sessions that use one still
 * resolve through it.
 */
export function listed_datasets (byUuid) {
    return Object.values(byUuid).filter(r => !r.device_deleted)
}

/**
 * The UUID of a device's default dataset. Data Access makes one UNS
 * device dataset for every placed device and gives it this UUID.
 */
export function default_dataset_uuid (device_uuid) {
    return uuidv5(device_uuid, DA.Special.DefaultDatasetNamespace)
}

/** Whether a record is the default dataset of the device it reads. */
export function is_default_dataset (r) {
    const device = r?.config?.source
    return r?.structure === STRUCTURE.UNS_DEVICE && typeof device === 'string'
        && default_dataset_uuid(device) === r.uuid
}

// Pull the Admin UI's own metadata apps out into named fields.
function decorate (r, owners) {
    const meta = r.meta ?? {}
    r.tags = normalise_tags(meta[DA.App.Tags]?.tags)
    r.labels = meta[DA.App.EquipmentLabels]?.labels ?? {}
    r.run = meta[DA.App.RunMetadata] ?? null
    r.recording = meta[DA.App.Recording] ?? null
    r.kind = dataset_kind(r)
    // Only the Admin UI writes run details. Data Access records whoever
    // made a dataset as its owner, so use that for anything else.
    r.created_by = r.run?.createdBy ?? owners[r.uuid] ?? null
    r.created_via = r.run?.createdVia ?? null
    r.voided = !!r.run?.void
    r.reference = r.run?.reference ?? null
}

export function normalise_tags (tags) {
    if (!Array.isArray(tags)) return []
    const seen = new Set()
    const out = []
    for (const t of tags) {
        if (typeof t !== 'string') continue
        const v = t.trim()
        if (!v || seen.has(v.toLowerCase())) continue
        seen.add(v.toLowerCase())
        out.push(v)
    }
    return out
}

/**
 * The kind of a dataset, from its functional classes, or 'device' for
 * a bare device dataset, 'device-metrics' for chosen metrics of one
 * device, or 'other'.
 */
export function dataset_kind (r) {
    const fns = r.functions ?? []
    for (const k of KINDS) {
        if (fns.includes(k.klass)) return k.id
    }
    if (is_device_structure(r.structure)) return 'device'
    if (is_metrics_structure(r.structure)) return 'device-metrics'
    return 'other'
}

export function display_name (r) {
    if (!r) return 'Unknown dataset'
    return r.name ?? `Unnamed ${r.uuid.slice(0, 8)}`
}

/* ------------------------------------------------------------------
 * Structure: what a dataset is made of, and what includes it
 * ------------------------------------------------------------------ */

/** The datasets a dataset is built from, one level down. */
export function direct_sources (r) {
    if (!r?.config) return []
    if (r.structure === STRUCTURE.UNION && Array.isArray(r.config)) return r.config.filter(Boolean)
    if (r.structure === STRUCTURE.SESSION && r.config.source) return [r.config.source]
    return []
}

/**
 * Datasets that include this one directly, worked out from the
 * structures you can see. Data Access also refuses a delete with the
 * full list (HTTP 409), which covers ones you cannot see.
 */
export function included_in (uuid, byUuid) {
    const out = []
    for (const r of Object.values(byUuid)) {
        if (direct_sources(r).includes(uuid)) out.push(r.uuid)
    }
    return out
}

/**
 * Resolve a dataset to the devices it covers, through unions and
 * sessions. Returns device UUIDs and the device datasets that hold them.
 * Datasets you cannot see the structure of are listed in `unknown`.
 */
export function resolve_devices (uuid, byUuid) {
    const devices = new Set()
    const device_datasets = new Set()
    const sub_devices = new Set()
    const unknown = new Set()
    const seen = new Set()
    const walk = id => {
        if (seen.has(id)) return
        seen.add(id)
        const r = byUuid[id]
        if (!r || !r.structure || r.invalid) { unknown.add(id); return }
        if (is_device_structure(r.structure)) {
            if (r.config?.source) devices.add(r.config.source)
            device_datasets.add(id)
            return
        }
        // Not charted: its device's other metrics are not in the dataset.
        if (is_metrics_structure(r.structure)) {
            sub_devices.add(id)
            return
        }
        for (const s of direct_sources(r)) walk(s)
    }
    walk(uuid)
    return {
        devices: [...devices],
        device_datasets: [...device_datasets],
        sub_devices: [...sub_devices],
        unknown: [...unknown],
    }
}

/**
 * Every device a dataset reads, at any depth: the devices of its device
 * datasets, as resolve_devices finds them, and the devices of datasets
 * of some of a device's metrics, whose config names the device as
 * `source`.
 *
 * @returns a Set of device UUIDs
 */
export function dataset_devices (uuid, byUuid) {
    const { devices, sub_devices } = resolve_devices(uuid, byUuid)
    const out = new Set(devices)
    for (const id of sub_devices) {
        const source = byUuid[id]?.config?.source
        if (source) out.add(source)
    }
    return out
}

/**
 * Find the device dataset (a bare device dataset) for a device.
 * `structures` limits it to some device kinds: the builder reuses only
 * a UNS device dataset, as it makes no other kind. By default either
 * kind is found.
 */
export function device_dataset_for (device_uuid, byUuid, structures = null) {
    const found = Object.values(byUuid)
        .filter(r => is_device_structure(r.structure) && r.config?.source === device_uuid)
        .filter(r => !structures || structures.includes(r.structure))
        // Prefer the device's default dataset, then a named one, then
        // the oldest-looking (stable) choice.
        .sort((a, b) => (b.is_default ? 1 : 0) - (a.is_default ? 1 : 0)
            || (b.name ? 1 : 0) - (a.name ? 1 : 0) || a.uuid.localeCompare(b.uuid))
    return found[0]?.uuid ?? null
}

/**
 * Device datasets that two or more items of a union both reach. The CSV
 * then holds those rows twice, so the builder warns about it.
 */
export function overlapping_devices (items, byUuid) {
    const count = new Map()
    for (const id of items) {
        for (const d of resolve_devices(id, byUuid).device_datasets) {
            count.set(d, (count.get(d) ?? 0) + 1)
        }
    }
    return [...count].filter(([, n]) => n > 1).map(([d]) => d)
}

/**
 * The structure tree of a dataset, for the Structure tab.
 * Each node: { uuid, structure, depth, label, children }.
 */
export function structure_tree (uuid, byUuid, seen = new Set(), depth = 0) {
    const r = byUuid[uuid]
    const node = { uuid, depth, record: r ?? null, structure: r?.structure ?? null, children: [], cycle: false }
    if (seen.has(uuid)) { node.cycle = true; return node }
    seen = new Set(seen).add(uuid)
    node.children = direct_sources(r).map(s => structure_tree(s, byUuid, seen, depth + 1))
    return node
}

/* ------------------------------------------------------------------
 * Status
 * ------------------------------------------------------------------ */

/**
 * One status per dataset for lists and headers.
 *   recording | voided | invalid | filling | none
 * `filling` means the window ends in the future.
 */
export function dataset_status (r, now = Date.now()) {
    if (r.invalid) return 'invalid'
    if (r.kind === 'equipment' && r.recording?.startedAt) return 'recording'
    if (r.voided) return 'voided'
    if (r.to && Date.parse(r.to) > now) return 'filling'
    return 'none'
}

/* ------------------------------------------------------------------
 * Time
 * ------------------------------------------------------------------ */

/** The exact UTC form Data Access accepts: YYYY-MM-DDTHH:mm:ss.sssZ. */
export function to_iso (t) {
    const d = t instanceof Date ? t : new Date(t)
    if (Number.isNaN(d.getTime())) throw new Error(`Not a time: ${t}`)
    return d.toISOString()
}

/**
 * Check a window before it goes to the service, which accepts a bad one.
 * Data Access reads a window as [from, to): it includes a reading at
 * `from` and excludes a reading at `to`.
 */
export function validate_window (from, to) {
    if (from == null || to == null || from === '' || to === '') return 'Choose a start and an end.'
    const f = new Date(from).getTime(), t = new Date(to).getTime()
    if (Number.isNaN(f) || Number.isNaN(t)) return 'Enter a valid date and time.'
    if (f >= t) return 'The start must be before the end.'
    return null
}

const fmt_cache = new Map()
function fmt (opts) {
    const tz = zone.value
    const key = `${tz}|${JSON.stringify(opts)}`
    if (!fmt_cache.has(key)) {
        fmt_cache.set(key, new Intl.DateTimeFormat('en-GB', { timeZone: tz, ...opts }))
    }
    return fmt_cache.get(key)
}

function parts_of (t, opts) {
    const o = {}
    for (const p of fmt(opts).formatToParts(new Date(t))) o[p.type] = p.value
    return o
}

/** "Wed 7 Oct, 09:12" in the calendar zone. Adds the year if not this year. */
export function fmt_time (t, now = Date.now()) {
    if (t == null) return '—'
    const p = parts_of(t, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    const thisYear = parts_of(now, { year: 'numeric' }).year
    const y = p.year !== thisYear ? ` ${p.year}` : ''
    return `${p.weekday} ${p.day} ${p.month}${y}, ${p.hour}:${p.minute}`
}

/** "09:12" or "09:12:05" in the calendar zone. */
export function fmt_clock (t, seconds = false) {
    const p = parts_of(t, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    return seconds ? `${p.hour}:${p.minute}:${p.second}` : `${p.hour}:${p.minute}`
}

/** "Wed 7 Oct" in the calendar zone. */
export function fmt_day (t) {
    const p = parts_of(t, { weekday: 'short', day: 'numeric', month: 'short' })
    return `${p.weekday} ${p.day} ${p.month}`
}

/** A window for people: same-day windows show the date once. */
export function fmt_window (from, to, now = Date.now()) {
    if (!from && !to) return 'Ongoing, no time window'
    if (!from) return `Until ${fmt_time(to, now)}`
    if (!to) return `From ${fmt_time(from, now)}`
    if (zone_date_key(from) === zone_date_key(to)) {
        return `${fmt_time(from, now)} – ${fmt_clock(to)}`
    }
    return `${fmt_time(from, now)} – ${fmt_time(to, now)}`
}

/** "2h 41m", "11h 45m", "3d 4h", "45s". */
export function fmt_duration (ms) {
    if (ms == null || Number.isNaN(ms)) return '—'
    const neg = ms < 0
    let s = Math.round(Math.abs(ms) / 1000)
    const d = Math.floor(s / 86400); s -= d * 86400
    const h = Math.floor(s / 3600); s -= h * 3600
    const m = Math.floor(s / 60); s -= m * 60
    let out
    if (d) out = `${d}d ${h}h`
    else if (h) out = `${h}h ${m}m`
    else if (m) out = `${m}m${s ? ` ${s}s` : ''}`
    else out = `${s}s`
    return neg ? `-${out}` : out
}

/** "00:17:22" for a running timer. */
export function fmt_elapsed (ms) {
    const s = Math.max(0, Math.floor(ms / 1000))
    const h = Math.floor(s / 3600)
    const m = Math.floor((s % 3600) / 60)
    const sec = s % 60
    return [h, m, sec].map(n => String(n).padStart(2, '0')).join(':')
}

/** YYYY-MM-DD of an instant in the calendar zone. */
export function zone_date_key (t) {
    const p = parts_of(t, { year: 'numeric', month: '2-digit', day: '2-digit' })
    return `${p.year}-${p.month}-${p.day}`
}

/** The calendar zone's UTC offset at an instant, in minutes. */
export function zone_offset_min (t) {
    const p = parts_of(t, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second)
    return Math.round((asUtc - Math.floor(new Date(t).getTime() / 1000) * 1000) / 60000)
}

/**
 * Turn a wall-clock value in the calendar zone from <input type="datetime-local">
 * ("2026-10-07T09:12") into an instant (ms).
 */
export function zone_local_to_ms (local) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(local ?? '')
    if (!m) return NaN
    const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0))
    // Correct by the offset at the guess, then once more near a change.
    let t = guess - zone_offset_min(guess) * 60000
    t = guess - zone_offset_min(t) * 60000
    return t
}

/** The reverse: an instant to "2026-10-07T09:12" in the calendar zone. */
export function ms_to_zone_local (t) {
    const p = parts_of(t, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

/** Midnight in the calendar zone on the day of `t`, as ms. */
export function zone_start_of_day (t) {
    return zone_local_to_ms(`${zone_date_key(t)}T00:00`)
}

/** Round ms to the nearest step (default 5 minutes). */
export function snap (ms, step = 5 * 60 * 1000) {
    return Math.round(ms / step) * step
}

/**
 * Quick windows for the builder. Each returns { from, to } in ms. A
 * window is [from, to), so a day ends at the next midnight and
 * adjacent days meet exactly.
 */
export function quick_window (id, now = Date.now()) {
    const today = zone_start_of_day(now)
    switch (id) {
        case 'today':     return { from: today, to: zone_local_to_ms(`${zone_date_key(today + 36 * 3600e3)}T00:00`) }
        case 'yesterday': {
            const y = zone_start_of_day(today - 12 * 3600e3)
            return { from: y, to: today }
        }
        case 'last24':    return { from: now - 24 * 3600e3, to: now }
        case 'last7':     return { from: now - 7 * 24 * 3600e3, to: now }
        default:          return null
    }
}

/* ------------------------------------------------------------------
 * Timeline geometry
 * ------------------------------------------------------------------ */

const HOUR = 3600e3
const DAY = 24 * HOUR

export const ZOOMS = {
    hours: { label: 'Hours', px_per_hour: 120,  span: 7 * DAY,       step: DAY },
    days:  { label: 'Days',  px_per_hour: 26,   span: 30 * DAY,      step: 7 * DAY },
    weeks: { label: 'Weeks', px_per_hour: 3,    span: 26 * 7 * DAY,  step: 28 * DAY },
    years: { label: 'Years', px_per_hour: 0.12, span: 2 * 365 * DAY, step: 91 * DAY },
}

/**
 * The Tree view's zooms: the timeline's, with Seconds and Minutes
 * before Hours at the Data tab's scales (CHART_ZOOMS). A fine zoom's
 * track runs between whole hours, not whole days, or it would be
 * hundreds of thousands of pixels wide.
 */
export const TREE_ZOOMS = {
    seconds: { label: 'Seconds', px_per_hour: 12000, span: 3 * HOUR,  step: 10 * 60 * 1000, fine: true },
    minutes: { label: 'Minutes', px_per_hour: 1000,  span: 12 * HOUR, step: HOUR,           fine: true },
    ...ZOOMS,
}

/** The track's time range and scale around a centre time. */
export function track_range (zoom, centre) {
    const z = TREE_ZOOMS[zoom] ?? ZOOMS.hours
    const start = z.fine ? Math.floor((centre - z.span) / HOUR) * HOUR : zone_start_of_day(centre - z.span)
    const end = z.fine ? Math.ceil((centre + z.span) / HOUR) * HOUR : zone_start_of_day(centre + z.span + DAY)
    const px_per_ms = z.px_per_hour / HOUR
    return { start, end, px_per_ms, width: Math.round((end - start) * px_per_ms) }
}

/**
 * Tick marks for a track. Each: { t, x, label, major }.
 * Hours: every hour, major at midnight. Days: every 6 h, major at
 * midnight. Weeks: every day, major on Mondays. Years: every month,
 * major in January.
 */
export function ticks (zoom, range) {
    const out = []
    const x = t => Math.round((t - range.start) * range.px_per_ms)
    if (zoom === 'seconds' || zoom === 'minutes') {
        // Seconds: every minute. Minutes: every 5 minutes. Major on the hour.
        const every = (zoom === 'seconds' ? 1 : 5) * 60 * 1000
        for (let t = Math.ceil(range.start / every) * every; t < range.end; t += every) {
            const p = parts_of(t, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
            const major = p.minute === '00'
            out.push(major && p.hour === '00'
                ? { t, x: x(t), label: fmt_day(t), major: true }
                : { t, x: x(t), label: `${p.hour}:${p.minute}`, major })
        }
    }
    else if (zoom === 'hours' || zoom === 'days') {
        const every = zoom === 'hours' ? 1 : 6
        // Step through real hours and label each with the calendar zone's
        // clock (Data Access's zones are a whole number of hours from
        // UTC). On a clock-change day that gives 23 or 25 ticks, with
        // 01:00 missing or repeated.
        for (let t = Math.ceil(range.start / HOUR) * HOUR; t < range.end; t += HOUR) {
            const p = parts_of(t, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
            const h = +p.hour
            if (h % every) continue
            out.push(h === 0
                ? { t, x: x(t), label: fmt_day(t), major: true }
                : { t, x: x(t), label: `${p.hour}:${p.minute}`, major: false })
        }
    }
    else if (zoom === 'weeks') {
        for (let d = range.start; d < range.end; ) {
            const p = parts_of(d, { weekday: 'short', day: 'numeric', month: 'short' })
            const major = p.weekday === 'Mon'
            out.push({ t: d, x: x(d), label: major ? `${p.day} ${p.month}` : p.day, major })
            d = zone_local_to_ms(`${zone_date_key(d + 30 * HOUR)}T00:00`)
        }
    }
    else {
        const p = parts_of(range.start, { year: 'numeric', month: 'numeric' })
        let y = +p.year, m = +p.month
        for (;;) {
            const t = zone_local_to_ms(`${y}-${String(m).padStart(2, '0')}-01T00:00`)
            if (t >= range.end) break
            if (t >= range.start) {
                const label = m === 1 ? String(y) : fmt({ month: 'short' }).format(new Date(t))
                out.push({ t, x: x(t), label, major: m === 1 })
            }
            if (++m > 12) { m = 1; y++ }
        }
    }
    return out
}

/** Label for the centre of the view, following the zoom. */
export function centre_label (zoom, centre, now = Date.now()) {
    if (zoom === 'hours' || zoom === 'minutes' || zoom === 'seconds') {
        const key = zone_date_key(centre)
        if (key === zone_date_key(now)) return `Today, ${fmt_day(centre)}`
        if (key === zone_date_key(now - DAY)) return `Yesterday, ${fmt_day(centre)}`
        return fmt_day(centre)
    }
    if (zoom === 'days' || zoom === 'weeks') {
        // Monday of that week.
        let d = zone_start_of_day(centre)
        for (let i = 0; i < 7 && parts_of(d, { weekday: 'short' }).weekday !== 'Mon'; i++) {
            d = zone_start_of_day(d - 12 * HOUR)
        }
        return `Week of ${fmt_day(d)}`
    }
    return fmt({ month: 'long', year: 'numeric' }).format(new Date(centre))
}

/* ------------------------------------------------------------------
 * Device metrics, from the ConfigDB origin map
 * ------------------------------------------------------------------ */

/**
 * Walk a Device Information origin map and list the metrics the
 * historian records. Leaves with Record_To_Historian false are left
 * out, because they never reach the data.
 * Each: { path, name, type, unit }.
 */
export function historised_metrics (originMap) {
    const out = []
    const walk = (node, path) => {
        if (!node || typeof node !== 'object') return
        if (node.Sparkplug_Type) {
            if (node.Record_To_Historian === false) return
            out.push({
                path: path.join('/'),
                name: path[path.length - 1] ?? '',
                type: node.Sparkplug_Type,
                unit: node.Eng_Unit ?? null,
            })
            return
        }
        for (const [k, v] of Object.entries(node)) {
            if (k === 'Schema_UUID' || k === 'Instance_UUID' || k.startsWith('$')) continue
            if (v && typeof v === 'object') walk(v, [...path, k])
        }
    }
    walk(originMap, [])
    return out
}

/* ------------------------------------------------------------------
 * Search
 * ------------------------------------------------------------------ */

/** Case-insensitive match on name, tags and extra strings. */
export function matches (r, query, extra = []) {
    const q = (query ?? '').trim().toLowerCase()
    if (!q) return true
    const hay = [r.name ?? '', r.uuid, ...(r.tags ?? []).map(t => `#${t}`), ...extra]
        .join(' ').toLowerCase()
    return q.split(/\s+/).every(w => hay.includes(w))
}

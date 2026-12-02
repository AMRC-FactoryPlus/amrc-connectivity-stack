/*
 * ACS Admin
 * Home: the devices i3X shows the user, and their latest values
 * Copyright 2026 University of Sheffield
 *
 * Pure functions: unit-tested in test/home-device-data.test.js. The
 * page fetches; these decide what to show and how much room it takes.
 */

/* Up to this many devices get a card each; more get a list. */
export const DEVICE_CARDS = 6;
/* The values a device card shows before "more in the Explorer". */
export const CARD_POINTS = 6;

/** How to show the devices, from how many there are.
 * - none: no devices.
 * - one: one device fills the block, with every value.
 * - cards: a card per device, with its first values.
 * - list: a searchable list of devices. */
export function device_view (count) {
    if (!count) return "none";
    if (count == 1) return "one";
    if (count <= DEVICE_CARDS) return "cards";
    return "list";
}

/** The data points of a device, from its component tree.
 *
 * @param root      the device's elementId
 * @param children  Map of elementId to the objects i3X returns for its
 *                  HasComponent lookup: [{ elementId, displayName,
 *                  isComposition }]
 * @param value     the device's value read with maxDepth 0:
 *                  { components: { [elementId]: { value, quality,
 *                  timestamp } } }
 * @returns [{ id, name, group, value, quality, timestamp }] in schema
 *   order. `group` is the top branch the point sits in, "" for a
 *   point directly on the device. `name` is the point's name after
 *   any deeper branches, with " / " between, and with a name that
 *   repeats its branch's said once: Battery / Percentage, Humidity.
 *   A point with no value read gives null and no quality. */
export function device_points (root, children, value) {
    const out = [];
    const seen = new Set([root]);
    const comps = value?.components ?? {};
    const walk = (id, path) => {
        for (const o of children.get(id) ?? []) {
            const at = o?.elementId;
            if (!at || seen.has(at)) continue;
            seen.add(at);
            const name = o.displayName || at.slice(0, 8);
            if (o.isComposition) {
                walk(at, [...path, name]);
                continue;
            }
            const v = comps[at];
            const names = [...path.slice(1), name]
                .filter((n, i, all) => n != all[i - 1]);
            out.push({
                id:         at,
                name:       names.join(" / "),
                group:      path[0] ?? "",
                value:      v?.value ?? null,
                quality:    v?.quality ?? null,
                timestamp:  v?.timestamp ?? null,
            });
        }
    };
    walk(root, []);
    return out;
}

/** Group points by their group, keeping the order they came in. */
export function group_points (points) {
    const groups = new Map();
    for (const p of points) {
        if (!groups.has(p.group)) groups.set(p.group, []);
        groups.get(p.group).push(p);
    }
    return [...groups].map(([name, points]) => ({ name, points }));
}

/* Numbers first, then other values; points with no value last. */
const rank = p =>
    p.value == null ? 2 : typeof p.value == "number" ? 0 : 1;

/** The points a device card shows: up to `n`, numbers first, then
 * other values, then points with no value, each in schema order. */
export function main_points (points, n = CARD_POINTS) {
    return points
        .map((p, i) => [p, i])
        .sort(([a, i], [b, j]) => rank(a) - rank(b) || i - j)
        .slice(0, n)
        .map(([p]) => p);
}

/** A value as the page writes it. Numbers keep at most three decimal
 * places; no value is a dash. */
export function format_value (v) {
    if (v == null) return "–";
    if (typeof v == "number")
        return Number.isInteger(v) ? v.toLocaleString("en-GB")
            : v.toLocaleString("en-GB", { maximumFractionDigits: 3 });
    if (typeof v == "boolean") return v ? "True" : "False";
    if (typeof v == "object") return JSON.stringify(v);
    return String(v);
}

/** The devices whose name or ISA-95 path holds every word of `text`. */
export function search_devices (devices, text) {
    const words = (text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return devices;
    return devices.filter(d => {
        const hay = [d.name, ...(d.path ?? [])].join(" ").toLowerCase();
        return words.every(w => hay.includes(w));
    });
}

/** Whether a device is online, from its value read with maxDepth 0.
 * i3X marks every value of an offline device Bad.
 *
 * @returns { state, latest }: `latest` is the newest value time, or
 *   null; `state` is one of
 *   - unknown: not read yet.
 *   - offline: i3X says the device is offline.
 *   - nodata: online, with no values yet.
 *   - online: online, with values. */
export function device_status (value) {
    if (!value) return { state: "unknown", latest: null };
    const comps = Object.values(value.components ?? {});
    const leaves = comps.length ? comps : [value];
    const latest = leaves
        .filter(c => c.value != null && c.timestamp)
        .map(c => c.timestamp)
        .sort()
        .at(-1) ?? null;
    if (leaves.some(c => c.quality == "Bad"))
        return { state: "offline", latest };
    return { state: latest ? "online" : "nodata", latest };
}

/** Which device each data point belongs to, from the devices' values
 * read with maxDepth 0: a Map of leaf elementId to device elementId.
 * The live stream names only the leaf that changed. */
export function leaf_owners (values) {
    const out = new Map();
    for (const [device, v] of values)
        for (const leaf of Object.keys(v?.components ?? {}))
            out.set(leaf, device);
    return out;
}

/** Put a batch of live stream items into the devices' values.
 *
 * @param values  Map of device elementId to its value (maxDepth 0)
 * @param owners  leaf_owners(values)
 * @param items   [{ elementId, value, quality, timestamp }]
 * @returns { values, sent }: a new Map with the items applied, and the
 *   Set of devices that sent something in this batch. Items for a
 *   leaf of no known device are left out. */
export function apply_items (values, owners, items) {
    const next = new Map(values);
    const sent = new Set();
    for (const it of items ?? []) {
        const device = owners.get(it?.elementId);
        if (!device) continue;
        const v = next.get(device);
        const { elementId, ...vqt } = it;
        next.set(device, { ...v, components: { ...v?.components, [elementId]: vqt } });
        sent.add(device);
    }
    return { values: next, sent };
}

/* Rates are worked out over the last minute, and over at least five
 * seconds, so the first message does not read as a burst. */
export const RATE_WINDOW = 60 * 1000;
const RATE_FLOOR = 5 * 1000;

/** Messages a second for each device, from when each message came.
 * A batch of the stream counts once for each device in it: one
 * Sparkplug message changes several values at once. */
export class Rates {
    constructor () {
        this.hits = new Map();
        this.since = new Map();
    }

    /** Start counting for a device, if not counting already. */
    watch (device, now) {
        if (!this.since.has(device)) this.since.set(device, now);
    }

    /** Stop counting for devices not in `keep`. */
    keep_only (keep) {
        for (const d of [...this.since.keys()])
            if (!keep.has(d)) { this.since.delete(d); this.hits.delete(d); }
    }

    hit (device, now) {
        this.watch(device, now);
        const h = this.hits.get(device) ?? [];
        h.push(now);
        this.hits.set(device, h);
    }

    /** Messages a second over the window, or null when not counting. */
    rate (device, now) {
        const since = this.since.get(device);
        if (since == null) return null;
        const from = now - RATE_WINDOW;
        const h = (this.hits.get(device) ?? []).filter(t => t > from);
        this.hits.set(device, h);
        const span = Math.max(RATE_FLOOR, Math.min(RATE_WINDOW, now - since));
        return h.length / (span / 1000);
    }
}

/** A rate as the page writes it: per second from one a second, per
 * minute below that. */
export function format_rate (r) {
    if (r == null) return "";
    if (r >= 1) return `${r >= 10 ? Math.round(r) : Math.round(r * 10) / 10}/s`;
    return `${Math.round(r * 60)}/min`;
}

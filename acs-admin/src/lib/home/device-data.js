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

/* A device that changed a value this recently counts as active. Edge
 * Agents publish on change, so a quiet device is not a broken one. */
export const ACTIVE_WINDOW = 5 * 60 * 1000;

/** Whether a device is sending data, from its value read with
 * maxDepth 0. i3X marks every value of an offline device Bad, and
 * stamps each value with when it last changed.
 *
 * @returns { state, latest }: `latest` is the newest value time, or
 *   null; `state` is one of
 *   - unknown: not read yet.
 *   - offline: i3X says the device is offline.
 *   - nodata: online, with no values yet.
 *   - active: a value changed within ACTIVE_WINDOW of `now`.
 *   - quiet: online, with nothing new within ACTIVE_WINDOW. */
export function device_status (value, now = Date.now()) {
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
    if (!latest) return { state: "nodata", latest };
    const age = now - new Date(latest).getTime();
    return { state: age <= ACTIVE_WINDOW ? "active" : "quiet", latest };
}

/*
 * Factory+ NodeJS Utilities
 * Edge Agent config: the two forms, the conversion and the checks
 * Copyright 2026 University of Sheffield AMRC
 *
 * An Edge Agent config comes in two forms. Form 1, the old form, has
 * `deviceConnections[]`, each connection holding its `devices[]`, so a
 * device reads through one connection. Form 2 has `version: 2`, a list
 * of `connections[]` and a list of `devices[]`. A device names its
 * first connection in `connection`, any further ones in
 * `connections`, and the ones it cannot do without in
 * `requiredConnections`. A tag reads through its device's first
 * connection unless it has a `connection` of its own.
 *
 * Form 2 is what the Admin UI and service-setup write. Service-setup
 * converts every stored config once, with `to_form_2`. The Edge Agent
 * reads either form and converts form 1 in memory by the same rules
 * (acs-edge/lib/edge-config.ts). Both are tested against the fixture
 * pairs in test/fixtures/edge-config.
 *
 * Keys this file does not name are kept as they are, on the config,
 * on a connection and on a device, so that a later release can add
 * keys without a new form.
 *
 * A read metric can also name a preferred source: a second connection,
 * address and path for the same value, which the Edge Agent uses
 * whenever it is publishing. See
 * docs/design/2026-12-10-preferred-source-design.md.
 *
 * See docs/design/2026-12-01-multiple-connections-design.md.
 *
 * Everything in this file is pure: no service calls, no I/O.
 */

/** The config form this release writes. */
export const CONFIG_FORM = 2;

/** The form of an Edge Agent config: 1 for the old form, or the
 * number in its `version`.
 * @arg config An Edge Agent config.
 * @returns 1 or 2.
 */
export function config_form (config) {
    const v = config?.version;
    return Number.isInteger(v) && v >= 2 ? v : 1;
}

/** The connection entries of a config of either form. In form 1 each
 * entry still holds its devices. The entries are the config's own, so
 * a change to one changes the config.
 * @arg config An Edge Agent config.
 */
export function connection_entries (config) {
    const list = config_form(config) >= 2
        ? config?.connections : config?.deviceConnections;
    return Array.isArray(list) ? list.filter(e => e && typeof e == "object") : [];
}

/** The device entries of a config of either form, in config order.
 * The entries are the config's own.
 * @arg config An Edge Agent config.
 */
export function device_entries (config) {
    if (config_form(config) >= 2) {
        const list = config?.devices;
        return Array.isArray(list) ? list.filter(d => d && typeof d == "object") : [];
    }
    return connection_entries(config)
        .flatMap(c => Array.isArray(c.devices) ? c.devices : [])
        .filter(d => d && typeof d == "object");
}

/** The UUIDs of a device entry's connections, first connection first,
 * each once. Works on a form 2 device entry and on Device
 * Information, which use the same keys.
 * @arg device A device entry or Device Information.
 */
export function device_connection_list (device) {
    const out = [];
    for (const u of [device?.connection, ...(Array.isArray(device?.connections) ? device.connections : [])])
        if (typeof u == "string" && u != "" && !out.includes(u)) out.push(u);
    return out;
}

/** The connection a form 2 tag reads through: its own `connection`,
 * or else its device's first connection.
 * @arg device A form 2 device entry.
 * @arg tag One of its tags.
 */
export function tag_connection (device, tag) {
    return typeof tag?.connection == "string" && tag.connection != ""
        ? tag.connection : device?.connection;
}

/** The direct-read inputs of a derived tag's rule: each input
 * definition with a string `Address`, as the rule holds it, so a
 * change to one changes the rule. A tag with no rule, or a rule that
 * is not an object, has none.
 * @arg tag An Edge Agent config tag.
 */
export function direct_reads (tag) {
    const inputs = tag?.derived?.Inputs;
    if (!inputs || typeof inputs != "object") return [];
    return Object.values(inputs).filter(i =>
        i && typeof i == "object" && typeof i.Address == "string");
}

/** The connection a direct read uses: its own `Connection`, or else
 * its device's first connection.
 * @arg device A form 2 device entry, or Device Information.
 * @arg input A direct-read input definition.
 */
export function direct_read_connection (device, input) {
    return typeof input?.Connection == "string" && input.Connection != ""
        ? input.Connection : device?.connection;
}

/** Whether a tag reads a value through a connection: it has an
 * address or a path and is not derived. The empty string is an
 * address, as the Edge Agent reads it: a UDP connection delivers every
 * datagram to it.
 * @arg tag An Edge Agent config tag.
 */
export function is_read_tag (tag) {
    if (!tag || typeof tag != "object" || tag.derived != null) return false;
    return typeof tag.address == "string"
        || (typeof tag.path == "string" && tag.path != "");
}

/** The tags of one device with the connection entry each reads
 * through, for either form. A tag that reads nothing, or names a
 * connection the config does not hold, has no connection. A tag with
 * a preferred source also has the entry of its preferred connection
 * in `preferred`, if the config holds it.
 * @arg config An Edge Agent config.
 * @arg device One of `device_entries(config)`.
 * @returns A list of `{ tag, connection, preferred }`.
 */
export function device_tags (config, device) {
    const tags = Array.isArray(device?.tags) ? device.tags : [];
    if (config_form(config) >= 2) {
        const conns = connection_entries(config);
        return tags.map(tag => {
            const out = {
                tag,
                connection: is_read_tag(tag)
                    ? conns.find(c => c.uuid == tag_connection(device, tag))
                    : undefined,
            };
            const pref = tag_preferred(tag);
            if (pref) out.preferred = conns.find(c => c.uuid == pref.connection);
            return out;
        });
    }
    const parent = connection_entries(config)
        .find(c => Array.isArray(c.devices) && c.devices.includes(device));
    return tags.map(tag => ({
        tag, connection: is_read_tag(tag) ? parent : undefined,
    }));
}

/** The preferred source of a tag: `{ connection, address, path }`,
 * or null for a tag with none. A tag has one when it is a read tag
 * and has a `preferredAddress` or a `preferredPath` that is not
 * empty. The connection has no default (section 5.1 of the preferred
 * source design), so a preferred source with no connection is
 * returned with a null connection.
 * @arg tag An Edge Agent config tag.
 */
export function tag_preferred (tag) {
    if (!is_read_tag(tag)) return null;
    const address = typeof tag.preferredAddress == "string" ? tag.preferredAddress : "";
    const path = typeof tag.preferredPath == "string" ? tag.preferredPath : "";
    if (address == "" && path == "") return null;
    const connection = typeof tag.preferredConnection == "string"
        && tag.preferredConnection != "" ? tag.preferredConnection : null;
    return { connection, address, path };
}

/** The connections a form 2 device uses for preferred sources, in
 * the order its tags first name them. A connection the device lists
 * in `preferredPaused` is still returned.
 * @arg device A form 2 device entry.
 */
export function preferred_connections (device) {
    const out = [];
    for (const tag of Array.isArray(device?.tags) ? device.tags : []) {
        const u = tag_preferred(tag)?.connection;
        if (u && !out.includes(u)) out.push(u);
    }
    return out;
}

/** The connections a form 2 device uses only for preferred sources.
 * Such a connection takes no part in the alive rule and cannot be
 * required (section 8.3 of the preferred source design).
 * @arg device A form 2 device entry.
 */
export function preferred_only_connections (device) {
    const active = active_connections(device);
    return preferred_connections(device).filter(u => !active.includes(u));
}

/** The connections a form 2 device reads through: those of its read
 * tags, first connection first. A device that reads nothing yet has
 * none. A preferred source is not a read through its connection, so
 * a connection used only for preferred sources is not here.
 * @arg device A form 2 device entry.
 */
export function active_connections (device) {
    const used = new Set();
    for (const tag of Array.isArray(device?.tags) ? device.tags : []) {
        if (is_read_tag(tag)) used.add(tag_connection(device, tag));
        /* A direct read counts as a use of its connection. */
        for (const input of direct_reads(tag))
            used.add(direct_read_connection(device, input));
    }
    const listed = device_connection_list(device);
    return [
        ...listed.filter(u => used.has(u)),
        ...[...used].filter(u => typeof u == "string" && !listed.includes(u)),
    ];
}

/** Remove the paths of every tag that reads through one connection,
 * in place. A form 2 config's device can read through several
 * connections, so paths go tag by tag by the driver of each tag's own
 * connection. A form 1 config's entry is handled by
 * `drop_metric_paths` in edge-connection.js.
 * @arg config A form 2 Edge Agent config.
 * @arg uuid The connection's UUID.
 * @returns The number of paths removed.
 */
export function drop_connection_paths (config, uuid) {
    let n = 0;
    for (const device of device_entries(config))
        for (const tag of Array.isArray(device.tags) ? device.tags : []) {
            if (tag.path && tag_connection(device, tag) == uuid) {
                delete tag.path;
                n++;
            }
            /* A preferred path goes by its preferred connection. */
            if (tag.preferredPath && tag.preferredConnection == uuid) {
                delete tag.preferredPath;
                n++;
            }
            /* The direct reads of a rule go by their own connection. */
            for (const input of direct_reads(tag))
                if (input.Path != null && direct_read_connection(device, input) == uuid) {
                    delete input.Path;
                    n++;
                }
        }
    return n;
}

/** Convert an Edge Agent config to form 2, by the rules of section
 * 10.1 of the design. A config already in form 2 is returned as it is.
 * The config given is not changed.
 *
 * Each `deviceConnections` entry becomes a connection, without its
 * devices, and each device under it becomes a device whose first
 * connection is that entry. No tag changes, and keys that are not
 * named here are carried over. Then:
 *
 * - A device id under two entries: the later one is kept, as the Edge
 *   Agent runs the later one, and the other is reported.
 * - An entry with no `uuid`, or one `known` says has no connection in
 *   ConfigDB: the config is left in form 1 and reported.
 * - A device's own `payloadFormat` is dropped. The Edge Agent always
 *   used its connection's.
 *
 * @arg config An Edge Agent config.
 * @arg opts.polled A function from a connection entry to whether its
 * driver is polled, from its DriverDefinition. Each connection gets
 * `polled` when it returns a boolean. Left out, no entry gets one.
 * @arg opts.known A function from a connection UUID to whether the
 * connection has an entry in ConfigDB. Left out, every UUID counts.
 * @returns `{ config, converted, problems }`. `config` is the new
 * config, or the one given if nothing was converted. `problems` lists
 * `{ kind, message, ... }`.
 */
export function to_form_2 (config, opts = {}) {
    if (config_form(config) >= 2 || config == null || typeof config != "object")
        return { config, converted: false, problems: [] };

    const entries = Array.isArray(config.deviceConnections)
        ? config.deviceConnections : [];
    const known = opts.known ?? (() => true);
    const problems = [];

    entries.forEach((entry, i) => {
        if (!entry || typeof entry != "object") return;
        const name = entry.name ?? `(entry ${i})`;
        if (typeof entry.uuid != "string" || entry.uuid == "")
            problems.push({ kind: "no-uuid", connection: name,
                message: `Connection ${name} has no UUID` });
        else if (!known(entry.uuid))
            problems.push({ kind: "unknown-connection", connection: name,
                uuid: entry.uuid,
                message: `Connection ${name} (${entry.uuid}) has no entry in the ConfigDB` });
    });
    if (problems.length)
        return { config, converted: false, problems };

    const { deviceConnections, version, ...rest } = config;
    const connections = [];
    const placed = [];

    for (const entry of entries) {
        if (!entry || typeof entry != "object") continue;
        const { devices, ...conn } = structuredClone(entry);
        const polled = opts.polled?.(entry);
        if (typeof polled == "boolean") conn.polled = polled;
        connections.push(conn);

        for (const device of Array.isArray(devices) ? devices : []) {
            if (!device || typeof device != "object") continue;
            const { payloadFormat, connection, connections, requiredConnections,
                ...dev } = device;
            placed.push({ ...dev, connection: entry.uuid, from: entry });
        }
    }

    /* The later entry of a repeated device id wins. */
    const last = new Map();
    placed.forEach((d, i) => last.set(d.deviceId, i));
    const devices = [];
    placed.forEach((d, i) => {
        const { from, ...dev } = d;
        if (last.get(d.deviceId) != i) {
            const kept = placed[last.get(d.deviceId)].from;
            problems.push({ kind: "duplicate-device", device: d.deviceId,
                dropped: from.uuid, kept: kept.uuid,
                message: `Device ${d.deviceId} is under connections `
                    + `${from.name ?? from.uuid} and ${kept.name ?? kept.uuid}. `
                    + `The Edge Agent ran it on ${kept.name ?? kept.uuid}, so `
                    + `that one is kept` });
            return;
        }
        devices.push(dev);
    });

    return {
        config: { version: CONFIG_FORM, ...rest, connections, devices },
        converted: true,
        problems,
    };
}

/* Origin map walking, for the checks. */

/* Whether an origin map leaf is a metric. */
function is_metric (node) {
    return node && typeof node == "object" && !Array.isArray(node)
        && typeof node.Sparkplug_Type == "string";
}

/** Each metric of an origin map, with its path.
 * @arg origin_map An origin map.
 * @returns A list of `{ path, metric }`.
 */
export function origin_map_metrics (origin_map) {
    const out = [];
    const walk = (node, path) => {
        if (!node || typeof node != "object" || Array.isArray(node)) return;
        for (const [k, v] of Object.entries(node)) {
            if (!v || typeof v != "object") continue;
            const p = path ? `${path}/${k}` : k;
            if (is_metric(v)) out.push({ path: p, metric: v });
            else walk(v, p);
        }
    };
    walk(origin_map, "");
    return out;
}

/** Whether an origin map metric reads a value through a connection:
 * it has an `Address` or a `Path`, and no rule.
 * @arg metric An origin map metric.
 */
export function is_read_metric (metric) {
    if (!is_metric(metric) || metric.Derived != null) return false;
    return (typeof metric.Address == "string" && metric.Address != "")
        || (typeof metric.Path == "string" && metric.Path != "");
}

/** The connection an origin map metric reads through: its
 * `Connection`, or the device's first connection.
 * @arg info Device Information.
 * @arg metric An origin map metric.
 */
export function metric_connection (info, metric) {
    return typeof metric?.Connection == "string" && metric.Connection != ""
        ? metric.Connection : info?.connection ?? null;
}

/** The default, smallest and largest preferred timeout of a
 * connection, in milliseconds (section 5.2 of the preferred source
 * design). */
export const PREFERRED_TIMEOUT = Object.freeze({ default: 1000, min: 100, max: 60000 });

/** The prefix of the Edge Agent's own metrics for preferred sources.
 * No metric of a device may have a name under it. */
export const PREFERRED_PREFIX = "Preferred_Source/";

/** The preferred source of an origin map metric:
 * `{ connection, address, path }`, or null for a metric with none. A
 * metric has one when it has a `Preferred_Address` or a
 * `Preferred_Path` that is not empty. A missing connection is null.
 * @arg metric An origin map metric.
 */
export function metric_preferred (metric) {
    if (!is_metric(metric)) return null;
    const address = typeof metric.Preferred_Address == "string" ? metric.Preferred_Address : "";
    const path = typeof metric.Preferred_Path == "string" ? metric.Preferred_Path : "";
    if (address == "" && path == "") return null;
    const connection = typeof metric.Preferred_Connection == "string"
        && metric.Preferred_Connection != "" ? metric.Preferred_Connection : null;
    return { connection, address, path };
}

/** The connections a device's origin map uses for preferred sources,
 * and the ones among those that no metric reads through and no rule
 * reads directly.
 * @arg info Device Information.
 * @returns `{ preferred, only }`, each a list of UUIDs.
 */
export function origin_map_preferred (info) {
    const preferred = [];
    const ordinary = new Set();
    for (const { metric } of origin_map_metrics(info?.originMap)) {
        if (is_read_metric(metric)) ordinary.add(metric_connection(info, metric));
        const p = metric_preferred(metric);
        if (p?.connection && !preferred.includes(p.connection)) preferred.push(p.connection);
        let rule = metric.Derived;
        if (typeof rule == "string") {
            try { rule = JSON.parse(rule); }
            catch (e) { rule = null; }
        }
        for (const input of direct_reads({ derived: rule }))
            ordinary.add(direct_read_connection(info, input));
    }
    return { preferred, only: preferred.filter(u => !ordinary.has(u)) };
}

/** Check a connection's preferred timeout before the connection is
 * saved. Absent is 1000 ms.
 * @arg value The `preferredTimeout` to be saved.
 * @returns A message, or null when the value may be saved.
 */
export function check_preferred_timeout (value) {
    if (value === undefined || value === null) return null;
    const { min, max } = PREFERRED_TIMEOUT;
    if (typeof value != "number" || !Number.isInteger(value) || value < min || value > max)
        return `The preferred timeout must be a whole number of milliseconds from ${min} to ${max}`;
    return null;
}

/* The checks of section 5.4 of the preferred source design. */
function check_preferred (device, listed, label, problems) {
    const metrics = origin_map_metrics(device?.originMap);
    for (const { path, metric } of metrics) {
        if (path.startsWith(PREFERRED_PREFIX))
            problems.push({ metric: path,
                message: `${path} has a name under ${PREFERRED_PREFIX}, which the Edge Agent uses for its own metrics` });

        const pref = metric_preferred(metric);
        if (!pref) continue;
        if (metric.Derived != null || (metric.Value !== undefined && metric.Value !== null)
            || !is_read_metric(metric))
        {
            problems.push({ metric: path,
                message: `${path} has a preferred source, which needs an address on the metric and no rule and no static value` });
            continue;
        }
        if (!pref.connection) {
            problems.push({ metric: path,
                message: `${path} has a preferred source with no connection` });
            continue;
        }
        if (!listed.includes(pref.connection)) {
            problems.push({ metric: path, connection: pref.connection,
                message: `${path} has a preferred source on ${label(pref.connection)}, which is not one of the device's connections` });
            continue;
        }
        const same_conn = pref.connection == metric_connection(device, metric);
        const same_addr = pref.address == (typeof metric.Address == "string" ? metric.Address : "");
        const same_path = pref.path == (typeof metric.Path == "string" ? metric.Path : "");
        if (same_conn && same_addr && same_path)
            problems.push({ metric: path, connection: pref.connection,
                message: `${path} has a preferred source that is the same as its ordinary source` });
    }

    const paused = device?.preferredPaused;
    if (paused != null && !Array.isArray(paused))
        problems.push({ message: "preferredPaused must be a list" });
    for (const u of Array.isArray(paused) ? paused : [])
        if (!listed.includes(u))
            problems.push({ connection: u,
                message: `Paused preferred connection ${label(u)} is not one of the device's connections` });

    const { only } = origin_map_preferred(device);
    const required = Array.isArray(device?.requiredConnections) ? device.requiredConnections : [];
    for (const u of only)
        if (required.includes(u))
            problems.push({ connection: u,
                message: `${label(u)} is used only for preferred sources, so it cannot be a required connection` });
}

/** The warnings of section 5.4 of the preferred source design. None
 * refuses the save.
 * @arg device Device Information as it is about to be saved.
 * @arg context `{ connections }`: each `{ uuid, name, pollInt,
 * preferredTimeout, payloadFormat }`, as far as the caller knows them.
 * @arg opts.capable False when the node's Edge Agent has not published
 * the `Preferred_Sources` capability metric.
 * @returns A list of `{ metric, connection, message }`.
 */
export function preferred_warnings (device, context = {}, opts = {}) {
    const warnings = [];
    const known = new Map((context.connections ?? []).map(c => [c.uuid, c]));
    const label = u => known.get(u)?.name ?? u;
    const timeout = u => {
        const t = known.get(u)?.preferredTimeout;
        return typeof t == "number" ? t : PREFERRED_TIMEOUT.default;
    };
    const metrics = origin_map_metrics(device?.originMap);
    const with_pref = metrics.filter(({ metric }) =>
        metric_preferred(metric)?.connection && is_read_metric(metric));
    if (!with_pref.length) return warnings;

    if (opts.capable === false)
        warnings.push({ message: "The node's Edge Agent does not support preferred sources yet, "
            + "so it reads every metric from its ordinary source until it is upgraded" });

    const binary = new Set();
    for (const { path, metric } of with_pref) {
        const pref = metric_preferred(metric);
        const ord = metric_connection(device, metric);
        const poll = known.get(ord)?.pollInt;
        const t = timeout(pref.connection);
        if (typeof poll == "number" && poll > t)
            warnings.push({ metric: path, connection: pref.connection,
                message: `${path}: the preferred timeout of ${label(pref.connection)} (${t} ms) is shorter than the poll interval of ${label(ord)} (${poll} ms), so a capture can end before any ordinary reading arrives` });
        if (known.get(pref.connection)?.payloadFormat == "Buffer" && !binary.has(pref.connection)) {
            binary.add(pref.connection);
            warnings.push({ connection: pref.connection,
                message: `${label(pref.connection)} has a binary payload format, so preferred values are read with each metric's own type and byte order` });
        }
    }

    /* A rule whose input has a preferred source gets no sample in the
     * wait, so a short Stale_After marks it stale after every capture
     * (section 10). */
    const pref_by_path = new Map(with_pref.map(({ path, metric }) => [path, metric]));
    for (const { path, metric } of metrics) {
        let rule = metric.Derived;
        if (typeof rule == "string") {
            try { rule = JSON.parse(rule); }
            catch (e) { continue; }
        }
        if (!rule || typeof rule != "object" || typeof rule.Stale_After != "number") continue;
        for (const input of Object.values(rule.Inputs ?? {})) {
            const target = input && typeof input == "object" ? input.Metric : undefined;
            const m = pref_by_path.get(target);
            if (!m) continue;
            const pref = metric_preferred(m);
            const poll = known.get(metric_connection(device, m))?.pollInt ?? 0;
            const limit = timeout(pref.connection) + poll;
            if (rule.Stale_After <= limit)
                warnings.push({ metric: path,
                    message: `${path}: its input ${target} has a preferred source, and a Stale_After of ${rule.Stale_After} ms is no longer than the preferred timeout plus the poll interval (${limit} ms), so the input can go stale at the end of every capture` });
        }
    }
    return warnings;
}

/** Check a device before it is saved, by the rules of section 5.3 of
 * the design. A problem refuses the save of this device only.
 * @arg device Device Information as it is about to be saved: `node`,
 * `connection`, `connections`, `requiredConnections` and `originMap`.
 * @arg context `{ connections }`: every connection the caller knows,
 * each `{ uuid, name, node }`.
 * @arg opts.check_rules The rule check of the derived metrics library,
 * passed in by the caller. Called with the device and context, it
 * returns a list of problems of the same shape.
 * @returns A list of `{ metric, connection, message }`, empty when the
 * device may be saved. `metric` is the metric's path, if a metric has
 * the problem.
 */
export function check_device (device, context = {}, opts = {}) {
    const problems = [];
    const known = new Map((context.connections ?? []).map(c => [c.uuid, c]));
    const listed = device_connection_list(device);
    const label = u => known.get(u)?.name ?? u;

    for (const u of listed) {
        const c = known.get(u);
        if (!c)
            problems.push({ connection: u,
                message: `Connection ${u} does not exist` });
        else if (device?.node && c.node && c.node != device.node)
            problems.push({ connection: u,
                message: `Connection ${label(u)} belongs to another node` });
    }

    const required = device?.requiredConnections;
    if (required != null && !Array.isArray(required))
        problems.push({ message: "requiredConnections must be a list" });
    for (const u of Array.isArray(required) ? required : [])
        if (!listed.includes(u))
            problems.push({ connection: u,
                message: `Required connection ${label(u)} is not one of the device's connections` });

    for (const { path, metric } of origin_map_metrics(device?.originMap)) {
        if (!is_read_metric(metric)) continue;
        const u = metric_connection(device, metric);
        if (!u)
            problems.push({ metric: path,
                message: `${path} has an address but the device has no connection` });
        else if (!listed.includes(u))
            problems.push({ metric: path, connection: u,
                message: `${path} reads through ${label(u)}, which is not one of the device's connections` });
    }

    check_preferred(device, listed, label, problems);

    if (typeof opts.check_rules == "function")
        problems.push(...(opts.check_rules(device, context) ?? []));

    return problems;
}

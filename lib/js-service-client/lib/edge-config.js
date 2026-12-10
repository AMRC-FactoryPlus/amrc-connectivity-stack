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
 * connection the config does not hold, has no connection.
 * @arg config An Edge Agent config.
 * @arg device One of `device_entries(config)`.
 * @returns A list of `{ tag, connection }`.
 */
export function device_tags (config, device) {
    const tags = Array.isArray(device?.tags) ? device.tags : [];
    if (config_form(config) >= 2) {
        const conns = connection_entries(config);
        return tags.map(tag => ({
            tag,
            connection: is_read_tag(tag)
                ? conns.find(c => c.uuid == tag_connection(device, tag))
                : undefined,
        }));
    }
    const parent = connection_entries(config)
        .find(c => Array.isArray(c.devices) && c.devices.includes(device));
    return tags.map(tag => ({
        tag, connection: is_read_tag(tag) ? parent : undefined,
    }));
}

/** The connections a form 2 device reads through: those of its read
 * tags, first connection first. A device that reads nothing yet has
 * none.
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

    if (typeof opts.check_rules == "function")
        problems.push(...(opts.check_rules(device, context) ?? []));

    return problems;
}

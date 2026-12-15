/*
 * Factory+ NodeJS Utilities
 * Edge Agent config: change one device or one connection in place
 * Copyright 2026 University of Sheffield AMRC
 *
 * The Admin UI and service-setup change a stored Edge Agent config one
 * device or one connection at a time, with these functions. The whole
 * config is never rebuilt from central data, because a stored config
 * holds values that exist nowhere else: a connection's delimiter, its
 * driver id and entry name, a device's publish interval and templates,
 * the Sparkplug settings, and keys a later release may add.
 *
 * Every function here works on form 2 only, and changes the config it
 * is given. Convert a form 1 config with `to_form_2` first.
 *
 * A connection record, as these functions take it, is
 * `{ uuid, name, config, driver }`: `config` is the connection's
 * ConnectionConfiguration and `driver` its DriverDefinition.
 *
 * Everything in this file is pure: no service calls, no I/O.
 */

import {
    driver_id, driver_values, set_connection_type,
    set_driver_ids, takes_metric_paths,
} from "./edge-connection.js";
import {
    config_form, connection_entries, device_connection_list, device_entries,
    direct_read_connection, direct_reads, drop_connection_paths, metric_preferred,
    tag_connection,
} from "./edge-config.js";
import { is_isa95_tag, merge_isa95_tags, render_isa95 } from "./isa95.js";

function form_2 (config) {
    if (config_form(config) < 2)
        throw new Error("This Edge Agent config is in form 1; convert it with to_form_2 first");
}

function uuid_tag (Name, value, docs) {
    return { Name, type: "UUID", method: "GET", value, docs, recordToDB: true };
}

/* The `derived` of a tag from an origin map metric's `Derived`, or
 * undefined for a metric with no rule. The stored rule is a JSON
 * string, and goes on the tag as the object it holds, with its keys as
 * written. A string that does not hold a JSON object is copied as it
 * is, so the Edge Agent reports the problem and publishes the metric
 * as null rather than running it as a read metric. */
function derived_tag (stored) {
    if (stored == null) return undefined;
    if (typeof stored != "string") return stored;
    try {
        const rule = JSON.parse(stored);
        if (rule && typeof rule == "object" && !Array.isArray(rule)) return rule;
    }
    catch (e) { /* copied as it is */ }
    return stored;
}

const SCHEMA_DOC = "A reference to the schema used for this object.";
const INSTANCE_DOC = "A reference to the instance of this object.";

/** The tags of an origin map, for a device's Edge Agent config entry.
 * A metric's `Connection` is copied to the tag as `connection`,
 * unless it names the device's first connection, so a device with one
 * connection gets exactly the tags it always had. A read metric's
 * preferred source is copied as `preferredConnection`,
 * `preferredAddress` and `preferredPath`, all three, and a metric
 * with none gets none of them. An explicit null removes a key.
 * @arg origin_map An origin map.
 * @arg first The device's first connection UUID.
 * @returns A list of tags.
 */
export function origin_map_tags (origin_map, first) {
    const tags = [];
    if (!origin_map || typeof origin_map != "object") return tags;

    if (origin_map.Schema_UUID)
        tags.push(uuid_tag("Schema_UUID", origin_map.Schema_UUID, SCHEMA_DOC));
    if (origin_map.Instance_UUID)
        tags.push(uuid_tag("Instance_UUID", origin_map.Instance_UUID, INSTANCE_DOC));

    const walk = (obj, path) => {
        if (!obj || typeof obj != "object") return;
        if (path && obj.Schema_UUID)
            tags.push(uuid_tag(`${path}/Schema_UUID`, obj.Schema_UUID, SCHEMA_DOC));
        if (path && obj.Instance_UUID)
            tags.push(uuid_tag(`${path}/Instance_UUID`, obj.Instance_UUID, INSTANCE_DOC));

        for (const key in obj) {
            if (key == "Schema_UUID" || key == "Instance_UUID") continue;
            const value = obj[key];
            if (!value || typeof value != "object") continue;
            const name = path ? `${path}/${key}` : key;

            if (!value.Sparkplug_Type) {
                walk(value, name);
                continue;
            }

            const tag = {
                Name:       name,
                type:       value.Sparkplug_Type,
                method:     value.Method || "GET",
                recordToDB: value.Record_To_Historian || false,
            };
            /* A metric with a rule is derived, and its address, path,
             * value and connection are ignored (section 5.1 of the
             * derived metrics design). */
            const derived = derived_tag(value.Derived);
            if (derived !== undefined) tag.derived = derived;
            else {
                if (value.Address) tag.address = value.Address;
                if (value.Path) tag.path = value.Path;
                if (value.Value !== undefined) tag.value = value.Value;
            }
            if (value.Eng_Unit) tag.engUnit = value.Eng_Unit;
            if (value.Eng_Low !== undefined) tag.engLow = value.Eng_Low;
            if (value.Eng_High !== undefined) tag.engHigh = value.Eng_High;
            if (value.Deadband !== undefined) tag.deadBand = value.Deadband;
            if (value.Tooltip) tag.tooltip = value.Tooltip;
            if (value.Documentation) tag.docs = value.Documentation;
            if (derived === undefined
                && typeof value.Connection == "string" && value.Connection != ""
                && value.Connection != first && (value.Address || value.Path))
                tag.connection = value.Connection;
            /* A preferred source needs an ordinary source, and no rule
             * and no static value (section 5.4 of the preferred source
             * design). */
            const pref = metric_preferred(value);
            if (pref && derived === undefined && value.Value == null
                && (value.Address || value.Path))
            {
                tag.preferredConnection = pref.connection;
                tag.preferredAddress = pref.address;
                tag.preferredPath = pref.path;
            }
            tags.push(tag);

            if (value.Schema_UUID)
                tags.push(uuid_tag(`${name}/Schema_UUID`, value.Schema_UUID, SCHEMA_DOC));
            if (value.Instance_UUID)
                tags.push(uuid_tag(`${name}/Instance_UUID`, value.Instance_UUID, INSTANCE_DOC));
        }
    };
    walk(origin_map, "");
    return tags;
}

/** Put a device's ISA-95 placement into its tags. Every ISA95_Hierarchy
 * tag is replaced by the rendered placement. A placement that does not
 * render leaves the hierarchy tags the entry already had.
 * @arg tags The tags built for the device.
 * @arg placement The device's ISA-95 Placement, if any.
 * @arg vocab From `isa95_vocabulary`, if there is a placement.
 * @arg device The device UUID.
 * @arg existing The tags of the device's current entry, if any.
 * @returns `{ tags, error }`.
 */
export function placement_tags (tags, placement, vocab, device, existing) {
    if (!placement?.node || !vocab)
        return { tags: merge_isa95_tags(tags, null) };
    const rendered = render_isa95(placement, vocab, device);
    if (rendered.error)
        return {
            tags: [
                ...merge_isa95_tags(tags, null),
                ...(existing ?? []).filter(is_isa95_tag),
            ],
            error: rendered.error,
        };
    return { tags: merge_isa95_tags(tags, rendered) };
}

/* A device entry is found by its Instance_UUID tag, or failing that
 * by its device id. */
function find_device (config, uuid, name) {
    const devices = config.devices;
    const by_uuid = uuid == null ? -1 : devices.findIndex(d =>
        (d?.tags ?? []).some(t => t?.Name == "Instance_UUID" && t.value == uuid));
    return by_uuid >= 0 ? by_uuid : devices.findIndex(d => d?.deviceId == name);
}

/** Replace a device's entry with one built from its Device Information
 * and placement, in place. Keys that central data does not hold, such
 * as `pubInterval`, `templates` and any key this release does not
 * know, are kept from the current entry. Adds the entry of each
 * connection the device lists that the config does not hold yet.
 * Another entry with the same device id is removed, since a device id
 * is unique in the config.
 * @arg config A form 2 Edge Agent config.
 * @arg device `{ uuid, name, info, placement }`: the device's UUID, its
 * Sparkplug name, its Device Information and its ISA-95 Placement.
 * @arg context `{ connections, vocab }`: the connection records the
 * device may list, and the ISA-95 vocabulary.
 * @returns `{ entry, warnings }`.
 */
export function apply_device (config, device, context = {}) {
    form_2(config);
    config.devices ??= [];
    config.connections ??= [];
    const warnings = [];
    const info = device.info ?? {};
    const first = info.connection ?? null;

    const at = find_device(config, device.uuid, device.name);
    const existing = at >= 0 ? config.devices[at] : undefined;

    let tags;
    if (info.originMap)
        tags = origin_map_tags(info.originMap, first);
    else if (existing?.tags)
        tags = existing.tags;
    else if (info.schema)
        tags = [uuid_tag("Schema_UUID", info.schema, SCHEMA_DOC)];
    else
        tags = [];

    const placed = placement_tags(tags, device.placement, context.vocab,
        device.uuid, existing?.tags);
    if (placed.error)
        warnings.push(`Cannot render the ISA-95 placement of ${device.uuid}: ${placed.error}`);

    const { connection, connections, requiredConnections, payloadFormat,
        preferredPaused, ...kept } = existing ?? {};
    const entry = {
        ...kept,
        deviceId:           device.name,
        deviceType:         info.originMap?.Schema_UUID || info.schema,
        templates:          existing?.templates ?? [],
        tags:               placed.tags,
        pubInterval:        existing?.pubInterval ?? 0,
        /* false suppresses recording for every metric on the device. */
        recordToHistorian:  info.recordToHistorian !== false,
        connection:         first,
    };
    /* A device an administrator has disabled is left out by the Edge
     * Agent. An enabled device's entry has no flag. */
    delete entry.enabled;
    if (info.enabled === false) entry.enabled = false;
    const further = device_connection_list(info).filter(u => u != first);
    if (further.length) entry.connections = further;
    const required = (info.requiredConnections ?? [])
        .filter(u => device_connection_list(info).includes(u));
    if (required.length) entry.requiredConnections = required;
    /* Absent when empty, as section 5.3 of the preferred source design
     * stores it. */
    const paused = (Array.isArray(info.preferredPaused) ? info.preferredPaused : [])
        .filter(u => device_connection_list(info).includes(u));
    if (paused.length) entry.preferredPaused = [...new Set(paused)];

    if (at >= 0) config.devices[at] = entry;
    else config.devices.push(entry);
    config.devices = config.devices.filter(d => d === entry || d?.deviceId != entry.deviceId);

    for (const u of device_connection_list(info)) {
        const record = (context.connections ?? []).find(c => c.uuid == u);
        if (!record) {
            warnings.push(`Connection ${u} of ${device.name} is not known`);
            continue;
        }
        if (!config.connections.some(c => c.uuid == u))
            apply_connection(config, record, context);
    }

    /* Paths go by the driver of each tag's own connection, and the
     * Path of each direct read by the driver of its own connection. */
    const no_paths = u => {
        const record = (context.connections ?? []).find(c => c.uuid == u);
        return record && !takes_metric_paths(record.driver);
    };
    for (const tag of entry.tags) {
        if (tag.path && no_paths(tag_connection(entry, tag))) delete tag.path;
        if (tag.preferredPath && no_paths(tag.preferredConnection)) delete tag.preferredPath;
        for (const input of direct_reads(tag))
            if (input.Path != null && no_paths(direct_read_connection(entry, input)))
                delete input.Path;
    }

    return { entry, warnings };
}

/** Update a connection's entry from its ConnectionConfiguration and
 * DriverDefinition, in place, or add it. `name`, `driverId` and keys
 * this release does not name are kept. `polled` comes from the
 * DriverDefinition. `preferredTimeout` is copied when the
 * ConnectionConfiguration has one and removed when it has none, so the
 * entry has it only when it is not the default. Every split driver entry is given its driver id.
 * @arg config A form 2 Edge Agent config.
 * @arg connection A connection record, `{ uuid, name, config, driver }`.
 * @arg context `{ connections }`: every connection record of the node,
 * for the driver ids.
 * @returns The entry.
 */
export function apply_connection (config, connection, context = {}) {
    form_2(config);
    config.connections ??= [];
    const cconf = connection.config ?? {};
    const driver = connection.driver ?? cconf.driver;
    const details = cconf.config || undefined;

    let entry = config.connections.find(c => c.uuid == connection.uuid);
    if (entry) {
        if (cconf.pollInt !== undefined) entry.pollInt = cconf.pollInt;
        if (cconf.source?.payloadFormat !== undefined)
            entry.payloadFormat = cconf.source.payloadFormat;
    }
    else {
        entry = {
            uuid:       connection.uuid,
            name:       connection.name || "Connection",
            pollInt:    cconf.pollInt || 1000,
        };
        if (cconf.source?.payloadFormat)
            entry.payloadFormat = cconf.source.payloadFormat;
        config.connections.push(entry);
    }
    set_connection_type(entry, driver, details);
    entry.polled = driver?.polled === true;
    if (typeof cconf.preferredTimeout == "number")
        entry.preferredTimeout = cconf.preferredTimeout;
    else
        delete entry.preferredTimeout;

    if (!takes_metric_paths(driver))
        drop_connection_paths(config, entry.uuid);

    /* A connection with no record keeps the id it has: it is taken to
     * run as a container, as set_driver_ids does with no DriverDefs. */
    const records = context.connections ?? [connection];
    const def = e => e.uuid == connection.uuid ? driver
        : records.find(r => r.uuid == e.uuid)?.driver ?? { image: "unknown" };
    set_driver_ids(config.connections, def);
    return entry;
}

/** Remove the entries of connections that no device lists, in place.
 * @arg config A form 2 Edge Agent config.
 * @arg keep UUIDs to keep whether or not a device lists them.
 * @returns The entries removed.
 */
export function prune_connections (config, keep = []) {
    form_2(config);
    const listed = new Set(keep);
    for (const d of device_entries(config))
        for (const u of device_connection_list(d)) listed.add(u);
    const removed = connection_entries(config).filter(c => !listed.has(c.uuid));
    config.connections = connection_entries(config).filter(c => listed.has(c.uuid));
    return removed;
}

/** The `values.drivers` of a node's Edge Agent Deployment: one entry
 * for each connection in the config whose driver runs as a container,
 * keyed by its driver id. Works on either form.
 * @arg config An Edge Agent config.
 * @arg context `{ connections }`: the connection records.
 * @returns The driver map.
 */
export function config_driver_values (config, context = {}) {
    const out = {};
    for (const entry of connection_entries(config)) {
        const record = (context.connections ?? []).find(c => c.uuid == entry.uuid);
        if (!record) continue;
        const values = driver_values(record.config, record.driver ?? record.config?.driver);
        if (values) out[driver_id(entry)] = values;
    }
    return out;
}

/** Whether a device's stored entry lacks preferred source keys that
 * its origin map holds, as after a save from a page loaded before the
 * upgrade (section 12 of the preferred source design). Such an entry
 * is repaired by applying the device again.
 * @arg entry The device's entry in a form 2 Edge Agent config.
 * @arg info The device's Device Information.
 */
export function lacks_preferred_keys (entry, info) {
    if (!info?.originMap || !entry) return false;
    const want = origin_map_tags(info.originMap, info.connection ?? null)
        .filter(t => t.preferredConnection !== undefined);
    if (!want.length) return false;
    const have = new Map((Array.isArray(entry.tags) ? entry.tags : [])
        .map(t => [t?.Name, t]));
    /* A preferred path the driver can't take is dropped from the
     * stored tag, so only the connection and address are compared. */
    return want.some(t => {
        const h = have.get(t.Name);
        return !h || h.preferredConnection !== t.preferredConnection
            || h.preferredAddress !== t.preferredAddress;
    });
}

/** Put the preferred source keys of a device's origin map on its
 * stored tags, in place, as `apply_device` would write them. Only the
 * three keys of each tag are touched, so a repair leaves the rest of
 * the entry, its ISA-95 tags included, as it is.
 * @arg entry The device's entry in a form 2 Edge Agent config.
 * @arg info The device's Device Information.
 * @arg context `{ connections }`: connection records, for whether a
 * preferred connection's driver takes paths.
 * @returns The names of the tags changed.
 */
export function repair_preferred_keys (entry, info, context = {}) {
    if (!info?.originMap || !Array.isArray(entry?.tags)) return [];
    const want = new Map(origin_map_tags(info.originMap, info.connection ?? null)
        .filter(t => t.preferredConnection !== undefined)
        .map(t => [t.Name, t]));
    const no_paths = u => {
        const record = (context.connections ?? []).find(c => c.uuid == u);
        return record && !takes_metric_paths(record.driver);
    };
    const changed = [];
    for (const tag of entry.tags) {
        const w = want.get(tag?.Name);
        if (!w || tag.derived != null) continue;
        if (tag.preferredConnection === w.preferredConnection
            && tag.preferredAddress === w.preferredAddress) continue;
        tag.preferredConnection = w.preferredConnection;
        tag.preferredAddress = w.preferredAddress;
        if (w.preferredPath && !no_paths(w.preferredConnection))
            tag.preferredPath = w.preferredPath;
        else
            delete tag.preferredPath;
        changed.push(tag.Name);
    }
    return changed;
}

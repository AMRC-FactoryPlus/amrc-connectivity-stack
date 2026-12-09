/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * ObjectTree — Constructs and maintains the i3X object graph from
 * Factory+ services (ConfigDB + Directory).
 *
 * All Explore endpoints serve data from this tree. The tree lives in
 * the SQLite database (see store.ts), not on the JS heap: each method
 * here is a few synchronous SQL statements. Mutations run in one
 * transaction each, so readers between event-loop turns see either
 * the state before a change or the state after it, never half of it.
 *
 * The ConfigDB sync engine (sync.ts) calls the per-device mutations;
 * the ValueCache calls addCompositionFromUns for UNS messages.
 */

import { v5 as uuidv5 } from "uuid";

import type {
    I3xNamespace,
    I3xObjectType,
    I3xObject,
    I3xObjectMetadata,
    I3xRelated,
    I3xRelationshipType,
} from "./types/i3x.js";

import {
    ObjType,
    RelType,
} from "./constants.js";
import { I3xStore } from "./store.js";
import type { UnitSource } from "./eng-units.js";

// Namespace for generating synthetic UUIDs for metric path segments
// that don't have their own Instance_UUID.
const I3X_UUID_NAMESPACE = "11ad7b32-1d32-4c4a-b0c9-fa049208939a";
import {
    toI3xNamespace,
    toI3xObjectType,
    toI3xObject,
    toI3xRelationshipType,
} from "./mapping.js";

interface ObjectTreeOpts {
    fplus?: any;
    namespaceName: string;
    namespaceUri: string;
    /** The database to keep the tree in. Defaults to a new in-memory
     * database, which suits tests. */
    store?: I3xStore;
    /** The engineering unit vocabulary, to give a metric's metadata
     * the UNECE code of its Eng_Unit. Without it there is no engUnit. */
    units?: UnitSource;
}

/**
 * Input to refreshFromSnapshot: the complete ConfigDB state the tree
 * should hold. Keys are the corresponding ConfigDB object UUIDs.
 * `devInfo`/`info`/`schema` are config bodies (or null when the entry
 * is missing or inaccessible). `isa95` is the device's ISA-95 position
 * from its placement (see Isa95Placements), Enterprise first; empty
 * when the device is not on the UNS.
 */
export interface PipelineSnapshot {
    devices: Map<string, { devInfo: any; info: any; isa95: string[] }>;
    schemas: Map<string, { schema: any; info: any }>;
}

/** InfluxDB query metadata for a leaf metric object. */
export interface MetricMeta {
    topLevelInstanceUuid: string;
    metricPath: string;      // e.g. "Phases/1"
    metricName: string;      // e.g. "True_RMS_Current"
    sparkplugType: string;   // e.g. "FloatLE"
    typeSuffix: string;      // e.g. "d"
    engUnit?: string;        // e.g. "kWh", the Eng_Unit as configured
}

/**
 * Origin of a node in the tree.
 *  - "config" : derived from ConfigDB (DeviceInformation originMap,
 *               ISA-95 hierarchy, device-level objects).
 *  - "uns"    : discovered at runtime from a UNS MQTT message and
 *               not (yet) represented in any DeviceInformation config.
 *
 * Stored in its own column so the API/wire shape I3xObject stays clean.
 */
export type NodeSource = "config" | "uns";

/**
 * Whether the caller may see an object. `deviceUuid` is the device the
 * object belongs to, or null for an ISA-95 level. Read methods that
 * take one leave hidden objects out, as if they did not exist.
 */
export type Visible = (elementId: string, deviceUuid: string | null) => boolean;

/** Where every device and ISA-95 level sits; see ObjectTree.placement. */
export interface Placement {
    /** Changes whenever a device or a level is added, removed or moved. */
    rev: number;
    /** Device UUID to the elementId of its parent ISA-95 level. */
    deviceParent: Map<string, string>;
    /** ISA-95 level elementId to its parent ("/" at the top) and name. */
    levels: Map<string, { parentId: string; name: string }>;
}

/** Filters for getObjects and iterateObjects. */
export interface ObjectFilter {
    typeElementId?: string;
    root?: boolean;
    includeMetadata?: boolean;
}

/**
 * One UNS-source descendant captured before a device subtree is rebuilt,
 * so replaceDeviceSubtree can re-graft it under its original parent if
 * that parent survives in the new tree.
 */
interface UnsCapture {
    id: string;
    obj: I3xObject;
    parentId: string;
    meta: MetricMeta | undefined;
}

/** A row of the object table, as SQLite returns it. */
interface ObjectRow {
    element_id: string;
    display_name: string;
    type_element_id: string;
    parent_id: string | null;
    is_composition: number;
    device_uuid: string | null;
}

interface SubtreeRow extends ObjectRow {
    seq: number;
    source: NodeSource;
}

const OBJECT_COLS = "element_id, display_name, type_element_id, parent_id, is_composition, device_uuid";

function toObject(r: ObjectRow): I3xObject {
    return toI3xObject(r.element_id, r.display_name, r.type_element_id,
        r.parent_id, r.is_composition === 1);
}

/* An ISA-95 level is the only object without a device. */
function shown(r: { element_id: string; device_uuid: string | null }, visible?: Visible): boolean {
    return !visible || visible(r.element_id, r.device_uuid ?? null);
}

function toMeta(r: any): MetricMeta {
    return {
        topLevelInstanceUuid: r.top_level,
        metricPath: r.metric_path,
        metricName: r.metric_name,
        sparkplugType: r.sparkplug_type,
        typeSuffix: r.type_suffix,
        engUnit: r.eng_unit ?? undefined,
    };
}

/** A metric's Eng_Unit, if it has one: a non-empty string. */
function engUnitOf(unit: unknown): string | undefined {
    return typeof unit === "string" && unit.trim() !== "" ? unit : undefined;
}

/** Map Sparkplug_Type to InfluxDB measurement type suffix. */
function sparkplugTypeToSuffix(spType: string): string {
    /* Case-sensitive: with /i the "le" of "Double" is taken for a
     * byte-order suffix, and a plain Double maps to "s". */
    const t = spType.replace(/(LE|BE)$/, "");
    switch (t) {
        case "Float": case "Double": return "d";
        case "Int8": case "Int16": case "Int32": case "Int64": return "i";
        case "UInt8": case "UInt16": case "UInt32": case "UInt64": return "u";
        case "Boolean": return "b";
        default: return "s";
    }
}

/**
 * The object type of a leaf metric, from its Sparkplug type. In i3X an
 * object's value must conform to its type's schema, and a data point's
 * type has a scalar schema, so a client can tell a data point from a
 * branch and check the value. A metric's Schema_UUID does not serve:
 * it names the Factory+ Metric schema, which describes how the metric
 * is configured (its Sparkplug type, address and so on), not its value.
 */
function leafTypeFor(spType: string | undefined): string {
    const t = (spType ?? "").replace(/(LE|BE)$/, "");
    switch (t) {
        case "Float": case "Double":
        case "Int8": case "Int16": case "Int32": case "Int64":
        case "UInt8": case "UInt16": case "UInt32": case "UInt64":
            return ObjType.NumberMetric;
        case "Boolean":
            return ObjType.BooleanMetric;
        case "String": case "Text": case "UUID":
            return ObjType.StringMetric;
        default:
            return ObjType.Metric;
    }
}

/* The object types this service makes up, in the order they are
 * listed, after the ConfigDB schemas. */
const SYNTHETIC_TYPES: Array<[string, string, object]> = [
    [ObjType.Isa95Level,    "ISA-95 level",     { type: "object" }],
    [ObjType.Unknown,       "Unknown type",     { type: "object" }],
    [ObjType.NumberMetric,  "Number metric",    { type: "number" }],
    [ObjType.BooleanMetric, "Boolean metric",   { type: "boolean" }],
    [ObjType.StringMetric,  "String metric",    { type: "string" }],
    /* A metric whose Sparkplug type has no single JSON type. */
    [ObjType.Metric,        "Metric",           {}],
];

/* The ids in the subtree rooted at ?1, the root included. UNION, not
 * UNION ALL, so a parent cycle cannot recurse for ever. */
const SUBTREE = `
    with recursive sub(id) as (
        select ?
        union
        select o.element_id from object o join sub on o.parent_id = sub.id
    )`;

export class ObjectTree {
    private namespaceName: string;
    private namespaceUri: string;
    private log: (msg: string, ...args: any[]) => void;
    readonly store: I3xStore;

    private ready: boolean = false;
    private namespace: I3xNamespace | null = null;
    private relationshipTypes: Map<string, I3xRelationshipType> = new Map();
    private listeners: Set<() => void> = new Set();
    /** Counts object writes, so a caller can tell whether it changed
     * anything. */
    private writes: number = 0;
    /* Bumped by every write to the object table; see revision(). Every
     * statement that inserts, updates or deletes an object row must
     * bump it, or GET /objects can answer 304 for a changed tree. */
    private objectRev: number = 0;
    /* Distinguishes this process's revisions from an earlier one's. */
    private readonly epoch: string = Date.now().toString(36);
    private isa95IdCache: Map<string, string[]> = new Map();
    /* Bumped by every change to where devices and levels sit. */
    private placementRev: number = 0;
    private placementCache: Placement | null = null;
    private units: UnitSource | undefined;

    constructor(opts: ObjectTreeOpts) {
        this.namespaceName = opts.namespaceName;
        this.namespaceUri = opts.namespaceUri;
        this.log = opts.fplus?.debug?.bound("object-tree") ?? (() => {});
        this.store = opts.store ?? new I3xStore();
        this.units = opts.units;
        this.buildNamespace();
        this.buildRelationshipTypes();
    }

    /**
     * Set up the namespace and relationship types. This no longer loads
     * devices: the ConfigDB sync engine (sync.ts) fills the tree and
     * marks it ready with setReady().
     */
    async init(): Promise<this> {
        this.log("building namespace and relationship types");
        this.buildNamespace();
        this.buildRelationshipTypes();
        return this;
    }

    /** Called by the sync engine once the tree reflects ConfigDB. */
    setReady(ready: boolean = true): void {
        this.ready = ready;
    }

    isReady(): boolean {
        return this.ready;
    }

    /**
     * A token that changes whenever any object changes: added,
     * removed, renamed or moved. GET /objects builds its ETag from it,
     * so a client can revalidate the whole listing without the server
     * reading the tree. Values are not objects and don't change it.
     */
    revision(): string {
        return `${this.epoch}.${this.objectRev}`;
    }

    /** Changes whenever the tree or anything in an object's metadata
     * does: the tree revision plus the unit vocabulary's. */
    metadataRevision(): string {
        return `${this.revision()}.${this.units?.revision() ?? 0}`;
    }

    /**
     * Every device's parent level and every ISA-95 level, for access
     * checks. Read from the database the first time after a change,
     * then kept: two indexed queries, about 30 ms at 74k devices.
     */
    placement(): Placement {
        const c = this.placementCache;
        if (c && c.rev === this.placementRev) return c;
        const deviceParent = new Map<string, string>();
        for (const r of this.store.prepare(
            "select element_id, parent_id from object where element_id = device_uuid",
        ).all() as any[]) deviceParent.set(r.element_id, r.parent_id);
        const levels = new Map<string, { parentId: string; name: string }>();
        for (const r of this.store.prepare(
            "select element_id, parent_id, display_name from object where type_element_id = 'isa95-level'",
        ).all() as any[]) levels.set(r.element_id, { parentId: r.parent_id, name: r.display_name });
        return this.placementCache = { rev: this.placementRev, deviceParent, levels };
    }

    /** The device an object belongs to, or null for an ISA-95 level or
     * an unknown id. */
    deviceOf(elementId: string): string | null {
        const r = this.store.prepare("select device_uuid from object where element_id = ?")
            .get(elementId) as any;
        return r?.device_uuid ?? null;
    }

    /**
     * Call `listener` after every change to the tree. Listeners must be
     * cheap: they run on the UNS message path.
     */
    onChange(listener: () => void): void {
        this.listeners.add(listener);
    }

    private changed(): void {
        for (const l of this.listeners) {
            try {
                l();
            } catch (err) {
                console.error("ObjectTree: change listener threw:", err);
            }
        }
    }

    /**
     * Make the tree hold exactly the given ConfigDB state. Devices not
     * in `input` are removed; every device in it is rebuilt with
     * replaceDeviceSubtree semantics, so UNS-discovered nodes survive
     * while their parent does. Object types become exactly
     * `input.schemas`. UNS nodes left without a parent, and ISA-95
     * levels left without children, are dropped, as a rebuild from
     * scratch would. One transaction, so readers see the old or the
     * new tree.
     */
    refreshFromSnapshot(input: PipelineSnapshot): void {
        this.store.transaction(() => {
            for (const uuid of this.getDeviceUuids()) {
                if (!input.devices.has(uuid)) this.removeDeviceTx(uuid);
            }
            for (const [uuid, { devInfo, info, isa95 }] of input.devices) {
                this.replaceDeviceTx(uuid, devInfo, info, isa95);
            }
            for (const t of this.objectTypeIds()) {
                if (!input.schemas.has(t)) this.removeObjectTypeTx(t);
            }
            for (const [schemaUuid, { schema, info }] of input.schemas) {
                this.putObjectType(schemaUuid, schema, info);
            }
            this.dropOrphans();
        });
        this.changed();
    }

    /**
     * Drop UNS nodes whose parent is gone, and ISA-95 levels with no
     * children, repeatedly, until nothing more goes. Their metric
     * metadata goes with them. Returns the elementIds dropped, so the
     * caller can drop their values too.
     */
    dropOrphans(): string[] {
        const dropped: string[] = [];
        for (const ids of this.dropOrphanSteps()) dropped.push(...ids);
        return dropped;
    }

    /**
     * dropOrphans in small steps: each step is a page of the parents of
     * UNS rows (from the partial index on UNS rows) and the deletes for
     * the ones that are gone, in one transaction, and yields the ids it
     * dropped (often none). A caller can pause between steps, as
     * ConfigSync's reconcile does: at 74k devices there are half a
     * million UNS rows to check.
     */
    *dropOrphanSteps(pageSize: number = 1000): Generator<string[]> {
        const s = this.store;
        const drop = (ids: string[]) => {
            if (!ids.length) return;
            this.objectRev++;
            s.transaction(() => {
                for (const id of ids) {
                    s.prepare("delete from metric_meta where element_id = ?").run(id);
                    s.prepare("delete from object where element_id = ?").run(id);
                }
            });
            this.changed();
        };
        for (;;) {
            let any = false;
            let after = "";
            for (;;) {
                const parents = (s.prepare(`
                    select distinct parent_id from object
                    where source = 'uns' and parent_id > ?
                    order by parent_id limit ?
                `).all(after, pageSize) as any[]).map(r => r.parent_id as string);
                const ids: string[] = [];
                for (const p of parents) {
                    if (s.prepare("select 1 from object where element_id = ?").get(p)) continue;
                    for (const r of s.prepare("select element_id from object where source = 'uns' and parent_id = ?")
                            .all(p) as any[])
                        ids.push(r.element_id);
                }
                drop(ids);
                if (ids.length) any = true;
                yield ids;
                if (parents.length < pageSize) break;
                after = parents[parents.length - 1];
            }
            /* Empty ISA-95 levels: a few per site, found by type. */
            const levels = (s.prepare(`
                select element_id from object
                where type_element_id = 'isa95-level'
                    and not exists (select 1 from object c where c.parent_id = object.element_id)
            `).all() as any[]).map(r => r.element_id as string);
            if (levels.length) this.placementRev++;
            drop(levels);
            if (levels.length) any = true;
            yield levels;
            if (!any) return;
        }
    }

    /** Test-facing inspector for a node's origin. */
    getNodeSource(elementId: string): NodeSource | undefined {
        const r = this.store.prepare("select source from object where element_id = ?")
            .get(elementId) as any;
        return r?.source;
    }

    /* ---- Synchronous per-device / per-schema mutations ----
     *
     * Used by the sync engine (lib/sync.ts) to apply one ConfigDB change
     * at a time. Each runs in one transaction.
     */

    /**
     * Add a device and its full subtree (including ISA-95 ancestors and
     * metric tree from the originMap). `isa95` is the device's position
     * from its placement, Enterprise first.
     */
    addDevice(uuid: string, devInfo: any, info: any, isa95: string[]): void {
        this.store.transaction(() => this.buildDevice(uuid, devInfo, info, isa95));
        this.changed();
    }

    /**
     * Remove a device, its entire descendant subtree (config and UNS
     * alike), and any ISA-95 ancestor that becomes childless as a
     * result.
     */
    removeDevice(uuid: string): void {
        this.store.transaction(() => this.removeDeviceTx(uuid));
        this.changed();
    }

    private removeDeviceTx(uuid: string): void {
        this.placementRev++;
        this.store.prepare("delete from device_schema where device_uuid = ?").run(uuid);
        this.store.prepare("delete from uns_device where device_uuid = ?").run(uuid);
        const device = this.getObject(uuid);
        if (!device) return;

        const ancestors = this.collectIsa95Ancestors(device);
        this.removeSubtree(uuid);
        this.cleanupOrphanAncestors(ancestors);
    }

    /**
     * Replace a device's config-source subtree from a new DeviceInformation
     * config, preserving UNS-discovered descendants whose parents survive
     * the rebuild. The device's elementId is stable (its ConfigDB UUID).
     */
    replaceDeviceSubtree(uuid: string, devInfo: any, info: any, isa95: string[]): void {
        this.store.transaction(() => this.replaceDeviceTx(uuid, devInfo, info, isa95));
        this.changed();
    }

    private replaceDeviceTx(uuid: string, devInfo: any, info: any, isa95: string[]): void {
        this.placementRev++;
        const oldDevice = this.getObject(uuid);
        if (!oldDevice) {
            this.buildDevice(uuid, devInfo, info, isa95);
            return;
        }

        const oldAncestors = this.collectIsa95Ancestors(oldDevice);
        const unsCaptures = this.captureUnsDescendants(uuid);

        this.store.prepare("delete from device_schema where device_uuid = ?").run(uuid);
        this.removeSubtree(uuid);
        this.cleanupOrphanAncestors(oldAncestors);

        this.buildDevice(uuid, devInfo, info, isa95);

        // Re-graft UNS descendants whose parent now exists in the new tree
        for (const cap of unsCaptures) {
            if (!this.hasObject(cap.parentId)) continue; // orphan
            if (this.hasObject(cap.id)) continue;         // superseded by config
            this.putObject(cap.obj, "uns", uuid);
            if (cap.meta) this.putMeta(cap.id, cap.meta);
        }
    }

    /** Update only the device's displayName. */
    updateDeviceName(uuid: string, displayName: string): void {
        this.objectRev++;
        const r = this.store.prepare("update object set display_name = ? where element_id = ?")
            .run(displayName, uuid);
        if (r.changes) this.changed();
    }

    /** Create or replace an ObjectType. */
    addObjectType(uuid: string, schema: any, info: any): void {
        this.putObjectType(uuid, schema, info);
        this.changed();
    }

    /** Update an ObjectType in place. Equivalent to addObjectType. */
    updateObjectType(uuid: string, schema: any, info: any): void {
        this.putObjectType(uuid, schema, info);
        this.changed();
    }

    /** Remove an ObjectType. Doesn't touch objects that reference it. */
    removeObjectType(uuid: string): void {
        this.removeObjectTypeTx(uuid);
        this.changed();
    }

    private removeObjectTypeTx(uuid: string): void {
        this.store.prepare("delete from object_type where element_id = ?").run(uuid);
    }

    /* ---- Device and schema bookkeeping for the sync engine ---- */

    /** The UUIDs of the devices in the tree. */
    getDeviceUuids(): string[] {
        return (this.store.prepare("select distinct device_uuid from device_schema").all() as any[])
            .map(r => r.device_uuid);
    }

    /** A page of the UUIDs of the devices in the tree, after `after`,
     * in order. */
    deviceUuidPage(after: string, limit: number): string[] {
        return (this.store.prepare(`
            select distinct device_uuid from device_schema
            where device_uuid > ? order by device_uuid limit ?
        `).all(after, limit) as any[]).map(r => r.device_uuid);
    }

    /** The schema UUIDs referenced by one device's DeviceInformation. */
    getDeviceSchemaUuids(uuid: string): string[] {
        return (this.store.prepare("select schema_uuid from device_schema where device_uuid = ?")
            .all(uuid) as any[]).map(r => r.schema_uuid);
    }

    /** Every schema UUID referenced by a device in the tree. */
    getReferencedSchemaUuids(): string[] {
        return (this.store.prepare("select distinct schema_uuid from device_schema").all() as any[])
            .map(r => r.schema_uuid);
    }

    /** True if any device in the tree references this schema. */
    isSchemaReferenced(uuid: string): boolean {
        return !!this.store.prepare("select 1 from device_schema where schema_uuid = ? limit 1")
            .get(uuid);
    }

    private objectTypeIds(): string[] {
        return (this.store.prepare("select element_id from object_type order by seq").all() as any[])
            .map(r => r.element_id);
    }

    /** Number of objects in the tree. */
    objectCount(): number {
        return (this.store.prepare("select count(*) n from object").get() as any).n;
    }

    /* ---- mutation helpers ---- */

    private hasObject(id: string): boolean {
        return !!this.store.prepare("select 1 from object where element_id = ?").get(id);
    }

    /**
     * Insert an object, or replace the one with the same elementId. A
     * replaced object keeps its place in the order, as Map.set does.
     */
    /* `deviceUuid` is the device the object belongs to: the device
     * itself and everything below it. Null for an ISA-95 level. */
    private putObject(obj: I3xObject, source: NodeSource, deviceUuid: string | null): void {
        this.writes++;
        this.objectRev++;
        this.store.prepare(`
            insert into object (element_id, parent_id, type_element_id, display_name, is_composition, source, device_uuid)
            values (?, ?, ?, ?, ?, ?, ?)
            on conflict (element_id) do update set
                parent_id = excluded.parent_id,
                type_element_id = excluded.type_element_id,
                display_name = excluded.display_name,
                is_composition = excluded.is_composition,
                source = excluded.source,
                device_uuid = excluded.device_uuid
        `).run(obj.elementId, obj.parentId, obj.typeElementId, obj.displayName,
            obj.isComposition ? 1 : 0, source, deviceUuid);
    }

    private putMeta(id: string, m: MetricMeta): void {
        this.store.prepare(`
            insert or replace into metric_meta
                (element_id, top_level, metric_path, metric_name, sparkplug_type, type_suffix, eng_unit)
            values (?, ?, ?, ?, ?, ?, ?)
        `).run(id, m.topLevelInstanceUuid, m.metricPath, m.metricName, m.sparkplugType, m.typeSuffix,
            m.engUnit ?? null);
    }

    private putObjectType(schemaUuid: string, schema: any, info: any): void {
        const displayName = info?.name ?? schema?.title ?? schemaUuid;
        this.store.prepare(`
            insert into object_type (element_id, display_name, schema_json)
            values (?, ?, ?)
            on conflict (element_id) do update set
                display_name = excluded.display_name,
                schema_json = excluded.schema_json
        `).run(schemaUuid, String(displayName), JSON.stringify(schema ?? {}));
        this.log("buildObjectType: %s (%s)", schemaUuid, displayName);
    }

    /** Walk up the parent chain, collecting ISA-95 ancestor IDs. */
    private collectIsa95Ancestors(obj: I3xObject): string[] {
        const out: string[] = [];
        let parentId = obj.parentId;
        while (parentId !== null && parentId !== "/") {
            out.push(parentId);
            const parent = this.getObject(parentId);
            if (!parent) break;
            parentId = parent.parentId;
        }
        return out;
    }

    /**
     * Walk the given ISA-95 ancestor chain bottom-up, removing each node
     * that has no remaining children. Stops at the first node that still
     * has children (e.g. parent of another device).
     */
    private cleanupOrphanAncestors(ancestors: string[]): void {
        const s = this.store;
        for (const ancestorId of ancestors) {
            if (s.prepare("select 1 from object where parent_id = ? limit 1").get(ancestorId)) break;
            this.objectRev++;
            this.placementRev++;
            s.prepare("delete from object where element_id = ?").run(ancestorId);
        }
    }

    /** Remove a subtree, the root included. */
    private removeSubtree(id: string): void {
        const s = this.store;
        this.objectRev++;
        s.prepare(`${SUBTREE} delete from metric_meta where element_id in (select id from sub)`).run(id);
        s.prepare(`${SUBTREE} delete from object where element_id in (select id from sub)`).run(id);
    }

    /**
     * Pre-order walk of the subtree rooted at `rootId`, collecting every
     * UNS-source node with its original parent pointer. Pre-order means
     * parents appear before children in the result, which is what
     * replaceDeviceSubtree's re-graft loop relies on.
     */
    private captureUnsDescendants(rootId: string): UnsCapture[] {
        /* CROSS JOIN makes SQLite walk the subtree and look each id up,
         * rather than scan the whole object table against it (which it
         * chose when asked to order by seq). Sort here instead. */
        const rows = this.store.prepare(`${SUBTREE}
            select o.seq, o.source, ${OBJECT_COLS.split(", ").map(c => `o.${c}`).join(", ")}
            from sub cross join object o on o.element_id = sub.id
        `).all(rootId) as unknown as SubtreeRow[];
        if (!rows.some(r => r.source === "uns")) return [];
        rows.sort((a, b) => a.seq - b.seq);

        const children = new Map<string, SubtreeRow[]>();
        for (const r of rows) {
            if (r.parent_id === null) continue;
            let kids = children.get(r.parent_id);
            if (!kids) children.set(r.parent_id, kids = []);
            kids.push(r);
        }

        const out: UnsCapture[] = [];
        const seen = new Set<string>();
        const visit = (id: string) => {
            for (const child of children.get(id) ?? []) {
                if (seen.has(child.element_id)) continue;
                seen.add(child.element_id);
                if (child.source === "uns" && child.parent_id !== null) {
                    out.push({
                        id: child.element_id,
                        obj: toObject(child),
                        parentId: child.parent_id,
                        meta: this.getMetricMeta(child.element_id),
                    });
                }
                visit(child.element_id);
            }
        };
        visit(rootId);
        return out;
    }

    /* ---- Namespace ---- */

    getNamespaces(): I3xNamespace[] {
        return this.namespace ? [this.namespace] : [];
    }

    /* ---- Object Types ---- */

    getObjectTypes(namespaceUri?: string): I3xObjectType[] {
        // Every type is in this tree's namespace.
        if (namespaceUri !== undefined && namespaceUri !== this.namespaceUri) return [];
        const types = (this.store.prepare("select element_id, display_name, schema_json from object_type order by seq")
            .all() as any[]).map(r => this.toObjectType(r));
        /* i3X requires every typeElementId to name a listed type. */
        const listed = new Set(types.map(t => t.elementId));
        for (const [id] of SYNTHETIC_TYPES)
            if (!listed.has(id)) types.push(this.syntheticType(id)!);
        return types;
    }

    getObjectType(elementId: string): I3xObjectType | undefined {
        const r = this.store.prepare("select element_id, display_name, schema_json from object_type where element_id = ?")
            .get(elementId);
        return r ? this.toObjectType(r) : this.syntheticType(elementId);
    }

    private syntheticType(elementId: string): I3xObjectType | undefined {
        const t = SYNTHETIC_TYPES.find(([id]) => id === elementId);
        return t && toI3xObjectType(t[0], t[1], this.namespaceUri, t[0], t[2]);
    }

    private toObjectType(r: any): I3xObjectType {
        return toI3xObjectType(r.element_id, r.display_name, this.namespaceUri,
            r.element_id, JSON.parse(r.schema_json));
    }

    /* ---- Objects ---- */

    private objectWhere(opts?: ObjectFilter): { where: string; args: string[] } {
        const conds: string[] = [];
        const args: string[] = [];
        if (opts?.typeElementId !== undefined) {
            conds.push("type_element_id = ?");
            args.push(opts.typeElementId);
        }
        if (opts?.root) conds.push("parent_id = '/'");
        return { where: conds.join(" and "), args };
    }

    /**
     * All matching objects in one array. Use iterateObjects for the
     * whole tree: at 74k devices this array alone is hundreds of MB.
     */
    getObjects(opts?: ObjectFilter, visible?: Visible): I3xObject[] {
        const { where, args } = this.objectWhere(opts);
        const sql = `select ${OBJECT_COLS} from object ${where ? `where ${where}` : ""} order by seq`;
        return (this.store.prepare(sql).all(...args) as unknown as ObjectRow[])
            .filter(r => shown(r, visible)).map(toObject);
    }

    /**
     * The objects getObjects would return, in the same order, read a
     * page at a time, so the caller can wait between pages (for example
     * on a slow HTTP client) without the whole list in memory.
     *
     * With a file database the pages are read in one read transaction
     * on a separate read-only connection, so the result is one
     * consistent view of the committed tree however long the caller
     * takes: a device rebuilt meanwhile is neither listed twice nor
     * half old and half new. The current write batch is committed
     * first, so the view includes every change made so far. The
     * reader is closed when the iteration ends or is abandoned with
     * return(), as streamJsonArray does on a client abort; a caller
     * that drops it without return() holds the snapshot (and stops WAL
     * checkpoints passing it) until garbage collection.
     *
     * An in-memory database (tests) cannot be opened twice. There each
     * page is a separate query on the main connection, and objects
     * changed between pages may be missed or repeated.
     */
    *iterateObjects(opts?: ObjectFilter, pageSize: number = 1000, visible?: Visible): Generator<I3xObject> {
        const { where, args } = this.objectWhere(opts);
        const sql = `select seq, ${OBJECT_COLS} from object
            where seq > ? ${where ? `and ${where}` : ""}
            order by seq limit ?`;
        for (const r of this.snapshotPages(sql, args, pageSize))
            if (shown(r, visible)) yield toObject(r);
    }

    /**
     * Rows of `sql` (which takes `seq > ?`, then `args`, then a limit,
     * and orders by seq) a page at a time, from one read snapshot when
     * the database is a file (see iterateObjects). Each page is one
     * short query.
     */
    private *snapshotPages(sql: string, args: string[], pageSize: number): Generator<any> {
        this.store.commit();
        const reader = this.store.openReader();
        const st = reader ? reader.prepare(sql) : null;
        try {
            if (reader) reader.exec("begin");
            let after = -1;
            for (;;) {
                const rows = (st ?? this.store.prepare(sql)).all(after, ...args, pageSize) as any[];
                for (const r of rows) yield r;
                if (rows.length < pageSize) return;
                after = rows[rows.length - 1].seq;
            }
        } finally {
            if (reader) {
                try { reader.exec("commit"); } catch { /* not in a transaction */ }
                reader.close();
            }
        }
    }

    getObject(elementId: string, visible?: Visible): I3xObject | undefined {
        const r = this.store.prepare(`select ${OBJECT_COLS} from object where element_id = ?`)
            .get(elementId) as unknown as ObjectRow | undefined;
        return r && shown(r, visible) ? toObject(r) : undefined;
    }

    /* ---- Relationships ---- */

    /**
     * The objects getRelated would return, in the same order, with the
     * children read a page at a time from one snapshot: an ISA-95 level
     * can have tens of thousands of children.
     */
    *iterateRelated(elementId: string, relationshipType?: string, pageSize: number = 1000,
            visible?: Visible): Generator<I3xObject> {
        for (const edge of this.iterateEdges(elementId, relationshipType, pageSize, visible))
            yield edge.object;
    }

    /**
     * The edges from an object: the one to its parent, then one to each
     * child, each with the relationship type that leads from this
     * object to the other. The tree only stores parents, so the edges
     * are made from them, and every edge has its reverse.
     *
     * The levels of the ISA-95 hierarchy organise the objects below
     * them (HasChildren, and HasParent back). Everything from a device
     * down is part of the device's value (HasComponent, and ComponentOf
     * back).
     */
    *iterateEdges(elementId: string, relationshipType?: string, pageSize: number = 1000,
            visible?: Visible): Generator<I3xRelated> {
        const obj = this.getObject(elementId, visible);
        if (!obj) return;
        const { up, down } = this.edgeTypes(obj);

        if (up !== undefined && (relationshipType === undefined || relationshipType === up)) {
            const parent = this.getObject(obj.parentId!, visible);
            if (parent) yield { sourceRelationship: up, object: parent };
        }

        if (relationshipType === undefined || relationshipType === down) {
            const sql = `select seq, ${OBJECT_COLS} from object
                where seq > ? and parent_id = ? order by seq limit ?`;
            for (const r of this.snapshotPages(sql, [elementId], pageSize))
                if (shown(r, visible)) yield { sourceRelationship: down, object: toObject(r) };
        }
    }

    /** The relationship types from an object to its parent (none for a
     * root) and to its children. */
    private edgeTypes(obj: I3xObject): { up: string | undefined; down: string } {
        const down = obj.typeElementId === ObjType.Isa95Level
            ? RelType.HasChildren : RelType.HasComponent;
        if (obj.parentId === null || obj.parentId === "/") return { up: undefined, down };
        const parentType = (this.store.prepare("select type_element_id t from object where element_id = ?")
            .get(obj.parentId) as { t: string } | undefined)?.t;
        const up = parentType === undefined || parentType === ObjType.Isa95Level
            ? RelType.HasParent : RelType.ComponentOf;
        return { up, down };
    }

    /**
     * The metadata i3X returns with an object when a client asks for
     * it: where the type comes from, and the ids at the other end of
     * the object's edges (see iterateEdges). Objects the caller cannot
     * see are left out.
     */
    objectMetadata(obj: I3xObject, visible?: Visible): I3xObjectMetadata {
        const { up, down } = this.edgeTypes(obj);
        const relationships: Record<string, string | string[]> = {};
        if (up !== undefined && this.getObject(obj.parentId!, visible))
            relationships[up] = obj.parentId!;
        const children = (this.store.prepare(
            "select element_id, device_uuid from object where parent_id = ? order by seq",
        ).all(obj.elementId) as any[]).filter(r => shown(r, visible)).map(r => r.element_id as string);
        if (children.length) relationships[down] = children;
        return {
            typeNamespaceUri: this.namespaceUri,
            sourceTypeId: obj.typeElementId,
            relationships,
            ...this.unitMetadata(obj),
        };
    }

    /**
     * A leaf metric's unit, for its metadata. `system.Eng_Unit` is the
     * metric's Eng_Unit as configured, which is also the unit tag of
     * its series in InfluxDB. `engUnit` is the UNECE code that string
     * means in the unit vocabulary; the i3X specification requires a
     * UNECE code there, so a string the vocabulary does not know gives
     * no engUnit.
     */
    private unitMetadata(obj: I3xObject): Pick<I3xObjectMetadata, "engUnit" | "system"> {
        if (obj.isComposition) return {};
        const r = this.store.prepare("select eng_unit from metric_meta where element_id = ?")
            .get(obj.elementId) as { eng_unit: string | null } | undefined;
        const unit = r?.eng_unit;
        if (!unit) return {};
        const code = this.units?.code(unit);
        return {
            ...(code ? { engUnit: code } : {}),
            system: { Eng_Unit: unit },
        };
    }

    getRelated(elementId: string, relationshipType?: string, visible?: Visible): I3xObject[] {
        return [...this.iterateRelated(elementId, relationshipType, 1000, visible)];
    }

    getRelationshipTypes(namespaceUri?: string): I3xRelationshipType[] {
        const all = Array.from(this.relationshipTypes.values());
        if (namespaceUri === undefined) return all;
        return all.filter(rt => rt.namespaceUri === namespaceUri);
    }

    getRelationshipType(elementId: string): I3xRelationshipType | undefined {
        return this.relationshipTypes.get(elementId);
    }

    getChildElementIds(elementId: string): string[] {
        return (this.store.prepare("select element_id from object where parent_id = ? order by seq")
            .all(elementId) as any[]).map(r => r.element_id);
    }

    /**
     * Does this device publish to UNS? The UNS ingester publishes
     * only devices with an ISA-95 hierarchy (at least an Enterprise),
     * and buildDevice leaves every other device out of the tree, so: a
     * device in the tree, under a level. One indexed lookup.
     */
    publishesToUns(uuid: string): boolean {
        const r = this.store.prepare("select parent_id from object where element_id = ?")
            .get(uuid) as { parent_id: string | null } | undefined;
        return !!r && r.parent_id !== null && r.parent_id !== "/";
    }

    /**
     * The device segment of a device's UNS topics: the topic segment
     * after "Edge", which is the device's Sparkplug device ID. The UNS
     * historian's path tag starts with it (see History). The segment
     * seen on the device's latest UNS message wins; before any has
     * been seen, DeviceInformation's sparkplugName stands in.
     * Undefined when neither is known.
     */
    unsDeviceSegment(uuid: string): string | undefined {
        const r = this.store.prepare("select segment from uns_device where device_uuid = ?")
            .get(uuid) as { segment: string } | undefined;
        return r?.segment;
    }

    /** Record a device's UNS device segment. A segment seen on a UNS
     * topic ('uns') is not replaced by one from config. */
    private putUnsDeviceSegment(uuid: string, segment: string, source: "uns" | "config"): void {
        if (source === "uns") {
            const r = this.store.prepare("select segment, source from uns_device where device_uuid = ?")
                .get(uuid) as { segment: string; source: string } | undefined;
            if (r && r.segment === segment && r.source === "uns") return;
            this.store.prepare(`
                insert into uns_device (device_uuid, segment, source) values (?, ?, 'uns')
                on conflict (device_uuid) do update set segment = excluded.segment, source = 'uns'
            `).run(uuid, segment);
        } else {
            this.store.prepare(`
                insert into uns_device (device_uuid, segment, source) values (?, ?, 'config')
                on conflict (device_uuid) do update set segment = excluded.segment
                    where uns_device.source = 'config'
            `).run(uuid, segment);
        }
    }

    /** Get InfluxDB query metadata for a leaf metric. */
    getMetricMeta(elementId: string): MetricMeta | undefined {
        const r = this.store.prepare("select * from metric_meta where element_id = ?").get(elementId);
        return r ? toMeta(r) : undefined;
    }

    /**
     * Collect all leaf metric elementIds that are descendants of the
     * given elementId (for composition value queries).
     */
    /**
     * The ids getDescendantLeafIds would return, in the same order, read
     * a page of children at a time, with a null after each page so a
     * caller can pause for the event loop. Near the top of the ISA-95
     * hierarchy the whole list is millions of ids.
     */
    *iterateDescendantLeafIds(elementId: string, maxDepth: number = 0, visible?: Visible): Generator<string | null> {
        const st = this.store.prepare(`
            select seq, element_id, is_composition, device_uuid from object
            where parent_id = ? and seq > ? order by seq limit ?`);
        const PAGE = 256;
        interface Level { id: string; depth: number; page: any[]; i: number; after: number; done: boolean }
        const fill = (l: Level) => {
            l.page = st.all(l.id, l.after, PAGE) as any[];
            l.i = 0;
            if (l.page.length < PAGE) l.done = true;
            if (l.page.length) l.after = l.page[l.page.length - 1].seq;
        };
        if (maxDepth > 0 && 0 >= maxDepth) return;
        const stack: Level[] = [{ id: elementId, depth: 0, page: [], i: 0, after: -1, done: false }];
        fill(stack[0]);
        while (stack.length) {
            const top = stack[stack.length - 1];
            if (top.i >= top.page.length) {
                if (top.done) { stack.pop(); continue; }
                fill(top);
                yield null;
                continue;
            }
            const child = top.page[top.i++];
            if (!shown(child, visible)) continue;
            if (child.is_composition !== 1) {
                yield child.element_id;
                continue;
            }
            const depth = top.depth + 1;
            if (maxDepth > 0 && depth >= maxDepth) continue;
            const level: Level = { id: child.element_id, depth, page: [], i: 0, after: -1, done: false };
            fill(level);
            stack.push(level);
            yield null;
        }
    }

    getDescendantLeafIds(elementId: string, maxDepth: number = 0, depth: number = 0,
            visible?: Visible): string[] {
        if (maxDepth > 0 && depth >= maxDepth) return [];
        const children = this.store.prepare(
            "select element_id, is_composition, device_uuid from object where parent_id = ? order by seq",
        ).all(elementId) as any[];
        const leaves: string[] = [];
        for (const child of children) {
            if (!shown(child, visible)) continue;
            if (child.is_composition !== 1) {
                leaves.push(child.element_id);
            } else {
                leaves.push(...this.getDescendantLeafIds(child.element_id, maxDepth, depth + 1, visible));
            }
        }
        return leaves;
    }

    /* ---- ISA-95 hierarchy ---- */

    /**
     * Ensure ISA-95 hierarchy objects exist above a device.
     * Creates Enterprise → Site → Area → WorkCenter → WorkUnit chain
     * using deterministic v5 UUIDs, and re-parents the device under
     * the deepest ISA-95 level.
     *
     * isa95Segments: e.g. ["AMRC", "Factory 2050", "MK1"]
     * deviceElementId: the ConfigDB UUID of the device
     */
    ensureIsa95Hierarchy(isa95Segments: string[], deviceElementId: string): void {
        this.ensureIsa95(isa95Segments, deviceElementId, false);
    }

    /** As ensureIsa95Hierarchy; with `onlyForDevice`, do nothing at all
     * unless the device is in the tree (the UNS path). */
    private ensureIsa95(isa95Segments: string[], deviceElementId: string, onlyForDevice: boolean): void {
        const device = this.getObject(deviceElementId);
        if (!device && onlyForDevice) return;
        const ids = this.isa95Ids(isa95Segments);

        // Every UNS message lands here. If the device already sits under
        // the deepest level, the chain exists: a level is only removed
        // once it has no children.
        if (device && ids.length > 0 && device.parentId === ids[ids.length - 1]) return;

        let parentId = "/";

        for (let i = 0; i < isa95Segments.length; i++) {
            const segment = isa95Segments[i];
            const elementId = ids[i];

            if (!this.hasObject(elementId)) {
                const obj = toI3xObject(
                    elementId,
                    segment,
                    ObjType.Isa95Level,
                    parentId,
                    /* A level organises the objects under it: they are
                     * its children, not parts of its value. In i3X
                     * only an object with components is a composition,
                     * and a value read never follows HasChildren. */
                    false,
                );
                this.putObject(obj, "config", null);
                this.placementRev++;
            }

            parentId = elementId;
        }

        // Re-parent the device under the deepest ISA-95 level
        if (device && device.parentId !== parentId) {
            this.writes++;
            this.objectRev++;
            this.placementRev++;
            this.store.prepare("update object set parent_id = ? where element_id = ?")
                .run(parentId, deviceElementId);
        }
    }

    /** The elementIds of an ISA-95 chain, top first. These are v5
     * UUIDs of the path; there are few distinct chains, so remember
     * them rather than hash on every UNS message. */
    private isa95Ids(segments: string[]): string[] {
        const key = segments.join("\u0000");
        let ids = this.isa95IdCache.get(key);
        if (!ids) {
            ids = [];
            let parentId = "/";
            for (const segment of segments) {
                parentId = uuidv5(`isa95:${parentId}:${segment}`, I3X_UUID_NAMESPACE);
                ids.push(parentId);
            }
            if (this.isa95IdCache.size >= 10_000) this.isa95IdCache.clear();
            this.isa95IdCache.set(key, ids);
        }
        return ids;
    }

    /* ---- UNS composition ---- */

    /**
     * Add the nodes a UNS message implies, and return the leaf's
     * elementId (null when the device is not in the tree).
     *
     * `uns` carries what the message says beyond its path: the device
     * segment of the topic and the metric's Type and Unit user
     * properties. With it, the device segment is recorded (see
     * unsDeviceSegment) and a leaf without MetricMeta is given some,
     * derived exactly as both historians tag the metric: measurement
     * "<name>:<suffix of Type>", topLevelInstance the first instance
     * UUID (the device), path the segments between the device and the
     * metric name, and unit the Unit.
     */
    addCompositionFromUns(
        instanceUuidPath: string[],
        schemaUuidPath: string[],
        metricSegments: string[],
        isa95Segments?: string[],
        uns?: { deviceSegment?: string; type?: string; unit?: string },
    ): string | null {
        // Nodes added here are tagged source:"uns"; replaceDeviceSubtree
        // keeps them as long as their parent survives.
        const writesBefore = this.writes;

        const leaf = this.store.transaction(() => {
            // Since f46612c5, Instance_UUID === ConfigDB object UUID,
            // so the device UUID from UNS messages is the elementId directly.
            const deviceElementId = instanceUuidPath[0];

            // A device not in the tree (not a Device class member, or not
            // synced yet) gets no nodes: they would hang from nothing.
            if (!this.hasObject(deviceElementId)) return null;

            // Build ISA-95 hierarchy above the device if segments provided
            // and the device is in the tree
            if (isa95Segments && isa95Segments.length > 0) {
                this.ensureIsa95(isa95Segments, deviceElementId, true);
            }

            // Build the full tree from metric segments.
            // metricSegments = ["Axes", "1", "Base_Axis", "Angle", "Actual"]
            // instanceUuidPath = [device, Axes, 1, Base_Axis]  (may be shorter)
            // schemaUuidPath   = [device, Axes, 1, Base_Axis, Metric]  (may be shorter)
            //
            // For each segment, use the Instance_UUID if available (index i+1
            // in instanceUuidPath, since index 0 is the device). Otherwise
            // generate a deterministic UUID from the parent UUID + segment name.

            let parentId = deviceElementId;

            for (let i = 0; i < metricSegments.length; i++) {
                const segment = metricSegments[i];
                // instanceUuidPath index: i+1 (0 is the device)
                const instanceIdx = i + 1;
                const hasInstanceUuid = instanceIdx < instanceUuidPath.length;

                // If the tree already has a child of parentId with this name
                // (from buildTreeFromOriginMap), reuse its elementId. This
                // avoids divergence when the origin map has Instance_UUIDs
                // at deeper levels than the UNS instanceUuidPath provides.
                const existing = this.findChildByName(parentId, segment);
                const elementId = existing
                    ?? (hasInstanceUuid
                        ? instanceUuidPath[instanceIdx]
                        : uuidv5(`${parentId}:${segment}`, I3X_UUID_NAMESPACE));

                // Last segment is a leaf metric (has a value), rest are composition
                const isLeaf = i === metricSegments.length - 1;

                // A leaf takes its type from the metric's Sparkplug
                // type (see leafTypeFor). A branch uses
                // schemaUuidPath[i+1] if available, and is otherwise of
                // unknown type.
                const schemaIdx = i + 1;
                const typeElementId = isLeaf ? leafTypeFor(uns?.type)
                    : schemaIdx < schemaUuidPath.length ? schemaUuidPath[schemaIdx]
                    : ObjType.Unknown;

                if (!existing && !this.hasObject(elementId)) {
                    const obj = toI3xObject(
                        elementId,
                        segment,
                        typeElementId,
                        parentId,
                        !isLeaf,  // isComposition: true for branches, false for leaves
                    );
                    this.putObject(obj, "uns", deviceElementId);
                }

                parentId = elementId;
            }

            if (uns) {
                if (uns.deviceSegment)
                    this.putUnsDeviceSegment(deviceElementId, uns.deviceSegment, "uns");
                this.ensureUnsLeafMeta(parentId, deviceElementId, metricSegments, uns.type, uns.unit);
            }

            // Return the leaf elementId (last in the chain)
            return parentId;
        });

        if (this.writes !== writesBefore) this.changed();
        return leaf;
    }

    /* ---- Private ---- */

    /**
     * Give a leaf found from UNS MetricMeta if it has none, so its
     * history and InfluxDB current value can be read. A leaf from
     * config already has it, from its originMap, and keeps it. A node
     * that config made a composition gets none. The type maps to the
     * measurement suffix as the historians map it: a missing or unknown
     * Type is a string (":s") there too.
     */
    private ensureUnsLeafMeta(
        leafId: string,
        deviceElementId: string,
        metricSegments: string[],
        type: string | undefined,
        unit?: string,
    ): void {
        if (metricSegments.length === 0) return;
        if (this.store.prepare("select 1 from metric_meta where element_id = ?").get(leafId)) return;
        const obj = this.store.prepare("select is_composition from object where element_id = ?")
            .get(leafId) as { is_composition: number } | undefined;
        if (!obj || obj.is_composition === 1) return;
        const sparkplugType = type ?? "";
        this.putMeta(leafId, {
            topLevelInstanceUuid: deviceElementId,
            metricPath: metricSegments.slice(0, -1).join("/"),
            metricName: metricSegments[metricSegments.length - 1],
            sparkplugType,
            typeSuffix: sparkplugTypeToSuffix(sparkplugType),
            engUnit: engUnitOf(unit),
        });
    }

    /** Find an existing child of parentId by display name. */
    private findChildByName(parentId: string, name: string): string | undefined {
        const r = this.store.prepare(
            "select element_id from object where parent_id = ? and display_name = ? order by seq limit 1",
        ).get(parentId, name) as any;
        return r?.element_id;
    }

    /**
     * Keys in the originMap that are metadata, not metric/container nodes.
     * These should be skipped when building the object tree.
     *
     * Value is not one of them. A plain `Value: "AMRC"` is skipped
     * because it is not an object, and a schema can name a metric
     * Value (Sin/Value), which is a metric like any other.
     */
    private static readonly METADATA_KEYS = new Set([
        "Schema_UUID", "Instance_UUID", "Method", "Address", "Path",
        "Documentation", "Sparkplug_Type", "Record_To_Historian",
        "Eng_Unit", "Eng_Low", "Eng_High", "Deadband", "Tooltip",
    ]);

    /**
     * Recursively walk an originMap and build the object tree.
     *
     * Each key in the map is either:
     * - A metadata field (Schema_UUID, Sparkplug_Type, etc.) → skip
     * - A leaf metric (has Sparkplug_Type, no sub-objects with Schema_UUID) → create leaf object
     * - A composition container (has sub-objects) → create composition object, recurse
     */
    private buildTreeFromOriginMap(
        originMap: any,
        parentId: string,
        topLevelInstanceUuid: string,
        pathPrefix: string,
    ): void {
        if (originMap == null || typeof originMap !== "object") return;

        for (const [key, value] of Object.entries(originMap)) {
            // Skip metadata fields
            if (ObjectTree.METADATA_KEYS.has(key)) continue;
            if (value == null || typeof value !== "object") continue;

            const entry = value as any;

            // Is this a leaf metric? It has Sparkplug_Type and no child containers.
            const hasSparkplugType = typeof entry.Sparkplug_Type === "string";
            const hasChildren = this.hasChildContainers(entry);
            const isLeaf = hasSparkplugType && !hasChildren;

            // Skip plain value objects that aren't metrics and don't have children
            // (e.g. ISA-95 hierarchy values like { Value: "AMRC" })
            if (!hasSparkplugType && !hasChildren) continue;

            // Use Instance_UUID if available, otherwise synthesise
            const elementId = entry.Instance_UUID
                ?? uuidv5(`${parentId}:${key}`, I3X_UUID_NAMESPACE);

            // A leaf takes its type from its Sparkplug type (see
            // leafTypeFor). A branch uses its Schema_UUID if it has
            // one, and is otherwise of unknown type.
            const typeElementId = isLeaf ? leafTypeFor(entry.Sparkplug_Type)
                : entry.Schema_UUID ?? ObjType.Unknown;

            // Build the metric path for InfluxDB queries
            const currentPath = pathPrefix ? `${pathPrefix}/${key}` : key;

            if (!this.hasObject(elementId)) {
                const obj = toI3xObject(
                    elementId,
                    key,
                    typeElementId,
                    parentId,
                    !isLeaf,
                );
                this.putObject(obj, "config", topLevelInstanceUuid);
            }

            // Store InfluxDB query metadata for leaf metrics
            if (isLeaf) {
                // The "path" tag in InfluxDB is everything EXCEPT the metric name.
                // e.g. for "Phases/1/True_RMS_Current", path="Phases/1", name="True_RMS_Current"
                const pathParts = currentPath.split("/");
                const metricName = pathParts.pop()!;
                const metricPath = pathParts.join("/");

                this.putMeta(elementId, {
                    topLevelInstanceUuid,
                    metricPath,
                    metricName,
                    sparkplugType: entry.Sparkplug_Type,
                    typeSuffix: sparkplugTypeToSuffix(entry.Sparkplug_Type),
                    engUnit: engUnitOf(entry.Eng_Unit),
                });
            }

            // Recurse into children if this is a composition container
            if (!isLeaf) {
                this.buildTreeFromOriginMap(entry, elementId, topLevelInstanceUuid, currentPath);
            }
        }
    }

    /**
     * Check if an originMap entry has child containers (sub-objects
     * that have their own Schema_UUID or Sparkplug_Type).
     */
    private hasChildContainers(entry: any): boolean {
        for (const [key, value] of Object.entries(entry)) {
            if (ObjectTree.METADATA_KEYS.has(key)) continue;
            if (value != null && typeof value === "object") return true;
        }
        return false;
    }

    /**
     * Recursively collect all Schema_UUIDs from an originMap.
     */
    private collectSchemaUuids(obj: any, target: Set<string>): void {
        if (obj == null || typeof obj !== "object") return;
        if (typeof obj.Schema_UUID === "string" && obj.Schema_UUID !== "") {
            target.add(obj.Schema_UUID);
        }
        for (const value of Object.values(obj)) {
            if (value != null && typeof value === "object") {
                this.collectSchemaUuids(value, target);
            }
        }
    }

    private buildNamespace(): void {
        this.namespace = toI3xNamespace(this.namespaceName, this.namespaceUri);
    }

    private buildRelationshipTypes(): void {
        const ns = this.namespaceUri;
        const types: I3xRelationshipType[] = [
            toI3xRelationshipType(RelType.HasParent, "Has Parent", ns, RelType.HasParent, RelType.HasChildren),
            toI3xRelationshipType(RelType.HasChildren, "Has Children", ns, RelType.HasChildren, RelType.HasParent),
            toI3xRelationshipType(RelType.HasComponent, "Has Component", ns, RelType.HasComponent, RelType.ComponentOf),
            toI3xRelationshipType(RelType.ComponentOf, "Component Of", ns, RelType.ComponentOf, RelType.HasComponent),
        ];
        for (const rt of types) {
            this.relationshipTypes.set(rt.elementId, rt);
        }
    }

    /**
     * Place one device (and its metric subtree) into the tree from a
     * DeviceInformation + Info config, and record the Schema_UUIDs its
     * originMap references so the matching ObjectTypes are kept.
     */
    private buildDevice(uuid: string, devInfo: any, nameInfo: any, isa95: string[]): void {
        if (!devInfo) {
            this.log("buildDevice: no DeviceInformation for %s, skipping", uuid);
            return;
        }

        const schemaUuid = devInfo.schema ?? devInfo.originMap?.Schema_UUID;
        if (!schemaUuid) {
            this.log("buildDevice: no Schema_UUID for %s, skipping", uuid);
            return;
        }
        const schemaUuids = new Set<string>([schemaUuid]);

        // The ISA-95 position comes from the device's placement (see
        // Isa95Placements), never from the origin map. The placement
        // watcher renders the same placement into the device's Edge
        // Agent config, so the device births it at
        // Device_Information/ISA95_Hierarchy, the only place the UNS
        // ingester accepts. i3X serves the UNS, so a device with no
        // placement, which the ingester would not publish, is left out.
        const isa95Segments = isa95 ?? [];

        if (isa95Segments.length === 0) {
            this.log("buildDevice: no ISA-95 for %s, leaving it out", uuid);
            this.store.prepare("delete from uns_device where device_uuid = ?").run(uuid);
            return;
        }
        this.log("buildDevice: ISA-95 hierarchy for %s: %o", uuid, isa95Segments);

        const displayName = nameInfo?.name ?? devInfo.sparkplugName ?? uuid;

        this.placementRev++;
        const obj = toI3xObject(uuid, displayName, schemaUuid, "/", true);
        this.putObject(obj, "config", uuid);

        /* The UNS device segment is the Sparkplug device ID, which
         * sparkplugName holds. Only a stand-in until a UNS message
         * shows the segment actually used (see unsDeviceSegment). */
        if (typeof devInfo.sparkplugName === "string" && devInfo.sparkplugName !== "")
            this.putUnsDeviceSegment(uuid, devInfo.sparkplugName, "config");
        else
            this.store.prepare("delete from uns_device where device_uuid = ? and source = 'config'").run(uuid);

        this.ensureIsa95Hierarchy(isa95Segments, uuid);

        if (devInfo.originMap) {
            this.buildTreeFromOriginMap(devInfo.originMap, uuid, uuid, "");
            this.collectSchemaUuids(devInfo.originMap, schemaUuids);
        }

        const ins = this.store.prepare(
            "insert or ignore into device_schema (device_uuid, schema_uuid) values (?, ?)");
        for (const s of schemaUuids) ins.run(uuid, s);
    }
}

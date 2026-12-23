/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * One store for the Datasets pages: every dataset you can see, merged
 * from the two Data Access searches, plus the devices they are built
 * from. Data Access pushes changes, so lists, the timeline and
 * recordings update without a refresh.
 */

import { defineStore } from 'pinia'
import { useServiceClientStore } from '@/store/serviceClientStore.js'
import { serviceClientReady } from '@store/useServiceClientReady.js'
import { useDeviceStore } from '@store/useDeviceStore.js'
import { useNodeStore } from '@store/useNodeStore.js'
import { useISA95Store } from '@store/useISA95Store.js'
import { placement_path } from '@/lib/isa95-placement.js'
import { merge_datasets, listed_datasets, historised_metrics, display_name, resolve_devices, set_calendar_zone } from '@/lib/datasets/model.js'
import { fetch_calendar_zone } from '@/lib/datasets/api.js'
import { DA } from '@/lib/datasets/constants.js'
import {
    devices_from_tree, merge_device_index, ISA95_LEVEL_TYPE, HAS_CHILDREN, origin_map_from_i3x, with_device_objects,
} from '@/lib/datasets/i3x-devices.js'
import { useI3xClient } from '@composables/useI3xClient.js'

const STATUS_POLL_MS = 60 * 1000
// Keep the subscriptions this long after the last page leaves, so moving
// between Datasets pages does not empty and refetch everything.
const LINGER_MS = 30 * 1000

// The device and node stores are shared with the rest of the app and
// have no stop, so start them once.
let subStoresStarted = false
// A failed search subscription is tried again after this long.
const RESUBSCRIBE_MS = 15 * 1000
const retryTimers = new Set()
let onVisible = null
// The i3X device list load in progress, so callers share it.
let i3xLoad = null
// Levels asked about in one has-children lookup.
const I3X_LEVELS_PER_CALL = 500
// Device object loads in progress, by device UUID, so callers share them.
const objectLoads = new Map()
// Data Access has told us its calendar time zone. Asked again on the
// next start until it has.
let zoneKnown = false
// How far below a device to look for objects. Origin maps are a few
// levels deep; this only stops a loop in a broken tree.
const MAX_OBJECT_DEPTH = 16

export const useDatasetsStore = defineStore('datasets', {
    state: () => ({
        metadata: [],
        structures: [],
        metadataReady: false,
        structureReady: false,
        error: null,
        // device uuid -> { online, last_change }
        status: {},
        // dataset uuid -> owner principal uuid, and principal -> name
        owners: {},
        ownerNames: {},
        statusReady: false,
        users: 0,
        running: false,
        subs: [],
        statusTimer: null,
        lingerTimer: null,
        // The devices i3X shows this person, with their ISA-95 paths
        // (devices_from_tree). People who cannot read the ConfigDB's
        // device list can still build datasets from these.
        i3xDevices: [],
        // The ISA-95 levels i3X shows, for the Tree view:
        // [{ elementId, displayName, parentId }].
        i3xLevels: [],
        i3xReady: false,
        i3xError: null,
        // device uuid -> origin map rebuilt from i3X and Data Access
        // (origin_map_from_i3x), for devices whose ConfigDB entry this
        // person cannot read; null where the load failed.
        deviceObjects: {},
    }),

    getters: {
        ready: s => s.metadataReady,

        byUuid: s => merge_datasets(s.metadata, s.structures, s.ownerNameOf),

        /** Dataset UUID -> its owner's name, where we know it. */
        ownerNameOf: s => {
            const out = {}
            for (const [ds, p] of Object.entries(s.owners)) if (s.ownerNames[p]) out[ds] = s.ownerNames[p]
            return out
        },

        /** Every dataset the pages list, device datasets included.
         * The default datasets of deleted devices are left out; they
         * are still in byUuid, for a direct link. */
        all () { return listed_datasets(this.byUuid) },

        /** Datasets people work with: everything but bare device datasets. */
        visible () { return this.all.filter(r => r.kind !== 'device') },

        equipment () { return this.all.filter(r => r.kind === 'equipment') },

        /** Equipment UUID -> recording in progress. */
        recordings () {
            const out = {}
            for (const r of this.equipment) if (r.recording?.startedAt) out[r.uuid] = r.recording
            return out
        },

        /** Runs of each piece of equipment, newest first. */
        runsByEquipment () {
            const out = {}
            for (const r of this.all) {
                if (r.kind !== 'run') continue
                const eq = r.run?.equipment ?? (r.config?.source && this.byUuid[r.config.source]?.kind === 'equipment' ? r.config.source : null)
                if (!eq) continue
                ;(out[eq] ??= []).push(r)
            }
            for (const list of Object.values(out)) list.sort((a, b) => Date.parse(b.from ?? 0) - Date.parse(a.from ?? 0))
            return out
        },

        /** Every tag in use, most used first. */
        allTags () {
            const n = new Map()
            for (const r of this.all) for (const t of r.tags) n.set(t, (n.get(t) ?? 0) + 1)
            return [...n].sort((a, b) => b[1] - a[1]).map(([t]) => t)
        },

        /**
         * Devices from the ConfigDB, with what the pages need:
         * { uuid, name, sparkplug, address, site, area, metrics, originMap, status }.
         * The origin map is kept for working out i3X IDs on demand.
         * Status is merged last, so a status poll does not re-walk every
         * origin map.
         */
        devices () {
            return this.deviceInfo.map(d => ({ ...d, status: this.status[d.uuid] ?? null }))
        },

        deviceInfo () {
            const ds = useDeviceStore()
            const nodes = useNodeStore()
            const nodeByUuid = Object.fromEntries((nodes.data ?? []).map(n => [n.uuid, n]))
            const vocab = useISA95Store().vocabulary
            return (ds.data ?? []).map(d => {
                const info = d.deviceInformation ?? {}
                const om = info.originMap ?? {}
                // Enterprise, Site, Area... from the device's placement.
                const path = placement_path(vocab, d.placement)
                const node = nodeByUuid[info.node]
                const addr = node?.sparkplugAddress
                const metrics = historised_metrics(om)
                /* The Edge Agent publishes the device under its name,
                 * so that is its Sparkplug device ID. */
                const sparkplug = d.name && d.name !== 'UNKNOWN' ? d.name : null
                return {
                    uuid: d.uuid,
                    name: sparkplug ?? info.sparkplugName ?? d.uuid.slice(0, 8),
                    sparkplug,
                    address: addr && sparkplug ? `${addr.group_id}/${addr.node_id}/${sparkplug}` : null,
                    site: path[1] ?? null,
                    area: path[2] ?? null,
                    metrics,
                    originMap: om,
                }
            })
        },

        deviceByUuid () { return Object.fromEntries(this.devices.map(d => [d.uuid, d])) },

        /** Sparkplug device ID -> device, for reading CSV rows. */
        deviceBySparkplug () {
            const out = {}
            for (const d of this.devices) if (d.sparkplug) (out[d.sparkplug] ??= d)
            return out
        },

        devicesReady: () => useDeviceStore().ready,

        /**
         * Every device the pages know of: the ones i3X shows, with
         * their ISA-95 path, and the ConfigDB's, with their details
         * (merge_device_index). For names, the picker and the
         * timeline's lanes. A device whose ConfigDB entry this person
         * cannot read gets the origin map loadDeviceObjects rebuilt.
         */
        deviceIndex () {
            return with_device_objects(merge_device_index(this.i3xDevices, this.deviceInfo, this.status), this.deviceObjects)
        },

        deviceIndexByUuid () { return Object.fromEntries(this.deviceIndex.map(d => [d.uuid, d])) },
    },

    actions: {
        async start () {
            this.users++
            clearTimeout(this.lingerTimer)
            this.lingerTimer = null
            if (this.running) return
            this.running = true
            try {
                await serviceClientReady()
                // Every page may have left while we waited.
                if (!this.running) return

                if (!subStoresStarted) {
                    subStoresStarted = true
                    useDeviceStore().start()
                    useNodeStore().start()
                }
                if (!zoneKnown) this.loadZone()
                // Device sites and areas come from the ISA-95 vocabulary.
                // Its start is idempotent, and the ISA-95 page stops it
                // when it leaves, so start it every time.
                useISA95Store().start()

                this.subscribe('metadata', da => da.search_metadata(), {
                    next: map => {
                        this.metadata = map ? map.valueSeq().toArray().map(m => m?.toJS ? m.toJS() : m) : []
                        this.metadataReady = true
                        this.error = null
                    },
                    error: err => {
                        console.error('Datasets: metadata search failed', err)
                        this.error = 'Could not load datasets from the Data Access service.'
                        this.metadataReady = true
                    },
                })
                this.subscribe('structure', da => da.search_structure(), {
                    next: map => {
                        this.structures = map
                            ? map.entrySeq().map(([uuid, v]) => ({ ...(v?.toJS ? v.toJS() : v), uuid })).toArray()
                            : []
                        this.structureReady = true
                    },
                    error: err => {
                        console.error('Datasets: structure search failed', err)
                        this.structureReady = true
                    },
                })

                this.watchOwners()
                this.pollStatus()
                // Directory status is polled only while the page is seen.
                this.statusTimer = setInterval(() => {
                    if (document.visibilityState !== 'hidden') this.pollStatus()
                }, STATUS_POLL_MS)
                onVisible = () => { if (document.visibilityState === 'visible' && this.running) this.pollStatus() }
                document.addEventListener('visibilitychange', onVisible)

                this.loadI3xDevices()
            }
            catch (err) {
                // Let the next page that needs the store start it again.
                console.error('Datasets: the store did not start', err)
                this.error = 'Could not load datasets from the Data Access service.'
                this.running = false
            }
        },

        /**
         * Days, weeks and typed times follow Data Access's calendar
         * time zone, or the browser's when Data Access reports none.
         */
        async loadZone () {
            const zone = await fetch_calendar_zone(useServiceClientStore().client)
            zoneKnown = zone != null
            set_calendar_zone(zone)
        },

        /**
         * Subscribe to a Data Access search. A subscription that fails
         * is tried again after a while, for as long as the store runs.
         */
        subscribe (name, make, { next, error }) {
            // `let`: an error can arrive before subscribe() returns.
            let sub = null
            sub = make(useServiceClientStore().client.DataAccess).subscribe({
                next,
                error: err => {
                    error(err)
                    if (sub) this.subs = this.subs.filter(x => x !== sub)
                    const retry = setTimeout(() => {
                        retryTimers.delete(retry)
                        if (this.running) this.subscribe(name, make, { next, error })
                    }, RESUBSCRIBE_MS)
                    retryTimers.add(retry)
                },
            })
            if (!sub.closed) this.subs.push(sub)
        },

        /**
         * The ConfigDB owner of each dataset, for datasets made without
         * the Admin UI's run details. This needs ReadConfig on the
         * Registration app; without it the search emits nothing and
         * those datasets keep showing no author.
         */
        watchOwners () {
            const cdb = useServiceClientStore().client.ConfigDB
            const sub = cdb.search_app(DA.Core.Registration, { class: DA.Class.Dataset }).subscribe({
                next: regs => {
                    const owners = {}
                    for (const [uuid, reg] of regs ?? []) {
                        if (reg?.owner && reg.owner !== DA.Core.Unowned) owners[uuid] = reg.owner
                    }
                    this.owners = owners
                    this.nameOwners(new Set(Object.values(owners)))
                },
                error: err => console.warn('Datasets: owner search failed', err),
            })
            if (!sub.closed) this.subs.push(sub)
        },

        async nameOwners (principals) {
            const cdb = useServiceClientStore().client.ConfigDB
            for (const p of principals) {
                if (p in this.ownerNames) continue
                // Mark it first so a second emit does not fetch it again.
                this.ownerNames[p] = null
                try {
                    const info = await cdb.get_config(DA.Core.Info, p)
                    if (this.running) this.ownerNames[p] = info?.name ?? null
                }
                catch (err) {
                    console.warn('Datasets: no name for owner %s', p, err)
                }
            }
        },

        stop () {
            this.users = Math.max(0, this.users - 1)
            if (this.users > 0 || this.lingerTimer) return
            this.lingerTimer = setTimeout(() => this.teardown(), LINGER_MS)
        },

        teardown () {
            if (this.users > 0) return
            for (const s of this.subs) s.unsubscribe()
            clearInterval(this.statusTimer)
            for (const t of retryTimers) clearTimeout(t)
            retryTimers.clear()
            if (onVisible) document.removeEventListener('visibilitychange', onVisible)
            onVisible = null
            this.$reset()
        },

        /**
         * Online or offline per device, from the Directory. This is the
         * device's Sparkplug session, not whether data is arriving.
         */
        async pollStatus () {
            try {
                const client = useServiceClientStore().client
                const [st, rows] = await client.Directory.fetch('v1/search')
                if (!this.running || st !== 200 || !Array.isArray(rows)) return
                const out = {}
                for (const r of rows) {
                    if (!r?.uuid) continue
                    out[r.uuid] = { online: !!r.online, last_change: r.last_change ?? null }
                }
                // Skip unchanged polls so nothing downstream recomputes.
                if (JSON.stringify(out) !== JSON.stringify(this.status)) this.status = out
                this.statusReady = true
            }
            catch (err) {
                console.warn('Datasets: device status poll failed', err)
            }
        },

        /**
         * Load the devices i3X shows this person: every ISA-95 level,
         * then what sits under each. Called on start and each time the
         * device picker opens, so new grants show up.
         */
        loadI3xDevices () {
            if (i3xLoad) return i3xLoad
            i3xLoad = (async () => {
                try {
                    const i3x = useI3xClient()
                    const levels = await i3x.getObjects({ typeElementId: ISA95_LEVEL_TYPE }) ?? []
                    const ids = levels.map(l => l.elementId).filter(Boolean)
                    const related = []
                    for (let i = 0; i < ids.length; i += I3X_LEVELS_PER_CALL) {
                        related.push(...await i3x.getRelatedBulk(ids.slice(i, i + I3X_LEVELS_PER_CALL), HAS_CHILDREN))
                    }
                    this.i3xDevices = devices_from_tree(levels, related)
                    this.i3xLevels = levels
                        .filter(l => l?.elementId)
                        .map(l => ({ elementId: l.elementId, displayName: l.displayName, parentId: l.parentId ?? null }))
                    this.i3xError = null
                }
                catch (err) {
                    console.warn('Datasets: the device list did not load from i3X', err)
                    this.i3xError = 'The device list did not load from i3X.'
                }
                finally {
                    this.i3xReady = true
                    i3xLoad = null
                }
            })()
            return i3xLoad
        },

        /**
         * Load a device's components and metrics for a person who
         * cannot read its ConfigDB entry: the objects under it from
         * i3X, a level at a time, and the types of its recorded
         * metrics from Data Access. Once per device; the Tree view
         * calls it for the devices on screen (needs_device_objects).
         */
        loadDeviceObjects (device) {
            if (device in this.deviceObjects) return Promise.resolve()
            if (objectLoads.has(device)) return objectLoads.get(device)
            const load = (async () => {
                try {
                    const i3x = useI3xClient()
                    const objects = []
                    let frontier = [device]
                    for (let depth = 0; frontier.length && depth < MAX_OBJECT_DEPTH; depth++) {
                        const next = []
                        for (let i = 0; i < frontier.length; i += I3X_LEVELS_PER_CALL) {
                            for (const r of await i3x.getChildrenBulk(frontier.slice(i, i + I3X_LEVELS_PER_CALL))) {
                                if (!r?.success) continue
                                for (const o of r.result ?? []) {
                                    objects.push(o)
                                    if (o.isComposition) next.push(o.elementId)
                                }
                            }
                        }
                        frontier = next
                    }
                    // Without "Build datasets from device" there are no
                    // types: the metrics show, but not as recorded.
                    const metrics = await useServiceClientStore().client.DataAccess.get_device_metrics(device)
                        .catch(err => {
                            console.warn(`Datasets: no metric types for ${device}`, err)
                            return []
                        })
                    this.deviceObjects = { ...this.deviceObjects, [device]: origin_map_from_i3x(device, objects, metrics) }
                }
                catch (err) {
                    console.warn(`Datasets: the objects under ${device} did not load from i3X`, err)
                    this.deviceObjects = { ...this.deviceObjects, [device]: null }
                }
                finally {
                    objectLoads.delete(device)
                }
            })()
            objectLoads.set(device, load)
            return load
        },

        name (uuid) { return display_name(this.byUuid[uuid]) },

        devicesOf (uuid) { return resolve_devices(uuid, this.byUuid) },
    },
})

/*
 * Copyright (c) University of Sheffield AMRC 2025.
 */

/*
 * Writing Edge Agent configs from the Manager, with the real stores.
 * The steps are in lib/edge-agent-save.js.
 *
 * A device save is saveDeviceInformation(device, patch), which checks
 * the device and its node's Edge Agent before anything is written,
 * patches Device Information, and then writes the Edge Agent config and
 * driver values (updateEdgeAgentConfig). A change to a connection is
 * updateEdgeAgentConfig({ connectionId }).
 *
 * Every step throws, and the caller shows the error with
 * saveErrorText. A SaveRefused carries the problems of check_device,
 * each naming its metric.
 */

import {
  DEFAULT_PAYLOAD_FORMAT, UUIDs, drop_metric_paths,
  is_isa95_tag, isa95_vocabulary, merge_isa95_tags, render_isa95,
  set_connection_type, takes_metric_paths,
} from '@amrc-factoryplus/service-client'
import { useDeviceStore } from '@/store/useDeviceStore'
import { useConnectionStore } from '@/store/useConnectionStore'
import { useServiceClientStore } from '@/store/serviceClientStore.js'
import { useDriverStore } from '@/store/useDriverStore.js'
import { useISA95Store } from '@/store/useISA95Store.js'
import { useNodeStore } from '@/store/useNodeStore.js'
import { storeReady } from '@/store/useStoreReady.js'
import { useEdgeAgentFormat } from '@/composables/useEdgeAgentFormat.js'
import { debug_log } from '@/lib/debug-log.js'
import * as save from '@/lib/edge-agent-save.js'

export { SaveRefused, deploymentDrivers, entryDriverDef, saveErrorText } from '@/lib/edge-agent-save.js'

/**
 * Puts a device's ISA-95 placement into its tags.
 *
 * Every ISA95_Hierarchy tag from the origin map (root, nested or hand
 * set) is replaced by the rendered placement, so the device births its
 * hierarchy at Device_Information/ISA95_Hierarchy. The placement
 * watcher uses the same merge. A device with no placement gets no
 * hierarchy. A placement that does not render (a broken vocabulary
 * chain) leaves the hierarchy tags the entry already had, as the
 * watcher does.
 *
 * @param {Array} tags - The tags built for the device
 * @param {Object} device - The device store entry
 * @param {Object} vocab - From isa95_vocabulary
 * @param {Array} existing - The tags of the device's current entry, if any
 * @returns {Array} - The tags to save
 */
export function applyPlacement (tags, device, vocab, existing) {
  const placement = device.placement
  if (!placement?.node) return merge_isa95_tags(tags, null)

  const rendered = render_isa95(placement, vocab, device.uuid)
  if (rendered.error) {
    console.warn('Cannot render the ISA-95 placement of %s: %s', device.uuid, rendered.error)
    return [
      ...merge_isa95_tags(tags, null),
      ...(existing ?? []).filter(is_isa95_tag),
    ]
  }
  return merge_isa95_tags(tags, rendered)
}

/* The helpers below build form 1 entries. The save no longer uses
 * them, since the shared library's apply_device and apply_connection
 * replaced them; they are kept for their tests until those move. */

/**
 * Builds a connection's entry in the Edge Agent config, without its
 * devices. The connection type and details key come from the driver,
 * through the same helper service-setup uses when it moves a connection
 * between an internal driver and a split driver, so a save here gives
 * the same entry as the move.
 *
 * @param {Object|null} existing - The connection's current entry, which is changed in place, or null for a new one
 * @param {Object} connection - The connection store entry, with its configuration and bound driver definition
 * @returns {Object} - The entry
 */
export function applyConnection (existing, connection) {
  const connectionConfiguration = connection.configuration
  const connDetails = connectionConfiguration.config || undefined
  const driver = connectionConfiguration.driver

  if (existing) {
    const update = (key, val) => {
      if (existing[key] != val) {
        debug_log('Updating %s from %o to %o', key, existing[key], val)
        existing[key] = val
      }
    }
    update('pollInt', connectionConfiguration.pollInt)
    update('payloadFormat', connectionConfiguration.source?.payloadFormat)
    /* This also removes details held under another driver's key. */
    return set_connection_type(existing, driver, connDetails)
  }

  const entry = {
    uuid: connection.uuid,
    name: connection.name || 'Connection',
    pollInt: connectionConfiguration.pollInt || 1000,
    devices: []
  }
  set_connection_type(entry, driver, connDetails)

  if (connectionConfiguration.source?.payloadFormat) {
    entry.payloadFormat = connectionConfiguration.source.payloadFormat
  }
  return entry
}

/**
 * Removes the metric paths of a connection's devices if its driver
 * takes none. The OPC UA split driver is one: the Edge Agent would read
 * its `{"value", "timestamp"}` packets through the path, and a path
 * from the built-in connection, which never read paths (some hold a
 * unit, such as `mm`), would find nothing. The origin map keeps its
 * paths, so a connection moved back gets them again on its next save.
 * Service-setup clears the same paths when it moves a connection.
 *
 * @param {Object} entry - The connection's entry, changed in place
 * @param {Object} connection - The connection store entry, with its configuration and bound driver definition
 * @returns {Object} - The entry
 */
export function applyMetricPaths (entry, connection) {
  if (!takes_metric_paths(connection.configuration?.driver))
    drop_metric_paths(entry)
  return entry
}

/**
 * Marks a device's entry disabled when an administrator has disabled
 * the device. The Edge Agent leaves a disabled device out, so it reads,
 * births and publishes nothing. An enabled device's entry has no flag,
 * so its entry is the same as before devices could be disabled. The
 * shared config builder applies the same rule when it writes an entry.
 *
 * @param {Object} entry - The device's entry, changed in place
 * @param {Object} device - The device store entry
 * @returns {Object} - The entry
 */
export function applyEnabled (entry, device) {
  if (device.deviceInformation?.enabled === false)
    entry.enabled = false
  else
    delete entry.enabled
  return entry
}

/**
 * The payload format a device takes from its connection.
 * @param {Object} connectionConfiguration - The connection's configuration
 * @returns {string}
 */
export function devicePayloadFormat (connectionConfiguration) {
  return connectionConfiguration.source?.payloadFormat || DEFAULT_PAYLOAD_FORMAT
}

/* The store data and services the save steps take. */
async function realDeps ({ synchronise = true } = {}) {
  const deviceStore = useDeviceStore()
  const connectionStore = useConnectionStore()
  const driverStore = useDriverStore()
  const nodeStore = useNodeStore()
  const isa95Store = useISA95Store()
  const client = useServiceClientStore().client

  if (synchronise) {
    debug_log('Refreshing stores before writing the Edge Agent config')
    await Promise.all([deviceStore, connectionStore, driverStore].map(s => s.synchronise()))
    /* The vocabulary, to render placements. */
    await isa95Store.start()
    await storeReady(isa95Store)
  }
  else {
    connectionStore.start()
    await storeReady(connectionStore)
  }

  return {
    configdb: client.ConfigDB,
    devices: deviceStore.data,
    connections: connectionStore.data,
    nodes: nodeStore.data ?? [],
    vocab: synchronise ? isa95_vocabulary(isa95Store.data) : null,
    agent_status: node => useEdgeAgentFormat().status(node),
  }
}

/**
 * Check a device's Device Information before it is written (step 1 of
 * section 9.5 of the design), and the node's Edge Agent.
 *
 * @param {Object} info - Device Information as it is about to be saved
 * @throws {SaveRefused}
 */
export async function checkDeviceSave (info) {
  return save.checkDeviceSave(await realDeps({ synchronise: false }), info)
}

/**
 * Write a node's Edge Agent config and driver values after a device's
 * Device Information or a connection has changed. Throws on failure.
 *
 * @param {Object} options
 * @param {string} [options.deviceId] - UUID of the device that changed
 * @param {string} [options.connectionId] - UUID of the connection that changed
 * @returns {Promise<Object|null>} The config written, or null if nothing needed writing
 */
export async function updateEdgeAgentConfig ({ deviceId = null, connectionId = null } = {}) {
  if (!deviceId && !connectionId)
    throw new Error('Either deviceId or connectionId must be provided')
  const deps = await realDeps()
  return deviceId
    ? save.saveDevice(deps, deviceId)
    : save.saveConnection(deps, connectionId)
}

/**
 * Save a change to a device's Device Information and write its node's
 * Edge Agent config, in the order of section 9.5 of the design.
 *
 * @param {Object} device - The device store entry
 * @param {Object} patch - A merge patch for Device Information
 * @param {Object} [opts]
 * @param {Object} [opts.info] - Device Information as it will be after the
 *   patch, for the check. Given when the patch is nested, such as an
 *   origin map with nulls. Left out, the patch is merged one level deep.
 * @throws {SaveRefused} Before anything is written
 */
export async function saveDeviceInformation (device, patch, { info } = {}) {
  if (!info) {
    info = { ...(device.deviceInformation ?? {}), ...patch }
    for (const [k, v] of Object.entries(patch)) if (v === null) delete info[k]
  }
  await checkDeviceSave(info)
  await useServiceClientStore().client.ConfigDB.patch_config(
    UUIDs.App.DeviceInformation, device.uuid, 'merge', patch)
  return updateEdgeAgentConfig({ deviceId: device.uuid })
}

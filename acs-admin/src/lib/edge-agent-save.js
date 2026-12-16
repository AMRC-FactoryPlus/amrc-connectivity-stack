/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * Writing a node's Edge Agent config and driver values from the
 * Manager, in the order of section 9.5 of
 * docs/design/2026-12-01-multiple-connections-design.md:
 *
 *  1. check the device (`check_device`, with every derived metric's
 *     rule through `validate_device`), and refuse before anything is
 *     written;
 *  2. the caller writes Device Information;
 *  3. read the stored config with its version tag, convert it to form 2
 *     if it is in form 1, apply the change, and write it back with the
 *     version check, retrying on a clash;
 *  4. write the node's driver values, also with the version check.
 *
 * A failure at step 3 or 4 is thrown, so the caller shows it.
 *
 * A save is refused for a node whose Edge Agent is online on the
 * earlier release, which cannot read form 2 (section 10.3).
 *
 * The functions take their I/O and store data as `deps`, so the tests
 * drive them with a fake ConfigDB. utils/edgeAgentConfigUpdater.js
 * wires the real stores.
 */

import {
  UUIDs, apply_connection, apply_device, check_device, config_form, preferred_warnings,
  connection_entries, device_connection_list, driver_id, driver_values,
  prune_connections, to_form_2,
} from '@amrc-factoryplus/service-client'
import { sidecarsLeftOut } from '@/utils/hostPorts.js'
import { AGENT_OLD_TEXT } from '@/lib/device-connections.js'
import { checkRules } from '@/lib/derived-rules.js'

/* How many times to apply the change again when someone else saved
 * first. */
export const SAVE_ATTEMPTS = 3

/** A save refused before anything was written. `problems` are those of
 * `check_device`, each `{ metric, connection, message }`. */
export class SaveRefused extends Error {
  constructor (message, problems = []) {
    super(message)
    this.name = 'SaveRefused'
    this.problems = problems
  }
}

/**
 * The text to show for a failed save. A refusal names its metrics.
 *
 * @param {Error} err
 */
export function saveErrorText (err) {
  if (err?.name === 'SaveRefused') return err.message
  if (err?.status) return `${err.message ?? 'The save failed'} (${err.status})`
  return err?.message ?? String(err)
}

/**
 * The warnings of section 5.4 of the preferred source design for a
 * device about to be saved, as text. None refuses the save.
 *
 * @param {object} info Device Information as it is about to be saved.
 * @param {object[]} connections Connection store entries.
 * @param {string} agent Whether the node's Edge Agent takes preferred
 *   sources: `yes`, `no` or `unknown`.
 * @returns {string[]}
 */
export function preferredWarnings (info, connections, agent = 'unknown') {
  const known = (connections ?? []).map(c => ({
    uuid: c.uuid,
    name: c.name,
    pollInt: c.configuration?.pollInt,
    preferredTimeout: c.configuration?.preferredTimeout,
    payloadFormat: c.configuration?.source?.payloadFormat,
  }))
  return preferred_warnings(info, { connections: known },
    agent === 'no' ? { capable: false } : {}).map(w => w.message)
}

/** A new, empty Edge Agent config in form 2. */
export function emptyConfig () {
  return {
    $schema: 'https://raw.githubusercontent.com/AMRC-FactoryPlus/schemas/main/Edge_Agent_Config.json',
    version: 2,
    sparkplug: { asyncPubMode: true },
    connections: [],
    devices: [],
  }
}

/**
 * Connection store entries as the shared library takes them.
 *
 * @param {object[]} connections Connection store entries.
 * @returns {{uuid, name, node, config, driver}[]}
 */
export function connectionRecords (connections) {
  return (connections ?? []).map(c => ({
    uuid: c.uuid,
    name: c.name,
    node: c.configuration?.edgeAgent ?? null,
    config: c.configuration ?? {},
    driver: c.configuration?.driver,
  }))
}

/**
 * The `values.drivers` of an Edge Agent Deployment: one entry for each
 * split driver connection, keyed by its driver id, which is what the
 * chart names the sidecar, its MQTT username and its password after.
 *
 * A sidecar that would open a host port another sidecar that can run on
 * the same host has open is left out, as service-setup leaves it out
 * when it moves the connection (sidecarsLeftOut). The connection gets
 * its sidecar once it is saved with a free port.
 *
 * @param {Array} entries - The connection entries of the Edge Agent config, with their driver ids set
 * @param {Array} connections - The connection store entries
 * @param {Object} [opts]
 * @param {string} [opts.agent] - The Edge Agent's (node's) UUID
 * @param {Object} [opts.current] - The Deployment's `values.drivers` now
 * @param {Array} [opts.nodes] - The node store entries
 * @returns {Object} - The driver map
 */
export function deploymentDrivers (entries, connections, { agent, current = {}, nodes = [] } = {}) {
  const sidecars = []
  for (const entry of entries) {
    const connection = connections.find(conn => conn.uuid === entry.uuid)
    if (!connection) continue

    // Split drivers get a sidecar; internal drivers get nothing
    const values = driver_values(connection.configuration, connection.configuration?.driver)
    if (!values) continue

    const id = driver_id(entry)
    sidecars.push({
      id, values,
      uuid: entry.uuid,
      name: entry.name,
      ports: values.hostPorts ?? [],
      /* Keyed by its name if its id changed since the last save. */
      has: Object.hasOwn(current, id) || Object.hasOwn(current, entry.name),
    })
  }

  const left = sidecarsLeftOut(sidecars, { agent, connections, nodes })
  const driverMap = {}
  for (const { id, name, values } of sidecars) {
    const clash = left.get(id)
    if (clash) {
      console.warn('Connection %s gets no sidecar: %s port %s is already used by connection %s, which can run on the same host',
        name, clash.protocol, clash.port, clash.names[1])
      continue
    }
    driverMap[id] = values
  }
  return driverMap
}

/* The DriverDef of an Edge Agent config entry, from the connection
 * store, for set_driver_ids. */
export function entryDriverDef (connections) {
  return entry => connections.find(c => c.uuid === entry.uuid)?.configuration?.driver
}

/**
 * Refuse a save to a node whose Edge Agent cannot read form 2, or whose
 * release the Manager cannot tell.
 *
 * @returns {Promise<string>} The agent's state, from agentFormatState.
 */
export async function checkAgent (deps, node) {
  const state = await deps.agent_status(node)
  if (state === 'old')
    throw new SaveRefused(`${AGENT_OLD_TEXT}. It cannot read the config this save would write, so nothing was saved.`)
  if (state === 'unknown')
    throw new SaveRefused('The Edge Agent did not report which release it runs, so nothing was saved. Try again in a moment.')
  return state
}

/**
 * Step 1 for a device: check what is about to be saved, and the node's
 * Edge Agent, before the caller writes Device Information. The device's
 * rules are checked together, so a rule an edit elsewhere in the map
 * broke refuses the save of this device and of no other (section 13.3
 * of the derived metrics design).
 *
 * @param {object} deps
 * @param {object} info Device Information as it is about to be saved.
 * @throws {SaveRefused}
 */
export async function checkDeviceSave (deps, info) {
  const problems = check_device(info, { connections: connectionRecords(deps.connections) },
    { check_rules: checkRules })
  if (problems.length)
    throw new SaveRefused(problems.map(p => p.message).join('. '), problems)
  if (info?.node) await checkAgent(deps, info.node)
}

/* The stored config, in form 2, with its version tag. */
async function readConfig (deps, node, records) {
  const [stored, etag] = await deps.configdb.get_config_with_etag(
    UUIDs.App.EdgeAgentConfig, node, { cache: 'no-cache' })
  if (stored == null) return { config: null, etag: null }
  if (config_form(stored) >= 2) return { config: stored, etag }

  /* Form 1 is converted only for an Edge Agent that says it reads
   * form 2. Offline, it may be on the earlier release. */
  const state = await checkAgent(deps, node)
  if (state !== 'current')
    throw new SaveRefused('This node\'s Edge Agent config is still in the old form and its Edge Agent is offline, so the Manager cannot tell whether it can read the new form. Nothing was saved.')
  const { config, converted, problems } = to_form_2(stored, {
    polled: e => {
      const r = records.find(c => c.uuid === e.uuid)
      return r ? r.driver?.polled === true : undefined
    },
    known: u => records.some(c => c.uuid === u),
  })
  if (!converted)
    throw new SaveRefused(`This node's Edge Agent config cannot be converted: ${problems.map(p => p.message).join('. ')}`, problems)
  for (const p of problems) console.warn('Edge Agent config conversion: %s', p.message)
  return { config, etag }
}

/* Read, change and write the config, again on a clash. `change` returns
 * the config to write, or null to write nothing. */
async function writeConfig (deps, node, change) {
  const records = connectionRecords(deps.connections)
  for (let attempt = 1; attempt <= SAVE_ATTEMPTS; attempt++) {
    const { config, etag } = await readConfig(deps, node, records)
    const next = change(config, records)
    if (!next) return null
    await checkAgent(deps, node)
    try {
      await deps.configdb.put_config(UUIDs.App.EdgeAgentConfig, node, next,
        etag ? { etag } : undefined)
      return next
    }
    catch (err) {
      if (err?.status !== 412) throw err
    }
  }
  throw new Error('The Edge Agent config kept changing while it was saved. Try again.')
}

/**
 * Step 4: write the node's driver values, with the version check.
 * A node with no Edge Agent Deployment entry is deployed by hand and is
 * left alone.
 */
export async function writeDriverValues (deps, node, config) {
  for (let attempt = 1; attempt <= SAVE_ATTEMPTS; attempt++) {
    const [deployment, etag] = await deps.configdb.get_config_with_etag(
      UUIDs.App.EdgeAgentDeployment, node, { cache: 'no-cache' })
    if (!deployment) return
    const current = deployment.values?.drivers ?? {}
    const drivers = deploymentDrivers(connection_entries(config), deps.connections, {
      agent: node, current, nodes: deps.nodes ?? [],
    })
    if (JSON.stringify(drivers) === JSON.stringify(current)) return
    const next = { ...deployment, values: { ...(deployment.values ?? {}), drivers } }
    try {
      await deps.configdb.put_config(UUIDs.App.EdgeAgentDeployment, node, next,
        etag ? { etag } : undefined)
      return
    }
    catch (err) {
      if (err?.status !== 412) throw err
    }
  }
  throw new Error('The Edge Agent Deployment kept changing while it was saved. Try again.')
}

/* A device's entry, by its Instance_UUID tag or its device id. */
function findDevice (config, uuid, name) {
  const devices = config.devices ?? []
  const at = devices.findIndex(d =>
    (d?.tags ?? []).some(t => t?.Name === 'Instance_UUID' && t.value === uuid))
  return at >= 0 ? at : devices.findIndex(d => d?.deviceId === name)
}

/* Apply one device to a form 2 config. Returns false if nothing
 * needs writing. */
function applyOne (config, device, records, deps) {
  const info = device.deviceInformation ?? {}
  if (!device_connection_list(info).length) {
    /* A device with no connection is not in the config. */
    const at = findDevice(config, device.uuid, device.name)
    if (at < 0) return false
    config.devices.splice(at, 1)
    return true
  }
  const { warnings } = apply_device(config, {
    uuid: device.uuid,
    name: device.name,
    info,
    placement: device.placement,
  }, { connections: records, vocab: deps.vocab })
  for (const w of warnings) console.warn(w)
  for (const u of device_connection_list(info)) {
    const r = records.find(c => c.uuid === u)
    if (r) apply_connection(config, r, { connections: records })
  }
  return true
}

/**
 * Steps 3 and 4 for one device: apply its stored Device Information to
 * its node's config, and write the node's driver values.
 *
 * @param {object} deps
 * @param {string} uuid The device's UUID.
 * @returns {Promise<object|null>} The config written, or null.
 */
export async function saveDevice (deps, uuid) {
  const device = deps.devices.find(d => d.uuid === uuid)
  if (!device) throw new Error(`Device ${uuid} is not known`)
  const node = device.deviceInformation?.node
  if (!node) throw new Error(`Device ${device.name ?? uuid} has no node`)

  const written = await writeConfig(deps, node, (stored, records) => {
    const config = stored ?? emptyConfig()
    if (!applyOne(config, device, records, deps)) return null
    prune_connections(config)
    return config
  })
  if (written) await writeDriverValues(deps, node, written)
  return written
}

/**
 * Steps 3 and 4 for one connection that has changed: update its entry,
 * and the entries of the node's devices that list it, so paths follow a
 * change of driver. A connection no device lists is not in the config,
 * and nothing is written.
 *
 * @param {object} deps
 * @param {string} uuid The connection's UUID.
 * @returns {Promise<object|null>} The config written, or null.
 */
export async function saveConnection (deps, uuid) {
  const conn = deps.connections.find(c => c.uuid === uuid)
  if (!conn) throw new Error(`Connection ${uuid} is not known`)
  const node = conn.configuration?.edgeAgent
  if (!node) return null

  const written = await writeConfig(deps, node, (config, records) => {
    if (!config || !connection_entries(config).some(e => e.uuid === uuid)) return null
    apply_connection(config, records.find(r => r.uuid === uuid), { connections: records })
    for (const d of deps.devices)
      if (d.deviceInformation?.node === node
          && device_connection_list(d.deviceInformation).includes(uuid))
        applyOne(config, d, records, deps)
    prune_connections(config)
    return config
  })
  if (written) await writeDriverValues(deps, node, written)
  return written
}

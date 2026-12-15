/*
 * Copyright (c) University of Sheffield AMRC 2025.
 */

import {
  DEFAULT_PAYLOAD_FORMAT, UUIDs, driver_id, driver_values, drop_metric_paths,
  is_isa95_tag, isa95_vocabulary, merge_isa95_tags, render_isa95,
  set_connection_type, set_driver_ids, takes_metric_paths,
} from '@amrc-factoryplus/service-client'
import { useDeviceStore } from '@/store/useDeviceStore'
import { useConnectionStore } from '@/store/useConnectionStore'
import { useServiceClientStore } from '@/store/serviceClientStore.js'
import { useDriverStore } from '@/store/useDriverStore.js'
import { useISA95Store } from '@/store/useISA95Store.js'
import { useNodeStore } from '@/store/useNodeStore.js'
import { storeReady } from '@/store/useStoreReady.js'
import { sidecarsLeftOut } from '@/utils/hostPorts.js'
import { debug_log } from '@/lib/debug-log.js'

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
 * so its entry is the same as before devices could be disabled.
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

/* How many times to rebuild when someone else saved the config first. */
const SAVE_ATTEMPTS = 3

/**
 * Creates an array of tags from the origin map for the edge agent config
 * @param {Object} originMap - The origin map to create tags from
 * @returns {Array} - Array of tags
 */
function createTagsFromOriginMap(originMap) {
  const tags = []

  // Add Schema_UUID and Instance_UUID tags
  if (originMap.Schema_UUID) {
    tags.push({
      Name: 'Schema_UUID',
      type: 'UUID',
      method: 'GET',
      value: originMap.Schema_UUID,
      docs: 'A reference to the schema used for this object.',
      recordToDB: true
    })
  }

  if (originMap.Instance_UUID) {
    tags.push({
      Name: 'Instance_UUID',
      type: 'UUID',
      method: 'GET',
      value: originMap.Instance_UUID,
      docs: 'A reference to the instance of this object.',
      recordToDB: true
    })
  }

  // Process the rest of the origin map recursively
  processOriginMapObject(originMap, '', tags)

  return tags
}

/**
 * Recursively processes an object in the origin map to extract tags
 * @param {Object} obj - The object to process
 * @param {string} path - The current path in the object
 * @param {Array} tags - The array of tags to add to
 */
function processOriginMapObject(obj, path, tags) {
  if (!obj || typeof obj !== 'object') return

  // Process Schema_UUID and Instance_UUID for the current object level
  if (obj.Schema_UUID && path) {
    tags.push({
      Name: `${path}/Schema_UUID`,
      type: 'UUID',
      method: 'GET',
      value: obj.Schema_UUID,
      docs: 'A reference to the schema used for this object.',
      recordToDB: true
    })
  }

  if (obj.Instance_UUID && path) {
    tags.push({
      Name: `${path}/Instance_UUID`,
      type: 'UUID',
      method: 'GET',
      value: obj.Instance_UUID,
      docs: 'A reference to the instance of this object.',
      recordToDB: true
    })
  }

  // Process all other properties
  for (const key in obj) {
    // Skip Schema_UUID and Instance_UUID as we've already handled them above
    if (key === 'Schema_UUID' || key === 'Instance_UUID') continue

    const value = obj[key]
    const newPath = path ? `${path}/${key}` : key

    if (value && typeof value === 'object') {
      // Check if this is a metric (has Sparkplug_Type)
      if (value.Sparkplug_Type) {
        // This is a metric, add it to tags
        const tag = {
          Name: newPath,
          type: value.Sparkplug_Type,
          method: value.Method || 'GET',
          recordToDB: value.Record_To_Historian || false
        }

        // Add optional properties if they exist
        if (value.Address) tag.address = value.Address
        if (value.Path) tag.path = value.Path
        if (value.Value !== undefined) tag.value = value.Value
        if (value.Eng_Unit) tag.engUnit = value.Eng_Unit
        if (value.Eng_Low !== undefined) tag.engLow = value.Eng_Low
        if (value.Eng_High !== undefined) tag.engHigh = value.Eng_High
        if (value.Deadband !== undefined) tag.deadBand = value.Deadband
        if (value.Tooltip) tag.tooltip = value.Tooltip
        if (value.Documentation) tag.docs = value.Documentation

        tags.push(tag)

        // Add Schema_UUID for this value if it exists
        if (value.Schema_UUID) {
          tags.push({
            Name: `${newPath}/Schema_UUID`,
            type: 'UUID',
            method: 'GET',
            value: value.Schema_UUID,
            docs: 'A reference to the schema used for this object.',
            recordToDB: true
          })
        }

        // Add Instance_UUID for this value if it exists
        if (value.Instance_UUID) {
          tags.push({
            Name: `${newPath}/Instance_UUID`,
            type: 'UUID',
            method: 'GET',
            value: value.Instance_UUID,
            docs: 'A reference to the instance of this object.',
            recordToDB: true
          })
        }
      } else {
        // This is an object, process it recursively
        processOriginMapObject(value, newPath, tags)
      }
    }
  }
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
 * @param {Array} deviceConnections - The connections of the Edge Agent config, with their driver ids set
 * @param {Array} connections - The connection store entries
 * @param {Object} [opts]
 * @param {string} [opts.agent] - The Edge Agent's (node's) UUID
 * @param {Object} [opts.current] - The Deployment's `values.drivers` now
 * @param {Array} [opts.nodes] - The node store entries
 * @returns {Object} - The driver map
 */
export function deploymentDrivers (deviceConnections, connections, { agent, current = {}, nodes = [] } = {}) {
  const sidecars = []
  for (const deviceConn of deviceConnections) {
    // The s-s migration will have given every deviceConnection a uuid
    const connection = connections.find(conn => conn.uuid === deviceConn.uuid)
    if (!connection) {
      debug_log('No matching connection found for device connection:', deviceConn.name)
      continue
    }

    // Split drivers get a sidecar; internal drivers get nothing
    const values = driver_values(connection.configuration, connection.configuration?.driver)
    if (!values) continue

    const id = driver_id(deviceConn)
    sidecars.push({
      id, values,
      uuid: deviceConn.uuid,
      name: deviceConn.name,
      ports: values.hostPorts ?? [],
      /* Keyed by its name if its id changed since the last save. */
      has: Object.hasOwn(current, id) || Object.hasOwn(current, deviceConn.name),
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
 * Updates the Edge Agent Deployment configuration for a node to include external drivers
 *
 * @param {string} nodeUuid - UUID of the node
 * @param {Array} connections - Array of connection objects from the connection store
 * @param {Array} deviceConnections - Array of device connection configurations from the Edge Agent config
 * @returns {Promise<void>}
 */
async function updateEdgeAgentDeployment(nodeUuid, deviceConnections) {
  // Get the stores
  const connectionStore = useConnectionStore()
  const nodeStore = useNodeStore()
  const serviceClientStore = useServiceClientStore()
  const serviceClient = serviceClientStore.client

  // The store should already be refreshed by the parent function, but let's make sure
  if (!connectionStore.ready) {
    debug_log('Driver store not ready, waiting...')
    await storeReady(connectionStore)
  }
  try {

    // Get the current Edge Agent Deployment configuration
    /* XXX bmz: This is incorrect. If we are generating this then we
     * should do so from our source information and not look at what's
     * there already. */
    const [deployment, etag] = await serviceClient.ConfigDB.get_config_with_etag(UUIDs.App.EdgeAgentDeployment, nodeUuid) || [{}, null]

    if (!deployment) {
      console.error('Edge Agent Deployment configuration not found for node:', nodeUuid)
      return
    }

    // Initialize the values.drivers object if it doesn't exist
    if (!deployment.values) {
      deployment.values = {}
    }
    if (!deployment.values.drivers) {
      deployment.values.drivers = {}
    }

    debug_log('Updating edge agent deployment for node:', nodeUuid)
    const driverMap = deploymentDrivers(deviceConnections, connectionStore.data, {
      agent: nodeUuid,
      current: deployment.values.drivers,
      nodes: nodeStore.data ?? [],
    })

    /* XXX bmz: Here we need a source for EA-level values. */

    // Update the deployment configuration with the driver map
    debug_log('Final driver map:', driverMap)
    deployment.values.drivers = driverMap

    // Log the final deployment configuration
    debug_log('Final deployment configuration:', JSON.stringify(deployment, null, 2))

    // Update the Edge Agent Deployment configuration in the ConfigDB
    await serviceClient.ConfigDB.put_config(UUIDs.App.EdgeAgentDeployment, nodeUuid, deployment)
  } catch (error) {
    console.error('Error updating Edge Agent Deployment configuration:', error)
    // Don't fail the whole operation if this part fails
  }
}

/**
 * Updates the Edge Agent configuration for a device when its connection changes
 * or when its origin map is updated.
 *
 * @param {Object} options - Configuration options
 * @param {string} options.deviceId - UUID of the device (required if connectionId not provided)
 * @param {string} options.connectionId - UUID of the connection (required if deviceId not provided)
 * @returns {Promise<void>}
 */
export async function updateEdgeAgentConfig(opts) {
  /* The config is saved with If-Match on the ETag it was built from.
   * If someone else (the placement watcher, another browser) saved it
   * in between, build it again from fresh data. */
  for (let attempt = 1; attempt <= SAVE_ATTEMPTS; attempt++) {
    try {
      return await buildEdgeAgentConfig(opts)
    } catch (err) {
      if (err?.status !== 412) throw err
      debug_log('Edge Agent config changed while it was built; rebuilding')
    }
  }
  console.error('Edge Agent config kept changing; not saved')
}

async function buildEdgeAgentConfig({
  deviceId = null,
  connectionId = null
}) {
  // Get the stores
  const deviceStore = useDeviceStore()
  const connectionStore = useConnectionStore()
  const driverStore = useDriverStore()
  const isa95Store = useISA95Store()
  const serviceClientStore = useServiceClientStore()
  const serviceClient = serviceClientStore.client

  // Make sure at least one of deviceId or connectionId is provided
  if (!deviceId && !connectionId) {
    console.error('Either deviceId or connectionId must be provided')
    return
  }

  // Refresh all stores to ensure we have the latest data
  debug_log('Refreshing stores before updating edge agent config')

  // Synchronise all stores
  await Promise.all(
    [deviceStore, connectionStore, driverStore]
      .map(s => s.synchronise()))

  /* The vocabulary, to render placements. */
  await isa95Store.start()
  await storeReady(isa95Store)
  const vocab = isa95_vocabulary(isa95Store.data)

  debug_log('All stores refreshed')
  try {
    // If we have a connectionId, get all devices using this connection
    // If we have a deviceId, just get that device
    let devices = []
    let connections = []

    if (connectionId) {
      connections = connectionStore.data.filter(c => c.uuid == connectionId)
      // Find all devices using this connection
      devices = deviceStore.data.filter(d => d.deviceInformation?.connection === connectionId)
    } else {
      devices = deviceStore.data.filter(d => d.uuid === deviceId)
      if (!devices.length) {
        console.error('Device not found:', deviceId)
        return
      }

      connections = connectionStore.data.filter(c =>
        c.uuid === devices[0].deviceInformation?.connection)
    }

    debug_log('Devices:', devices)
    debug_log('Connections:', connections)

    // If we don't have any devices or connections, return. A new
    // connection has no devices yet, so this is normal, not an error.
    if (devices.length === 0 || connections.length === 0) {
      debug_log('No devices or connections found')
      return
    }

    /* XXX bmz: The structure here is inside-out. We have a complete
     * list of origin maps and connection configs; we can generate the
     * EA configs completely from these. We should not be using the
     * existing config at all, instead we should just rebuild the whole
     * thing from scratch using the information we have. This would
     * avoid all the fragile logic searching for matching parts of the
     * existing config and would ensure that configs are properly
     * updated when the code here changes.
     *
     * Also: this should not be in the frontend. The frontend should
     * just update the source entries and then a backend service should
     * pick those changes up and generate the Edge Agent configs.
     */

    // Get the node UUID from the first device
    const nodeUuid = devices[0].deviceInformation?.node
    if (!nodeUuid) {
      console.error('Node UUID not found for device')
      return
    }

    // Get the current edge agent config
    /* Revalidate: the ETag must be the current one for If-Match. */
    const [edgeAgentConfig, etag] = await serviceClient.ConfigDB.get_config_with_etag(
      UUIDs.App.EdgeAgentConfig, nodeUuid, { cache: 'no-cache' }) || [{}, null]

    // Create a new config if none exists
    const config = edgeAgentConfig || {
      '$schema': 'https://raw.githubusercontent.com/AMRC-FactoryPlus/schemas/main/Edge_Agent_Config.json',
      'sparkplug': {
        'asyncPubMode': true
      },
      'deviceConnections': []
    }

    // Process each connection
    for (const connection of connections) {
      const connectionConfiguration = connection?.configuration
      if (!connectionConfiguration) continue

      debug_log('Processing connection:', connection.name)
      debug_log('Connection configuration:', connectionConfiguration)

      // Find the connection in the config
      let connectionIndex = -1
      let connectionConfig = null

      // We can search by UUID; service-setup will have updated all EA
      // configs to have this uuid property.
      if (config.deviceConnections) {
        connectionIndex = config.deviceConnections.findIndex(conn =>
          conn.uuid == connection.uuid);
      }

      if (connectionIndex >= 0) {
        debug_log('Found existing connection in edge agent config at index:', connectionIndex)
        connectionConfig = applyConnection(config.deviceConnections[connectionIndex], connection)
      }

      // If connection doesn't exist, create it
      if (connectionIndex < 0) {
        connectionConfig = applyConnection(null, connection)

        // Add the new connection to the config
        if (!config.deviceConnections) {
          config.deviceConnections = []
        }
        config.deviceConnections.push(connectionConfig)
        connectionIndex = config.deviceConnections.length - 1
      }

      // Process each device for this connection
      const devicesForThisConnection = devices.filter(d => d.deviceInformation?.connection === connection.uuid)

      for (const device of devicesForThisConnection) {
        // Find if this device already exists in the connection
        const deviceIdValue = device.name

        let deviceIndex = -1

        if (connectionConfig.devices) {
          // First, check if this device exists in any other connection and remove it
          for (let i = 0; i < config.deviceConnections.length; i++) {
            if (i !== connectionIndex && config.deviceConnections[i].devices) {
              const oldDeviceIndex = config.deviceConnections[i].devices.findIndex(dev => dev.deviceId === deviceIdValue)
              if (oldDeviceIndex >= 0) {
                // Remove the device from the old connection
                config.deviceConnections[i].devices.splice(oldDeviceIndex, 1)
              }
            }
          }

          // Now check if the device exists in the current connection
          deviceIndex = connectionConfig.devices.findIndex(dev => dev.deviceId === deviceIdValue)
        }

        // Get the device's origin map
        const deviceOriginMap = device.deviceInformation.originMap

        // Create tags from the origin map if provided
        let tags = []

        // If the device has an origin map, create tags from it
        if (deviceOriginMap) {
          // Create tags from the origin map
          tags = createTagsFromOriginMap(deviceOriginMap)
        }
        // If the device has an existing configuration, preserve its tags
        else if (deviceIndex >= 0 && connectionConfig.devices[deviceIndex].tags) {
          // Preserve existing tags
          tags = connectionConfig.devices[deviceIndex].tags
        }
        // Fallback to a basic tag with schema UUID if available
        else if (device.deviceInformation.schema) {
          // Create a basic tag with the schema UUID
          tags = [{
            Name: 'Schema_UUID',
            type: 'UUID',
            method: 'GET',
            value: device.deviceInformation.schema,
            docs: 'A reference to the schema used for this object.',
            recordToDB: true
          }]
        }

        /* The hierarchy comes from the placement, never the origin map. */
        tags = applyPlacement(tags, device, vocab,
          deviceIndex >= 0 ? connectionConfig.devices[deviceIndex].tags : null)

        // Create or update the device in the connection
        const deviceConfig = {
          deviceId: deviceIdValue,
          deviceType: deviceOriginMap?.Schema_UUID || device.deviceInformation.schema,
          templates: [],
          tags: tags,
          pubInterval: device.pub_interval || 0,
          payloadFormat: devicePayloadFormat(connectionConfiguration),
          /* Device-level historian override: false suppresses
           * recording for every metric on this device. */
          recordToHistorian: device.deviceInformation.recordToHistorian !== false,
        }
        applyEnabled(deviceConfig, device)

        if (deviceIndex >= 0) {
          // Update existing device
          connectionConfig.devices[deviceIndex] = deviceConfig
        } else {
          // Add new device
          if (!connectionConfig.devices) {
            connectionConfig.devices = []
          }
          connectionConfig.devices.push(deviceConfig)
        }
      }

      applyMetricPaths(connectionConfig, connection)
    }

    // Clean up any connections that no longer have devices
    if (config.deviceConnections) {
      // Filter out connections with no devices
      config.deviceConnections = config.deviceConnections.filter(conn => {
        return conn.devices && conn.devices.length > 0
      })
    }

    /* A split driver that runs as a sidecar and whose connection name
     * can't be its id (it has a dot, say) gets a driverId, the same one
     * every time. One with no container keeps its name. */
    set_driver_ids(config.deviceConnections, entryDriverDef(connectionStore.data))

    // Log the final config before saving
    debug_log('Final edge agent config to be saved:', JSON.stringify(config, null, 2))

    // Update the edge agent config in the ConfigDB, only if nobody
    // else has saved it since we read it.
    await serviceClient.ConfigDB.put_config(UUIDs.App.EdgeAgentConfig, nodeUuid, config,
      etag ? { etag } : undefined)

    // Update the Edge Agent Deployment configuration for external drivers
    await updateEdgeAgentDeployment(nodeUuid, config.deviceConnections)
  } catch (configErr) {
    /* Stale ETag: the caller builds the config again. */
    if (configErr?.status === 412) throw configErr
    console.error('Error updating edge agent config:', configErr)
  }
}

/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* Whether an edge cluster is still reporting, and what that means for
 * its hosts.
 *
 * Each host's `ready` is the Kubernetes Ready condition, which the
 * cluster's edge-sync writes to ConfigDB. If the whole cluster stops
 * (a single-node gateway losing power, say) nothing is left to write
 * the change, so `ready` stays at its last value. Each edge cluster
 * also runs a monitor, a Sparkplug Node called Monitor in the
 * cluster's group, which sets an MQTT last will. When the cluster goes
 * the broker publishes its death and the Directory marks it offline.
 * So the monitor says whether the hosts' `ready` is current. */

import { UUIDs } from '@amrc-factoryplus/service-client'

const MONITOR = 'Monitor'

/**
 * Find the UUID of a cluster's monitor, or null if it has none (it was
 * never set up, or it has been deleted).
 */
export async function cluster_monitor (client, cluster) {
  const cdb = client.ConfigDB
  const addr = await cdb.get_config(UUIDs.App.SparkplugAddress, cluster)
    .catch(() => null)
  if (!addr?.group_id || addr.node_id) return null
  const uuids = await cdb.search({
    app: UUIDs.App.SparkplugAddress,
    query: { group_id: addr.group_id, node_id: MONITOR },
  }).catch(() => null)
  return Array.isArray(uuids) && uuids.length === 1 ? uuids[0] : null
}

/**
 * Whether a cluster's monitor is online, from the Directory: true,
 * false, or null if the Directory doesn't know the monitor or can't be
 * asked.
 *
 * The Directory's last_change is not used. When a cluster drops off,
 * the Directory takes the time from the monitor's death message, which
 * is its MQTT will and so carries the time the monitor connected, not
 * the time it stopped.
 */
export async function monitor_online (client, monitor) {
  if (!monitor) return null
  try {
    const [st, info] = await client.Directory.fetch({
      url: `v1/device/${monitor}`,
      cache: 'reload',
    })
    return st === 200 && typeof info?.online === 'boolean' ? info.online : null
  }
  catch {
    return null
  }
}

/**
 * The status to show for a host: 'online', 'offline' or 'unknown'.
 * With no cluster state (no monitor, or the Directory can't be asked)
 * we have only `ready` to go on, as before.
 */
export function host_status (host, online) {
  if (online === false) return 'unknown'
  return host?.ready ? 'online' : 'offline'
}

export const HOST_STATUS = {
  online:   { label: 'Online',  colour: 'bg-green-600' },
  offline:  { label: 'Offline', colour: 'bg-red-600' },
  unknown:  { label: 'Unknown', colour: 'bg-gray-400' },
}

/** Shown on the cluster page while the cluster is not reporting. */
export const STOPPED_MESSAGE =
  'This cluster has stopped reporting, so the status of its hosts is unknown.'

/** A cluster's status in a few words, for its side panel. */
export function cluster_status_text (online) {
  if (online == null) return null
  return online ? 'Reporting' : 'Stopped reporting'
}

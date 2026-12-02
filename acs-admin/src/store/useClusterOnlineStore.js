/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { defineStore } from 'pinia'

import { useServiceClientStore } from '@store/serviceClientStore.js'
import { serviceClientReady } from '@store/useServiceClientReady.js'
import { cluster_monitor, monitor_online } from '@/lib/cluster-online.js'

/* How often to ask the Directory again. The broker publishes a
 * cluster's death within a minute or so of losing it. */
const POLL_MS = 30 * 1000

/* Whether each edge cluster is reporting, from its monitor's Sparkplug
 * session. A component calls `start()` when it appears and `stop()`
 * when it goes, and `track(uuids)` with the clusters it shows. */
export const useClusterOnlineStore = defineStore('cluster-online', {
  state: () => ({
    /* cluster uuid -> true, false, or null if unknown */
    state: {},
    /* cluster uuid -> monitor uuid, or null if it has none */
    monitors: {},
    clusters: [],
    users: 0,
    timer: null,
  }),

  actions: {
    start () {
      this.users++
      if (!this.timer)
        this.timer = setInterval(() => this.refresh(), POLL_MS)
    },

    async track (uuids) {
      const add = uuids.filter(u => u && !this.clusters.includes(u))
      if (!add.length) return
      this.clusters = [...this.clusters, ...add]
      await this.refresh()
    },

    stop () {
      this.users = Math.max(0, this.users - 1)
      if (this.users > 0) return
      clearInterval(this.timer)
      this.timer = null
      this.clusters = []
    },

    async refresh () {
      await serviceClientReady()
      const client = useServiceClientStore().client
      for (const cluster of this.clusters) {
        /* A monitor that is not found yet may appear once the cluster
         * is set up, so only remember one we have found. */
        if (!this.monitors[cluster]) {
          const monitor = await cluster_monitor(client, cluster)
          if (monitor) this.monitors[cluster] = monitor
        }
        const online = await monitor_online(client, this.monitors[cluster])
        if (this.state[cluster] !== online) this.state[cluster] = online
      }
    },
  },
})

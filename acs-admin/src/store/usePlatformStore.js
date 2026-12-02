/*
 * ACS Admin
 * The edge cluster platform estate from the Cluster Manager
 * Copyright 2026 University of Sheffield
 *
 * The Platform Manager page and the menu's blocked count both read
 * GET v1/platform. Each asks with watch(id, every) and stops with
 * unwatch(id), and the store asks the Cluster Manager as often as the
 * most eager of them wants.
 */

import { defineStore } from 'pinia'

import { useServiceClientStore } from '@store/serviceClientStore.js'
import { get_estate } from '@/lib/platform-manager/api.js'
import { blocked_count } from '@/lib/platform-manager/model.js'

let timer = null
let last = 0

export const usePlatformStore = defineStore('platform', {
  state: () => ({
    /* {pin, release, central, clusters}, or null before the first answer. */
    estate: null,
    /* Whether the last ask failed. */
    failed: false,
    watchers: {},
  }),

  getters: {
    loading: s => s.estate === null && !s.failed,
    blocked: s => blocked_count(s.estate?.clusters),
  },

  actions: {
    async load () {
      const client = useServiceClientStore().client
      if (!client?.Fetch) return false
      last = Date.now()
      const estate = await get_estate(client)
      this.failed = estate === null
      if (estate) this.estate = estate
      return true
    },

    /* Ask again after the shortest interval anyone wants, sooner if
     * the last answer is older than that. */
    schedule () {
      clearTimeout(timer)
      timer = null
      const every = Math.min(...Object.values(this.watchers))
      if (!Number.isFinite(every)) return
      const wait = Math.max(0, last + every - Date.now())
      timer = setTimeout(async () => {
        /* Before the service client is ready, try again shortly. */
        const asked = await this.load()
        if (!asked) last = Date.now() - every + 1000
        this.schedule()
      }, wait)
    },

    watch (id, every) {
      this.watchers = { ...this.watchers, [id]: every }
      this.schedule()
    },

    unwatch (id) {
      const { [id]: _, ...rest } = this.watchers
      this.watchers = rest
      this.schedule()
    },
  },
})

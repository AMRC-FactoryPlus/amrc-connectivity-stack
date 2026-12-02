/*
 * ACS Admin
 * One edge cluster's platform, asked for every 10 seconds
 * Copyright 2026 University of Sheffield
 */

import { onUnmounted, ref, watch } from 'vue'

import { get_cluster_platform } from '@/lib/platform-manager/api.js'

const POLL = 10000

/**
 * Follow GET v1/cluster/:c/platform for the cluster `uuid()` names,
 * with the client `client()` returns. Returns refs: platform
 * ({settings, state, manage} or null), failed (the Cluster Manager
 * didn't answer), refused (this person may not see it), and reload().
 */
export function useClusterPlatform (uuid, client) {
  const platform = ref(null)
  const failed = ref(false)
  const refused = ref(false)
  let timer = null

  async function reload () {
    const cluster = uuid()
    const c = client()
    if (!cluster || !c?.Fetch) return
    const p = await get_cluster_platform(c, cluster)
    /* The page may have moved on to another cluster meanwhile. */
    if (uuid() !== cluster) return
    refused.value = p?.refused === true
    failed.value = p === null
    if (p && !p.refused) platform.value = p
  }

  function poll () {
    clearTimeout(timer)
    timer = setTimeout(async () => {
      await reload()
      poll()
    }, POLL)
  }

  watch(() => [uuid(), client()], async () => {
    platform.value = null
    failed.value = false
    refused.value = false
    await reload()
    poll()
  }, { immediate: true })

  onUnmounted(() => clearTimeout(timer))

  return { platform, failed, refused, reload }
}

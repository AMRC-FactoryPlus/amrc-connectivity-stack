/*
 * ACS Admin
 * Approve, hold, resume and save on one edge cluster, with toasts
 * Copyright 2026 University of Sheffield
 */

import { toast } from 'vue-sonner'

import { useServiceClientStore } from '@store/serviceClientStore.js'
import {
  approve_step, hold_cluster, put_settings, resume_cluster,
} from '@/lib/platform-manager/api.js'

/**
 * The changes a person can make to a cluster's platform. Each resolves
 * true when the Cluster Manager took it and false when it didn't, and
 * shows a toast either way. `after` runs after a change is taken, to
 * ask for the new state.
 */
export function usePlatformActions (after = async () => {}) {
  const client = () => useServiceClientStore().client

  async function run (change, done) {
    try {
      await change()
    }
    catch (e) {
      toast.error(e.message)
      return false
    }
    toast.success(done)
    await after()
    return true
  }

  return {
    approve: (cluster, step) => run(
      () => approve_step(client(), cluster.uuid, step.id),
      `Approved. The step on ${cluster.name} starts when its window is open.`),
    hold: (cluster, reason) => run(
      () => hold_cluster(client(), cluster.uuid, reason),
      `Held ${cluster.name}. No new step starts until someone resumes it.`),
    resume: cluster => run(
      () => resume_cluster(client(), cluster.uuid),
      `Resumed ${cluster.name}. Steps carry on from where they stopped.`),
    save: (cluster, settings) => run(
      () => put_settings(client(), cluster.uuid, settings),
      `Saved the platform settings for ${cluster.name}.`),
  }
}

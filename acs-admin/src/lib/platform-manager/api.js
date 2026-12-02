/*
 * ACS Admin
 * Talking to the Cluster Manager about the edge cluster platform
 * Copyright 2026 University of Sheffield
 *
 * Every read and write goes through the Cluster Manager, which shows
 * each person only the clusters they may see and checks Manage edge
 * cluster platform on every change. Nothing here reads ConfigDB, so a
 * refused read can't leave a page loading for ever.
 */

import { UUIDs } from '@amrc-factoryplus/service-client'

async function ask (client, url, opts = {}) {
  return client.Fetch.fetch({
    service: UUIDs.Service.Clusters,
    url,
    cache: 'no-store',
    ...opts,
  })
}

/** The whole estate, `{pin, release, central, clusters}`, or null if
 * the Cluster Manager can't be asked. */
export async function get_estate (client) {
  try {
    const res = await ask(client, 'v1/platform')
    if (res?.status !== 200) return null
    const body = await res.json()
    return body && Array.isArray(body.clusters) ? body : null
  }
  catch {
    return null
  }
}

/** One cluster's `{settings, state, manage}`. Returns null if the
 * Cluster Manager can't be asked, or `{refused: true}` if it says this
 * person may not see the cluster's platform. */
export async function get_cluster_platform (client, cluster) {
  if (!cluster) return null
  try {
    const res = await ask(client, `v1/cluster/${cluster}/platform`)
    if (res?.status === 403 || res?.status === 404) return { refused: true }
    if (res?.status !== 200) return null
    return await res.json()
  }
  catch {
    return null
  }
}

/* A change to one cluster. Rejects with a message for a person. */
async function write (client, url, method, body, what) {
  let res
  try {
    res = await ask(client, url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }
  catch {
    throw new Error("Couldn't reach the Cluster Manager.")
  }
  const status = res?.status
  if (status >= 200 && status < 300) return
  if (status === 403) throw new Error(`You can't ${what} on this cluster. It needs the Manage platform permission.`)
  if (status === 409) throw new Error(`The cluster has moved on, so the Cluster Manager didn't ${what}. The page shows where it is now.`)
  if (status === 422 || status === 400) throw new Error(`The Cluster Manager refused to ${what}.`)
  throw new Error(`The Cluster Manager couldn't ${what} (${status}).`)
}

/** Replace a cluster's mode, ring and window. */
export const put_settings = (client, cluster, settings) =>
  write(client, `v1/cluster/${cluster}/platform`, 'PUT', settings, 'save the settings')

/** Hold a cluster, with a reason. */
export const hold_cluster = (client, cluster, reason) =>
  write(client, `v1/cluster/${cluster}/platform/hold`, 'POST', { reason }, 'hold the cluster')

/** Clear a hold, and a failed step. */
export const resume_cluster = (client, cluster) =>
  write(client, `v1/cluster/${cluster}/platform/resume`, 'POST', {}, 'resume the cluster')

/** Approve the step waiting for approval. */
export const approve_step = (client, cluster, step) =>
  write(client, `v1/cluster/${cluster}/platform/approve`, 'POST', { step }, 'approve the step')

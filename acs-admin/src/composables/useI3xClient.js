/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { UUIDs } from '@amrc-factoryplus/service-client'
import { useServiceClientStore } from '@store/serviceClientStore.js'
import { openI3xStream } from '@composables/useI3xSSE.js'

async function fetch_body (client, opts) {
  const res = await client.Fetch.fetch({
    service: UUIDs.Service.i3x,
    ...opts,
  })
  if (!res.ok) {
    let body = null
    try { body = await res.json() } catch { /* not JSON */ }
    throw new Error(body?.responseDetail?.detail || `i3X request failed: ${res.status}`)
  }
  return { status: res.status, body: await res.json() }
}

async function request (client, opts) {
  const { body } = await fetch_body(client, opts)
  if (body.success === false) {
    throw new Error(body.responseDetail?.detail || 'i3X request failed')
  }
  return body.result
}

// Bulk endpoints answer with one { success, elementId, result |
// responseDetail } per id, and `success: false` at the top when any id
// failed. `responseDetail` is { title, status, detail }. Return the
// per-id results, with the HTTP status, and leave the caller to handle
// the failures.
async function bulk (client, url, body) {
  const res = await fetch_body(client, {
    url,
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
  return { status: res.status, results: res.body.results ?? [], detail: res.body.responseDetail ?? null }
}

// i3X 1.0 reads objects, values, history and relationships in bulk
// only. For a call about one object, send the one id and take its
// result; a failed item throws, as a failed request does.
async function one (client, url, body) {
  const { status, results } = await bulk(client, url, body)
  const item = results[0]
  if (!item?.success) {
    throw new Error(item?.responseDetail?.detail || 'i3X request failed')
  }
  return { status, result: item.result }
}

/**
 * Sort the per-id results of a subscription register into the ids that
 * registered, the ids i3X does not show this principal (404: no access,
 * or not served) and the ids that failed for another reason. An id with
 * no result counts as failed.
 *
 * @param results  [{ success, elementId, responseDetail: { status } }]
 * @param ids      the ids that were sent, if known
 * @returns { ok, missing, failed }, each an array of ids
 */
export function register_outcome (results, ids = null) {
  const ok = [], missing = [], failed = []
  const seen = new Set()
  for (const r of results ?? []) {
    if (r?.elementId == null || seen.has(r.elementId)) continue
    seen.add(r.elementId)
    if (r.success) ok.push(r.elementId)
    else if (r.responseDetail?.status === 404) missing.push(r.elementId)
    else failed.push(r.elementId)
  }
  for (const id of ids ?? []) if (!seen.has(id)) failed.push(id)
  return { ok, missing, failed }
}

// The i3X relationship types. A level of the ISA-95 hierarchy
// HasChildren; a device, and each branch inside it, HasComponent.
export const REL = {
  HasParent: 'HasParent',
  HasChildren: 'HasChildren',
  HasComponent: 'HasComponent',
  ComponentOf: 'ComponentOf',
}

// i3X answers a related lookup with edges: { sourceRelationship,
// object }. The pages work with the objects, so hand those back, each
// with the relationship that leads to it.
export function objects_of (edges) {
  return (edges ?? []).map(e => ({ ...e.object, sourceRelationship: e.sourceRelationship }))
}

// The objects directly under another in the tree, whichever of the two
// downward relationships leads to them.
export function children_of (objects) {
  return objects.filter(o =>
    o.sourceRelationship === REL.HasChildren || o.sourceRelationship === REL.HasComponent)
}

// What a server says it will send in one history read, per client:
// read from /info once. An older i3X says nothing and never cuts.
const history_limits = new WeakMap()

/** { maxValues, maxRangeMs } from an i3X /info answer; null where unset. */
export function limits_of (info) {
  const q = info?.capabilities?.query ?? {}
  const num = v => Number.isFinite(v) && v > 0 ? v : null
  return { maxValues: num(q.historyMaxValues), maxRangeMs: num(q.historyMaxRangeMs) }
}

function get (client, url, query) {
  return request(client, { url, method: 'GET', query })
}

function post (client, url, body) {
  return request(client, {
    url,
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
}

export function useI3xClient () {
  // Lazy: the service-client may not be initialised at composable
  // construction time (e.g. composable read in a setup() that runs
  // before login). Resolve on each call.
  const store = useServiceClientStore()
  const c = () => {
    if (!store.client) {
      throw new Error('Service client not ready — log in first')
    }
    return store.client
  }

  return {
    async getInfo () {
      const { body } = await fetch_body(c(), { url: 'v1/info', method: 'GET' })
      return body?.result
    },

    getObjects (params = {}) {
      const query = {}
      if (params.root != null) query.root = String(params.root)
      if (params.typeElementId) query.typeElementId = params.typeElementId
      if (params.includeMetadata) query.includeMetadata = 'true'
      return get(c(), 'v1/objects', query)
    },

    // Every object type: the ConfigDB schemas, and the types i3X makes
    // up for levels and for data points.
    getObjectTypes () {
      return get(c(), 'v1/objecttypes')
    },

    // One object with its metadata: its type's namespace and the ids
    // it is related to, by relationship.
    async getObjectMetadata (elementId) {
      const { results } = await bulk(c(), 'v1/objects/list', { elementIds: [elementId], includeMetadata: true })
      return results[0]?.success ? results[0].result?.metadata ?? null : null
    },

    getObject (elementId) {
      return one(c(), 'v1/objects/list', { elementIds: [elementId] }).then(r => r.result)
    },

    // The objects related to one object, each with the
    // `sourceRelationship` that leads to it from `elementId`.
    getRelated (elementId, relationshipType) {
      const body = { elementIds: [elementId] }
      if (relationshipType) body.relationshipType = relationshipType
      return one(c(), 'v1/objects/related', body).then(r => objects_of(r.result))
    },

    // As getRelated for many objects: the per-id results, each
    // `result` an array of objects.
    getRelatedBulk (elementIds, relationshipType) {
      const body = { elementIds }
      if (relationshipType) body.relationshipType = relationshipType
      return bulk(c(), 'v1/objects/related', body).then(r =>
        r.results.map(item => item.success ? { ...item, result: objects_of(item.result) } : item))
    },

    // The objects directly under one object in the tree.
    getChildren (elementId) {
      return this.getRelated(elementId).then(children_of)
    },

    // As getChildren for many objects, as per-id results.
    getChildrenBulk (elementIds) {
      return this.getRelatedBulk(elementIds).then(results =>
        results.map(item => item.success ? { ...item, result: children_of(item.result) } : item))
    },

    // An object with no data answers with a null value of quality
    // GoodNoData, not with an error.
    getValue (elementId) {
      return one(c(), 'v1/objects/value', { elementIds: [elementId] }).then(r => r.result)
    },

    // `partial` is set when the server's maxDepthCap cut maxDepth short
    // (HTTP 206): leaves below the cap are then missing from the answer.
    async getValueBulk (elementIds, maxDepth) {
      const body = { elementIds }
      if (maxDepth != null) body.maxDepth = maxDepth
      const { status, results } = await bulk(c(), 'v1/objects/value', body)
      return { results, partial: status === 206 }
    },

    getHistory (elementId, startTime, endTime) {
      return one(c(), 'v1/objects/history', { elementIds: [elementId], startTime, endTime })
        .then(r => r.result)
    },

    // `partial` is set when the server cut an id's values short (HTTP
    // 206): it sends each id's earliest values in the range, up to its
    // limit (historyLimits), and the rest needs another read.
    async getHistoryBulk (params) {
      const { status, results, detail } = await bulk(c(), 'v1/objects/history', params)
      return { results, partial: status === 206, detail }
    },

    // The most values, and the longest range, one history read may
    // cover, from /info once per client. Null where there is no limit.
    historyLimits () {
      const client = c()
      let p = history_limits.get(client)
      if (!p) {
        p = this.getInfo().then(limits_of, err => {
          history_limits.delete(client)
          console.warn('i3X: server limits did not load', err)
          return limits_of(null)
        })
        history_limits.set(client, p)
      }
      return p
    },

    createSubscription (clientId, displayName) {
      return post(c(), 'v1/subscriptions', { clientId, displayName })
    },

    deleteSubscription (clientId, subscriptionIds) {
      return post(c(), 'v1/subscriptions/delete', { clientId, subscriptionIds })
    },

    // Throws when any id fails, so register one id at a time when
    // the failing id matters; registerEach reports each id instead.
    registerItems (clientId, subscriptionId, elementIds, maxDepth) {
      const body = { clientId, subscriptionId, elementIds }
      if (maxDepth != null) body.maxDepth = maxDepth
      return post(c(), 'v1/subscriptions/register', body)
    },

    unregisterItems (clientId, subscriptionId, elementIds) {
      return post(c(), 'v1/subscriptions/unregister',
        { clientId, subscriptionId, elementIds })
    },

    // As registerItems, but returns the per-id results instead of
    // throwing when some ids fail: one unknown id must not stop the
    // others. Sort them with register_outcome.
    registerEach (clientId, subscriptionId, elementIds, maxDepth) {
      const body = { clientId, subscriptionId, elementIds }
      if (maxDepth != null) body.maxDepth = maxDepth
      return bulk(c(), 'v1/subscriptions/register', body).then(r => r.results)
    },

    unregisterEach (clientId, subscriptionId, elementIds) {
      return bulk(c(), 'v1/subscriptions/unregister',
        { clientId, subscriptionId, elementIds }).then(r => r.results)
    },

    syncSubscription (clientId, subscriptionId, lastSequenceNumber) {
      const body = { clientId, subscriptionId }
      if (lastSequenceNumber != null) body.lastSequenceNumber = lastSequenceNumber
      return post(c(), 'v1/subscriptions/sync', body)
    },

    /**
     * Resolve the i3X service base URL (including `/v1`) via Directory.
     * Async because Directory lookup may hit the network on first call.
     * SSE streams need this — fetchEventSource takes an absolute URL and
     * can't go through the service-client's Fetch wrapper.
     */
    async getBaseUrl () {
      const url = await c().service_url(UUIDs.Service.i3x)
      return new URL('v1', url).toString().replace(/\/$/, '')
    },

    /**
     * Open an authenticated SSE stream against i3X's subscriptions/stream
     * endpoint. Resolves the service URL and a Bearer token via the
     * service-client (same path Fetch.fetch uses), then opens an SSE
     * connection with the token in the Authorization header.
     *
     * Returns a controller with .close(). If the token expires mid-
     * stream, fetchEventSource's auto-reconnect will fail; the caller
     * should treat that as a signal to re-open the stream from scratch.
     */
    async streamSubscription (clientId, subscriptionId, onMessage, onClose, opts = {}) {
      const client = c()
      const serviceUrl = await client.service_url(UUIDs.Service.i3x)
      const token = await client.Fetch.service_token(serviceUrl)
      const baseUrl = new URL('v1', serviceUrl).toString().replace(/\/$/, '')
      return openI3xStream(
        baseUrl,
        { Authorization: `Bearer ${token}` },
        clientId,
        subscriptionId,
        onMessage,
        onClose,
        opts,
      )
    },
  }
}

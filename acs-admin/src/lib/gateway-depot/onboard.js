/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* The onboarding form: which clusters a gateway can join, validation
 * and the request body. Pure functions. */

import { UPDATE_TIME_DEFAULT, ago, clean, cluster_name, host_of, is_control_plane, name_of, plural } from './model.js'

/* The value of "A cluster that is not listed" in the cluster choice. */
export const MANUAL = '(another cluster)'

/* The command that prints a cluster's join token. */
export const TOKEN_COMMAND = 'sudo cat /var/lib/rancher/k3s/server/node-token'

export function new_onboard_form (gw) {
  /* A gateway that takes the place of a worker joins that worker's cluster. */
  const t = gw && gw.takes_over
  if (t && !t.control_plane) return { mode: 'join', cluster: '', server: clean(t.cluster && t.cluster.uuid) || null, role: 'worker', url: '', podGc: '', updateTime: '', touchedCluster: false }
  return { mode: 'create', cluster: host_of(gw), server: null, role: 'worker', url: '', podGc: '', updateTime: '', touchedCluster: false }
}

/**
 * How a gateway is to be onboarded, from what was chosen when it was
 * approved: 'replace' (takes over a depot gateway's cluster), 'leader'
 * (takes over the control plane of a cluster the depot did not build),
 * 'worker' (joins the cluster of a worker host it takes the place of)
 * or 'new'.
 */
export function onboard_kind (gw) {
  if (gw && gw.replaces) return 'replace'
  const t = gw && gw.takes_over
  if (t) return t.control_plane ? 'leader' : 'worker'
  return 'new'
}

/** True for a gateway that takes over an existing cluster's control plane. */
export const takes_cluster = gw => ['replace', 'leader'].includes(onboard_kind(gw))

/**
 * Count the sealing keys in a file a person chose, to show before it
 * is sent. The service checks them properly. Returns a number, or null
 * if the file is not a kubectl List or Secret in JSON.
 */
export function count_sealing_keys (text) {
  if (!clean(text)) return 0
  try {
    const doc = JSON.parse(text)
    const items = doc && Array.isArray(doc.items) ? doc.items : [doc]
    return items.filter(s => s && s.kind === 'Secret').length || null
  }
  catch { return null }
}

/** The command that prints an edge cluster's sealing keys. */
export const SEALING_KEY_COMMAND = 'kubectl -n sealed-secrets get secret -l sealedsecrets.bitnami.com/sealed-secrets-key -o json > sealing-keys.json'

/* Factory+ makes a cluster's Sparkplug group from its name, so two
 * names that differ only in case or punctuation clash. */
export const cluster_key = s => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, '_')

/** True when Factory+ already has a cluster with this name. */
export function cluster_name_taken (name, clusters, gw) {
  name = clean(name)
  if (!name || !Array.isArray(clusters)) return false
  /* Trying again with the name this gateway already gave is not a clash. */
  const mine = gw && gw.onboard && gw.onboard.cluster
  if (mine && clean(mine.name_given) === name) return false
  return clusters.some(c => c && cluster_key(c.name) === cluster_key(name))
}

const own_cluster = gw => (is_control_plane(gw) && gw.onboard.cluster ? gw.onboard.cluster.uuid : null)

function host_count (hosts) {
  const n = Array.isArray(hosts) ? hosts.length : Number(hosts)
  return n > 0 ? n : 0
}

/* The gateway that now runs a cluster's control plane: the one the
 * service names, or the gateway that replaced it. */
function control_plane (id, by_id) {
  let gw = by_id.get(id) || null
  const seen = new Set()
  while (gw && gw.state === 'replaced' && gw.replaced_by && !seen.has(gw.id)) {
    seen.add(gw.id)
    gw = by_id.get(gw.replaced_by) || null
  }
  return gw
}

/**
 * The edge clusters a gateway could join, by name. The service says
 * which gateway built each cluster, so a person only has to think
 * about the cluster.
 *
 * @param clusters  what `GET v1/cluster` returned, or null if it has
 *  not answered. Without it the list comes from the gateways alone.
 * @param gateways  every gateway
 * @param gw        the gateway being onboarded
 * @returns [{ key, name, gateway, not_ready, hosts, control_planes,
 *  etcd, update_time }] where `gateway` is the control plane gateway to
 *  join through, or null for a cluster the depot did not build,
 *  `control_planes` is how many control plane gateways the cluster has,
 *  `etcd` is true when it can take another (the depot created it with
 *  embedded etcd), and `update_time` is the time the service gives a
 *  new control plane, or null when it did not say.
 */
export function join_choices (clusters, gateways, gw) {
  const by_id = new Map((gateways ?? []).map(g => [g.id, g]))
  const out = []
  if (Array.isArray(clusters)) {
    const mine = own_cluster(gw)
    for (const c of clusters) {
      if (!c || !c.uuid || c.uuid === mine) continue
      const maker = c.gateway != null ? control_plane(String(c.gateway), by_id) : null
      if (maker && maker.id === gw.id) continue
      out.push({
        key: c.uuid,
        name: clean(c.name) || c.uuid,
        gateway: maker,
        /* A control plane that has not finished onboarding cannot be joined yet. */
        not_ready: !!maker && maker.state !== 'onboarded',
        hosts: host_count(c.hosts),
        control_planes: Number(c.control_planes) || (maker ? 1 : 0),
        etcd: !!maker && c.etcd !== false,
        update_time: clean(c.update_time) || null,
      })
    }
  }
  else {
    for (const g of gateways ?? []) {
      if (g.id === gw.id || g.state !== 'onboarded' || !is_control_plane(g)) continue
      const c = g.onboard.cluster || {}
      const key = clean(c.uuid) || 'gateway ' + g.id
      const cps = (gateways ?? []).filter(x => x.state === 'onboarded' && is_control_plane(x) && clean(x.onboard.cluster && x.onboard.cluster.uuid) === clean(c.uuid)).length
      const prev = out.find(o => o.key === key)
      /* Join through a control plane that is in contact, if there is one. */
      if (prev) { if (!prev.gateway.online && g.online) prev.gateway = g; continue }
      out.push({ key, name: cluster_name(g) || 'Cluster of ' + name_of(g), gateway: g, not_ready: false, hosts: 0, control_planes: cps || 1, etcd: true, update_time: null })
    }
  }
  return out.sort((a, z) => a.name.localeCompare(z.name))
}

/** True when a gateway can join this cluster as one more control plane. */
export const takes_control_plane = choice => !!choice && !!choice.gateway && !!choice.etcd

/** The roles a joining gateway can have. */
export const ROLES = [
  { value: 'worker', title: 'Worker', detail: 'Runs workloads.' },
  { value: 'control-plane', title: 'Control plane', detail: 'Also keeps the cluster running. Use an odd number.' },
]

/**
 * How many control planes the cluster will have, when joining as a
 * control plane makes that an even number, or 0. Etcd needs more than
 * half of its members, so four survive one failure, no more than three do.
 */
export function even_control_planes (form, choice) {
  if (form.role !== 'control-plane' || !takes_control_plane(choice)) return 0
  const n = (Number(choice.control_planes) || 0) + 1
  return n % 2 === 0 ? n : 0
}

/** True when a gateway can join this cluster now. */
export const can_join = choice => !choice.gateway || (choice.gateway.online && !choice.not_ready)

/** True when joining this cluster needs its address and join token. */
export const needs_manual = (server, choice) => server === MANUAL || (!!choice && !choice.gateway)

/** The cluster choices as options for the form. */
export function join_options (choices, now = Date.now()) {
  return choices.map(ch => {
    const g = ch.gateway
    const state = !g ? 'Not built with Gateway Depot'
      : ch.not_ready ? 'Its control plane, ' + name_of(g) + ', has not finished onboarding'
      : g.online ? 'Control plane ' + name_of(g) + ', in contact'
      : 'Its control plane, ' + name_of(g) + ', is not in contact' + (g.last_seen ? ' (last seen ' + ago(g.last_seen, now) + ')' : '') + ', so it cannot make a join token'
    return {
      value: ch.key,
      title: ch.name,
      disabled: !can_join(ch),
      detail: [ch.hosts ? plural(ch.hosts, 'host') : '', state].filter(Boolean).join(' · '),
    }
  }).concat([{ value: MANUAL, title: 'A cluster that is not listed', detail: 'Needs the cluster’s address and its join token.' }])
}

export const valid_cluster_url = url => /^https:\/\/\S+$/.test(clean(url))

/* What K3s keeps when the finished pod limit is left empty. */
export const POD_GC_DEFAULT = 12500

/** True for an empty finished pod limit, or a whole number from 1 to 9999999. */
export const valid_pod_gc = n => !clean(n) || /^[1-9]\d{0,6}$/.test(clean(n))

/** True for an empty update time, or a time of day as H:MM or HH:MM. */
export const valid_update_time = t => !clean(t) || /^([01]?\d|2[0-3]):[0-5]\d$/.test(clean(t))

/**
 * The update time the service gives the gateway when the field is left
 * empty, to show in the field. A control plane that joins a cluster
 * takes the time the service offers for that cluster, which no other
 * control plane is within half an hour of. A replacement keeps the
 * time of the gateway it replaces.
 */
export function default_update_time (form, choice, gw, replacing) {
  const own = clean(gw && gw.settings && gw.settings.update_time)
  if (replacing) return own || UPDATE_TIME_DEFAULT
  if (form.mode === 'join' && form.role === 'control-plane' && takes_control_plane(choice)) return clean(choice.update_time) || own || UPDATE_TIME_DEFAULT
  return own || UPDATE_TIME_DEFAULT
}

/* The update time, when the person gave one. */
const update_fields = form => (clean(form.updateTime) ? { update_time: clean(form.updateTime) } : {})

/* The K3s settings for a new cluster, leaving out those left empty. */
const k3s_fields = form => (clean(form.podGc) ? { terminated_pod_gc_threshold: clean(form.podGc) } : {})

/**
 * Check the form. Returns the problems by field: { cluster, podGc,
 * updateTime, server, role, url, token }, each a message. An empty
 * object means it can be sent.
 *
 * @param form     the form state
 * @param token    the join token typed, which is never kept in the form
 * @param choices  join_choices(), for a join
 * @param replacing  true when this gateway replaces another
 */
export function validate_onboard (form, token, choices, replacing) {
  const e = {}
  if (!valid_update_time(form.updateTime)) e.updateTime = 'Enter a time from 00:00 to 23:59, or leave this empty.'
  if (replacing || form.mode === 'create') {
    if (!replacing && !clean(form.cluster)) e.cluster = 'Enter a name for the cluster.'
    if (!valid_pod_gc(form.podGc)) e.podGc = 'Enter a whole number from 1 to 9999999, or leave this empty.'
    return e
  }
  const p = (choices ?? []).find(c => c.key === form.server) || null
  if (form.server !== MANUAL && !p) e.server = 'Choose the edge cluster to join.'
  else if (p && !can_join(p)) e.server = 'The control plane of that cluster cannot make a join token yet, so wait or choose another cluster.'
  else if (form.role === 'control-plane' && !takes_control_plane(p)) e.role = 'Only a cluster the Gateway Depot created can take another control plane.'
  if (needs_manual(form.server, p)) {
    if (!valid_cluster_url(form.url)) e.url = 'Enter the address in the form https://host:6443.'
    if (!clean(token)) e.token = 'Enter the join token.'
  }
  return e
}

/**
 * The body of the onboard request.
 *
 * @param keys  the sealing key file's text, for a gateway that takes
 *  over a cluster, or ''
 * @param rejoin  true for a replacement that rejoins its cluster through
 *  another control plane, which takes the cluster's own settings
 */
export function onboard_body (form, token, choices, replacing, keys = '', rejoin = false) {
  const time = update_fields(form)
  if (rejoin) return { mode: 'create', ...time }
  if (replacing) return { mode: 'create', ...k3s_fields(form), ...time, ...(clean(keys) ? { sealing_key: keys } : {}) }
  if (form.mode === 'create') return { mode: 'create', cluster_name: clean(form.cluster), ...k3s_fields(form), ...time }
  const p = (choices ?? []).find(c => c.key === form.server) || null
  return p && p.gateway ? { mode: 'join', server: p.gateway.id, role: form.role === 'control-plane' && takes_control_plane(p) ? 'control-plane' : 'worker', ...time }
    : { mode: 'join', k3s_url: clean(form.url), k3s_token: clean(token), ...time }
}

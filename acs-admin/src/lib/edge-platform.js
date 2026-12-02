/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* Edge cluster platform: the k3s each edge cluster runs, and whether
 * the Cluster Manager keeps it up to date. Everything goes through
 * the Cluster Manager, which shows each person only the clusters they
 * may see, and checks Manage edge cluster platform on changes. */

import { UUIDs } from '@amrc-factoryplus/service-client'

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const DAY_NAMES = {
  mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun',
}

async function ask (client, url, opts = {}) {
  return client.Fetch.fetch({
    service: UUIDs.Service.Clusters,
    url,
    cache: 'no-store',
    ...opts,
  })
}

/** Every cluster this person may see, or null if the Cluster Manager
 * can't be asked. */
export async function list_platform (client) {
  try {
    const res = await ask(client, 'v1/platform')
    if (res?.status !== 200) return null
    const body = await res.json()
    return Array.isArray(body) ? body : null
  }
  catch {
    return null
  }
}

/** One cluster's { settings, state, manage }, or null. */
export async function get_platform (client, cluster) {
  if (!cluster) return null
  try {
    const res = await ask(client, `v1/cluster/${cluster}/platform`)
    if (res?.status !== 200) return null
    return await res.json()
  }
  catch {
    return null
  }
}

/** Save a cluster's settings. Rejects with a message for a person. */
export async function put_platform (client, cluster, settings) {
  let res
  try {
    res = await ask(client, `v1/cluster/${cluster}/platform`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    })
  }
  catch {
    throw new Error("Couldn't reach the Cluster Manager.")
  }
  if (res?.status === 204) return
  if (res?.status === 403) throw new Error("You can't change this cluster's platform settings.")
  if (res?.status === 422) throw new Error('The Cluster Manager refused those settings.')
  throw new Error(`The Cluster Manager couldn't save the settings (${res?.status}).`)
}

/** The settings to send from the form's values, leaving out what is
 * at its default so the entry stays small. */
export function settings_of (form) {
  const out = { k3s: form.follow ? 'follow' : 'off' }
  if (form.hold) out.hold = true
  const ring = Number(form.ring)
  if (Number.isInteger(ring) && ring > 0) out.ring = ring
  if (form.windowed) {
    out.window = {
      days: DAYS.filter(d => form.days?.includes(d)),
      start: form.start,
      end: form.end,
    }
    if (form.timezone && form.timezone !== 'UTC') out.window.timezone = form.timezone
  }
  return out
}

/** The form's values from saved settings. */
export function form_of (settings = {}) {
  const w = settings.window
  return {
    follow: settings.k3s === 'follow',
    hold: settings.hold === true,
    ring: settings.ring ?? 0,
    windowed: !!w,
    days: w?.days ?? ['sat', 'sun'],
    start: w?.start ?? '22:00',
    end: w?.end ?? '04:00',
    timezone: w?.timezone ?? 'UTC',
  }
}

/** Why the form can't be saved, or null. */
export function form_problem (form) {
  const ring = Number(form.ring)
  if (!Number.isInteger(ring) || ring < 0) return 'The ring must be a whole number, 0 or more.'
  if (!form.windowed) return null
  if (!form.days?.length) return 'Pick at least one day for the window.'
  const time = /^([01][0-9]|2[0-3]):[0-5][0-9]$/
  if (!time.test(form.start ?? '') || !time.test(form.end ?? ''))
    return 'Window times are 24-hour HH:MM, such as 22:00.'
  if (form.start === form.end) return 'The window must open and close at different times.'
  return null
}

/** A maintenance window as text, such as "Sat, Sun 22:00-04:00 UTC". */
export function window_text (w) {
  if (!w) return 'Any time'
  const days = DAYS.filter(d => w.days?.includes(d)).map(d => DAY_NAMES[d]).join(', ')
  return `${days} ${w.start}-${w.end} ${w.timezone ?? 'UTC'}`
}

/* tone is one of StatePill's: ok, busy, action (waiting), bad, off. */
const STATES = {
  off: { label: 'Not managed', tone: 'off' },
  held: { label: 'On hold', tone: 'action' },
  unknown: { label: 'No hosts reported', tone: 'off' },
  'no-controller': { label: 'No upgrade controller', tone: 'bad' },
  unsupported: { label: 'Not k3s', tone: 'off' },
  blocked: { label: 'Too old to upgrade', tone: 'bad' },
  waiting: { label: 'Waiting for hosts', tone: 'action' },
  ring: { label: 'Waiting for its ring', tone: 'action' },
  pulling: { label: 'Checking images', tone: 'busy' },
  'pull-failed': { label: "Can't pull images", tone: 'bad' },
  upgrading: { label: 'Upgrading', tone: 'busy' },
  done: { label: 'Up to date', tone: 'ok' },
}

/** How to show a cluster's k3s state: { label, tone }. */
export function state_view (k3s) {
  return STATES[k3s?.state] ?? { label: 'Not checked yet', tone: 'off' }
}

/** What the state means, in a sentence, or null. */
export function state_detail (k3s) {
  if (!k3s?.state) return null
  switch (k3s.state) {
    case 'off': return `The Cluster Manager leaves this cluster's k3s alone. This release's version is ${k3s.pin}.`
    case 'held': return 'New upgrade steps are on hold. A step already started is left to finish.'
    case 'no-controller': return "The cluster doesn't run system-upgrade-controller, so it can't be upgraded from here. Upgrading its edge chart adds it."
    case 'pulling': return `Checking ${hosts_text(k3s)} can pull the images for ${k3s.version} before upgrading.`
    case 'upgrading': return `Moving ${hosts_text(k3s)} to ${k3s.version}, one host at a time.`
    case 'done': return `Every host is on ${k3s.pin} or newer.`
    /* The Cluster Manager's reason can start with a hostname, so it
     * is shown as it is. */
    default: return k3s.reason ?? null
  }
}

function hosts_text (k3s) {
  const hosts = [...(k3s.servers ?? []), ...(k3s.agents ?? [])]
  if (!hosts.length) return 'the hosts'
  return hosts.length === 1 ? hosts[0] : `${hosts.length} hosts`
}

/* Parse a k3s version, for sorting. */
function parse (v) {
  const m = /^v(\d+)\.(\d+)\.(\d+)\+k3s(\d+)$/.exec(v ?? '')
  return m ? m.slice(1).map(Number) : null
}

/** The oldest k3s version on a cluster's hosts, or the first version
 * we can't read, so a stray host stands out. */
export function oldest_version (hosts) {
  if (!hosts?.length) return null
  const odd = hosts.find(h => !parse(h.k8s_version))
  if (odd) return odd.k8s_version ?? null
  return [...hosts].sort((a, b) =>
    compare(parse(a.k8s_version), parse(b.k8s_version)))[0].k8s_version
}

/* Compare two parsed versions: negative if a is older. */
function compare (a, b) {
  for (let i = 0; i < a.length; i++)
    if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

/** Whether every host runs the same version. */
export function mixed_versions (hosts) {
  return new Set((hosts ?? []).map(h => h.k8s_version)).size > 1
}

/** One row of the estate table. */
export function row_of (c, names) {
  const k3s = c.state?.k3s
  const view = state_view(k3s)
  return {
    uuid: c.uuid,
    name: names?.get(c.uuid) ?? c.uuid,
    version: oldest_version(c.hosts),
    mixed: mixed_versions(c.hosts),
    hosts: c.hosts?.length ?? 0,
    pin: k3s?.pin ?? null,
    target: ['pulling', 'pull-failed', 'upgrading', 'ring'].includes(k3s?.state) ? k3s.version : null,
    state: k3s?.state ?? null,
    label: view.label,
    tone: view.tone,
    reason: state_detail(k3s),
    follow: c.settings?.k3s === 'follow',
    hold: c.settings?.hold === true,
    ring: c.settings?.ring ?? 0,
    window: window_text(c.settings?.window),
    manage: c.manage === true,
  }
}

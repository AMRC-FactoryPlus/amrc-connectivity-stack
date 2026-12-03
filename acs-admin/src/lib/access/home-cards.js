/*
 * ACS Admin
 * What the Home page shows the logged-in user
 * Copyright 2026 University of Sheffield
 *
 * Each block on the page shows only to a user who can read what it
 * is built from, by the same rule as the page it leads to
 * (sections.js). A block whose reads would be refused is left out,
 * rather than shown empty or loading for ever.
 */

import { READ_OBJECT } from './i3x-access.js'
import { Status } from './acl.js'
import { can_read_clusters, can_see, nav_reach, rail_areas } from './sections.js'

/** The blocks of the Home page the user can see.
 * - clusters: the edge clusters and whether each is reporting.
 * - alerts: the active alerts.
 * - devices: the devices i3X shows the user, with their values. It
 *   needs the same grant as the Explorer, where its links go.
 * - access: a link to Access Control, to see who can do what.
 * - areas: the rail's areas, Home aside, with the pages in each.
 * - reach: how many of the menu's pages the user can open.
 * Every block is off while the ACL loads, so blocks appear rather
 * than flash up and vanish. */
export function home_blocks (c) {
  const loading = c.status === Status.Loading
  return {
    loading,
    clusters: !loading && can_read_clusters(c),
    alerts: !loading && can_see(c, 'alerts'),
    devices: !loading && c.can_any(READ_OBJECT),
    access: !loading && can_see(c, 'access'),
    areas: rail_areas(c).filter(a => a.key !== 'home' && a.items.length),
    reach: nav_reach(c),
  }
}

/** The addresses someone connecting to this install needs, from the
 * service client store: the MQTT broker, the Directory and the
 * standalone visualiser. Ones not known are left out. */
export function home_connections (s) {
  const out = (s.urls?.MQTT ?? []).map(value => ({ key: `mqtt:${value}`, label: 'MQTT broker', value }))
  if (s.scheme && s.baseUrl) {
    out.push({ key: 'directory', label: 'Directory', value: `${s.scheme}://directory.${s.baseUrl}` })
    out.push({ key: 'visualiser', label: 'Visualiser', value: `${s.scheme}://visualiser.${s.baseUrl}` })
  }
  return out
}

/*
 * ACS Admin
 * Which pages the logged-in user can read, for the navigation and for
 * the "no access" state a page shows instead of loading for ever
 * Copyright 2026 University of Sheffield
 *
 * Each rule asks for the reads the page's main list is built from,
 * with the target the service checks. A page whose reads are refused
 * never finishes loading: a ConfigDB SEARCH or class WATCH that gets a
 * 403 emits nothing, so the stores built on them wait for ever.
 *
 * Every principal is granted ReadConfig on Info, Registration, the
 * ISA-95 vocabulary and placements, and the engineering units
 * (acs-service-setup/dumps/everyone.yaml), so that names and
 * dropdowns work everywhere. Those alone make only Units appear,
 * because the units are all that page lists.
 */

import { UUIDs } from '@amrc-factoryplus/service-client'

import { Status } from './acl.js'
import { Auth, Clusters, ConfigDB, DataAccess, Directory, GatewayDepot, MQTT } from './perms.js'
import { READ_OBJECT } from './i3x-access.js'
import { EdgeSim } from '../edge-sim-uuids.js'

const { App, Class } = UUIDs

/* What every ConfigDB list reads: the object store names each object
 * from Info and Registration. */
const NAMES = [App.Info, App.Registration]

const read_apps = (c, apps) => apps.every(a => c.can(ConfigDB.ReadApp, a))

/** Can the user read a ConfigDB class list as useStore() reads it:
 * the class's members, the names, and each app the store binds? */
export const reads_class = (c, klass, apps = []) =>
  c.can(ConfigDB.ReadMembers, klass) && read_apps(c, [...NAMES, ...apps])

const ISA95_LEVELS = [
  Class.ISA95Enterprise, Class.ISA95Site, Class.ISA95Area,
  Class.ISA95WorkCenter, Class.ISA95WorkUnit,
]

/* The reads behind each store, shared by the rules below and the
 * device page. */
export const can_read_clusters = c => reads_class(c, Class.EdgeCluster, [
  App.EdgeClusterConfiguration, App.HelmChartTemplate,
  App.EdgeClusterStatus, App.EdgeClusterSetupStatus,
])
export const can_read_nodes = c => reads_class(c, Class.EdgeAgent, [
  App.EdgeAgentDeployment, App.SparkplugAddress,
])
export const can_read_devices = c => reads_class(c, Class.Device, [
  App.DeviceInformation, App.SparkplugAddress, App.ISA95Placement,
])
export const can_read_schemas = c => reads_class(c, Class.Schema, [
  App.SchemaInformation, App.Schema,
])
export const can_read_connections = c => reads_class(c, Class.EdgeAgentConnection, [
  App.ConnectionConfiguration, App.DriverDefinition, App.EdgeClusterConfiguration,
])
export const can_read_isa95 = c =>
  ISA95_LEVELS.every(k => c.can(ConfigDB.ReadMembers, k))
  && read_apps(c, [App.ISA95Vocabulary, App.Info])

const DATASET_PERMS = [
  DataAccess.ReadDataset, DataAccess.CreateDataset, DataAccess.UseDevice,
  DataAccess.UseForSession, DataAccess.IncludeInUnion,
]

/** The groups the menu sorts its sections into, in menu order. Home
 * sits above them all, in no group. */
export const NavGroups = [
  { key: 'monitor',  title: 'Monitor',  icon: 'wave-square' },
  { key: 'data',     title: 'Data',     icon: 'layer-group' },
  { key: 'edge',     title: 'Edge',     icon: 'server' },
  { key: 'platform', title: 'Platform', icon: 'sliders' },
]

/** The sections of the admin UI, in navigation order within each
 * group.
 * - key: the route's meta.section.
 * - group: the NavGroups key it is listed under.
 * - nav: false for pages reached from elsewhere, not the menu.
 * - noun: what "You don't have access to ..." names.
 * - blurb: what the page is for, on the Home page.
 * - can: (checker) => whether the user can read the page.
 */
export const Sections = [
  {
    key: 'home', title: 'Home', href: '/', icon: 'home', noun: 'Home',
    can: () => true,
  }, {
    /* i3X filters what it returns by ReadObject on each device, or on
     * an ISA-95 node above it. */
    key: 'explorer', group: 'monitor', title: 'Explorer', href: '/explorer', icon: 'compass',
    noun: 'the Explorer',
    blurb: 'Browse the hierarchy, current values and history.',
    can: c => c.can_any(READ_OBJECT),
  }, {
    /* Subscribes to the whole Sparkplug namespace, as Live Activity
     * does. */
    key: 'visualiser', group: 'monitor', title: 'Visualiser', href: '/visualiser', icon: 'circle-nodes',
    noun: 'the visualiser',
    blurb: 'Watch Sparkplug traffic move across the network as a graph.',
    can: c => c.can_any(MQTT.ReadWholeNamespace),
  }, {
    /* Subscribes to the whole Sparkplug namespace. */
    key: 'activity', group: 'monitor', title: 'Live Activity', href: '/activity', icon: 'table-cells',
    noun: 'live device activity',
    blurb: 'A live tile for every Sparkplug topic as data arrives.',
    can: c => c.can_any(MQTT.ReadWholeNamespace),
  }, {
    /* The Directory returns the alerts of the types or devices the
     * user may read. */
    key: 'alerts', group: 'monitor', title: 'Alerts', href: '/alerts', icon: 'bell',
    noun: 'alerts',
    blurb: 'Active device and configuration alerts.',
    can: c => c.can_any(Directory.ReadAlertType) || c.can_any(Directory.ReadDeviceAlerts),
  }, {
    /* Data Access lists the datasets the user may read. Anyone who
     * may build from a device, or use a dataset, can make one. */
    key: 'datasets', group: 'data', title: 'Datasets', href: '/datasets', icon: 'database',
    noun: 'datasets',
    blurb: 'Build, share and download sets of historical data.',
    can: c => DATASET_PERMS.some(p => c.can_any(p)),
  }, {
    key: 'schemas', group: 'data', title: 'Schemas', href: '/schemas', icon: 'shapes',
    noun: 'schemas',
    blurb: 'The metric schemas devices publish against.',
    can: can_read_schemas,
  }, {
    key: 'isa95', group: 'data', title: 'ISA-95', href: '/isa95', icon: 'sitemap',
    noun: 'the ISA-95 hierarchy',
    blurb: 'Enterprise, sites, areas and where each device sits.',
    can: can_read_isa95,
  }, {
    key: 'units', group: 'data', title: 'Units', href: '/units', icon: 'ruler',
    noun: 'units',
    blurb: 'The engineering units metrics are measured in.',
    can: c => read_apps(c, [App.EngineeringUnit, App.Info]),
  }, {
    /* The Gateway Depot accepts only a wildcard grant. */
    key: 'gateway_depot', group: 'edge', title: 'Gateway Depot', href: '/gateway-depot', icon: 'warehouse',
    noun: 'the Gateway Depot',
    blurb: 'Provision new cell gateways.',
    can: c => c.can_wild(GatewayDepot.Provision),
  }, {
    key: 'bridges', group: 'edge', title: 'Bridges', href: '/bridges', icon: 'arrow-down-up-across-line',
    noun: 'bridges',
    blurb: 'MQTT bridges to and from other brokers.',
    can: c => reads_class(c, Class.Bridge, [App.EdgeAgentDeployment, App.HelmChartTemplate]),
  }, {
    key: 'cassettes', group: 'edge', title: 'Cassettes', href: '/cassette-decks', icon: 'cassette-tape',
    noun: 'cassettes',
    blurb: 'Recorded device traffic to replay through the simulator.',
    can: c => reads_class(c, EdgeSim.CassetteClass, [EdgeSim.CassetteApp]),
  }, {
    /* Auth lists the principals whose identities the user may read,
     * and the grants they may read. */
    key: 'access', group: 'platform', title: 'Access Control', href: '/access-control', icon: 'user-shield',
    noun: 'Access Control',
    blurb: 'Principals, groups, permissions and who may do what.',
    can: c => c.can_any(Auth.ReadKrb) || c.can_any(Auth.ReadACL),
  }, {
    /* Opens on the list of Applications. */
    key: 'configdb', group: 'platform', title: 'ConfigDB', href: '/configdb', icon: 'gears',
    noun: 'the ConfigDB',
    blurb: 'Applications, objects and their configuration.',
    can: c => c.can(ConfigDB.ReadMembers, Class.App) && read_apps(c, NAMES),
  }, {
    key: 'files', group: 'platform', title: 'Files', href: '/files', icon: 'file',
    noun: 'Files',
    blurb: 'Files stored in the Files service.',
    can: c => reads_class(c, Class.File, [App.FilesConfig]),
  }, {
    /* The Cluster Manager lists the clusters the user may manage or
     * manage the platform of. The names come from the cluster list. */
    key: 'platform_manager', group: 'edge', title: 'Platform Manager', href: '/platform-manager', icon: 'layer-group',
    noun: 'the Platform Manager',
    blurb: 'k3s and Flux versions of every edge cluster, against the release pin.',
    can: c => can_read_clusters(c)
      && (c.can_any(Clusters.Clusters) || c.can_any(Clusters.ManagePlatform)),
  }, {
    key: 'edge_cluster', nav: false, noun: 'this edge cluster',
    can: can_read_clusters,
  }, {
    /* Reached from the cluster tree, so it needs the clusters too. */
    key: 'edge_node', nav: false, noun: 'this node',
    can: c => can_read_clusters(c) && can_read_nodes(c),
  },
]

const by_key = new Map(Sections.map(s => [s.key, s]))

/** The section with this key, or undefined. */
export const section = key => by_key.get(key)

/** May the user read the section with this key? An unknown key, or
 * none, is open: only the pages listed here are gated. */
export function can_see (c, key) {
  const s = by_key.get(key)
  return !s || s.can(c)
}

/** The navigation items the user can use. Empty while the ACL loads,
 * apart from Home, so items appear rather than flash up and vanish. */
export function nav_sections (c) {
  const nav = Sections.filter(s => s.nav !== false)
  if (c.status === Status.Loading) return nav.filter(s => s.key === 'home')
  return nav.filter(s => s.can(c))
}

/** The menu's groups, each with the sections in it the user can use.
 * A group the user can use nothing in is left out, and while the ACL
 * loads there are none.
 * @returns [{ key, title, items: [section] }] */
export function nav_groups (c) {
  if (c.status === Status.Loading) return []
  const nav = Sections.filter(s => s.nav !== false && s.group && s.can(c))
  return NavGroups
    .map(g => ({ ...g, items: nav.filter(s => s.group === g.key) }))
    .filter(g => g.items.length)
}

/** The area of the rail a route belongs to: 'home', a NavGroups key,
 * or null for a page outside the menu (the kiosk, the login page).
 * The cluster, node and device pages belong to Edge. */
export function area_of (route) {
  const path = route?.path ?? ''
  if (path === '/') return 'home'
  if (path.startsWith('/edge-clusters')) return 'edge'
  const key = route?.meta?.section
  const s = key ? by_key.get(key) : Sections.find(s => s.href && s.href !== '/' && path.startsWith(s.href))
  return s?.group ?? null
}

/** The rail's areas the user can use, in order: Home, then each group
 * with something in it for them. Edge also shows for someone who can
 * read the edge clusters, for the cluster tree, with no page of its
 * own. While the ACL loads, only Home.
 * @returns [{ key, title, icon, items: [section], tree: boolean }] */
export function rail_areas (c) {
  const home = { key: 'home', title: 'Home', icon: 'house', items: [], tree: false }
  if (c.status === Status.Loading) return [home]
  const nav = Sections.filter(s => s.nav !== false && s.group && s.can(c))
  const tree = can_read_clusters(c)
  return [home, ...NavGroups
    .map(g => ({ ...g, items: nav.filter(s => s.group === g.key), tree: g.key === 'edge' && tree }))
    .filter(g => g.items.length || g.tree)]
}

/** The sections the menu could list, Home aside, and how many of them
 * the user can use. While the ACL loads, `can` is null.
 * @returns { can: number | null, of: number } */
export function nav_reach (c) {
  const all = Sections.filter(s => s.nav !== false && s.group)
  if (c.status === Status.Loading) return { can: null, of: all.length }
  return { can: all.filter(s => s.can(c)).length, of: all.length }
}

/** What a gated page shows:
 * - 'loading' while the ACL loads,
 * - 'denied' when the user can't read it,
 * - 'open' otherwise, and for pages not gated.
 */
export function page_state (c, key) {
  if (!key || !by_key.has(key)) return 'open'
  if (c.status === Status.Loading) return 'loading'
  return can_see(c, key) ? 'open' : 'denied'
}

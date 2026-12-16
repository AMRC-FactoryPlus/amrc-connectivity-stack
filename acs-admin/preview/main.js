/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* Entry point for the design preview. Seeds the Pinia stores with
 * fixture data and neutralises their start/stop actions so no service
 * client is required. Not part of the shipped application. */

import '../src/assets/main.css'
// First: the preview keeps its own browser storage, apart from the real Admin's.
import './storage.js'
import { load_release } from '@/lib/release.js'
// Then, so the pins store reads the seeded pins when it loads.
import './datasets-seed.js'

import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createWebHashHistory } from 'vue-router'
import mitt from 'mitt'

import Preview from './Preview.vue'
import NavPreview from './NavPreview.vue'
import * as navfx from './nav-fixtures.js'
import { devices, drafts, schemas } from './fixtures.js'

import { useSchemaStore } from '../src/store/useSchemaStore.js'
import { useSchemaDraftStore } from '../src/store/useSchemaDraftStore.js'
import { useDeviceStore } from '../src/store/useDeviceStore.js'
import { useServiceClientStore } from '../src/store/serviceClientStore.js'
import { useISA95Store } from '../src/store/useISA95Store.js'
import { useObjectStore } from '../src/store/useObjectStore.js'
import { usePrincipalStore } from '../src/store/usePrincipalStore.js'
import * as i3x from './i3x-fixtures.js'
import * as isa95fx from './isa95-fixtures.js'
import { useAccessStore } from '../src/store/useAccessStore.js'
import { useConnectionStore } from '../src/store/useConnectionStore.js'
import { useDriverStore } from '../src/store/useDriverStore.js'
import { useEngUnitStore } from '../src/store/useEngUnitStore.js'
import { Status, make_checker } from '../src/lib/access/acl.js'
import { useEdgeClusterStore } from '../src/store/useEdgeClusterStore.js'
import { useNodeStore } from '../src/store/useNodeStore.js'
import { useDeploymentStore } from '../src/store/useDeploymentStore.js'
import { useHelmChartStore } from '../src/store/useHelmChartStore.js'
import { useDepotGatewayStore } from '../src/store/useDepotGatewayStore.js'
import * as clusterfx from './cluster-fixtures.js'
import { depot_fixtures } from './depot-fixtures.js'
import { useGatewayDepotStore } from '../src/store/useGatewayDepotStore.js'
import * as homefx from './home-fixtures.js'
import * as dsfx from './datasets-fixtures.js'
import { useDatasetsStore } from '../src/store/useDatasetsStore.js'
import { useAlertStore } from '../src/store/useAlertStore.js'
import { useClusterOnlineStore } from '../src/store/useClusterOnlineStore.js'

window.events = mitt()

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', component: Preview, meta: { name: 'Schemas' } },
    { path: '/access-control/:kind/:id', component: Preview, meta: { name: 'Access Control' } },
    {
      path: '/schemas',
      component: Preview,
      meta: { name: 'Schemas', schemaMode: 'schema' },
    },
    {
      path: '/schemas/new',
      component: Preview,
      meta: { name: 'Schemas', schemaMode: 'new' },
    },
    {
      path: '/schemas/draft/:id',
      component: Preview,
      meta: { name: 'Schemas', schemaMode: 'draft' },
    },
    {
      path: '/schemas/draft/:id/publish',
      component: Preview,
      meta: { name: 'Schemas' },
    },
    {
      path: '/schemas/:id',
      component: Preview,
      meta: { name: 'Schemas', schemaMode: 'schema' },
    },
    {
      path: '/edge-clusters/:clusteruuid/nodes/:nodeuuid/devices/:deviceuuid',
      component: Preview,
    },
    { path: '/edge-clusters/:clusteruuid', component: Preview },
    /* One dataset's page, with &page=datasets. The UUID pattern keeps
     * new, compare and add-ons on the Datasets views. */
    { path: '/data-explorer/datasets/:uuid([0-9a-f-]{36})/:tab?', component: Preview },
    /* The nav surface's links go nowhere. */
    { path: '/:any(.*)*', component: Preview },
  ],
})

const query = new URL(window.location.hash.slice(1), window.location.origin).searchParams
const pinia = createPinia()
const app = createApp(query.get('surface') === 'nav' ? NavPreview : Preview).use(router).use(pinia)

/* Stores have to be seeded after Pinia is installed but before the
 * components mount, so their mounted() hooks find data already there. */
const seed = () => {
  const stub = (store, data) => {
    store.start = async () => {}
    store.stop = () => {}
    store.data = data
    store.loading = false
    store.ready = true
  }

  stub(useSchemaStore(), schemas)
  stub(useSchemaDraftStore(), drafts)
  stub(useDeviceStore(), devices)

  const s = useServiceClientStore()
  s.ready = true
  s.loaded = true
  s.username = 'preview'

  /* Reads only. Writing is not part of what the preview shows, and the
   * Directory lookup is stubbed so the live figure is deterministic.
   * `?live=off` makes it fail, which is how the unknown-count state is
   * reached without taking a service down. */
  const live = new URL(window.location.hash.slice(1), window.location.origin)
    .searchParams.get('live')

  const surface = new URL(window.location.hash.slice(1), window.location.origin)
    .searchParams.get('surface') ?? ''

  /* The Datasets fixtures, for the datasets surfaces and for the nav
   * surface on the Datasets page. */
  const seed_datasets = () => {
    const ds = useDatasetsStore()
    ds.start = async () => {}
    ds.stop = () => {}
    Object.assign(ds, {
      metadataReady: true, structureReady: true, statusReady: true,
      i3xLevels: dsfx.levels, i3xDevices: dsfx.i3xDevices, i3xReady: true, status: dsfx.status,
      metadata: dsfx.datasets.metadata, structures: dsfx.datasets.structures,
    })
    stub(useDeviceStore(), dsfx.configdb)
    stub(useNodeStore(), [])
    stub(useISA95Store(), dsfx.vocabulary)
    const i3x = dsfx.make_i3x()
    const prefix = '/preview-i3x/'
    homefx.serve_stream(prefix, i3x.items)
    s.client = {
      service_url: async () => new URL(prefix, window.location.origin).toString(),
      Fetch: { fetch: i3x.fetch, service_token: async () => 'preview' },
      DataAccess: dsfx.data_access,
      Directory: { fetch: async () => [404] },
      ConfigDB: {},
    }
  }

  /* The navigation for one user: `acl` is none, empty, device, root
   * or loading (nav-fixtures.js). Root also sees the cluster tree.
   * Home, the Visualiser and Live Activity run on home-fixtures.js: i3X shows the one
   * device to `device`, and every device to root, or the first
   * `devices=n` of them. */
  if (surface === 'nav') {
    const acl = query.get('acl') ?? 'none'
    const user = navfx.USERS[acl] ?? navfx.USERS.none
    useAccessStore().check = user.check()
    useAccessStore().start = async () => {}
    stub(useEdgeClusterStore(), navfx.clusters)
    stub(useObjectStore(), navfx.objects)
    for (const store of [useNodeStore(), useDriverStore(), useDeploymentStore(), useHelmChartStore()])
      stub(store, [])
    /* Root can read the device's configuration, so its page shows the
     * sidebar switches. `disabled=1` shows the device disabled. */
    if (acl === 'root') {
      stub(useDeviceStore(), [navfx.device_config(query.get('disabled') === '1')])
      stub(useSchemaStore(), [])
      stub(useConnectionStore(), [])
    }

    const online = useClusterOnlineStore()
    Object.assign(online, { start () {}, stop () {}, async track () {} })
    navfx.clusters.forEach((c, i) => { online.state[c.uuid] = i !== 2 })
    const alerts = useAlertStore()
    alerts.alerts = homefx.alerts
    alerts.watchAlerts = () => () => {}

    const count = Number(query.get('devices')) || undefined
    const devices = acl === 'root' ? homefx.all_devices.slice(0, count)
      : acl === 'device' ? homefx.all_devices.slice(0, 1) : []
    const i3x = homefx.make_i3x(devices)
    const prefix = '/preview-i3x/'
    homefx.serve_stream(prefix, i3x.items)

    s.scheme = 'https'
    s.baseUrl = 'factoryplus.example.com'
    s.urls = { MQTT: ['mqtts://mqtt.factoryplus.example.com'] }
    s.client = {
      service_url: async () => new URL(prefix, window.location.origin).toString(),
      Fetch: { fetch: i3x.fetch, service_token: async () => 'preview' },
      MQTT: { mqtt_client: async () => homefx.make_mqtt() },
      Directory: { fetch: async () => [404] },
      ConfigDB: {},
    }
    // The real Datasets pages and ⌘K search, on the Datasets fixtures.
    if (query.get('page') === 'datasets') seed_datasets()
    return
  }

  /* The edge cluster page, with its Delete cluster button. `delete` and
   * `reporting` are described in cluster-fixtures.js. */
  if (surface === 'edge-cluster') {
    stub(useEdgeClusterStore(), clusterfx.clusters)
    stub(useNodeStore(), clusterfx.nodes)
    stub(useDeploymentStore(), [])
    stub(useDepotGatewayStore(), [])
    useDepotGatewayStore().rxsub = { unsubscribe () {} }
    useAccessStore().check = navfx.USERS.root.check()
    useAccessStore().start = async () => {}
    s.client = clusterfx.make_client(query.get('delete') ?? 'offline',
      query.get('reporting') ?? 'yes')
    return
  }
  /* The ISA-95 hierarchy surfaces write to an in-memory ConfigDB.
   * `ro=1` shows them to someone with no edit rights, and `empty=1`
   * starts with no hierarchy, as a fresh install does. */
  if (surface.startsWith('isa95')) {
    const store = useISA95Store()
    stub(store, query.get('empty') ? [] : isa95fx.nodes)
    stub(useDeviceStore(), isa95fx.devices)
    s.client = isa95fx.make_client(store)
    const ro = new URL(window.location.hash.slice(1), window.location.origin).searchParams.get('ro')
    useAccessStore().check = make_checker({ status: ro ? Status.Loading : Status.Unknown })
    useAccessStore().start = async () => {}
    return
  }

  if (surface.startsWith('i3x')) {
    stub(useDeviceStore(), i3x.i3xDevices)
    stub(useISA95Store(), i3x.isa95)
    stub(useObjectStore(), i3x.objects)
    stub(usePrincipalStore(), i3x.principals)
    usePrincipalStore().rxsub = { unsubscribe () {} }
    s.client = i3x.i3xClient
    return
  }

  /* The Data Explorer's Tree view (`datasets-tree`), on
   * datasets-fixtures.js. Open in Data view shows the pinned metrics in
   * a sheet. The tree opens down
   * to CNC-05's spindle with three metrics pinned; `fresh=1` starts
   * with nothing open and nothing pinned. */
  if (surface.startsWith('datasets')) {
    useAccessStore().check = navfx.USERS.root.check()
    useAccessStore().start = async () => {}
    seed_datasets()
    return
  }

  /* The Edge Scout surface mounts the real metric fields, which read
   * connections, drivers and units. */
  /* The Gateway Depot onboarding form and in-service panel. `case`
   * picks the fixture: join (a second gateway joining as a control
   * plane), three (the third control plane), rejoin (a replacement for
   * a dead control plane) or service (a control plane in service). */
  if (surface.startsWith('depot')) {
    const fx = depot_fixtures(query.get('case') ?? 'join')
    const depot = useGatewayDepotStore()
    Object.assign(depot, { start () {}, stop () {}, async loadClusters () {} })
    depot.gateways = fx.gateways
    depot.clusters = fx.clusters
    depot.loaded = true
    if (fx.form) depot.forms[fx.gateway.id] = { onboard: { cluster: '', url: '', podGc: '', updateTime: '', touchedCluster: false, ...fx.form } }
    window.previewDepotGateway = fx.gateway
  }

  if (surface === 'scout') {
    stub(useConnectionStore(), [])
    stub(useDriverStore(), [])
    stub(useEngUnitStore(), [])
  }

  s.client = {
    Directory: {
      fetch: async () => {
        if (live === 'off') throw new Error('Directory unreachable (preview)')
        return [200, devices.slice(0, 3).map(d => d.uuid)]
      },
    },
    ConfigDB: {},
  }
}

router.isReady().then(() => {
  seed()
  app.mount('#app')
  load_release()
  if (query.get('sheet') === '1') open_sheet()
})

/* `sheet=1` opens the Tree view's pins in their sheet once the page is
 * up, as Open in Data view does, for screenshots of the sheet. */
function open_sheet (tries = 50) {
  const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Open in Data view')
  if (button) button.click()
  else if (tries > 0) setTimeout(() => open_sheet(tries - 1), 200)
}

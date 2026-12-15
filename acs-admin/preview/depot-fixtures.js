/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* Gateway Depot fixtures for the design preview: a cluster with
 * control plane gateways, a gateway waiting to join it, and one that
 * replaces a dead control plane. All names and addresses are made up. */

const NOW = Date.now()
const nic = (name, mac, ipv4) => ({ name, mac, link: true, speed: '1000', driver: 'igc', ipv4 })

const gateway = (id, host, over = {}) => ({
  id, uuid: id, state: 'onboarded', online: true,
  first_seen: NOW - 86400000, last_seen: NOW - 5000,
  inventory: { serial: host.slice(6).toUpperCase(), vendor: 'Example', model: 'Edge PC', arch: 'amd64', memory: 8e9, cpus: 4, nics: [], disks: [] },
  settings: { north_mac: '02:00:00:00:00:01', south_mac: '02:00:00:00:00:02', south_addr: 'dhcp' },
  report: {
    hostname: host, north: 'enp1s0', south: 'enp2s0', default_routes: 1, k3s: 'v1.34.13+k3s1',
    nics: [nic('enp1s0', '02:00:00:00:00:01', '192.0.2.10/24'), nic('enp2s0', '02:00:00:00:00:02', '198.51.100.20/24')],
  },
  onboard: { mode: 'create', role: 'control-plane', cluster: { uuid: 'c-line1', name: 'Line_1' }, reported: true, step: 'Factory+ can see the gateway' },
  ...over,
})

const joined = role => ({ mode: 'join', role, server: 'g-cp1', cluster: { uuid: 'c-line1', name: 'Line_1' }, reported: true, step: 'Factory+ can see the gateway' })

export function depot_fixtures (which) {
  const cp1 = gateway('g-cp1', 'fpcgw-cp1')
  const cp2 = gateway('g-cp2', 'fpcgw-cp2', { onboard: joined('control-plane') })
  const cp3 = gateway('g-cp3', 'fpcgw-cp3', { onboard: joined('control-plane'), online: false, last_seen: NOW - 3 * 3600000 })
  const w1 = gateway('g-w1', 'fpcgw-w1', { onboard: joined('worker') })
  const fresh = gateway('g-new', 'fpcgw-new', { state: 'ready', onboard: undefined })
  const other = gateway('g-other', 'fpcgw-other', { onboard: { mode: 'create', role: 'control-plane', cluster: { uuid: 'c-line2', name: 'Line_2' }, reported: true } })

  const gateways = [cp1, w1, other, fresh]
  let clusters = [
    { uuid: 'c-line1', name: 'Line_1', reported: true, hosts: ['fpcgw-cp1', 'fpcgw-w1'], gateway: 'g-cp1', control_planes: 1, etcd: true },
    { uuid: 'c-line2', name: 'Line_2', reported: true, hosts: ['fpcgw-other'], gateway: 'g-other', control_planes: 1, etcd: true },
    { uuid: 'c-legacy', name: 'Legacy_Cell', reported: true, hosts: ['edge-01'], gateway: null },
  ]
  let gw = fresh
  let form = { mode: 'join', server: 'c-line1', role: 'control-plane' }

  if (which === 'three') {
    gateways.push(cp2)
    clusters[0] = { ...clusters[0], hosts: ['fpcgw-cp1', 'fpcgw-cp2', 'fpcgw-w1'], control_planes: 2 }
  }
  if (which === 'rejoin') {
    gw = { ...fresh, replaces: 'g-cp3', rejoin_via: 'fpcgw-cp1', settings: { ...fresh.settings, hostname: 'fpcgw-cp3' } }
    gateways.splice(gateways.indexOf(fresh), 1, gw, cp2, cp3)
    form = null
  }
  if (which === 'service') {
    gw = cp2
    gateways.push(cp2)
    form = null
  }
  return { gateways, clusters, gateway: gw, form }
}

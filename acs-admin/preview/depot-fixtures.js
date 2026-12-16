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
    hostname: host, north: 'enp1s0', south: 'enp2s0', default_routes: 1, k3s: 'v1.34.13+k3s1', update_time: '04:00',
    nics: [nic('enp1s0', '02:00:00:00:00:01', '192.0.2.10/24'), nic('enp2s0', '02:00:00:00:00:02', '198.51.100.20/24')],
  },
  onboard: { mode: 'create', role: 'control-plane', cluster: { uuid: 'c-line1', name: 'Line_1' }, reported: true, step: 'Factory+ can see the gateway' },
  ...over,
})

const joined = role => ({ mode: 'join', role, server: 'g-cp1', cluster: { uuid: 'c-line1', name: 'Line_1' }, reported: true, step: 'Factory+ can see the gateway' })

export function depot_fixtures (which) {
  const at = (g, update_time) => ({ ...g.settings, update_time })
  const cp1 = gateway('g-cp1', 'fpcgw-cp1')
  cp1.settings = at(cp1, '04:00')
  const cp2 = gateway('g-cp2', 'fpcgw-cp2', { onboard: joined('control-plane') })
  cp2.settings = at(cp2, '04:30')
  const cp3 = gateway('g-cp3', 'fpcgw-cp3', { onboard: joined('control-plane'), online: false, last_seen: NOW - 3 * 3600000 })
  cp3.settings = at(cp3, '05:00')
  const w1 = gateway('g-w1', 'fpcgw-w1', { onboard: joined('worker') })
  const fresh = gateway('g-new', 'fpcgw-new', { state: 'ready', onboard: undefined })
  const other = gateway('g-other', 'fpcgw-other', { onboard: { mode: 'create', role: 'control-plane', cluster: { uuid: 'c-line2', name: 'Line_2' }, reported: true } })

  const gateways = [cp1, w1, other, fresh]
  let clusters = [
    { uuid: 'c-line1', name: 'Line_1', reported: true, hosts: ['fpcgw-cp1', 'fpcgw-w1'], gateway: 'g-cp1', control_planes: 1, etcd: true, update_time: '04:30' },
    { uuid: 'c-line2', name: 'Line_2', reported: true, hosts: ['fpcgw-other'], gateway: 'g-other', control_planes: 1, etcd: true, update_time: '04:30' },
    { uuid: 'c-legacy', name: 'Legacy_Cell', reported: true, hosts: ['edge-01'], gateway: null },
  ]
  let gw = fresh
  let form = { mode: 'join', server: 'c-line1', role: 'control-plane' }

  if (which === 'three') {
    gateways.push(cp2)
    clusters[0] = { ...clusters[0], hosts: ['fpcgw-cp1', 'fpcgw-cp2', 'fpcgw-w1'], control_planes: 2, update_time: '05:00' }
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
  /* A gateway in service moving its update time. */
  if (which === 'moving') {
    gw = { ...cp2, update_change: { to: '02:30', by: 'alice@EXAMPLE.COM', started: NOW - 20000 } }
    gateways.push(gw)
    form = null
  }
  return { gateways, clusters, gateway: gw, form }
}

/* A gateway log as the depot keeps it: the installer's events, then the
 * setup scripts and the agent, each line starting with its UTC time.
 * `old` drops the times, as a log from before the depot stamped them. */
export function depot_log (old = false) {
  const t0 = Date.parse('2026-12-16T08:12:40Z')
  const lines = [
    [0, '    start: installing system'],
    [1, '      start: configuring apt'],
    [9, '      finish: configuring apt'],
    [9, '      start: configuring storage'],
    [10, '        start: configuring disk: disk-nvme0n1'],
    [12, '        finish: configuring disk: disk-nvme0n1'],
    [12, '        start: configuring partition: partition-0'],
    [14, '        finish: configuring partition: partition-0'],
    [14, '        start: configuring format: format-1'],
    [15, '        finish: configuring format: format-1'],
    [15, '        start: configuring mount: mount-1'],
    [16, '        finish: configuring mount: mount-1'],
    [16, '      finish: configuring storage'],
    [16, '      start: installing kernel'],
    [158, '      finish: installing kernel'],
    [158, '      start: configuring cloud-init'],
    [171, '      finish: configuring cloud-init'],
    [254, '==> Factory+ gateway configuration started 2026-12-16T08:16:54+00:00 (ROLE=gateway, K3S_MODE=create)'],
    [255, '==> Installing packages: nftables chrony jq curl'],
    [287, 'Setting up nftables (1.0.9-1build1) ...'],
    [288, 'Created symlink /etc/systemd/system/multi-user.target.wants/nftables.service → /usr/lib/systemd/system/nftables.service.'],
    [291, '==> Writing the network settings for the northbound and southbound ports'],
    [296, '==> Opening the firewall for SSH and the Kubernetes API on the northbound port'],
    [297, '==> Leaving K3s until the gateway is onboarded'],
    [298, '==> Factory+ gateway configuration finished 2026-12-16T08:17:38+00:00'],
    [301, 'fplus-gw: Waiting for Sealed Secrets, to load 2 sealing keys'],
  ]
  const stamp = s => new Date(t0 + s * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
  return lines.map(([s, text]) => (old ? '' : stamp(s) + ' ') + text + '\n').join('')
}

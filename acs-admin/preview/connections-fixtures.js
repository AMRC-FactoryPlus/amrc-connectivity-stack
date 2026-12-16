/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * Fixtures for the device-connections surface: the Connections panel
 * of the device sidebar in each of its states. Each case is a set of
 * rows as connectionPanelRows gives them, with the device's liveness.
 */

const row = extra => ({
  uuid: '1a2b3c4d-0000-4000-8000-000000000001', name: 'R1-Controller',
  driver: 'OPC UA', driverId: 'R1-Controller',
  metrics: 9, preferred: 0, preferredOnly: false, required: true, paused: false,
  inUse: null, fault: null, missing: false, live: 'up', connection: {},
  ...extra,
})
const plc = extra => row({
  uuid: '2a2b3c4d-0000-4000-8000-000000000002', name: 'Cell4-PLC', driver: 'MQTT',
  metrics: 1, required: false, ...extra,
})
const stream = extra => row({
  uuid: '3a2b3c4d-0000-4000-8000-000000000003', name: 'R1-Stream', driver: 'MQTT',
  metrics: 0, preferred: 7, preferredOnly: true, required: false, live: null, inUse: false,
  ...extra,
})

export const cases = [
  { title: 'Online, one required connection', online: true,
    rows: [row(), plc(), stream({ inUse: true })] },
  { title: 'Online, an optional connection down', online: true,
    rows: [row(), plc({ live: 'down' }), stream()] },
  { title: 'Online, nothing required', online: true,
    rows: [row({ required: false }), plc(), stream({ paused: true })] },
  { title: 'Offline, a required connection down', online: false,
    rows: [row({ live: 'down' }), plc({ live: 'up' }), stream()] },
  { title: 'Offline, waiting for a required connection', online: false,
    rows: [row({ live: 'starting' }), plc({ live: 'up' })] },
  { title: 'Offline, every connection down', online: false,
    rows: [row({ required: false, live: 'down' }), plc({ live: 'down' })] },
  { title: 'Offline, cause not published', online: false,
    rows: [row({ live: null }), plc({ live: null })] },
  { title: 'Preferred source fault, both uses, missing', online: true,
    rows: [row({ preferred: 3 }), stream({ fault: 'Disagreement', inUse: true }),
      plc({ missing: true, name: '4f2a91c4-0000-4000-8000-000000007be0', uuid: '4f2a91c4-0000-4000-8000-000000007be0', metrics: 2, live: null })] },
  { title: 'No connections', online: null, rows: [] },
  { title: 'No access', online: null, rows: [], noAccess: true },
]

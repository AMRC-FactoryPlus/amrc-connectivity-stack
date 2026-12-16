/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * Fixtures for the derived metric editor preview: a device with a few
 * metrics, a rule of each kind, and a made-up history for Recent data.
 * Not part of the shipped application.
 */

const C1 = 'c1c1c1c1-0000-4000-8000-0000000000c1'

export const derived_connections = [{ uuid: C1, name: 'PLC', driverName: 'Modbus' }]

export const derived_spec = {
  metrics: {
    'Axes/1/Position_rad': { type: 'Double' },
    'Status/Word': { type: 'UInt16' },
    'Program/Mode_Code': { type: 'Int32' },
    'Program/Cycle_Complete': { type: 'Boolean' },
    'Zones/1/Temp_C': { type: 'Double' },
    'Zones/2/Temp_C': { type: 'Double' },
    'Zones/3/Temp_C': { type: 'Double' },
    'Power/Active_W': { type: 'Double' },
    Out: { type: 'Double', derived: '' },
  },
  connections: { [C1]: { polled: true, poll_interval: 1000, name: 'PLC' } },
  first_connection: C1,
}

/* One rule per `rule` query value, with the metric type it publishes. */
export const derived_rules = {
  scale: ['Double', { Kind: 'Scale', Inputs: { rad: { Metric: 'Axes/1/Position_rad' } }, Scale: 180 / Math.PI }],
  bit: ['UInt8', { Kind: 'Bit', Inputs: { w: { Metric: 'Status/Word' } }, Bit: 8, Count: 4 }],
  map: ['String', { Kind: 'Map', Inputs: { code: { Metric: 'Program/Mode_Code' } },
    Map: [{ From: 10, To: 'Idle' }, { From: 20, To: 'In cycle' }, { From: 40, To: 'Alarm' }], Default: 'Unknown' }],
  formula: ['Double', { Kind: 'Formula',
    Inputs: { z1: { Metric: 'Zones/1/Temp_C' }, z2: { Metric: 'Zones/2/Temp_C' }, z3: { Metric: 'Zones/3/Temp_C' } },
    Formula: '(z1 + z2 + z3) / 3', Trigger: { On: 'All' }, Stale_After: 6000, Group: 'Zones' }],
  window: ['Double', { Kind: 'Window', Inputs: { p: { Metric: 'Power/Active_W' } }, Function: 'Mean', Period: 60000, Of: 'p / 1000' }],
  count: ['UInt32', { Kind: 'Count', Inputs: { mode: { Metric: 'Program/Mode_Code' } }, Of: 'mode == 40' }],
  between: ['Double', { Kind: 'Time_Between', Inputs: { done: { Metric: 'Program/Cycle_Complete' } } }],
  state: ['Double', { Kind: 'Time_In_State', Inputs: { mode: { Metric: 'Program/Mode_Code' } }, Of: 'mode == 20' }],
}

/* A made-up value of a metric at `s` seconds into the read. */
function value (path, s) {
  const wave = x => Math.sin(s * x) * 0.5 + Math.sin(s * x * 2.7) * 0.3
  switch (path) {
    case 'Axes/1/Position_rad': return +(Math.sin(s / 25) * 1.4).toFixed(3)
    case 'Status/Word': return 768 | (Math.floor(s / 40) % 2) | 2
    case 'Program/Mode_Code': return s % 120 < 100 ? 20 : (s > 230 && s < 250 ? 40 : 10)
    case 'Program/Cycle_Complete': return s % 120 >= 100 && s % 120 < 102
    case 'Zones/1/Temp_C': return 179 + wave(0.05) * 1.2
    case 'Zones/2/Temp_C': return 181 + wave(0.04)
    case 'Zones/3/Temp_C': return 183 + wave(0.06) * 1.1
    case 'Power/Active_W': return 11000 + wave(0.3) * 900 + (s % 120 < 100 ? 400 : -600)
    default: return wave(0.1)
  }
}

/* As i3xHistoryReader: values by path, every two seconds. */
export async function derived_history (paths, from, to) {
  const out = new Map()
  for (const p of paths) {
    const values = []
    for (let t = from; t <= to; t += 2000) values.push({ t, value: value(p, (t - from) / 1000) })
    out.set(p, values)
  }
  return out
}

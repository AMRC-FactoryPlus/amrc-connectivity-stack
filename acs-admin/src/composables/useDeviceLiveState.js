/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * What the Edge Agent publishes about one device's connections.
 *
 * Whether the device is alive comes from the Directory, then from its
 * births and deaths. For a device that reads through more than one
 * connection, or has preferred sources, the page also follows the
 * Edge Agent's metrics for each connection: Alerts/Connection/<driver
 * id>/Active (section 8.4 of
 * docs/design/2026-12-01-multiple-connections-design.md), and
 * Preferred_Source/<driver id>/In_Use and .../Fault (section 9 of
 * docs/design/2026-12-10-preferred-source-design.md). Following them
 * asks the device for a birth, so a device that needs none of them is
 * followed through its births and deaths alone.
 */

import { reactive } from 'vue'
import * as rx from 'rxjs'
import { SparkplugApp } from '@amrc-factoryplus/sparkplug-app'
import { PREFERRED_PREFIX } from '@amrc-factoryplus/service-client'

import { useServiceClientStore } from '@store/serviceClientStore.js'
import { CONNECTION_ALERT_PREFIX } from '@/lib/device-connections.js'

let app = null

const followed = name => typeof name === 'string'
  && (name.startsWith(PREFERRED_PREFIX) || name.startsWith(CONNECTION_ALERT_PREFIX))

/**
 * Follow a device.
 *
 * @param {string} device The device's UUID.
 * @param {object} [opts]
 * @param {boolean} [opts.metrics] Follow the connection metrics too.
 * @returns {{state: {online: boolean|null, values: object}, stop: function}}
 *   `state` is reactive. `values` holds the last value of each
 *   connection metric by name, and is emptied when the device dies.
 */
export function useDeviceLiveState (device, { metrics = false } = {}) {
  const state = reactive({ online: null, values: {} })
  const client = useServiceClientStore().client
  app ??= new SparkplugApp({ fplus: client }).init()
  let seen = false

  const alive = up => {
    seen = true
    state.online = up
    if (!up) state.values = {}
  }

  client.Directory.fetch(`v1/device/${device}`)
    .then(([st, info]) => {
      if (!seen && st === 200) state.online = !!info?.online
    })
    .catch(() => null)

  const packets = metrics
    ? rx.from(app).pipe(
      rx.map(a => a.device({ device })),
      rx.switchMap(d => rx.merge(
        d.births.pipe(rx.map(() => ({ type: 'BIRTH' }))),
        d.packets.pipe(rx.filter(p => p.type === 'DEATH')),
        d.metrics.pipe(
          rx.filter(m => followed(m?.name)),
          rx.map(m => ({ type: 'METRIC', m }))),
      )))
    : rx.from(app).pipe(
      rx.switchMap(a => rx.from(client.Directory.get_device_address(device)).pipe(
        rx.filter(addr => addr != null),
        rx.switchMap(addr => a.watch_address(addr, ['BIRTH', 'DEATH'])))))

  const sub = packets.subscribe({
    next: p => {
      if (p.type === 'BIRTH') alive(true)
      else if (p.type === 'DEATH') alive(false)
      else if (p.type === 'METRIC') state.values[p.m.name] = p.m.value
    },
    error: e => console.warn('Device connections: device watch failed', e),
  })
  return { state, stop: () => sub.unsubscribe() }
}

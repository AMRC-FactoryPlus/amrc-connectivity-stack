/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The Edge Agent's preferred source metrics of one device.
 *
 * For each connection a device uses for preferred sources the Edge
 * Agent publishes Preferred_Source/<driver id>/In_Use and .../Fault
 * (section 9 of docs/design/2026-12-10-preferred-source-design.md).
 * The device page follows them for the marker on each connection row.
 */

import { reactive } from 'vue'
import * as rx from 'rxjs'
import { SparkplugApp } from '@amrc-factoryplus/sparkplug-app'
import { PREFERRED_PREFIX } from '@amrc-factoryplus/service-client'

import { useServiceClientStore } from '@store/serviceClientStore.js'

let app = null

/**
 * Follow a device's preferred source metrics.
 *
 * @param {string} device The device's UUID.
 * @returns {{values: object, stop: function}} `values` holds the last
 *   value of each metric by name, and is reactive.
 */
export function usePreferredState (device) {
  const values = reactive({})
  const client = useServiceClientStore().client
  app ??= new SparkplugApp({ fplus: client }).init()
  const sub = rx.from(app).pipe(
    rx.switchMap(a => a.device({ device }).metrics),
    rx.filter(m => typeof m?.name === 'string' && m.name.startsWith(PREFERRED_PREFIX)),
  ).subscribe({
    next: m => { values[m.name] = m.value },
    error: e => console.warn('Preferred sources: device watch failed', e),
  })
  return { values, stop: () => sub.unsubscribe() }
}

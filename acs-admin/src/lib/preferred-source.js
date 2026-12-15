/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * A metric's preferred source, as the Manager edits it.
 *
 * An origin map metric that reads through a connection may have a
 * second source: Preferred_Connection, Preferred_Address and
 * Preferred_Path. The Edge Agent takes the metric's value from it while
 * it publishes (docs/design/2026-12-10-preferred-source-design.md).
 *
 * Everything here changes the metric given in place, because the
 * origin map editor keeps its model by reference. A key that goes is
 * set to null, so the save's merge patch removes it.
 */

/** The origin map keys of a preferred source. */
export const PREFERRED_KEYS = ['Preferred_Connection', 'Preferred_Address', 'Preferred_Path']

/** Whether a metric has a preferred source, or one being entered. */
export function hasPreferred (metric) {
  return !!metric && PREFERRED_KEYS.some(k => typeof metric[k] === 'string')
}

/**
 * Start a preferred source on a metric. The connection is the one
 * given; the address and path start empty.
 */
export function addPreferred (metric, connection, { hidePath = false } = {}) {
  metric.Preferred_Connection = connection
  metric.Preferred_Address = ''
  metric.Preferred_Path = hidePath ? null : ''
  return metric
}

/** Remove a metric's preferred source. */
export function removePreferred (metric) {
  for (const k of PREFERRED_KEYS)
    if (k in metric) metric[k] = null
  return metric
}

/**
 * Put a metric's preferred source on another connection. Its address
 * and path were written for the old connection's driver, so they are
 * cleared.
 */
export function setPreferredConnection (metric, connection, { hidePath = false } = {}) {
  if (metric.Preferred_Connection === connection) return metric
  metric.Preferred_Connection = connection
  metric.Preferred_Address = ''
  metric.Preferred_Path = hidePath ? null : ''
  return metric
}

/**
 * The connection a new preferred source starts on: the first of the
 * device's connections that the metric does not read through, or the
 * metric's own when the device has only that one.
 *
 * @param {string[]} connections The device's connections.
 * @param {string|null} own The connection the metric reads through.
 */
export function preferredStart (connections, own) {
  return connections.find(u => u !== own) ?? own ?? null
}

/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * The drivers the connection dialog offers, and how it finds the one
 * chosen.
 *
 * Since ACS 7 the built-in REST, MQTT, OPC UA and UDP DriverDefs are
 * kept, marked `hidden`, for connections on Edge Agents that still run
 * version 6 (acs-service-setup/lib/retired-drivers.js), and the split
 * DriverDefs that replace them have the same names. So a driver is
 * always chosen and found by its UUID, never by its name: by name, a
 * new connection could be saved on the hidden built-in driver, which a
 * version 7 Edge Agent can't run, and editing a connection could
 * quietly move it to the other driver of the same name.
 */

/* The label of a driver with no Info name. */
export const UNNAMED_DRIVER = 'Unnamed driver'

/**
 * Whether a driver can be offered for a new connection. It must have a
 * name to be picked by, a DriverDef to give it a form, and not be
 * hidden. A DriverDef with an image but no repository can never run:
 * an older service-setup made one, named "(unknown driver)", from the
 * shared image settings of an old edge-agent chart, and now hides it.
 *
 * @param {Object} driver - A driver store entry
 * @returns {boolean}
 */
export function offerable (driver) {
  const def = driver?.definition
  if (!def || def.hidden) return false
  if (typeof driver.name !== 'string' || !driver.name.trim()) return false
  if (def.image && !def.image.repository) return false
  return true
}

/**
 * The name to show for a driver.
 *
 * @param {Object} [driver] - A driver store entry
 * @returns {string}
 */
export function driverLabel (driver) {
  return driver?.name?.trim() || UNNAMED_DRIVER
}

/**
 * The drivers to offer for a connection, sorted by name. A driver that
 * can't be offered (see `offerable`) is still listed for a connection
 * that already uses it, so it shows as that connection's driver.
 *
 * @param {Array} drivers - The driver store entries
 * @param {string} [current] - The UUID of the driver the connection uses, if it exists already
 * @returns {Array} - The driver store entries to offer
 */
export function driverChoices (drivers, current) {
  return (drivers ?? [])
    .filter(d => offerable(d) || (current && d.uuid === current))
    .sort((a, b) => driverLabel(a).localeCompare(driverLabel(b)))
}

/**
 * The driver store entry with a UUID, or undefined.
 *
 * @param {Array} drivers - The driver store entries
 * @param {string} [uuid] - A DriverDef UUID
 * @returns {Object|undefined}
 */
export function driverByUuid (drivers, uuid) {
  if (!uuid) return
  return (drivers ?? []).find(d => d.uuid === uuid)
}

/**
 * Whether a driver's connections take a poll interval. A polled driver
 * reads at that interval. A driver with `pollInterval: true` is not
 * polled but still uses the interval, as the OPC UA driver samples its
 * subscriptions at it, so the dialog asks for the interval and keeps it.
 * @param {Object} [definition] - A DriverDef
 * @returns {boolean}
 */
export function takesPollInterval (definition) {
  return definition?.polled === true || definition?.pollInterval === true
}

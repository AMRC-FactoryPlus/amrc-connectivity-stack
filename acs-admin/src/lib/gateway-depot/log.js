/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/**
 * Reading a gateway's log into rows for the log viewer. The Gateway
 * Depot starts each line with the UTC time it was written, as in
 * `2026-12-16T08:16:54Z ==> Installing packages`. Lines from before it
 * did, and the installer's journal, have no time.
 */

const STAMPED = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)Z (.*)$/

/**
 * Split log text into rows of `{ at, clock, text }`. `at` is the full
 * UTC time and `clock` its time of day, both empty for a line with no
 * time. The newline that ends the log gives no row.
 */
export function parse_log (text) {
  if (!text) return []
  const lines = String(text).split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines.map(line => {
    const m = STAMPED.exec(line)
    return m
      ? { at: `${m[1]} ${m[2]} UTC`, clock: m[2], text: m[3] }
      : { at: '', clock: '', text: line }
  })
}

/** The rows whose text holds the filter, ignoring case. */
export function filter_rows (rows, filter) {
  const want = String(filter ?? '').trim().toLowerCase()
  if (!want) return rows
  return rows.filter(r => r.text.toLowerCase().includes(want))
}

/** A file name for a downloaded log, from the gateway's name and which log it is. */
export function log_file_name (gateway_name, which) {
  const base = [gateway_name, which]
    .filter(Boolean).join('-')
    .toLowerCase()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return (base || 'log') + '.txt'
}

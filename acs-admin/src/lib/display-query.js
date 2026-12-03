/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* How the Admin is shown, kept in the address so a link opens it the
 * same way, for a wall display for instance:
 *
 *   ?fullscreen=true   no menu or header
 *   ?theme=dark        dark colours
 *
 * Both are read whenever the address changes, and written back when
 * they change in the page. A parameter left out changes nothing. Pages
 * keep their own settings the same way, with query_with. */

export const THEMES = ['light', 'dark']

/** The display settings a query asks for: only those it names. */
export function display_from_query (query) {
  const out = {}
  const fs = query?.fullscreen
  if (fs === 'true' || fs === 'false') out.fullscreen = fs === 'true'
  if (THEMES.includes(query?.theme)) out.theme = query.theme
  return out
}

/** The query parameters for the display settings. The defaults are
 * left out, so an ordinary address stays clean. */
export function display_query ({ fullscreen, theme }) {
  return {
    fullscreen: fullscreen ? 'true' : undefined,
    theme: theme === 'dark' ? 'dark' : undefined,
  }
}

/**
 * `query` with `patch` applied: a value of undefined or null removes
 * that key. Null when nothing would change, so the caller can skip the
 * navigation.
 */
export function query_with (query, patch) {
  const next = { ...query }
  let changed = false
  for (const [k, v] of Object.entries(patch)) {
    if (v == null) {
      if (k in next) { delete next[k]; changed = true }
    }
    else if (next[k] !== String(v)) {
      next[k] = String(v)
      changed = true
    }
  }
  return changed ? next : null
}

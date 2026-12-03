/*
 * Copyright (c) University of Sheffield AMRC 2025.
 */

import { defineStore } from 'pinia'

/* The panel beside the rail: its usual width, and how far it drags. */
export const PANEL_WIDTH = 240
export const PANEL_MIN = 200
export const PANEL_MAX = 560

/** A panel width kept inside the limits. */
export function clamp_panel (w) {
  return Math.min(PANEL_MAX, Math.max(PANEL_MIN, Math.round(Number(w) || PANEL_WIDTH)))
}

export const useLayoutStore = defineStore('layout', {
  state: () => {
    return {
      fullscreen: false,
      /* light or dark, from the button in the rail or the address
       * (lib/display-query.js). The address wins. */
      theme: 'light',
      ready: true,
      /* The rail area whose panel shows, and whether the panel is open. */
      area: null,
      panel: true,
      /* The panel's width in pixels; the user can drag it wider. */
      panel_width: PANEL_WIDTH,
    }
  },
  /* The panel's open state and width, and the theme, last across
   * reloads. */
  persist: {
    enabled: true,
    strategies: [{ storage: localStorage, paths: ['panel', 'panel_width', 'theme'] }],
  },
  actions: {
    toggleFullscreen (state = null) {
      if (state !== null) {
        this.fullscreen = state
      }
      else {
        this.fullscreen = !this.fullscreen
      }
    },
  },
})

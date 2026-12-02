/*
 * Copyright (c) University of Sheffield AMRC 2025.
 */

import { defineStore } from 'pinia'

export const useLayoutStore = defineStore('layout', {
  state: () => {
    return {
      fullscreen: false,
      ready: true,
      /* The rail area whose panel shows, and whether the panel is open. */
      area: null,
      panel: true,
    }
  },
  /* The panel's open state lasts across reloads. */
  persist: {
    enabled: true,
    strategies: [{ storage: localStorage, paths: ['panel'] }],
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

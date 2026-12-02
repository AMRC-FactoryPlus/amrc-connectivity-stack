/*
 * Copyright (c) University of Sheffield AMRC 2025.
 */

import { defineStore } from 'pinia'

export const useUserSettingsStore = defineStore('usersettings', {
  state: () => ({
    useYaml: false,
    theme: 'system', // 'light' | 'dark' | 'system'
  }),
  actions: {
    setUseYaml(useYaml) {
      this.useYaml = useYaml
    },
    setTheme(theme) {
      this.theme = theme
    }
  },
  persist: {
    enabled: true,
    strategies: [{ key: 'usersettings', storage: localStorage }],
  }
})

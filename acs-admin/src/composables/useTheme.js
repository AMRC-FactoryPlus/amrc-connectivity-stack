/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { computed, ref, watch } from 'vue'
import { useUserSettingsStore } from '@/store/useUserSettingsStore.js'

/* One listener and one DOM watcher for the whole app, shared by every
 * caller (the header's toggle, the Explorer's host wiring), rather than
 * each call-site creating its own. */
const media = window.matchMedia('(prefers-color-scheme: dark)')
let singleton = null

/**
 * The console's theme: 'light' | 'dark' | 'system', persisted in
 * useUserSettingsStore. Applies the resolved theme as a `dark` class on
 * <html> as a side effect, so this must be called at least once from
 * somewhere that runs after the Pinia plugin is installed (App.vue's
 * setup() does).
 */
export function useTheme () {
  return singleton ??= create()
}

function create () {
  const settings = useUserSettingsStore()
  const system_dark = ref(media.matches)
  media.addEventListener('change', e => { system_dark.value = e.matches })

  const resolvedTheme = computed(() =>
    settings.theme === 'system' ? (system_dark.value ? 'dark' : 'light') : settings.theme)

  watch(resolvedTheme, theme => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
  }, { immediate: true })

  return {
    theme: computed(() => settings.theme),
    resolvedTheme,
    setTheme: settings.setTheme,
  }
}

/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* Vitest takes this in preference to vite.config.js. The app config
 * pulls in the import-meta-env plugin, which needs a populated .env that
 * the unit tests have no use for. The schema library under test is plain
 * ES modules with no Vue or browser dependency. */

import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  /* Compiles .vue files for the component smoke tests, which mount in
   * jsdom. The plain-module tests do not use it. */
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@store': fileURLToPath(new URL('./src/store', import.meta.url)),
      '@components': fileURLToPath(new URL('./src/components', import.meta.url)),
      '@pages': fileURLToPath(new URL('./src/pages', import.meta.url)),
      '@composables': fileURLToPath(new URL('./src/composables', import.meta.url)),
      '@utils': fileURLToPath(new URL('./src/utils', import.meta.url)),
      /* The rule library is TypeScript, and its package serves Node a
       * build only the Edge Agent image makes. Compile the source, as
       * the app build does. */
      '@amrc-factoryplus/derived-metrics': fileURLToPath(
        new URL('../lib/js-derived-metrics/lib/index.ts', import.meta.url)),
    },
    /* The rx libraries are linked from lib/, and resolve their own
     * dependencies from there. A checkout that has not installed them
     * (a fresh worktree) then has no rxjs for them at all. Take these
     * from acs-admin instead, which also keeps one copy of each. */
    dedupe: ['rxjs', 'immutable'],
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
    setupFiles: ['test/setup-calendar-zone.js'],
  },
})

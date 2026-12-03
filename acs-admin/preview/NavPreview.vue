<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!--
  - Design preview of the navigation for a user with a given set of
  - permissions: the icon rail, the panel for the area of `page`, and
  - the page itself. Home, the Visualiser and Live Activity are the real pages, on
  - fixture data (home-fixtures.js); other pages show behind their
  - access gate. Built from the same components as App.vue. See
  - README.md for the query parameters.
  -
  - Not part of the shipped application.
  -->

<template>
  <SidebarProvider class="h-svh overflow-hidden bg-white dark:bg-graphite-950">
    <NavRail/>
    <NavPanel/>
    <SidebarInset class="min-w-0 overflow-y-auto">
      <header class="sticky top-0 z-10 flex h-16 shrink-0 items-center justify-between border-b bg-white px-4 lg:px-6 dark:border-graphite-800 dark:bg-graphite-950 dark:text-graphite-100">
        <div class="flex items-center gap-2">
          <i :class="`fa-solid fa-${$route.params.deviceuuid ? 'microchip' : page?.icon ?? 'house'}`"></i>
          <h3 class="text-lg font-bold tracking-tight">{{ $route.params.deviceuuid ? 'Device' : page?.title ?? 'Home' }}</h3>
        </div>
        <div class="flex items-center gap-1">
          <button type="button" class="mr-2 hidden h-9 w-56 items-center gap-2 rounded-md border bg-white px-3 text-sm text-slate-400 hover:bg-slate-50 sm:flex dark:border-graphite-700 dark:bg-graphite-900 dark:hover:bg-graphite-800"
                  @click="search = true">
            <i class="fa-solid fa-magnifying-glass text-xs"></i>
            <span>Search</span>
            <kbd class="ml-auto rounded border bg-slate-50 px-1.5 font-sans text-[11px] text-slate-500 dark:border-graphite-700 dark:bg-graphite-800 dark:text-graphite-400">⌘K</kbd>
          </button>
          <Button title="Toggle fullscreen" variant="ghost" size="icon"><i class="fa-solid fa-expand"></i></Button>
          <Badge variant="outline" class="ml-2 gap-1 font-mono font-medium text-slate-700 dark:border-graphite-700 dark:text-graphite-300" title="ACS version">
            <span class="text-slate-400 dark:text-graphite-500">ACS</span>{{ version }}
          </Badge>
        </div>
      </header>
      <main class="flex flex-col p-4 lg:p-6">
        <!-- `#/edge-clusters/c/nodes/n/devices/<uuid>?surface=nav` shows
             the real device page, which gates its own parts. -->
        <Device v-if="$route.params.deviceuuid"/>
        <Home v-else-if="!page || page.key === 'home'"/>
        <PageGate v-else :section="page.key">
          <Visualiser v-if="page.key === 'visualiser'"/>
          <Activity v-else-if="page.key === 'activity'"/>
          <PinnedData v-else-if="$route.path === '/datasets/pinned'"/>
          <Datasets v-else-if="page.key === 'datasets'"/>
          <div v-else class="p-10 text-sm text-gray-500">The {{ page.title }} page shows here.</div>
        </PageGate>
      </main>
    </SidebarInset>
    <HierarchySearch v-model:open="search"/>
  </SidebarProvider>
</template>

<script>
import NavRail from '@components/Nav/NavRail.vue'
import NavPanel from '@components/Nav/NavPanel.vue'
import PageGate from '@components/PageGate.vue'
import Device from '@pages/EdgeManager/Devices/Device.vue'
import Home from '@pages/Home.vue'
import Visualiser from '@pages/Visualiser.vue'
import Activity from '@pages/Activity.vue'
import Datasets from '@pages/Datasets/Datasets.vue'
import PinnedData from '@pages/Datasets/PinnedData.vue'
import HierarchySearch from '@components/Search/HierarchySearch.vue'
import { useEventListener } from '@vueuse/core'
import { ref } from 'vue'
import { is_search_shortcut } from '@/lib/explorer-search.js'
import { Badge } from '@components/ui/badge'
import { Button } from '@components/ui/button'
import { SidebarInset, SidebarProvider } from '@components/ui/sidebar'
import { area_of, section } from '@/lib/access/sections.js'
import { useLayoutStore } from '@/store/layoutStore.js'
import { ACS_VERSION } from '@/lib/version.js'

export default {
  name: 'NavPreview',

  components: {
    NavRail, NavPanel, PageGate, Device, Home, Visualiser, Activity, Datasets, PinnedData, HierarchySearch,
    Badge, Button, SidebarInset, SidebarProvider,
  },

  setup () {
    // ⌘K opens the search, as in App.vue.
    const search = ref(false)
    useEventListener(window, 'keydown', event => {
      if (!is_search_shortcut(event)) return
      event.preventDefault()
      search.value = true
    })
    return { l: useLayoutStore(), search }
  },

  /* &theme=dark starts the preview dark, as the Admin's own address
   * does (lib/display-query.js). */
  created () {
    const t = this.$route.query.theme
    if (t === 'light' || t === 'dark') this.l.theme = t
  },

  computed: {
    version: () => ACS_VERSION.replace(/^\((.*)\)$/, '$1'),

    page () {
      // Search and the pins bar go to the Datasets pages by path.
      if (this.$route.path.startsWith('/datasets')) return section('datasets')
      return section(this.$route.query.page ?? 'home')
    },
  },

  /* The rail follows the page asked for, as App.vue follows the route. */
  watch: {
    page: {
      immediate: true,
      handler (p) {
        this.l.area = p?.key && p.key !== 'home' ? area_of({ path: p.href }) : 'home'
      },
    },
    /* Light or dark, as App.vue sets it, from the button in the rail. */
    'l.theme': {
      immediate: true,
      handler (t) {
        document.documentElement.classList.toggle('dark', t === 'dark')
      },
    },
  },
}
</script>

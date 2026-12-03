<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<template>
  <Toaster visible-toasts="5" rich-colors class="pointer-events-auto"/>
  <SidebarProvider class="h-svh overflow-hidden bg-white dark:bg-graphite-950">
    <template v-if="!l.fullscreen && s.loaded">
      <NavRail @logout="logout"/>
      <NavPanel/>
    </template>

    <SidebarInset>
      <header v-if="!l.fullscreen && s.loaded"
          class="flex justify-between items-center border-b px-4 h-16 flex-shrink-0 lg:px-6 sticky top-0 bg-white z-10 dark:border-graphite-800 dark:bg-graphite-950 dark:text-graphite-100">
        <div class="flex items-center justify-center gap-2">
          <Button v-if="!l.panel && l.area && l.area !== 'home'" variant="ghost" size="icon"
              title="Show panel" aria-label="Show panel" class="hidden md:inline-flex -ml-2" @click="l.panel = true">
            <i class="fa-solid fa-angles-right text-xs"></i>
          </Button>
          <i :class="`fa-solid fa-${$route.meta.icon}`"></i>
          <h3 class="text-lg font-bold tracking-tight">{{$route.meta.name}}</h3>
        </div>
        <div class="flex items-center justify-center gap-1">
          <button v-if="can_search" type="button" @click="open_search"
              class="mr-2 hidden h-9 w-56 items-center gap-2 rounded-md border bg-white px-3 text-sm text-slate-400 hover:bg-slate-50 sm:flex dark:border-graphite-700 dark:bg-graphite-900 dark:hover:bg-graphite-800">
            <i class="fa-solid fa-magnifying-glass text-xs"></i>
            <span>Search</span>
            <kbd class="ml-auto rounded border bg-slate-50 px-1.5 font-sans text-[11px] text-slate-500 dark:border-graphite-700 dark:bg-graphite-800 dark:text-graphite-400">{{ search_keys }}</kbd>
          </button>
          <Button title="Toggle fullscreen" variant="ghost" size="icon" @click="l.toggleFullscreen"><i class="fa-solid fa-expand"></i></Button>
          <Badge variant="outline" class="ml-2 gap-1 font-mono font-medium text-slate-700 dark:border-graphite-700 dark:text-graphite-300" title="ACS version">
            <span class="text-slate-400 dark:text-graphite-500">ACS</span>{{ acs_version.replace(/^\((.*)\)$/, '$1') }}
          </Badge>
        </div>
      </header>

      <main class="flex flex-col max-h-[calc(100vh-4rem)] lg:gap-4 lg:pt-4 lg:px-4 flex-grow-0 overflow-y-auto pb-4">
        <NewClusterDialog/>
        <NewEdgeDeploymentDialog/>
        <MoveHostDialog/>
        <NewDeviceDialog/>
        <NewConnectionDialog/>
        <NewBridgeDialog/>
        <NewISA95NodeDialog/>
        <BulkPlacementImportDialog/>
        <MergeISA95NodeDialog/>
        <MoveISA95NodeDialog/>
        <!-- A page the user can't read says so, rather than loading
             for ever. See lib/access/sections.js. -->
        <RouterView v-slot="{ Component, route }">
          <PageGate :section="route.meta.section">
            <component :is="Component"/>
          </PageGate>
        </RouterView>
        <!-- Kept from the first visit to the Explorer page until
             sign-out, and hidden on other pages, so the Explorer keeps
             its subscriptions and pop-out window while you look
             elsewhere. See ExplorerFrame.vue. -->
        <ExplorerFrame v-if="explorer_kept && s.loaded && can_explore" v-show="$route.path === '/explorer'"/>
        <HierarchySearch v-if="s.loaded && can_search" v-model:open="search_open"/>
      </main>
    </SidebarInset>
  </SidebarProvider>
</template>

<script>
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet'
import NavRail from '@/components/Nav/NavRail.vue'
import NavPanel from '@/components/Nav/NavPanel.vue'
import PageGate from '@/components/PageGate.vue'
import { useServiceClientStore } from '@/store/serviceClientStore.js'
import { oidc_session } from '@/lib/oidc.js'
import { useLayoutStore } from '@/store/layoutStore.js'
import { useAccessStore } from '@/store/useAccessStore.js'
import { area_of, can_see } from '@/lib/access/sections.js'
import { useEventListener } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { is_search_shortcut, request_explorer_search } from '@/lib/explorer-search.js'
import { display_from_query, display_query, query_with } from '@/lib/display-query.js'
import { Toaster } from '@/components/ui/sonner'
import { Sidebar, SidebarContent, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarInput, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarRail, SidebarTrigger } from '@/components/ui/sidebar'
import NewClusterDialog from '@components/EdgeManager/EdgeClusters/NewClusterDialog.vue'
import NewEdgeDeploymentDialog from '@components/EdgeManager/Nodes/NewEdgeDeploymentDialog.vue'
import MoveHostDialog from '@components/EdgeManager/Nodes/MoveHostDialog.vue'
import NewConnectionDialog from '@components/EdgeManager/Connections/NewConnectionDialog.vue'
import NewDeviceDialog from '@components/EdgeManager/Devices/NewDeviceDialog.vue'
import NewBridgeDialog from '@components/Bridges/NewBridgeDialog.vue'
import NewISA95NodeDialog from '@components/ISA95/NewISA95NodeDialog.vue'
import BulkPlacementImportDialog from '@components/ISA95/BulkPlacementImportDialog.vue'
import MergeISA95NodeDialog from '@components/ISA95/MergeISA95NodeDialog.vue'
import MoveISA95NodeDialog from '@components/ISA95/MoveISA95NodeDialog.vue'
import { ACS_VERSION } from '@/lib/version.js'

export default {
  name: 'App',

  setup () {
    const l = useLayoutStore()

    /* A bare Esc that nothing else used toggles full screen. Esc with a
     * modifier, in a text box, or while a dialog or menu is open is
     * left alone, so it still closes things and the browser's own
     * shortcuts still work. */
    useEventListener(window, 'keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const active = document.activeElement
      if (active?.matches?.('input, textarea, select') || active?.isContentEditable) return
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return
      l.toggleFullscreen()
    })

    const router = useRouter()
    const route = useRoute()

    /* Full screen and the theme follow the address, so a link can open
     * the Admin as a wall display: ?fullscreen=true&theme=dark. The
     * address is read whenever it changes, and a change in the page
     * (Esc, say) is written back, so the address always shows the
     * current state. A parameter left out changes nothing, so moving
     * to a page that does not name them keeps them as they are. */
    watch(() => display_from_query(route.query), want => {
      if (want.fullscreen !== undefined) l.toggleFullscreen(want.fullscreen)
      if (want.theme) l.theme = want.theme
    }, { immediate: true, deep: true })
    watch(() => l.theme, t => document.documentElement.classList.toggle('dark', t === 'dark'),
      { immediate: true })
    router.isReady().then(() => {
      watch(() => [l.fullscreen, l.theme, route.path], () => {
        const next = query_with(route.query, display_query(l))
        if (next) router.replace({ query: next })
      }, { immediate: true })
    })

    /* ⌘K / Ctrl+K on any page opens the search, and so does the search
     * box in the header. It finds levels, devices, components and
     * metrics and opens the Datasets Tree view at the one chosen. On the
     * Explorer page it opens the Explorer's own search instead. */
    const search_open = ref(false)
    const open_search = () => {
      if (router.currentRoute.value.path === '/explorer') request_explorer_search()
      else search_open.value = true
    }
    useEventListener(window, 'keydown', event => {
      if (!is_search_shortcut(event)) return
      event.preventDefault()
      open_search()
    })
    const search_keys = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'

    /* The rail highlights, and the panel lists, the area of the page
     * the user is on. */
    watch(() => router.currentRoute.value, route => {
      const area = area_of(route)
      if (area) l.area = area
    }, { immediate: true })

    /* The Explorer's frame is made on the first visit to its page and
     * dropped at sign-out, so the next user starts afresh. */
    const s = useServiceClientStore()
    const explorer_kept = ref(false)
    watch(() => router.currentRoute.value.path, path => {
      if (path === '/explorer') explorer_kept.value = true
    }, { immediate: true })
    watch(() => s.loaded, loaded => {
      if (!loaded) explorer_kept.value = router.currentRoute.value.path === '/explorer'
    })

    /* The Explorer's frame is not made for someone who can't read
     * anything through i3X: its page says so instead. */
    const access = useAccessStore()
    const can_explore = computed(() => can_see(access.check, 'explorer'))
    // The search opens the Datasets page, or the Explorer's search.
    const can_search = computed(() => can_explore.value || can_see(access.check, 'datasets'))

    return {
      acs_version: ACS_VERSION,
      explorer_kept,
      can_explore,
      can_search,
      search_open,
      open_search,
      search_keys,
      s,
      l,
    }
  },

  components: {
    ExplorerFrame: defineAsyncComponent(() => import('@components/Explorer/ExplorerFrame.vue')),
    HierarchySearch: defineAsyncComponent(() => import('@components/Search/HierarchySearch.vue')),
    NewClusterDialog,
    NewEdgeDeploymentDialog,
    MoveHostDialog,
    NewDeviceDialog,
    Sidebar,
    SidebarContent,
    SidebarGroup,
    SidebarGroupContent,
    SidebarGroupLabel,
    SidebarHeader,
    SidebarInput,
    SidebarInset,
    SidebarMenu,
    SidebarMenuButton,
    SidebarMenuItem,
    SidebarProvider,
    SidebarRail,
    SidebarTrigger,
    Badge,
    Button,
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    Input,
    Sheet,
    SheetContent,
    SheetTrigger,
    NavRail,
    NavPanel,
    PageGate,
    Toaster,
    NewConnectionDialog,
    NewBridgeDialog,
    NewISA95NodeDialog,
    BulkPlacementImportDialog,
    MergeISA95NodeDialog,
    MoveISA95NodeDialog,
  },

  methods: {
    logout(){
      // Cleanup the client store state.
      this.s.logout();
      // With Keycloak, end its session too; it sends the browser back
      // here, which asks the person to sign in again.
      const oidc = oidc_session();
      if (oidc) {
        oidc.sign_out();
        return;
      }
      this.$router.push("/login");
    }
  },

  data () {
    return {}
  },
}
</script>

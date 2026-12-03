<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The panel beside the rail: the pages of the area the user is in,
     and for Edge the tree of clusters, nodes and devices. Only pages
     the user can open are listed (lib/access/sections.js). Platform
     Manager carries a red count of blocked edge clusters. -->
<script setup>
import { computed, onBeforeUnmount, onUnmounted, ref, watch } from 'vue'
import { Badge } from '@components/ui/badge'
import { useAccessStore } from '@/store/useAccessStore.js'
import { usePlatformStore } from '@/store/usePlatformStore.js'
import { PANEL_WIDTH, clamp_panel, useLayoutStore } from '@/store/layoutStore.js'
import { rail_areas } from '@/lib/access/sections.js'
import EdgeNav from '@/components/Nav/EdgeNav.vue'

const access = useAccessStore()
const l = useLayoutStore()

const area = computed(() =>
  rail_areas(access.check).find(a => a.key === l.area && a.key !== 'home') ?? null)

/* The blocked count needs the estate, so the panel asks for it every
 * minute while it lists Platform Manager. */
const platform = usePlatformStore()
const WATCHER = 'nav'
const shows_platform = computed(() => area.value?.items.some(i => i.key === 'platform_manager') ?? false)
watch(shows_platform, shows => shows ? platform.watch(WATCHER, 60000) : platform.unwatch(WATCHER), { immediate: true })
onUnmounted(() => platform.unwatch(WATCHER))

const count = item => item.key === 'platform_manager' ? platform.blocked : 0

/* Drag the right edge to resize; double-click it to put it back.
 * The arrow keys move it too, for the keyboard. */
const width = computed(() => clamp_panel(l.panel_width))
const dragging = ref(false)
let start = null

function move (e) {
  l.panel_width = clamp_panel(start.w + e.clientX - start.x)
}
function stop () {
  dragging.value = false
  window.removeEventListener('pointermove', move)
  window.removeEventListener('pointerup', stop)
  document.body.style.removeProperty('cursor')
  document.body.style.removeProperty('user-select')
}
function grab (e) {
  start = { x: e.clientX, w: width.value }
  dragging.value = true
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', stop)
  /* Keep the cursor and stop text selection while the pointer is
   * over the page rather than the handle. */
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
}
function nudge (by) {
  l.panel_width = clamp_panel(width.value + by)
}
onBeforeUnmount(stop)
</script>

<template>
  <aside v-if="area && l.panel" :aria-label="area.title" :style="{ width: `${width}px` }"
      class="relative hidden shrink-0 flex-col border-r bg-white md:flex">
    <div role="separator" aria-orientation="vertical" tabindex="0"
        aria-label="Resize panel" title="Drag to resize, double-click to reset"
        :aria-valuenow="width" :aria-valuemin="200" :aria-valuemax="560"
        class="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 after:transition-colors hover:after:bg-slate-300 focus-visible:outline-none focus-visible:after:bg-slate-950"
        :class="dragging && 'after:bg-slate-400'"
        @pointerdown.prevent="grab" @dblclick="l.panel_width = PANEL_WIDTH"
        @keydown.left.prevent="nudge(-16)" @keydown.right.prevent="nudge(16)"></div>
    <div class="flex h-16 shrink-0 items-center justify-between border-b px-4">
      <h2 class="text-base font-semibold tracking-tight">{{ area.title }}</h2>
      <button type="button" title="Hide panel" aria-label="Hide panel" @click="l.panel = false"
          class="flex size-7 items-center justify-center rounded-md text-slate-900 hover:bg-slate-100">
        <i class="fa-solid fa-angles-left text-xs"></i>
      </button>
    </div>
    <div class="flex-1 overflow-y-auto py-3">
      <ul v-if="area.items.length" class="flex flex-col gap-0.5 px-2">
        <li v-for="item in area.items" :key="item.key">
          <RouterLink :to="item.href"
              class="flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-slate-900 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-950"
              :class="($route.meta.section === item.key || $route.meta.name === item.title) && 'bg-slate-100 font-medium'">
            <i :class="`fa-solid fa-${item.icon} fa-fw text-xs text-slate-900`"></i>
            <span>{{ item.title }}</span>
            <Badge v-if="count(item)" variant="destructive" class="ml-auto px-1.5 tabular-nums"
                :aria-label="`${count(item)} edge cluster${count(item) === 1 ? '' : 's'} blocked`">{{ count(item) }}</Badge>
          </RouterLink>
        </li>
      </ul>
      <div v-if="area.tree" class="mt-3 border-t pt-2">
        <EdgeNav/>
      </div>
    </div>
  </aside>
</template>

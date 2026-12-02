<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The panel beside the rail: the pages of the area the user is in,
     and for Edge the tree of clusters, nodes and devices. Only pages
     the user can open are listed (lib/access/sections.js). -->
<script setup>
import { computed } from 'vue'
import { useAccessStore } from '@/store/useAccessStore.js'
import { useLayoutStore } from '@/store/layoutStore.js'
import { rail_areas } from '@/lib/access/sections.js'
import EdgeNav from '@/components/Nav/EdgeNav.vue'

const access = useAccessStore()
const l = useLayoutStore()

const area = computed(() =>
  rail_areas(access.check).find(a => a.key === l.area && a.key !== 'home') ?? null)
</script>

<template>
  <aside v-if="area && l.panel" :aria-label="area.title"
      class="hidden w-60 shrink-0 flex-col border-r bg-white md:flex">
    <div class="flex h-16 shrink-0 items-center justify-between border-b px-4">
      <h2 class="text-base font-semibold tracking-tight">{{ area.title }}</h2>
      <button type="button" title="Hide panel" aria-label="Hide panel" @click="l.panel = false"
          class="flex size-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-900">
        <i class="fa-solid fa-angles-left text-xs"></i>
      </button>
    </div>
    <div class="flex-1 overflow-y-auto py-3">
      <ul v-if="area.items.length" class="flex flex-col gap-0.5 px-2">
        <li v-for="item in area.items" :key="item.key">
          <RouterLink :to="item.href"
              class="flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-950"
              :class="($route.meta.section === item.key || $route.meta.name === item.title) && 'bg-slate-100 font-medium text-slate-900'">
            <i :class="`fa-solid fa-${item.icon} fa-fw text-xs text-slate-400`"></i>
            <span>{{ item.title }}</span>
          </RouterLink>
        </li>
      </ul>
      <div v-if="area.tree" class="mt-3 border-t pt-2">
        <EdgeNav/>
      </div>
    </div>
  </aside>
</template>

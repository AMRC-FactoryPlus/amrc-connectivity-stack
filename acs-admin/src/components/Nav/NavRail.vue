<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The icon rail down the left edge: one icon per area of the Admin.
     An area shows only when the user can open something in it
     (lib/access/sections.js). Choosing an area opens its first page,
     and the panel beside the rail lists the rest. -->
<script setup>
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useServiceClientStore } from '@/store/serviceClientStore.js'
import { useAccessStore } from '@/store/useAccessStore.js'
import { useLayoutStore } from '@/store/layoutStore.js'
import { Status } from '@/lib/access/acl.js'
import { rail_areas } from '@/lib/access/sections.js'
import { ACS_VERSION } from '@/lib/version.js'

const s = useServiceClientStore()
const access = useAccessStore()
const l = useLayoutStore()
const router = useRouter()

const areas = computed(() => rail_areas(access.check))
const loading = computed(() => s.loaded && access.check.status === Status.Loading)

function choose (area) {
  if (area.key === 'home') return router.push('/')
  l.panel = true
  /* An area with no page of its own (Edge for someone who can only
   * read the cluster tree) just opens its panel. */
  if (area.key === l.area || !area.items.length) {
    l.area = area.key
    return
  }
  router.push(area.items[0].href)
}
</script>

<template>
  <nav aria-label="Main" class="flex w-14 shrink-0 flex-col items-center gap-1 border-r bg-white py-3">
    <RouterLink to="/" class="mb-3 flex size-8 items-center justify-center" :title="`ACS ${ACS_VERSION}`">
      <img src="/favicon.svg" alt="ACS home" class="size-6">
    </RouterLink>

    <Tooltip v-for="area in areas" :key="area.key">
      <TooltipTrigger as-child>
        <button type="button" @click="choose(area)"
            :aria-label="area.title"
            :aria-current="l.area === area.key ? 'page' : undefined"
            class="flex size-10 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950"
            :class="l.area === area.key && 'bg-slate-900 text-white hover:bg-slate-900/90 hover:text-white'">
          <i :class="`fa-solid fa-${area.icon} fa-fw`"></i>
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">{{ area.title }}</TooltipContent>
    </Tooltip>
    <template v-if="loading">
      <div v-for="n in 3" :key="n" class="size-10 animate-pulse rounded-md bg-slate-100" aria-hidden="true"></div>
    </template>

    <div class="mt-auto flex flex-col items-center gap-1">
      <Tooltip>
        <TooltipTrigger as-child>
          <a href="https://factoryplus.app.amrc.co.uk" target="_blank" rel="noopener" aria-label="About Factory+"
              class="flex size-10 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900">
            <i class="fa-solid fa-circle-info fa-fw"></i>
          </a>
        </TooltipTrigger>
        <TooltipContent side="right">ACS is an implementation of the Factory+ framework</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger as-child>
          <div tabindex="0" :aria-label="`Signed in as ${s.username}`"
              class="flex size-8 items-center justify-center rounded-full bg-slate-200 text-xs font-semibold uppercase text-slate-700">
            {{ (s.username ?? '?').slice(0, 1) }}
          </div>
        </TooltipTrigger>
        <TooltipContent side="right">{{ s.username }} · ACS {{ ACS_VERSION }}</TooltipContent>
      </Tooltip>
    </div>
  </nav>
</template>

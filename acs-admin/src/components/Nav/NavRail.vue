<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The icon rail down the left edge: one icon per area of the Admin.
     An area shows only when the user can open something in it
     (lib/access/sections.js). Choosing an area opens its first page,
     and the panel beside the rail lists the rest. At the foot, the sun
     or moon switches between light and dark, and the avatar opens the
     account menu: who is signed in, and Log out. -->
<script setup>
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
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
const emit = defineEmits(['logout'])

const areas = computed(() => rail_areas(access.check))
const dark = computed(() => l.theme === 'dark')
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
  <nav aria-label="Main" class="flex w-14 shrink-0 flex-col items-center gap-1 border-r bg-white py-3 dark:border-graphite-800 dark:bg-graphite-950">
    <RouterLink to="/" class="mb-3 flex size-8 items-center justify-center" :title="`ACS ${ACS_VERSION}`">
      <img src="/favicon.svg" alt="ACS home" class="size-6">
    </RouterLink>

    <Tooltip v-for="area in areas" :key="area.key">
      <TooltipTrigger as-child>
        <button type="button" @click="choose(area)"
            :aria-label="area.title"
            :aria-current="l.area === area.key ? 'page' : undefined"
            class="flex size-10 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950"
            :class="l.area === area.key ? 'bg-slate-900 text-white hover:bg-slate-900/90 dark:bg-graphite-700' : 'text-slate-900 hover:bg-slate-100 dark:text-graphite-300 dark:hover:bg-graphite-800'">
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
          <button type="button" :aria-label="dark ? 'Light mode' : 'Dark mode'" @click="l.theme = dark ? 'light' : 'dark'"
              class="flex size-10 items-center justify-center rounded-md text-slate-900 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950 dark:text-graphite-300 dark:hover:bg-graphite-800">
            <i :class="dark ? 'fa-solid fa-sun fa-fw' : 'fa-solid fa-moon fa-fw'"></i>
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">{{ dark ? 'Light mode' : 'Dark mode' }}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger as-child>
          <a href="https://factoryplus.app.amrc.co.uk" target="_blank" rel="noopener" aria-label="About Factory+"
              class="flex size-10 items-center justify-center rounded-md text-slate-900 hover:bg-slate-100 dark:text-graphite-300 dark:hover:bg-graphite-800">
            <i class="fa-solid fa-circle-info fa-fw"></i>
          </a>
        </TooltipTrigger>
        <TooltipContent side="right">ACS is an implementation of the Factory+ framework</TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <button type="button" :aria-label="`Account: ${s.username}`" title="Account"
              class="mt-1 flex size-8 items-center justify-center rounded-full bg-slate-200 text-xs font-semibold uppercase text-slate-900 hover:bg-slate-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950 focus-visible:ring-offset-2 data-[state=open]:bg-slate-900 data-[state=open]:text-white">
            {{ (s.username ?? '?').slice(0, 1) }}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="end" :side-offset="8" class="w-60">
          <DropdownMenuLabel class="flex flex-col gap-0.5 font-normal">
            <span class="text-xs text-slate-500">Signed in as</span>
            <span class="truncate font-medium text-slate-900" :title="s.username">{{ s.username }}</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem class="gap-2" @select="emit('logout')">
            <i class="fa-solid fa-arrow-right-from-bracket fa-fw text-xs"></i>Log out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  </nav>
</template>

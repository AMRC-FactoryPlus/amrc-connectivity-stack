<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Datasets list's "Includes device" filter: a button that opens a
     search of the devices the pages know of. Typing matches as the ⌘K
     search does, on the name and the ISA-95 path, and lists the first
     SEARCH_MAX matches, so a site with thousands of devices stays quick. -->
<template>
  <Popover v-model:open="open">
    <div class="inline-flex h-9 items-center rounded-md border text-sm"
         :class="device ? 'border-slate-300 bg-slate-100 text-slate-900' : 'border-slate-200 bg-white text-slate-700'">
      <PopoverTrigger as-child>
        <button type="button" class="flex h-full min-w-0 items-center gap-2 rounded-md px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950"
                :title="device ? deviceLabel : undefined">
          <i class="fa-solid fa-microchip text-xs" :class="device ? 'text-slate-500' : 'text-slate-400'"></i>
          <span class="max-w-[16rem] truncate">{{ device ? `Includes ${deviceName}` : 'Includes device' }}</span>
          <i v-if="!device" class="fa-solid fa-chevron-down text-[10px] text-slate-400"></i>
        </button>
      </PopoverTrigger>
      <button v-if="device" type="button" aria-label="Clear the device filter"
              class="flex h-full items-center rounded-r-md pl-1 pr-3 text-slate-400 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950"
              @click="choose(null)">
        <i class="fa-solid fa-xmark text-xs"></i>
      </button>
    </div>

    <PopoverContent class="w-[360px] p-0" align="start" @open-auto-focus.prevent="input?.focus()">
      <div class="flex items-center gap-2 border-b border-slate-200 px-3">
        <i class="fa-solid fa-magnifying-glass text-xs text-slate-400" aria-hidden="true"></i>
        <input ref="input" v-model="query" type="text" placeholder="Search devices…" aria-label="Search devices"
               aria-controls="device-filter-results"
               class="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-slate-400"
               @input="active = 0" @keydown="onKey">
      </div>
      <div id="device-filter-results" ref="list" role="listbox" aria-label="Devices" class="max-h-80 overflow-y-auto py-1">
        <button v-for="(d, i) in results" :key="d.uuid" type="button" role="option"
                :aria-selected="d.uuid === device" :data-active="i === active"
                class="flex w-full items-start gap-2 px-3 py-2 text-left"
                :class="i === active ? 'bg-slate-100' : ''"
                @click="choose(d.uuid)" @mouseenter="active = i">
          <i class="fa-solid fa-check mt-1 w-3 text-[10px]" :class="d.uuid === device ? '' : 'opacity-0'"></i>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm text-slate-900">{{ d.name }}</span>
            <span class="block truncate text-xs text-slate-500">{{ path_label(d.path) }}</span>
          </span>
        </button>
        <p v-if="!results.length" class="px-3 py-6 text-center text-sm text-slate-500">No devices match</p>
      </div>
    </PopoverContent>
  </Popover>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { matches_query, match_rank, SEARCH_MAX } from '@/lib/datasets/tree.js'
import { path_label } from '@/lib/datasets/i3x-devices.js'

// The chosen device's UUID, or null.
const device = defineModel({ type: String, default: null })
// The store's deviceIndex: [{ uuid, name, path }].
const props = defineProps({ devices: { type: Array, default: () => [] } })

const open = ref(false)
const query = ref('')
const active = ref(0)
const input = ref(null)
const list = ref(null)

const byUuid = computed(() => Object.fromEntries(props.devices.map(d => [d.uuid, d])))
// A device the list does not hold still shows, by the start of its UUID.
const deviceName = computed(() => byUuid.value[device.value]?.name ?? device.value?.slice(0, 8))
const deviceLabel = computed(() => {
  const d = byUuid.value[device.value]
  return d ? `${d.name} · ${path_label(d.path)}` : device.value
})

const results = computed(() => {
  const q = query.value.trim()
  if (!q) return props.devices.slice(0, SEARCH_MAX)
  const hits = []
  for (const d of props.devices) {
    if (matches_query([d.name, ...(d.path ?? [])].join(' '), d.uuid, q)) hits.push(d)
  }
  return hits
    .sort((a, b) => match_rank(a.name, q) - match_rank(b.name, q) || (a.name ?? '').localeCompare(b.name ?? ''))
    .slice(0, SEARCH_MAX)
})

watch(open, v => {
  if (!v) return
  query.value = ''
  active.value = 0
})

watch(active, () => nextTick(() => list.value?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })))

function choose (uuid) {
  device.value = uuid
  open.value = false
}

function onKey (e) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    active.value = Math.min(active.value + 1, results.value.length - 1)
  }
  else if (e.key === 'ArrowUp') {
    e.preventDefault()
    active.value = Math.max(active.value - 1, 0)
  }
  else if (e.key === 'Enter' && results.value[active.value]) {
    e.preventDefault()
    choose(results.value[active.value].uuid)
  }
}
</script>

<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Under the Tree view while anything is pinned: what is pinned, whether
     it is live, and what to do with the pins. -->
<template>
  <div class="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-white px-4 py-3 shadow-sm">
    <div class="min-w-0">
      <div class="flex items-center gap-2 text-sm font-semibold text-slate-900">
        {{ count_text }}
        <span v-if="badge === 'live'" class="inline-flex items-center gap-1 text-xs font-normal text-green-700">
          <span class="size-1.5 rounded-full bg-green-500"></span>Live
        </span>
        <span v-else-if="badge === 'denied'" class="text-xs font-normal text-slate-500">{{ LIVE_DENIED }}</span>
        <span v-else-if="hint" class="text-xs font-normal text-slate-400">{{ hint }}</span>
      </div>
      <div class="truncate text-xs text-slate-500" :title="names">
        {{ names }} · Full detail, then live. Up to {{ LIMITS.mean }} pins.
      </div>
    </div>
    <div class="flex shrink-0 flex-wrap gap-2">
      <Button size="sm" variant="ghost" @click="emit('clear')">Clear pins</Button>
      <Button size="sm" variant="outline" @click="emit('make')">Make dataset of these devices</Button>
      <Button size="sm" @click="emit('open')">Open in Data view</Button>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { LIMITS } from '@/lib/datasets/series.js'
import { LIVE_DENIED } from '@/components/Datasets/page/page-logic.js'

const props = defineProps({
  // pinned_entries() of the tree's pins.
  entries: { type: Array, required: true },
  // live_badge(): 'live', 'denied' or null.
  badge: { type: String, default: null },
  // How often the lines move, when not streaming.
  hint: { type: String, default: null },
})
const emit = defineEmits(['clear', 'make', 'open'])

const devices = computed(() => new Set(props.entries.map(e => e.device)).size)
const count_text = computed(() => {
  const m = props.entries.length
  return `${m} ${m === 1 ? 'metric' : 'metrics'} pinned on ${devices.value} ${devices.value === 1 ? 'device' : 'devices'}`
})
const names = computed(() => props.entries.map(e => `${e.deviceName} ${e.label}`).join(', '))
</script>

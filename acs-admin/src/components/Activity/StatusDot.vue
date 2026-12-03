<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- A device's status as a coloured dot and its name. Live pulses. The
     colours also differ in lightness, and the label is always there, so
     the status never rests on hue alone. -->
<template>
  <span class="inline-flex items-center gap-1.5 text-xs font-semibold" :class="TEXT[status]">
    <span class="relative flex size-2">
      <span v-if="status === 'live' && !still"
          class="absolute inline-flex size-full rounded-full bg-green-400 opacity-60 animate-ping"></span>
      <span class="relative inline-flex size-2 rounded-full" :class="DOT[status]"></span>
    </span>
    <span :class="hide_label ? 'sr-only' : ''">{{ STATUS_LABEL[status] }}</span>
  </span>
</template>

<script setup>
import { STATUS_LABEL } from '@/lib/activity.js'

defineProps({
  status: { type: String, required: true },
  /* No pulse, when the page is paused. */
  still: { type: Boolean, default: false },
  hide_label: { type: Boolean, default: false },
})

const TEXT = {
  live: 'text-green-700 dark:text-green-400',
  quiet: 'text-amber-700 dark:text-amber-400',
  stale: 'text-slate-500 dark:text-graphite-400',
  offline: 'text-red-700 dark:text-red-400',
  nodata: 'text-slate-500 dark:text-graphite-400',
}

const DOT = {
  live: 'bg-green-500',
  quiet: 'bg-amber-500',
  stale: 'border-[1.5px] border-slate-400',
  offline: 'bg-red-600',
  nodata: 'bg-slate-300 dark:bg-graphite-600',
}
</script>

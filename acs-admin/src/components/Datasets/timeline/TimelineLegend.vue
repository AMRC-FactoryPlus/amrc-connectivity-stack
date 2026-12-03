<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- What the timeline's block styles, data strips and status dots mean. -->
<template>
  <div class="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
    <span class="inline-flex items-center gap-1.5">
      <span class="size-2.5 rounded-sm border border-border bg-muted"></span>Run
    </span>
    <span class="inline-flex items-center gap-1.5">
      <span class="size-2.5 rounded-sm border border-success bg-success/10"></span>Recording now
    </span>
    <span class="inline-flex items-center gap-1.5">
      <span class="size-2.5 rounded-sm border border-dashed border-muted-foreground"></span>Reference window
    </span>
    <span class="inline-flex items-center gap-1.5">
      <span class="size-2.5 rounded-sm border border-dashed border-border"></span>Voided
    </span>
    <span class="inline-flex items-center gap-1.5">
      <span class="size-2.5 rounded-sm border border-border" :style="{ background: hatch }"></span>Ongoing, no time window
    </span>
    <span class="inline-flex items-center gap-1.5">
      <span class="inline-flex gap-px"><span class="h-2.5 w-[9px]" :style="{ background: swatchLow }"></span><span class="h-2.5 w-[9px]" :style="{ background: swatchHigh }"></span></span>Data arrived (darker is more)
    </span>
    <span class="inline-flex items-center gap-1.5">
      <span class="size-2 rounded-full bg-success"></span>Live
    </span>
    <span class="inline-flex items-center gap-1.5">
      <span class="size-2 rounded-full bg-warning"></span>Quiet: online, no recent data
    </span>
    <span class="inline-flex items-center gap-1.5">
      <span class="size-2 rounded-full bg-muted-foreground"></span>Offline
    </span>
    <span>
      <i class="fa-solid fa-hand-pointer mr-1"></i>Drag across device lanes to select devices and a window. Click a block to open it. Scroll sideways (or hold Shift and scroll) to move through time.
    </span>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useTheme } from '@/composables/useTheme.js'

const theme = useTheme()
const dark = computed(() => theme.resolvedTheme.value === 'dark')

// Same ink as density_colour() in lib/datasets/series.js, and the same
// hatch as TimelineLane's HATCH and TimelineView's FUTURE_HATCH - kept
// here as plain swatches since this is illustrative, not live data.
const swatchLow = computed(() => dark.value ? 'rgba(241,245,249,0.45)' : 'rgba(15,23,42,0.45)')
const swatchHigh = computed(() => dark.value ? 'rgba(241,245,249,0.85)' : 'rgba(15,23,42,0.85)')
const hatch = computed(() => dark.value
    ? 'repeating-linear-gradient(135deg, #0a0a0a 0 3px, #1a1a1a 3px 5px)'
    : 'repeating-linear-gradient(135deg, #f8fafc 0 3px, #e2e8f0 3px 5px)')
</script>

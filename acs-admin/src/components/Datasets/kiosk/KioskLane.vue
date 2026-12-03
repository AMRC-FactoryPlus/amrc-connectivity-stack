<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Today's lane, 06:00 to 18:00 London time: a strip of when data
     arrived (all the equipment's devices added together), the
     equipment's runs, the live recording and a line at now. -->
<template>
  <div>
    <div class="relative mb-1 h-4 text-xs text-muted-foreground">
      <span v-for="t in ticks" :key="t.label" class="absolute -translate-x-1/2 first:translate-x-0 last:-translate-x-full"
            :style="{ left: `${t.left}%` }">{{ t.label }}</span>
    </div>
    <div class="relative h-14 rounded-md border border-border bg-background" role="img" :aria-label="summary">
      <span v-for="t in ticks.slice(1, -1)" :key="t.label" class="absolute inset-y-0 w-px bg-border" :style="{ left: `${t.left}%` }"></span>
      <span v-for="c in cells" :key="c.key" class="absolute bottom-0.5 h-1.5"
            :style="{ left: `${c.left}%`, width: `${c.width}%`, background: c.colour }"></span>
      <div v-for="b in blocks" :key="b.key"
           class="absolute top-2 flex h-10 items-center overflow-hidden whitespace-nowrap rounded px-2 text-xs font-semibold"
           :class="STYLE[b.kind]" :style="{ left: `${b.left}%`, width: `${b.width}%` }">
        {{ b.label }}
      </div>
      <div v-if="nowLeft != null" class="absolute -bottom-1 -top-1 w-0.5 bg-foreground" :style="{ left: `${nowLeft}%` }"></div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { lane_range, lane_ticks, lane_blocks, lane_pct } from '@/lib/datasets/kiosk.js'
import { bucket_end, density_colour } from '@/lib/datasets/series.js'
import { useTheme } from '@/composables/useTheme.js'

const props = defineProps({
  runs: { type: Array, default: () => [] },
  recording: { type: Object, default: null },
  savedRun: { type: String, default: null },
  now: { type: Number, required: true },
  // Arrival counts across the lane: { every, counts: [[start, n]] } or null.
  data: { type: Object, default: null },
})

const STYLE = {
  done:   'border border-border bg-muted text-foreground',
  saved:  'border-2 border-foreground bg-muted text-foreground',
  ref:    'border border-dashed border-muted-foreground bg-background text-muted-foreground',
  voided: 'border border-dashed border-border text-muted-foreground',
  live:   'border border-success bg-success/10 text-success',
}

const theme = useTheme()
const range = computed(() => lane_range(props.now))
const ticks = computed(() => lane_ticks(range.value))
const blocks = computed(() => lane_blocks({
  runs: props.runs, recording: props.recording, savedRun: props.savedRun, range: range.value, now: props.now,
}))
const cells = computed(() => {
  const d = props.data
  if (!d?.every) return []
  const r = range.value
  const max = d.counts.reduce((m, [, n]) => Math.max(m, n), 0)
  const out = []
  for (const [t, n] of d.counts) {
    if (!(n > 0) || t >= r.to) continue
    const left = lane_pct(t, r)
    const width = lane_pct(bucket_end(t, d.every), r) - left
    if (width <= 0) continue
    out.push({ key: t, left, width: Math.max(0.1, width * 0.85), colour: density_colour(n, max, theme.resolvedTheme.value === 'dark') })
  }
  return out
})
const nowLeft = computed(() => {
  const r = range.value
  if (props.now < r.from || props.now > r.to) return null
  return (props.now - r.from) / (r.to - r.from) * 100
})
const summary = computed(() => {
  const n = blocks.value.filter(b => b.kind !== 'live').length
  return `Today: ${n} ${n === 1 ? 'recording' : 'recordings'}${props.recording ? ', one in progress' : ''}`
})
</script>

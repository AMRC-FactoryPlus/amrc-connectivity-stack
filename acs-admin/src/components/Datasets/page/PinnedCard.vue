<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Pinned metrics on the Overview: a sparkline and the newest value
     for each, over a span chosen here. The data comes from the same
     useChartSeries as the Data tab charts, so it goes live in the same
     way. -->
<template>
  <Card class="flex flex-col overflow-hidden">
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
      <span class="font-semibold">Pinned metrics <span class="font-normal text-muted-foreground">{{ entries.length }}</span></span>
      <div class="flex flex-wrap items-center gap-3">
        <span v-if="live && entries.length" class="inline-flex items-center gap-1 text-xs text-success">
          <span class="size-1.5 rounded-full bg-success"></span>Live
          <span v-if="hint" class="text-muted-foreground">{{ hint }}</span>
        </span>
        <span v-else-if="denied && entries.length" class="text-xs text-muted-foreground">{{ LIVE_DENIED }}</span>
        <!-- The span every sparkline shows. -->
        <div v-if="entries.length" class="inline-flex rounded-md border border-border p-0.5" role="radiogroup" aria-label="Sparkline span">
          <button v-for="r in SPARK_RANGES" :key="r.id" type="button" role="radio" :aria-checked="r.id === rangeId"
                  class="rounded px-2 py-0.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  :class="r.id === rangeId ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'"
                  @click="$emit('range', r.id)">{{ r.label }}</button>
        </div>
      </div>
    </div>
    <div v-if="!entries.length" class="flex flex-wrap items-center justify-between gap-3 px-4 py-4 text-sm text-muted-foreground">
      Pin metrics on the Data tab to see them here.
      <Button size="sm" variant="outline" @click="$emit('tab', 'data')">
        <i class="fa-solid fa-thumbtack mr-2"></i>Choose metrics
      </Button>
    </div>
    <div v-else-if="error" class="px-4 py-3 text-sm text-destructive">
      <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ error }}
    </div>
    <template v-else>
      <div v-for="e in shown" :key="e.key" class="flex items-center gap-3 border-b border-border px-4 py-2 last:border-b-0">
        <div class="w-[220px] min-w-0 shrink-0">
          <div class="truncate text-[13px] font-semibold" :title="e.path">{{ e.label }}</div>
          <div class="truncate text-xs text-muted-foreground">{{ e.deviceName }}</div>
        </div>
        <!-- Drawn in a W by H box and stretched to fill the row. -->
        <svg :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none" class="min-w-[240px] flex-1 text-foreground" :style="{ height: `${H}px` }" aria-hidden="true">
          <title>{{ e.path }}</title>
          <path v-if="e.joins_d" :d="e.joins_d" fill="none" stroke="currentColor" stroke-opacity="0.35" stroke-dasharray="3 3" stroke-width="1.25" vector-effect="non-scaling-stroke"/>
          <path v-if="e.path_d" :d="e.path_d" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
          <line v-else-if="series" x1="0" :y1="H / 2" :x2="W" :y2="H / 2" stroke="currentColor" class="text-border" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>
        </svg>
        <div class="w-24 shrink-0 text-right text-[13px] tabular-nums">
          <template v-if="e.latest != null">
            {{ e.latest }}<span v-if="e.unit" class="ml-1 text-xs text-muted-foreground">{{ e.unit }}</span>
            <div v-if="soFar" class="text-[11px] text-muted-foreground">so far</div>
          </template>
          <span v-else-if="series" class="text-xs text-muted-foreground">No data</span>
          <i v-else class="fa-solid fa-circle-notch animate-spin text-xs text-muted-foreground"></i>
        </div>
      </div>
      <button v-if="entries.length > shown.length" type="button" class="px-4 py-2 text-left text-xs text-muted-foreground hover:text-foreground"
              @click="$emit('tab', 'data')">
        {{ entries.length - shown.length }} more on the Data tab
      </button>
    </template>
  </Card>
</template>

<script setup>
import { computed } from 'vue'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { sparkline_path, latest_point, y_range, gap_joins } from '@/lib/datasets/series.js'
import { SPARK_RANGES } from '@/lib/datasets/chart-view.js'
import { LIVE_DENIED } from './page-logic.js'

const props = defineProps({
  // pinned_entries()
  entries: { type: Array, required: true },
  // From useChartSeries: the series, and display(key) for what to draw.
  series: { type: Object, default: null },
  display: { type: Function, default: null },
  // How often the line moves, at coarse buckets.
  hint: { type: String, default: null },
  // The chosen span (SPARK_RANGES id).
  rangeId: { type: String, default: '24h' },
  from: { type: Number, required: true },
  to: { type: Number, required: true },
  live: { type: Boolean, default: false },
  // i3X refused every pinned metric, so nothing is live.
  denied: { type: Boolean, default: false },
  // The window is still filling in: the sparklines end at now.
  soFar: { type: Boolean, default: false },
  error: { type: String, default: null },
})
defineEmits(['tab', 'range'])

// The drawing box; the SVG stretches it to the row's width.
const W = 1000
const H = 28
const MAX = 8

const num = v => Math.abs(v) >= 1000 ? v.toFixed(0) : String(+v.toPrecision(4))

const shown = computed(() => props.entries.slice(0, MAX).map(e => {
  const m = props.series?.metrics[e.key]
  const d = props.series && props.display ? props.display(e.key) : { rows: [], step: false }
  // One y range for the line and its joins, from the values in view.
  const fit = y_range(d.rows, props.from, props.to, 0.05)
  const joins = gap_joins(d.rows)
  const last = latest_point(m)
  return {
    ...e,
    unit: m?.unit ?? e.unit,
    path_d: d.rows.length ? sparkline_path(d.rows, { from: props.from, to: props.to, w: W, h: H, step: d.step, range: fit }) : '',
    // Gaps, joined faintly as a held value.
    joins_d: joins.length ? sparkline_path(joins, { from: props.from, to: props.to, w: W, h: H, step: d.step, range: fit }) : '',
    latest: last ? num(last[1]) : null,
  }
}))
</script>

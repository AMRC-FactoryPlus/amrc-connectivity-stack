<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- One metric as a thin line with no axes or grid, from `from` to
     `to`, so rows stacked under one shared axis line up. Draws
     display_rows(): bucket means and raw live values, as steps for a
     metric sent on change. A null breaks the line. Hover shows the value.
     With `axes` (the metric dialog) it draws its own time and value
     axes, the time still to come, Now, and a green dot on the newest
     value while it is live. -->
<template>
  <VChart ref="chart" class="h-full w-full" :option="option" autoresize/>
</template>

<script setup>
import { computed, defineAsyncComponent, ref } from 'vue'
import { use } from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, MarkAreaComponent, MarkLineComponent, MarkPointComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { fmt_clock, fmt_day, fmt_time } from '@/lib/datasets/model.js'
import { y_range, gap_joins } from '@/lib/datasets/series.js'
import { raw_number } from '@/lib/datasets/tree.js'

use([CanvasRenderer, LineChart, GridComponent, MarkAreaComponent, MarkLineComponent, MarkPointComponent, TooltipComponent])

const VChart = defineAsyncComponent(() =>
  import('vue-echarts').then(m => m.default ?? m)
)

const props = defineProps({
  // display_rows(): [[ms, value|null]]
  rows: { type: Array, required: true },
  // Hold each value until the next (a metric sent on change).
  step: { type: Boolean, default: false },
  from: { type: Number, required: true },
  to: { type: Number, required: true },
  unit: { type: String, default: '' },
  // Draw time and value axes, for a chart on its own.
  axes: { type: Boolean, default: false },
  // With axes: now, to mark it and hatch the time after it.
  now: { type: Number, default: null },
  // With axes: mark the newest value as live.
  live: { type: Boolean, default: false },
})

const AXIS = { color: '#64748b', fontSize: 11 }
// Calendar zone clock time for spans under two days, else the day.
function axis_time (t) {
  const span = props.to - props.from
  if (span > 2 * 24 * 3600e3) return fmt_day(t)
  return fmt_clock(t, span <= 15 * 60e3)
}
const newest = computed(() => {
  for (let i = props.rows.length - 1; i >= 0; i--) if (props.rows[i][1] != null) return props.rows[i]
  return null
})
const marks = computed(() => {
  if (!props.axes) return {}
  const out = {}
  const now = props.now
  if (now != null && now > props.from && now < props.to) {
    out.markLine = { silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: '#0f172a', width: 1, type: 'solid' }, data: [{ xAxis: now }] }
    out.markArea = { silent: true, itemStyle: { color: 'rgba(241,245,249,0.7)' }, data: [[{ xAxis: now }, { xAxis: props.to }]] }
  }
  if (props.live && newest.value) {
    out.markPoint = { silent: true, symbol: 'circle', symbolSize: 7, itemStyle: { color: '#22c55e', borderColor: '#fff', borderWidth: 1.5 }, label: { show: false }, data: [{ coord: newest.value }] }
  }
  return out
})

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const num = v => typeof v === 'number' ? raw_number(v) : v

/* Pixels in the chart, from its left edge, to times and back, for a
 * selection drawn over it. */
const chart = ref(null)
function timeAt (x) {
  const p = chart.value?.convertFromPixel?.({ xAxisIndex: 0 }, [x, 0])
  return Array.isArray(p) ? p[0] : null
}
function xAt (t) {
  const p = chart.value?.convertToPixel?.({ xAxisIndex: 0 }, [t, 0])
  return Array.isArray(p) ? p[0] : null
}
defineExpose({ timeAt, xAt })

const option = computed(() => ({
  animation: false,
  grid: props.axes ? { left: 8, right: 16, top: 12, bottom: 8, containLabel: true } : { left: 0, right: 0, top: 6, bottom: 6 },
  xAxis: props.axes
    ? { type: 'time', min: props.from, max: props.to, axisLabel: { ...AXIS, hideOverlap: true, formatter: axis_time }, axisLine: { lineStyle: { color: '#cbd5e1' } }, axisTick: { show: false }, splitLine: { show: true, lineStyle: { color: '#f1f5f9' } } }
    : { type: 'time', min: props.from, max: props.to, show: false },
  // Fitted to the points in view, not to everything cached.
  yAxis: props.axes
    // Round bounds, so the labels are round numbers too.
    ? { type: 'value', scale: true, boundaryGap: ['8%', '8%'], axisLabel: { ...AXIS, formatter: v => num(v) }, splitLine: { lineStyle: { color: '#f1f5f9' } } }
    : { type: 'value', scale: true, show: false, ...(y_range(props.rows, props.from, props.to) ?? {}) },
  tooltip: {
    trigger: 'axis',
    // Keep the tooltip inside the chart, so the card does not clip it.
    confine: true,
    axisPointer: { type: 'line', lineStyle: { color: '#94a3b8' } },
    formatter: params => {
      const p = params?.find(x => x.seriesIndex === 0 && x.value?.[1] != null)
      if (!p) return ''
      return `${esc(fmt_time(p.value[0]))}<br>${esc(num(p.value[1]))}${props.unit ? ` ${esc(props.unit)}` : ''}`
    },
  },
  series: [{
    type: 'line',
    data: props.rows,
    step: props.step ? 'end' : false,
    showSymbol: props.rows.length < 3,
    symbolSize: 3,
    connectNulls: false,
    lineStyle: { color: '#0f172a', width: props.axes ? 1.5 : 1.25 },
    itemStyle: { color: '#0f172a' },
    emphasis: { disabled: true },
    ...marks.value,
  }, {
    // Gaps, joined faintly so the line reads on.
    type: 'line',
    data: gap_joins(props.rows),
    step: props.step ? 'end' : false,
    showSymbol: false,
    connectNulls: false,
    silent: true,
    lineStyle: { color: '#0f172a', width: 1.25, opacity: 0.35, type: 'dashed' },
    emphasis: { disabled: true },
    tooltip: { show: false },
  }],
}))
</script>

<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Data view's expand mode: one metric, large. Where it sits,
     its latest value live from i3X, what the view measured, and its
     history on one chart with time and value axes. The toolbar,
     dragging and sideways scrolling move along time, as in the list.
     Numbers chart bucket means from Data Access; text charts its values
     as bands from i3X history, with a list of the changes in view. -->
<template>
  <div v-if="entry" class="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white">
        <!-- Where it is, and what it is. -->
        <header class="flex shrink-0 items-start gap-3 border-b border-slate-200 px-5 pb-4 pt-4">
          <Button size="icon" variant="ghost" class="mt-1 size-8 shrink-0" title="Back to the list" aria-label="Back to the list" @click="back">
            <i class="fa-solid fa-arrow-left"></i>
          </Button>
          <div class="min-w-0 flex-1">
            <div class="truncate text-xs text-slate-500" :title="crumbs.join(' / ')">{{ crumbs.join('  /  ') }}</div>
            <h2 class="mt-0.5 truncate text-xl font-semibold text-slate-900">{{ name }}</h2>
            <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
              <span>{{ text ? 'Text' : 'Number' }}{{ entry.type ? ` (${entry.type})` : '' }}</span>
              <span v-if="unit">Unit {{ unit }}</span>
              <span class="font-mono text-[11px]" :title="entry.elementId">{{ entry.elementId }}</span>
            </div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <Button v-if="entry.elementId" size="sm" variant="ghost" @click="copyId">
              <i class="fa-regular fa-copy mr-2"></i>Copy element ID
            </Button>
            <Button v-if="pinnable" size="sm" :variant="pinned ? 'default' : 'outline'" @click="emit('pin')">
              <i :class="['fa-solid mr-2', pinned ? 'fa-check' : 'fa-thumbtack']"></i>{{ pinned ? 'Pinned' : 'Pin' }}
            </Button>
          </div>
        </header>

        <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          <!-- Latest, then what the view measured. -->
          <div class="grid shrink-0 grid-cols-[repeat(auto-fit,minmax(132px,1fr))] gap-3">
            <div class="col-span-2 rounded-lg border border-slate-200 px-4 py-3">
              <div class="flex items-center gap-2 text-xs text-slate-500">
                Latest
                <span v-if="liveNow" class="inline-flex items-center gap-1 text-green-700"><span class="size-1.5 rounded-full bg-green-500"></span>Live</span>
              </div>
              <div v-if="latestText" class="mt-1 flex items-baseline gap-1.5">
                <span class="truncate text-3xl font-semibold tabular-nums text-slate-900" :title="latestText">{{ latestText }}</span>
                <span v-if="unit && !text" class="text-sm text-slate-500">{{ unit }}</span>
              </div>
              <div v-else class="mt-1 text-3xl font-semibold text-slate-300">-</div>
              <div class="mt-1 text-xs text-slate-500">
                <template v-if="latestAt">{{ fmt_time(latestAt, nowTick) }} · {{ ageText }}</template>
                <span v-if="quality && quality !== 'Good'" class="ml-1 font-medium text-amber-700">· Quality {{ quality }}</span>
              </div>
            </div>
            <div v-for="t in tiles" :key="t.label" class="rounded-lg border border-slate-200 px-4 py-3">
              <div class="text-xs text-slate-500">{{ t.label }}</div>
              <div class="mt-1 truncate text-lg font-semibold tabular-nums" :class="t.value == null ? 'text-slate-300' : 'text-slate-900'" :title="t.value ?? ''">
                {{ t.value ?? '-' }}<span v-if="t.value != null && t.unit" class="ml-1 text-xs font-normal text-slate-500">{{ t.unit }}</span>
              </div>
              <div v-if="t.note" class="mt-1 truncate text-[11px] text-slate-500">{{ t.note }}</div>
            </div>
          </div>

          <!-- Moving along time. -->
          <div class="flex shrink-0 flex-wrap items-center gap-2">
            <TimelineToolbar :zoom="zoom" :label="labels.label" :date-value="labels.dateValue" :now="nowMs"
                             fine :step-text="stepText"
                             @go="t => setView(go_view(current, t, nowMs))"
                             @step="d => setView(step_view(current, d, nowMs))"
                             @zoom="setZoom"/>
            <Button v-if="!atNow" size="sm" variant="outline" class="ml-auto" @click="backToNow">
              <i class="fa-solid fa-forward-step mr-2"></i>Back to now
            </Button>
          </div>

          <div v-if="data.error.value" class="shrink-0 rounded-md border border-red-300 bg-red-50 px-4 py-2 text-sm text-red-700">
            <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ data.error.value }}
          </div>

          <!-- The history. Scroll sideways to move. Numbers: drag to
               select a stretch; text: drag to move. -->
          <div ref="chartEl" class="relative min-h-[300px] flex-1 touch-pan-y select-none rounded-lg border border-slate-200"
               :class="text ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-crosshair'"
               :aria-label="describe" role="img"
               @pointerdown="text ? startDrag($event) : startSelect($event)" @wheel="onWheel">
            <!-- The stretch selected, and what to do with it. -->
            <template v-if="selBox">
              <div class="pointer-events-none absolute inset-y-2 z-10 rounded border-2 border-dashed border-slate-900 bg-slate-900/[.06]"
                   :style="{ left: `${selBox.left}px`, width: `${selBox.width}px` }"></div>
              <div v-if="!sel.dragging" class="absolute top-4 z-20 flex -translate-x-1/2 items-center gap-1 rounded-md border border-slate-200 bg-white p-1 shadow-md"
                   :style="{ left: `${selBox.left + selBox.width / 2}px` }" @pointerdown.stop>
                <span class="whitespace-nowrap px-2 text-xs tabular-nums text-slate-500">{{ fmt_selection(sel.t0, sel.t1) }}</span>
                <Button size="sm" variant="ghost" :disabled="raw.loading.value || selRaw" @click="loadFull">
                  <i :class="['fa-solid mr-2', raw.loading.value ? 'fa-circle-notch animate-spin' : 'fa-magnifying-glass-plus']"></i>Load full resolution
                </Button>
                <Button size="sm" variant="ghost" @click="makeDataset">
                  <i class="fa-solid fa-plus mr-2"></i>Create dataset
                </Button>
                <button type="button" class="grid size-7 place-items-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-900"
                        aria-label="Clear the selection" @click="sel = null"><i class="fa-solid fa-xmark text-xs"></i></button>
              </div>
            </template>
            <div class="absolute inset-0 px-2 py-2">
              <template v-if="text">
                <div class="relative h-full">
                  <div v-if="bands.length" class="absolute inset-x-2 top-1/2 h-10 -translate-y-1/2">
                    <span v-for="b in bands" :key="b.x" class="absolute inset-y-0 overflow-hidden whitespace-nowrap border-l border-white px-2 text-xs leading-10 text-white"
                          :style="{ left: `${b.x}%`, width: `${b.w}%`, background: b.colour }" :title="b.label">{{ b.label }}</span>
                  </div>
                  <span v-else-if="!texts.points(entry.elementId)" v-wave aria-hidden="true" class="skel-strip absolute inset-x-2 top-1/2 h-10 -translate-y-1/2"></span>
                  <div v-else class="flex h-full items-center justify-center text-sm text-slate-400">No data in this view</div>
                  <div class="absolute inset-x-2 bottom-0 flex justify-between text-[11px] text-slate-500">
                    <span>{{ fmt_time(current.from, nowTick) }}</span><span>{{ fmt_time(current.to, nowTick) }}</span>
                  </div>
                </div>
              </template>
              <template v-else>
                <div v-if="!shown.rows.length" class="flex h-full items-center justify-center text-sm text-slate-400">
                  <span v-if="data.loading.value" v-wave aria-hidden="true" class="skel-line h-3.5 w-full"></span>
                  <template v-else>No data in this view</template>
                </div>
                <SeriesChart v-else ref="seriesChart" axes :rows="shown.rows" :step="shown.step" :from="current.from" :to="current.to"
                             :unit="unit" :now="nowMs" :live="atNow && liveNow"/>
              </template>
            </div>
          </div>

          <!-- Text: each change in view, newest first. -->
          <div v-if="text && changes.length" class="shrink-0 overflow-hidden rounded-lg border border-slate-200">
            <div class="grid grid-cols-[200px_minmax(0,1fr)] border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs font-medium text-slate-500">
              <span>Time</span><span>Value</span>
            </div>
            <div class="max-h-56 overflow-y-auto">
              <div v-for="c in changes" :key="c[0]" class="grid grid-cols-[200px_minmax(0,1fr)] border-b border-slate-100 px-4 py-1.5 text-[13px] last:border-b-0">
                <span class="tabular-nums text-slate-500">{{ fmt_day(c[0]) }}, {{ fmt_clock(c[0], true) }}</span>
                <span class="truncate text-slate-900" :title="String(c[1])">{{ c[1] }}</span>
              </div>
            </div>
          </div>
        </div>
  </div>
</template>

<script setup>
import { vWave } from '@/lib/datasets/wave.js'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useElementSize, useNow } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import { fmt_clock, fmt_day, fmt_time } from '@/lib/datasets/model.js'
import { chartable, view_stats, STEP_MS } from '@/lib/datasets/series.js'
import { fmt_mean, fmt_value, state_bands } from '@/lib/datasets/tree.js'
import { at_now, clamp_view, go_view, pan_view, step_view, view_labels, zoom_span, zoom_view, fmt_span, fmt_selection, CHART_ZOOMS } from '@/lib/datasets/chart-view.js'
import { useChartSeries } from '@/components/Datasets/page/useChartSeries.js'
import { useTextStates } from '@/components/Datasets/page/useTextStates.js'
import TimelineToolbar from '@/components/Datasets/timeline/TimelineToolbar.vue'
import SeriesChart from '@/components/Datasets/page/SeriesChart.vue'
import { toast } from 'vue-sonner'
import { useTreeLatest } from '@/components/Datasets/tree/useTreeLatest.js'
import { useRawHistory } from '@/components/Datasets/page/useRawHistory.js'
import { raw_store, raw_stats } from '@/lib/datasets/raw-history.js'
import { make_dataset_query } from '@/lib/datasets/timeline.js'
import { useEventListener } from '@vueuse/core'
import { useRouter } from 'vue-router'

const props = defineProps({
  // A pinned_entries() entry: { key, device, path, type, unit, elementId, label, deviceName }.
  entry: { type: Object, default: null },
  // Where to start: { zoom, centre, follow }, from the list.
  start: { type: Object, default: null },
  pinnable: { type: Boolean, default: false },
  pinned: { type: Boolean, default: false },
})
// back: { zoom, centre, follow }, so the list can show the same time.
const emit = defineEmits(['pin', 'back'])
// Always open while mounted; the list unmounts it.
const open = ref(true)
const name = computed(() => props.entry?.label ?? props.entry?.path?.split('/').at(-1) ?? '')
// The device, then the folders of the metric's path.
const crumbs = computed(() => props.entry ? [props.entry.deviceName ?? '', ...(props.entry.path ?? '').split('/').slice(0, -1)].filter(Boolean) : [])

async function copyId () {
  try {
    await navigator.clipboard.writeText(props.entry.elementId)
    toast.success('Element ID copied')
  }
  catch {
    toast.error('The element ID could not be copied')
  }
}
function back () {
  emit('back', { zoom: zoom.value, centre: (current.value.from + current.value.to) / 2, follow: pos.value.follow === true })
}

const text = computed(() => !!props.entry && !chartable(props.entry.type))
const unit = computed(() => data.series.value?.metrics[props.entry?.key]?.unit ?? props.entry?.unit ?? '')
const nowTick = useNow({ interval: 1000 })

/* The view: one zoom, ending at now or held at a centre. */
const chartEl = ref(null)
const { width: boxW } = useElementSize(chartEl)
const chartW = computed(() => Math.max(300, (boxW.value || 900) - 80))
const zoomSel = ref('hours')
const pos = ref({ follow: true })
watch(() => [open.value, props.entry?.key], ([o]) => {
  if (!o) return
  const s = props.start
  zoomSel.value = s?.zoom in CHART_ZOOMS ? s.zoom : 'hours'
  pos.value = !s || s.follow ? { follow: true } : { centre: s.centre }
}, { immediate: true })

const viewRef = shallowRef(null)
const SOURCE = {}
const chartEntries = computed(() => open.value && props.entry && !text.value ? [props.entry] : [])
const data = useChartSeries(SOURCE, chartEntries, { view: () => viewRef.value, width: chartW })
const nowMs = computed(() => data.now.value)
const zoom = computed(() => zoomSel.value)
const span = computed(() => zoom_span(zoom.value, chartW.value))
const current = computed(() => {
  const p = pos.value
  if (p.follow) return { from: nowMs.value - span.value, to: nowMs.value }
  return clamp_view({ from: p.centre - span.value / 2, to: p.centre + span.value / 2 }, nowMs.value)
})
watch(current, v => { viewRef.value = v }, { immediate: true, flush: 'sync' })
const stepMs = computed(() => STEP_MS[data.every.value] ?? 0)
const atNow = computed(() => at_now(current.value, nowMs.value, stepMs.value))
const labels = computed(() => view_labels(current.value, chartW.value, nowMs.value, zoom.value))
const stepText = computed(() => fmt_span(span.value))

function setView (v) {
  pos.value = at_now(v, Date.now(), stepMs.value) ? { follow: true } : { centre: (v.from + v.to) / 2 }
}
function setZoom (z) {
  const v = zoom_view(current.value, z, chartW.value, nowMs.value, Date.now(), { live: true })
  zoomSel.value = z
  setView(v)
}
function backToNow () { pos.value = { follow: true } }

/* Drag or scroll sideways to move along time. */
const dragging = ref(false)
let dragX = null
function startDrag (ev) {
  if (ev.button !== 0) return
  dragX = ev.clientX
  dragging.value = true
  window.addEventListener('pointermove', onDrag)
  window.addEventListener('pointerup', stopDrag)
  window.addEventListener('pointercancel', stopDrag)
}
function onDrag (ev) {
  if (dragX == null) return
  const dx = ev.clientX - dragX
  if (!dx) return
  dragX = ev.clientX
  setView(pan_view(current.value, dx, chartW.value, nowMs.value))
}
function stopDrag () {
  dragX = null
  dragging.value = false
  window.removeEventListener('pointermove', onDrag)
  window.removeEventListener('pointerup', stopDrag)
  window.removeEventListener('pointercancel', stopDrag)
}
onBeforeUnmount(stopDrag)
function onWheel (ev) {
  if (Math.abs(ev.deltaX) <= Math.abs(ev.deltaY)) return
  ev.preventDefault()
  setView(pan_view(current.value, -ev.deltaX, chartW.value, nowMs.value))
}

/* Drag across the chart to select a stretch: then load it at full
 * resolution, or make a dataset of the device over it. */
const router = useRouter()
const seriesChart = ref(null)
const sel = ref(null)
function chartX (ev) {
  const el = seriesChart.value?.$el
  return el ? ev.clientX - el.getBoundingClientRect().left : null
}
function startSelect (ev) {
  if (ev.button !== 0 || !seriesChart.value) return
  const x = chartX(ev)
  const t = seriesChart.value.timeAt(x)
  if (t == null) return
  sel.value = { t0: t, t1: t, dragging: true }
  window.addEventListener('pointermove', moveSelect)
  window.addEventListener('pointerup', endSelect)
  window.addEventListener('pointercancel', endSelect)
}
function moveSelect (ev) {
  const t = seriesChart.value?.timeAt(chartX(ev))
  if (t == null || !sel.value) return
  sel.value = { ...sel.value, t1: Math.min(t, Date.now()) }
}
function endSelect () {
  window.removeEventListener('pointermove', moveSelect)
  window.removeEventListener('pointerup', endSelect)
  window.removeEventListener('pointercancel', endSelect)
  const s = sel.value
  if (!s) return
  const [t0, t1] = s.t0 <= s.t1 ? [s.t0, s.t1] : [s.t1, s.t0]
  // A click, not a drag: nothing selected.
  const a = seriesChart.value?.xAt(t0), b = seriesChart.value?.xAt(t1)
  sel.value = a != null && b != null && Math.abs(b - a) >= 4 ? { t0, t1, dragging: false } : null
}
onBeforeUnmount(endSelect)
useEventListener(window, 'keydown', ev => { if (ev.key === 'Escape' && sel.value) { ev.stopPropagation(); sel.value = null } }, { capture: true })
// Where the selection sits in the chart box, from its times.
const selBox = computed(() => {
  const s = sel.value
  const c = seriesChart.value
  if (!s || !c) return null
  void current.value
  const a = c.xAt(Math.min(s.t0, s.t1)), b = c.xAt(Math.max(s.t0, s.t1))
  if (a == null || b == null) return null
  const pad = 8   // the chart sits inside the box's padding
  return { left: pad + a, width: Math.max(2, b - a) }
})
const raw = useRawHistory()
const selRaw = computed(() => {
  void raw.version.value
  const s = sel.value
  return !!s && !!props.entry?.elementId && !raw_store.missing(props.entry.elementId, s.t0, Math.min(s.t1, Date.now())).length
})
async function loadFull () {
  const s = sel.value
  if (!s || !props.entry?.elementId) return
  await raw.load([props.entry.elementId], s.t0, s.t1)
  if (!raw.error.value) sel.value = null
  else toast.error('Full resolution did not load', { description: raw.error.value })
}
function makeDataset () {
  const s = sel.value
  if (!s || !props.entry) return
  router.push({ path: '/data-explorer/datasets/new', query: make_dataset_query({ devices: [props.entry.device], from: Math.round(s.t0), to: Math.round(s.t1) }) })
}

/* The latest value, streamed from i3X while the dialog is open. */
const latest = useTreeLatest(() => open.value && props.entry?.elementId ? [props.entry.elementId] : [])
const latestVqt = computed(() => props.entry ? latest.value(props.entry.elementId) : undefined)
const latestRead = computed(() => latestVqt.value !== undefined)
const latestText = computed(() => latestVqt.value ? fmt_value(latestVqt.value.value) : '')
const latestAt = computed(() => Date.parse(latestVqt.value?.timestamp ?? '') || null)
const quality = computed(() => latestVqt.value?.quality ?? null)
const liveNow = computed(() => latest.status.value === 'live')
const ageText = computed(() => {
  const s = Math.max(0, Math.round((nowTick.value - latestAt.value) / 1000))
  if (s < 60) return `${s} s ago`
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} days ago`
})

/* Numbers: what the buckets in view measured. */
const shown = computed(() => {
  void data.series.value
  return props.entry && !text.value ? data.display(props.entry.key) : { rows: [], step: false }
})
const BUCKET = { '10s': '10-second', '30s': '30-second', '1m': '1-minute', '5m': '5-minute', '15m': '15-minute', '30m': '30-minute', '1h': '1-hour', '6h': '6-hour', '1d': '1-day', '1w': '1-week' }
const stats = computed(() => {
  const m = props.entry && data.series.value?.metrics[props.entry.key]
  return m ? view_stats(m.points, current.value.from, current.value.to) : null
})
/* Opening a metric reads its view at full resolution, when the
 * buckets say it is not too many values. */
const RAW_AUTO_MAX = 200000
let autoFor = null
watch(() => [props.entry?.key, stats.value], () => {
  const e = props.entry
  if (!e?.elementId || text.value || autoFor === e.key || !stats.value) return
  autoFor = e.key
  if (stats.value.n <= RAW_AUTO_MAX) raw.load([e.elementId], current.value.from, current.value.to)
})

// When raw values cover the whole view, the numbers come from them.
const rawStats = computed(() => {
  void raw.version.value
  const id = props.entry?.elementId
  if (!id || text.value) return null
  const { from, to } = current.value
  if (raw_store.missing(id, from, Math.min(to, Date.now())).length) return null
  return raw_stats(raw_store.points(id), from, to)
})

/* Text: values from i3X history, as bands and a list of changes. */
const texts = useTextStates(() => open.value && text.value && props.entry?.elementId
  ? [{ id: props.entry.elementId, device: props.entry.device, path: props.entry.path }] : [], () => current.value)
const textPoints = computed(() => props.entry ? texts.points(props.entry.elementId) ?? [] : [])
const bands = computed(() => text.value && textPoints.value.length
  ? state_bands(textPoints.value, { from: current.value.from, to: current.value.to, end: nowMs.value, width: 100 }) : [])
const changes = computed(() => {
  const { from, to } = current.value
  const out = []
  let last
  for (const p of textPoints.value) {
    if (p[0] >= from && p[0] <= to && p[1] !== last) out.push(p)
    last = p[1]
  }
  return out.reverse().slice(0, 500)
})

const tiles = computed(() => {
  if (text.value) {
    return [
      { label: 'Changes', value: textPoints.value.length ? changes.value.length.toLocaleString('en-GB') : null, note: null },
      { label: 'Values', value: textPoints.value.length ? new Set(changes.value.map(c => c[1])).size.toLocaleString('en-GB') : null, note: null },
    ]
  }
  const s = rawStats.value ?? stats.value
  const per = rawStats.value ? null : `${BUCKET[data.every.value] ?? ''} means`
  return [
    { label: 'Mean', value: s ? fmt_mean((s.mean)) : null, unit: unit.value, note: null },
    { label: 'Lowest', value: s ? fmt_mean((s.lo)) : null, unit: unit.value, note: per },
    { label: 'Highest', value: s ? fmt_mean((s.hi)) : null, unit: unit.value, note: per },
  ]
})

const describe = computed(() => {
  const s = rawStats.value ?? stats.value
  if (text.value) return `${name.value}: ${changes.value.length} changes in view`
  if (!s) return `${name.value}: no data in this view`
  return `${name.value}: mean ${fmt_mean((s.mean))}, lowest ${fmt_mean((s.lo))}, highest ${fmt_mean((s.hi))}${unit.value ? ` ${unit.value}` : ''} in view`
})
</script>

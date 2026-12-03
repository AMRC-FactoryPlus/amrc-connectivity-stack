<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Data tab: a metric picker on the left and, on the right, one
     chart row per pinned metric, all on one time axis. The toolbar,
     dragging and sideways scrolling move the view; one zoom is always
     lit. A live dataset starts at the zoom nearest 24 hours, ending at
     now; a finished one on its whole window. Values draw as steps. History comes from Data Access; while the view
     includes now it keeps updating, and at fine zoom i3X values extend
     it as they arrive (useChartSeries). -->
<template>
  <div v-if="!record.structure" class="py-8 text-center text-sm text-slate-500">
    Structure is visible to people who can edit this dataset, so the metric list is not available.
  </div>

  <div v-else class="flex items-start gap-4" :class="sheet ? 'h-full min-h-0' : 'flex-wrap'">
    <!-- Metric picker. -->
    <Card class="flex w-full flex-col overflow-hidden md:w-[300px] md:shrink-0"
          :class="sheet ? 'h-full' : 'md:sticky md:top-4 md:max-h-[calc(100vh-14rem)]'">
      <div class="border-b border-slate-200 p-3">
        <div class="relative">
          <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-xs text-slate-400" aria-hidden="true"></i>
          <input v-model="query" type="search" aria-label="Search metrics" :placeholder="`Search ${total} metrics...`"
                 class="h-9 w-full rounded-md border border-slate-200 pl-8 pr-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-slate-950"/>
        </div>
        <div v-if="devices.length && !searching && !sheet" class="mt-2 flex justify-end gap-3 text-xs">
          <button type="button" class="text-slate-500 hover:text-slate-900" @click="expandAll">Expand all</button>
          <button type="button" class="text-slate-500 hover:text-slate-900" @click="collapseAll">Collapse all</button>
        </div>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto">
        <div v-if="!devices.length" class="p-4 text-center text-sm text-slate-500">
          {{ resolved.devices.length ? 'The device details are still loading.' : 'This dataset covers no devices.' }}
        </div>
        <div v-else-if="!rows.length" class="p-4 text-center text-sm text-slate-500">No matches</div>
        <div v-else class="py-1" role="tree" aria-label="Metrics">
          <template v-for="r in shownRows" :key="r.key">
            <button v-if="r.kind !== 'metric'" type="button" role="treeitem" :aria-expanded="r.open"
                    class="flex w-full items-center gap-1.5 py-1 pr-3 text-left text-[13px] hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-slate-950"
                    :class="r.kind === 'device' ? 'font-semibold' : ''"
                    :style="{ paddingLeft: `${8 + r.depth * 14}px` }"
                    :title="r.kind === 'device' ? r.device.name : r.path"
                    :disabled="searching" @click="toggle(r)">
              <i class="fa-solid fa-chevron-right w-3 shrink-0 text-[10px] text-slate-400 transition-transform" :class="r.open && 'rotate-90'" aria-hidden="true"></i>
              <i v-if="r.kind === 'folder'" :class="['fa-solid w-3.5 shrink-0 text-xs text-slate-400', r.open ? 'fa-folder-open' : 'fa-folder']" aria-hidden="true"></i>
              <span class="min-w-0 flex-1 truncate">{{ r.kind === 'device' ? r.device.name : r.label }}</span>
              <span class="shrink-0 text-xs font-normal text-slate-500">{{ r.kind === 'device' ? metric_count(r.count) : r.count }}</span>
            </button>
            <label v-else role="treeitem"
                   class="flex items-center gap-2 py-1 pr-3 text-[13px]"
                   :class="canPin(r.metric) ? 'cursor-pointer hover:bg-slate-50' : 'cursor-default text-slate-400'"
                   :style="{ paddingLeft: `${8 + r.depth * 14 + 18}px` }"
                   :title="r.metric.path">
              <input type="checkbox" class="size-3.5 shrink-0 accent-slate-900"
                     :checked="r.pinned" :disabled="!canPin(r.metric)"
                     @change="pins.toggle(r.device, r.metric.path)"/>
              <span class="min-w-0 flex-1 truncate">{{ r.label }}</span>
              <span v-if="!chartable(r.metric.type) && textStates" class="shrink-0 text-xs text-slate-500">Text</span>
              <span v-else-if="!chartable(r.metric.type)" class="shrink-0 text-xs text-slate-500">Text</span>
              <span v-else-if="r.metric.unit" class="shrink-0 text-xs text-slate-400">{{ r.metric.unit }}</span>
            </label>
          </template>
          <div v-for="r in emptyDevices" :key="r" class="px-3 text-xs text-slate-500">{{ r }} records no metrics to the historian.</div>
          <div v-if="hiddenRows" class="px-3 pt-1 text-xs text-slate-500">
            {{ hiddenRows }} more rows. Close a folder or search to see them.
          </div>
        </div>
      </div>
      <div v-if="missing" class="border-t border-slate-200 px-3 py-2 text-xs text-slate-500">
        {{ missing }} {{ missing === 1 ? 'device is' : 'devices are' }} not in the device list, so {{ missing === 1 ? 'its' : 'their' }} metrics are not shown.
      </div>
    </Card>

    <!-- Charts. -->
    <div ref="chartsEl" class="flex min-w-0 flex-[1_1_520px] flex-col gap-3" :class="sheet && 'h-full min-h-0'">
      <div v-if="!sheet" class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2 font-semibold">
            {{ heading }}
            <span v-if="badge === 'live' && entries.length" class="inline-flex items-center gap-1 text-xs font-normal text-green-700"
                  :title="notLive ? `${notLive} of the pinned metrics have no live values` : undefined">
              <span class="size-1.5 rounded-full bg-green-500"></span>Live
            </span>
            <span v-else-if="badge === 'denied' && entries.length" class="text-xs font-normal text-slate-500">{{ LIVE_DENIED }}</span>
            <span v-if="data.live.value && entries.length && data.hint.value" class="text-xs font-normal text-slate-400">{{ data.hint.value }}</span>
          </div>
          <div v-if="record.uuid" class="text-[13px] text-slate-500">Pinned metrics change this view and the CSV download. They do not change the dataset.</div>
        </div>
        <div class="flex shrink-0 gap-2">
          <Button size="sm" variant="ghost" :disabled="!pins.keys.value.length" @click="pins.clear()">Clear pins</Button>
          <Button v-if="record.uuid" size="sm" variant="outline" :disabled="!entries.length || pinnedDownloading" @click="downloadPinned">
            <i :class="['fa-solid mr-2', pinnedDownloading ? 'fa-circle-notch animate-spin' : 'fa-download']"></i>Download pinned only
          </Button>
        </div>
      </div>

      <div v-if="data.error.value" class="rounded-md border border-red-300 bg-red-50 px-4 py-2 text-sm text-red-700">
        <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ data.error.value }}
      </div>

      <p v-if="data.meanNote.value" class="text-xs text-slate-500">
        <i class="fa-solid fa-circle-info mr-1"></i>{{ data.meanNote.value }}
      </p>

      <Card v-if="!entries.length" class="px-4 py-10 text-center text-sm text-slate-500">
        <i class="fa-solid fa-thumbtack mb-2 block text-slate-400"></i>
        Pin metrics on the left to chart them here.
      </Card>

      <!-- Expand mode: one metric, large. -->
      <MetricDetail v-if="expandedEntry" :key="expandedEntry.key" class="min-h-0 flex-1"
                    :entry="expandedEntry" :start="detailStart"
                    :pinnable="!!record.pins && canPinEntry(expandedEntry)" :pinned="treePins.has(expandedEntry.key)"
                    @pin="treePins.toggle(expandedEntry.device, expandedEntry.path)" @back="collapse"/>

      <!-- In the sheet, the controls sit in its title row. -->
      <Teleport v-if="entries.length && !expandedEntry" defer to="#data-sheet-tools" :disabled="!sheet">
      <div class="flex shrink-0 flex-wrap items-center gap-2" :class="sheet && 'min-w-0 flex-1'">
        <TimelineToolbar :zoom="labels.zoom ?? ''" :label="labels.label" :date-value="labels.dateValue" :now="data.now.value"
                         :fine="true" :step-text="stepText"
                         @go="t => setView(go_view(base, t, maxTo))"
                         @step="d => setView(step_view(base, d, maxTo))"
                         @zoom="setZoom"/>
        <label v-if="sheet" class="ml-auto flex cursor-pointer items-center gap-2 text-sm text-slate-700">
          <Switch v-model="onlyActive"/>Show only active
        </label>
        <Button v-if="takesLive && !at_now(current, nowMs, stepMs)" size="sm" variant="outline" :class="!sheet && 'ml-auto'" @click="backToNow">
          <i class="fa-solid fa-forward-step mr-2"></i>Back to now
        </Button>
        <Button v-else-if="!takesLive && !wholeWindow" size="sm" variant="outline" class="ml-auto" @click="wholeWindowAgain">
          <i class="fa-solid fa-arrows-left-right-to-line mr-2"></i>Whole window
        </Button>
      </div>
      </Teleport>

      <p v-if="sheet && entries.length && !shownEntries.length && !expandedEntry" class="rounded-md border border-slate-200 px-4 py-8 text-center text-sm text-slate-500">
        No data in view
      </p>

      <Card v-if="shownEntries.length && !expandedEntry" ref="chartCard" class="relative touch-pan-y select-none"
            :class="[dragging ? 'cursor-grabbing' : 'cursor-grab', sheet ? 'min-h-0 flex-1 overflow-y-auto' : 'overflow-hidden']"
            @pointerdown="startDrag" @wheel="onWheel">
        <!-- While dragging: the range that will be in view. -->
        <div v-if="dragTip" class="pointer-events-none absolute z-30 whitespace-nowrap rounded bg-slate-900 px-2 py-1 text-xs text-white shadow"
             :style="{ left: `${dragTip.left}px`, top: `${dragTip.top}px`, transform: `translateX(-${dragTip.shift}%)` }">
          {{ dragText }}
        </div>
        <!-- Shared time axis. Drag or scroll sideways to move along it. -->
        <div class="sticky top-0 z-20 grid border-b border-slate-200 bg-white" :class="gridCols">
          <div></div>
          <div v-if="sheet"></div>
          <div class="relative h-7 text-[11px] text-slate-500">
            <span v-if="future" class="pointer-events-none absolute inset-y-0 right-0" :style="{ left: `${future.frac * 100}%`, background: FUTURE_HATCH }"></span>
            <span v-for="t in ticks" :key="t.t" class="absolute top-1.5 -translate-x-1/2 whitespace-nowrap"
                  :class="t.major && 'font-semibold'" :style="{ left: `${t.frac * 100}%` }">{{ t.label }}</span>
          </div>
          <div v-if="sheet"></div>
          <div></div>
        </div>

        <div v-for="e in shownEntries" :key="e.key"
             class="grid h-[72px] items-center border-b border-slate-100 last:border-b-0" :class="gridCols">
          <div class="min-w-0 px-3">
            <div class="truncate text-[13px] font-semibold" :title="e.path">{{ e.label }}</div>
            <div class="truncate text-xs text-slate-500">{{ e.deviceName }}{{ unitOf(e) ? ` · ${unitOf(e)}` : '' }}</div>
          </div>
          <!-- The sheet: the newest value in view, large, and whether it is live. -->
          <div v-if="sheet" class="min-w-0 pr-4 text-right">
            <template v-if="valueOf(e)">
              <div class="truncate text-xl font-semibold leading-7 tabular-nums text-slate-900" :title="`${valueOf(e).text}${unitOf(e) ? ` ${unitOf(e)}` : ''}`">
                {{ valueOf(e).text }}<span v-if="unitOf(e) && !e.text" class="ml-1 text-xs font-normal text-slate-500">{{ unitOf(e) }}</span>
              </div>
              <div class="flex items-center justify-end gap-1.5 text-xs text-slate-500">
                <template v-if="isLive(e)"><span class="size-1.5 rounded-full bg-green-500"></span>Live</template>
                <template v-else>{{ fmt_clock(valueOf(e).t) }}</template>
              </div>
            </template>
            <div v-else class="text-xs text-slate-400">-</div>
          </div>
          <div class="relative h-full min-w-0" role="img" :aria-label="describe(e)">
            <span v-for="t in ticks" :key="t.t" class="pointer-events-none absolute inset-y-0 w-px bg-slate-100"
                  :style="{ left: `${t.frac * 100}%` }"></span>
            <!-- The part of the window still to come, and now. -->
            <template v-if="future">
              <span class="pointer-events-none absolute inset-y-0 right-0" :style="{ left: `${future.frac * 100}%`, background: FUTURE_HATCH }"></span>
              <span class="pointer-events-none absolute inset-y-0 z-10 w-px bg-slate-900" :style="{ left: `${future.frac * 100}%` }" title="Now"></span>
            </template>
            <!-- Text: each value as a band until the next. -->
            <template v-if="e.text">
              <div v-if="bandsOf(e).length" class="absolute inset-x-0 top-1/2 h-6 -translate-y-1/2">
                <span v-for="b in bandsOf(e)" :key="b.x" class="absolute inset-y-0 overflow-hidden whitespace-nowrap border-l border-white px-1.5 text-[11px] leading-6 text-white"
                      :style="{ left: `${b.x}%`, width: `${b.w}%`, background: b.colour }" :title="b.label">{{ b.label }}</span>
              </div>
              <span v-else-if="!textStates.points(e.elementId)" v-wave aria-hidden="true" class="skel-strip absolute inset-x-0 top-1/2 h-4 -translate-y-1/2"></span>
              <div v-else class="absolute inset-0 flex items-center text-xs text-slate-400">No data in this view</div>
            </template>
            <span v-else-if="(!series || !shown[e.key]?.rows.length) && data.loading.value" v-wave aria-hidden="true"
                  class="skel-line absolute inset-x-0 top-1/2 h-3.5 -translate-y-1/2"></span>
            <div v-else-if="series && !shown[e.key]?.rows.length" class="absolute inset-0 flex items-center text-xs text-slate-400">No data in this view</div>
            <SeriesChart v-else-if="series" :rows="shown[e.key].rows" :step="shown[e.key].step" :from="current.from" :to="current.to" :unit="unitOf(e)"/>
          </div>
          <button v-if="sheet" type="button" class="flex size-8 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950"
                  :title="`Expand ${e.label}`" @click="expand(e)">
            <i class="fa-solid fa-up-right-and-down-left-from-center text-xs"></i><span class="sr-only">Expand {{ e.label }}</span>
          </button>
          <button type="button" class="flex size-8 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950"
                  :title="`${removeWord} ${e.label}`" @click="pins.unpin(e.key)">
            <i class="fa-solid fa-xmark text-xs"></i><span class="sr-only">{{ removeWord }} {{ e.label }}</span>
          </button>
        </div>
      </Card>

      <p v-if="data.capped.value && !expandedEntry" class="text-xs text-slate-500">
        {{ data.capped.value }} not charted
      </p>
    </div>
  </div>
</template>

<script setup>
import { ref, shallowRef, computed, watch, onBeforeUnmount } from 'vue'
import { useElementSize, refDebounced } from '@vueuse/core'
import { toast } from 'vue-sonner'
import streamSaver from '@/lib/stream-saver.js'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { state_bands, fmt_value, fmt_mean, raw_number, TREE_PINS, TREE_SELECTED } from '@/lib/datasets/tree.js'
import { useTextStates } from './useTextStates.js'
import { useDatasetsStore } from '@store/useDatasetsStore.js'
import { useServiceClientStore } from '@store/serviceClientStore.js'
import { fmt_window, fmt_time, fmt_duration, fmt_clock } from '@/lib/datasets/model.js'
import { metric_count } from '@/lib/datasets/timeline.js'
import { download_csv } from '@/lib/datasets/api.js'
import { axis_ticks, chartable, series_key, latest_point, fmt_since, STEP_MS } from '@/lib/datasets/series.js'
import { metric_total, metric_tree_rows, metric_tree_keys, live_badge, LIVE_DENIED } from './page-logic.js'
import { useDatasetPins, useDatasetDevices } from './usePins.js'
import { useChartSeries } from './useChartSeries.js'
import TimelineToolbar from '../timeline/TimelineToolbar.vue'
import { vWave } from '@/lib/datasets/wave.js'
import { go_view, step_view, zoom_view, pan_view, view_labels, fmt_view_range, inside_x, at_now, clamp_view, zoom_span, nearest_zoom, fmt_span, CHART_ZOOMS } from '@/lib/datasets/chart-view.js'
import SeriesChart from './SeriesChart.vue'
import MetricDetail from './MetricDetail.vue'
import { usePins } from './usePins.js'

const props = defineProps({
  record: { type: Object, required: true },
  resolved: { type: Object, required: true },
  downloading: { type: Boolean, default: false },
  // In the Tree view's pinned sheet: no heading, Clear pins or Expand
  // all, a Show only active switch, and the panel scrolls inside.
  sheet: { type: Boolean, default: false },
  // Where to start: { zoom, centre, follow } from the Tree view, so the
  // sheet shows the time and scale the timeline did.
  start: { type: Object, default: null },
  // In the sheet: the key of a metric to open in expand mode.
  expand: { type: String, default: null },
})
defineEmits(['download'])

const ds = useDatasetsStore()
const sc = useServiceClientStore()
const query = ref('')
// Filter once typing pauses, not on every key.
const search = refDebounced(query, 200)
const searching = computed(() => !!search.value.trim())
// At most this many picker rows render at once.
const MAX_ROWS = 500

const { devices, byUuid } = useDatasetDevices(() => props.record, () => props.resolved)
const missing = computed(() => ds.devicesReady ? props.resolved.devices.length - devices.value.length : 0)
const total = computed(() => metric_total(devices.value))

const { pins, entries } = useDatasetPins(() => props.record, () => props.resolved, byUuid)

/* The picker tree: devices, then folders by metric path, as the i3X
 * Explorer lays them out. Folders the viewer opens or closes are kept
 * here; the rest follow metric_tree_rows' defaults. */
const opened = ref(new Map())
const rows = computed(() => metric_tree_rows(devices.value, {
  query: search.value,
  opened: opened.value,
  pinned: (d, p) => pins.has(series_key(d, p)),
}))
const shownRows = computed(() => rows.value.slice(0, MAX_ROWS))
const hiddenRows = computed(() => Math.max(0, rows.value.length - MAX_ROWS))
const emptyDevices = computed(() => searching.value ? [] : devices.value.filter(d => !d.metrics?.length).map(d => d.name))

function toggle (r) {
  if (searching.value) return
  opened.value = new Map(opened.value).set(r.key, !r.open)
}
function expandAll () {
  opened.value = new Map(metric_tree_keys(devices.value).map(k => [k, true]))
}
function collapseAll () {
  opened.value = new Map(metric_tree_keys(devices.value).map(k => [k, false]))
}

// The Tree view's pins chart text as states; a dataset's do not yet.
const textOn = computed(() => !!props.record.pins)
const canPin = m => chartable(m.type) || (textOn.value && m.type != null)

// Each chart is the charts column less its label and unpin columns.
const LABEL_PX = 200 + 32
// The sheet adds the value and expand columns.
const SHEET_PX = 136 + 32
const chartsEl = ref(null)
const { width: chartsWidth } = useElementSize(chartsEl)
const chartW = computed(() => chartsWidth.value ? Math.max(200, chartsWidth.value - LABEL_PX - (props.sheet ? SHEET_PX : 0)) : 600)

/* The view: one zoom (always one lit), and where it sits. A dataset
 * that takes live data starts on the zoom nearest 24 hours, ending at
 * now; a finished window starts on the whole window. Every control
 * keeps the zoom's span, which follows the chart width. */
const DAY_MS = 24 * 3600e3
const zoomSel = ref(null)
// Null: the default. { follow: true }: ends at now. { centre }: fixed.
const pos = ref(null)
// The view the series loads. `current` is defined below and itself reads
// the series' window, so it is passed through a ref kept in step with it.
const viewRef = shallowRef(null)
const data = useChartSeries(() => props.record, entries, {
  view: () => viewRef.value,
  width: chartW,
})
const series = computed(() => data.series.value)
const win = computed(() => data.window.value)
const nowMs = computed(() => data.now.value)
// Live only once i3X streams a pinned metric; see live_badge.
const badge = computed(() => live_badge(data.live.value, data.stream.value, data.liveStatus.value))
// Pinned metrics i3X is not streaming, while it streams others.
const notLive = computed(() => badge.value === 'live' && data.stream.value
  ? Math.max(0, entries.value.filter(e => e.elementId).length - data.liveKeys.value.length) : 0)

// The dataset takes live data: no window, or one that includes now.
// Then a zoom change goes to now.
const takesLive = computed(() => win.value.windowless || win.value.open || (win.value.from <= nowMs.value && win.value.to >= nowMs.value))
const zoom = computed(() => zoomSel.value
  ?? nearest_zoom(takesLive.value ? DAY_MS : win.value.to - win.value.from, chartW.value, CHART_ZOOMS))
const span = computed(() => zoom_span(zoom.value, chartW.value))
// A finished window, not moved yet: shown whole.
const wholeWindow = computed(() => !takesLive.value && pos.value == null)
// A view can run up to now, or to the end of a window that ends later.
const maxTo = computed(() => Math.max(nowMs.value, win.value.to))
// One bucket, the tolerance for "ends at now".
const stepMs = computed(() => STEP_MS[data.every.value] ?? 0)

const current = computed(() => {
  if (wholeWindow.value) return { from: win.value.from, to: win.value.to }
  const p = pos.value ?? { follow: true }
  if (p.follow) return { from: nowMs.value - span.value, to: nowMs.value }
  return clamp_view({ from: p.centre - span.value / 2, to: p.centre + span.value / 2 }, maxTo.value)
})
watch(current, v => { viewRef.value = v }, { immediate: true, flush: 'sync' })

// Start where the Tree view was: its zoom, and now or its centre.
if (props.start?.zoom in CHART_ZOOMS) {
  zoomSel.value = props.start.zoom
  pos.value = props.start.follow ? { follow: true } : { centre: props.start.centre }
}

/* Text metrics: their values from i3X history, as bands. */
const textStates = textOn.value
  ? useTextStates(() => entries.value.filter(e => e.text && e.elementId).map(e => ({ id: e.elementId, device: e.device, path: e.path })), () => current.value)
  : null
function bandsOf (e) {
  const pts = textStates?.points(e.elementId)
  if (!pts?.length) return []
  const { from, to } = current.value
  return state_bands(pts, { from, to, end: nowMs.value, width: 100 })
}

/* Show only active: hide pinned metrics with nothing in view. Until a
 * metric's data has loaded it shows. */
const onlyActive = ref(true)
function active (e) {
  if (e.text) {
    const pts = textStates?.points(e.elementId)
    return !pts || bandsOf(e).length > 0
  }
  if (!series.value) return true
  return !!shown.value[e.key]?.rows.some(r => r[1] != null)
}
/* The sheet's value column: the newest value up to the end of the view. */
const gridCols = computed(() => props.sheet ? 'grid-cols-[200px_136px_minmax(0,1fr)_32px_32px]' : 'grid-cols-[200px_minmax(0,1fr)_32px]')
const atNow = computed(() => takesLive.value && at_now(current.value, nowMs.value, stepMs.value))
function valueOf (e) {
  const end = current.value.to
  let pt = null
  if (e.text) {
    const pts = textStates?.points(e.elementId) ?? []
    for (const p of pts) if (p[0] <= end && p[1] != null) pt = p
  }
  else {
    for (const r of shown.value[e.key]?.rows ?? []) if (r[0] <= end && r[1] != null) pt = r
    // A value i3X sent shows as sent; a bucket mean is rounded.
    const raw = pt && series.value?.metrics[e.key]?.tail?.some(x => x[0] === pt[0] && x[1] === pt[1])
    if (pt && !raw) return { t: pt[0], text: fmt_mean(pt[1]) }
  }
  return pt ? { t: pt[0], text: fmt_value(pt[1]) } : null
}
const isLive = e => atNow.value && data.liveKeys.value.includes(e.key)
const shownEntries = computed(() => props.sheet && onlyActive.value ? entries.value.filter(active) : entries.value)
// The current view at the zoom's span, for the controls to move.
const base = computed(() => {
  if (!wholeWindow.value) return current.value
  const c = (win.value.from + win.value.to) / 2
  return { from: c - span.value / 2, to: c + span.value / 2 }
})

/* Place a range from the view helpers, keeping the zoom. */
function setView (v) {
  zoomSel.value = zoom.value
  pos.value = takesLive.value && at_now(v, Date.now(), stepMs.value) ? { follow: true } : { centre: (v.from + v.to) / 2 }
}
function setZoom (z) {
  const v = zoom_view(base.value, z, chartW.value, maxTo.value, Date.now(), { live: takesLive.value, window: win.value })
  zoomSel.value = z
  pos.value = takesLive.value ? { follow: true } : { centre: (v.from + v.to) / 2 }
}
function backToNow () {
  zoomSel.value = zoom.value
  pos.value = { follow: true }
}
function wholeWindowAgain () {
  zoomSel.value = null
  pos.value = null
}

const labels = computed(() => view_labels(current.value, chartW.value, nowMs.value, zoom.value))
const stepText = computed(() => fmt_span(span.value))
// About one label per 90 px, so they never run together.
const ticks = computed(() => axis_ticks(current.value.from, current.value.to, Math.max(2, Math.min(8, Math.floor(chartW.value / 90)))))

// What each chart draws, worked out once per change.
const shown = computed(() => {
  void series.value
  return Object.fromEntries(entries.value.map(e => [e.key, data.display(e.key)]))
})

/* Drag or scroll sideways to move along the time axis. */
const dragging = ref(false)
let dragX = null
const chartCard = ref(null)
// Where the drag tooltip sits in the card.
const dragTip = ref(null)
const dragText = computed(() => fmt_view_range(current.value.from, current.value.to, zoom.value))
function placeTip (ev) {
  const el = chartCard.value?.$el ?? chartCard.value
  const r = el?.getBoundingClientRect?.()
  if (!r) return
  const { left, shift } = inside_x(ev.clientX - r.left, r.width)
  dragTip.value = { left, shift, top: Math.max(4, Math.min(r.height - 28, ev.clientY - r.top - 32)) }
}
function startDrag (ev) {
  if (ev.button !== 0 || ev.target.closest('button')) return
  dragX = ev.clientX
  dragging.value = true
  placeTip(ev)
  window.addEventListener('pointermove', onDrag)
  window.addEventListener('pointerup', stopDrag)
  window.addEventListener('pointercancel', stopDrag)
}
function onDrag (ev) {
  if (dragX == null) return
  const dx = ev.clientX - dragX
  if (!dx) return
  dragX = ev.clientX
  setView(pan_view(base.value, dx, chartW.value, maxTo.value))
  placeTip(ev)
}
function stopDrag () {
  dragX = null
  dragging.value = false
  dragTip.value = null
  window.removeEventListener('pointermove', onDrag)
  window.removeEventListener('pointerup', stopDrag)
  window.removeEventListener('pointercancel', stopDrag)
}
onBeforeUnmount(stopDrag)
function onWheel (ev) {
  if (Math.abs(ev.deltaX) <= Math.abs(ev.deltaY)) return
  ev.preventDefault()
  setView(pan_view(base.value, -ev.deltaX, chartW.value, maxTo.value))
}

const heading = computed(() => {
  if (props.record.title) return props.record.title
  if (win.value.recording != null) return `Recording now, since ${fmt_since(win.value.recording)} (this will be saved as a run when it stops)`
  if (win.value.windowless) return 'No time window'
  return fmt_window(props.record.from, props.record.to)
})

// Same hatch as the timeline uses for time still to come.
const FUTURE_HATCH = 'repeating-linear-gradient(135deg, rgba(241,245,249,0.7) 0 6px, rgba(248,250,252,0.7) 6px 12px)'
// Where now falls on the axis, when the view runs past now.
const future = computed(() => {
  const now = nowMs.value, { from, to } = current.value
  if (!(now > from && now < to)) return null
  return { frac: (now - from) / (to - from) }
})

const unitOf = e => series.value?.metrics[e.key]?.unit ?? e.unit ?? ''

const num = raw_number

/* The text alternative for a chart row: the metric and its newest value. */
function describe (e) {
  const name = `${e.label} on ${e.deviceName}`
  if (!series.value) return `${name}: loading`
  const last = latest_point(series.value.metrics[e.key])
  if (!last) return `${name}: no data in this view`
  const unit = unitOf(e)
  return `${name}: latest ${num(last[1])}${unit ? ` ${unit}` : ''} at ${fmt_time(last[0])}`
}

const pinnedDownloading = ref(false)
async function downloadPinned () {
  if (pinnedDownloading.value) return
  pinnedDownloading.value = true
  try {
    // A dataset with no window of its own downloads the time in view.
    const range = win.value.windowless ? current.value : {}
    await download_csv(sc.client, props.record.uuid, streamSaver, { metrics: [...new Set(entries.value.map(e => e.path))], ...range })
    toast.success('Download complete')
  }
  catch (err) {
    console.error('Pinned CSV download failed', err)
    toast.error('Download failed', { description: err?.message ?? 'The service did not return the data.' })
  }
  finally {
    pinnedDownloading.value = false
  }
}

/* Expand mode, in the sheet: one metric, large, at the list's time.
 * Going back shows the list at the time the metric was left on. */
const treePins = usePins(TREE_PINS)
// The selected set lists what the eye button opened; the pins, pins.
const removeWord = computed(() => props.record.pins === TREE_SELECTED ? 'Remove' : 'Unpin')
const canPinEntry = e => e.text || chartable(e.type)
const expanded = ref(props.expand)
watch(() => props.expand, k => { expanded.value = k })
const expandedEntry = computed(() => props.sheet && expanded.value ? entries.value.find(e => e.key === expanded.value) ?? null : null)
const detailStart = ref(null)
function expand (e) {
  detailStart.value = { zoom: zoom.value, centre: (current.value.from + current.value.to) / 2, follow: takesLive.value && at_now(current.value, nowMs.value, stepMs.value) }
  expanded.value = e.key
}
function collapse (v) {
  if (v?.zoom in CHART_ZOOMS) {
    zoomSel.value = v.zoom
    pos.value = v.follow ? { follow: true } : { centre: v.centre }
  }
  expanded.value = null
}
// Opened expanded: start where the sheet starts.
if (props.expand) detailStart.value = props.start
</script>

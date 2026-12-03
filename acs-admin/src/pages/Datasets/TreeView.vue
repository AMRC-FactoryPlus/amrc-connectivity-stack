<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Datasets Tree view, the default view: the i3X Explorer's
     hierarchy (ISA-95 levels, devices, components, metrics) with a
     timeline beside it. Each device is its own default dataset. A
     device lane shows when data arrived, and a collapsed level the
     same for every device under it. A metric lane draws bucket means
     for the rows in view. Pinned metrics draw at full detail and, once
     the buckets are fine enough, live from i3X; the pins bar opens
     them in the Data view or makes a dataset of their devices.

     Every row is 28 px, so only the rows near the view are rendered.
     Tree logic lives in lib/datasets/tree.js, the time axis in
     lib/datasets/timeline.js. -->
<template>
  <div class="flex flex-col gap-3">
    <TimelineToolbar :zoom="zoom" :label="label" :date-value="dateValue" :now="now"
                     @go="goTo" @step="stepBy" @zoom="setZoom">
      <template #actions><slot name="actions"/></template>
    </TimelineToolbar>

    <div v-if="loading" class="flex flex-col gap-px overflow-hidden rounded-md border border-slate-200 p-3">
      <Skeleton class="mb-2 h-6 w-full"/>
      <div v-for="i in 8" :key="i" class="flex gap-3 py-1">
        <Skeleton class="h-5 w-[356px]"/>
        <Skeleton class="h-5 flex-1"/>
      </div>
    </div>

    <template v-else>
      <div v-if="ds.i3xError" class="rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-800">
        <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ ds.i3xError }} Devices are placed by their ConfigDB paths instead.
      </div>

      <div v-if="!rows.length" class="rounded-md border border-slate-200 p-8 text-center text-sm text-slate-500">
        No devices to show. Devices appear here once they are placed in the ISA-95 hierarchy and you can read them.
      </div>

      <div v-else ref="frame" tabindex="0" role="tree" aria-label="Devices and metrics by ISA-95 level"
           :aria-activedescendant="selectedIndex >= 0 ? `tree-row-${selectedIndex}` : undefined"
           class="relative overflow-auto rounded-md border border-[#dcdcdc] bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3b82f6]"
           style="max-height: calc(100vh - 16rem)" @scroll.passive="onScroll" @keydown="onKey">
        <!-- Header: names column and tick labels. -->
        <div class="sticky top-0 z-30 flex border-b border-[#dcdcdc] bg-white"
             :style="{ height: `${HEADER_H}px`, width: `${fullWidth}px` }">
          <div class="sticky left-0 z-10 flex shrink-0 items-center justify-between border-r border-[#dcdcdc] bg-white px-3 text-sm font-medium text-slate-500"
               :style="{ width: `${labelW}px` }">
            <span>Hierarchy</span>
            <span class="text-xs">Latest</span>
            <div role="separator" aria-orientation="vertical" tabindex="0"
                 aria-label="Width of the names column"
                 title="Drag to change the width of the names column. Double-click to reset it."
                 :aria-valuenow="labelW" :aria-valuemin="labelLimits.min" :aria-valuemax="labelLimits.max"
                 class="group absolute -right-[5px] top-0 z-20 w-[9px] cursor-col-resize touch-none outline-none"
                 :style="{ height: `${view.height}px` }"
                 @pointerdown="onResizeDown" @pointermove="onResizeMove"
                 @pointerup="onResizeUp" @pointercancel="onResizeUp"
                 @keydown.stop="onResizeKey" @dblclick="resetLabelW">
              <span class="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 group-hover:bg-slate-400 group-focus-visible:bg-slate-900"
                    :class="resizing ? '!bg-slate-900' : ''"></span>
            </div>
          </div>
          <div class="relative shrink-0 overflow-hidden text-xs text-slate-500" :style="{ width: `${range.width}px` }">
            <span v-for="t in shownTicks" :key="t.t" class="absolute top-[9px] whitespace-nowrap"
                  :class="t.major ? 'translate-x-1 font-semibold' : '-translate-x-1/2'"
                  :style="{ left: `${t.x}px` }">{{ t.label }}</span>
            <span v-if="nowX != null"
                  class="absolute top-[11px] z-[1] whitespace-nowrap rounded bg-slate-900 px-1 text-[10px] font-bold text-slate-50"
                  :style="{ left: `${nowX + 4}px` }">Now {{ fmt_clock(now) }}</span>
          </div>
        </div>

        <!-- Ancestors of the rows in view, held under the header as the
             i3X Explorer holds them. Click one to jump back to it. The
             band spans the track too, so the lanes it covers don't show
             beside the wrong names. -->
        <div class="sticky left-0 z-20 h-0" :style="{ top: `${HEADER_H}px`, width: `${view.width}px` }">
          <div v-if="held.length" class="absolute inset-x-0 top-0 border-b border-[#dcdcdc] bg-white shadow-sm">
            <TreeRowLabel v-for="i in held" :key="`held-${rows[i].key}`" :row="rows[i]" :label-width="labelW" held
                          @activate="jumpTo(i)"/>
          </div>
        </div>

        <!-- Rows -->
        <div class="relative" :style="{ height: `${rows.length * ROW_H}px`, width: `${fullWidth}px` }">
          <div class="pointer-events-none absolute inset-y-0" :style="{ left: `${labelW}px`, width: `${range.width}px` }">
            <span v-for="t in shownTicks" :key="t.t" class="absolute inset-y-0 z-[1] w-px"
                  :class="t.major ? 'bg-slate-300' : 'bg-[#eef2f6]'" :style="{ left: `${t.x}px` }"></span>
            <div v-if="futureX < range.width" class="absolute inset-y-0 z-[2]"
                 :style="{ left: `${futureX}px`, width: `${range.width - futureX}px`, background: FUTURE_HATCH }"></div>
            <div v-if="nowX != null" class="absolute inset-y-0 z-[4] w-0.5 bg-slate-900" :style="{ left: `${nowX}px` }"></div>
          </div>

          <div v-for="row in shownRows" :key="row.key" class="group absolute left-0 flex"
               :style="{ top: `${row.index * ROW_H}px`, height: `${ROW_H}px`, width: `${fullWidth}px` }">
            <TreeRowLabel :row="row" :label-width="labelW" :selected="row.index === selectedIndex"
                          :active-guide="guideFor(row)"
                          :pinnable="pinnable(row)" :pinned="isPinned(row)" :part-pinned="pinState(row) === 'some'"
                          :access="canGive && !!accessFor(row)" :copyable="copyable(row)"
                          :latest="latestText(row)" :unit="row.node?.unit ?? ''"
                          @activate="activate" @pin="togglePin" @access="openAccess" @copy="copyId" @more="showMore"/>
            <div class="relative shrink-0" :style="{ width: `${range.width}px` }">
              <!-- Data arrived: a device, or every device under a closed level. -->
              <template v-if="stripOf(row)">
                <span v-for="c in stripOf(row)" :key="c.x" class="pointer-events-none absolute"
                      :class="row.kind === 'device' ? 'top-[9px] h-2.5' : 'top-[11px] h-1.5'"
                      :style="{ left: `${c.x}px`, width: `${c.w}px`, background: c.colour }"></span>
              </template>
              <!-- A metric: bucket means, or full detail when pinned. -->
              <svg v-else-if="lineOf(row)" class="pointer-events-none absolute top-0 z-[5] overflow-visible"
                   :style="{ left: `${trackView.x}px` }" :width="trackView.w" :height="ROW_H" aria-hidden="true">
                <path :d="lineOf(row).d" fill="none" stroke-linejoin="round"
                      :stroke="isPinned(row) ? '#0f172a' : '#334155'" :stroke-width="isPinned(row) ? 1.25 : 1"/>
                <circle v-if="lineOf(row).live" :cx="lineOf(row).live.x" :cy="lineOf(row).live.y" r="3"
                        fill="#22c55e" stroke="white" stroke-width="1"/>
              </svg>
            </div>
          </div>
        </div>
      </div>

      <TreePinsBar v-if="pinEntries.length" :entries="pinEntries" :badge="pinBadge" :hint="pinned.live.value ? pinned.hint.value : null"
                   @clear="pins.clear()" @make="makeDataset" @open="router.push('/datasets/pinned')"/>

      <div v-if="data.stripNote.value" class="text-xs text-slate-500">
        <i class="fa-solid fa-circle-info mr-1"></i>{{ data.stripNote.value }}
      </div>
      <div v-if="data.error.value" class="text-xs text-red-700">
        <i class="fa-solid fa-triangle-exclamation mr-1"></i>Data strips did not load. {{ data.error.value }}
      </div>
      <div v-if="lineError" class="text-xs text-red-700">
        <i class="fa-solid fa-triangle-exclamation mr-1"></i>Metric lines did not load. {{ lineError }}
      </div>

      <div class="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-gray-500">
        <span class="inline-flex items-center gap-1.5">
          <span class="inline-flex gap-px"><span class="h-2.5 w-[9px]" style="background: rgba(15,23,42,0.45)"></span><span class="h-2.5 w-[9px]" style="background: rgba(15,23,42,0.85)"></span></span>Data arrived (darker is more)
        </span>
        <span class="inline-flex items-center gap-1.5">
          <svg width="22" height="10" aria-hidden="true"><path d="M1 8H7V3H14V6H21" fill="none" stroke="#334155"/></svg>Metric: bucket means
        </span>
        <span class="inline-flex items-center gap-1.5">
          <svg width="26" height="10" aria-hidden="true"><path d="M1 7L4 5L6 8L9 3L12 6L15 4L18 7L20 5" fill="none" stroke="#0f172a" stroke-width="1.25"/><circle cx="22" cy="5" r="2.5" fill="#22c55e"/></svg>Pinned: full detail, then live
        </span>
        <span>Click a row to select it and open it. Hover a row to pin a metric, manage access or copy its element ID.</span>
      </div>
    </template>

    <I3xAccessButton v-if="accessTarget" v-model:open="accessOpen" headless v-bind="accessTarget"/>

    <AlertDialog v-model:open="pinAskOpen">
      <AlertDialogContent v-if="pinAsk">
        <AlertDialogHeader>
          <AlertDialogTitle>Pin all {{ pinAsk.keys.length.toLocaleString('en-GB') }} metrics under {{ pinAsk.name }}?</AlertDialogTitle>
          <AlertDialogDescription>
            They are on {{ pinAsk.devices }} {{ pinAsk.devices === 1 ? 'device' : 'devices' }}. Each pinned metric draws at full detail,
            then live, while its row is on screen. The Data view charts {{ LIMITS.mean }} at a time.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction @click="confirmPin">Pin all</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useNow, useResizeObserver } from '@vueuse/core'
import { toast } from 'vue-sonner'
import { Skeleton } from '@/components/ui/skeleton'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useDatasetsStore } from '@store/useDatasetsStore.js'
import { useISA95Store } from '@store/useISA95Store.js'
import { useAccessStore } from '@store/useAccessStore.js'
import { can_give_i3x } from '@/lib/access/perms-admin.js'
import { explorer_actions } from '@/lib/i3x-explorer-host.js'
import { ZOOMS, track_range, ticks, centre_label, fmt_clock, london_date_key } from '@/lib/datasets/model.js'
import {
  HEADER_H, label_w_limits, clamp_label_w, x_of, t_of, scroll_left_for, view_centre, in_track,
  visible_x, visible_ticks, make_dataset_query,
} from '@/lib/datasets/timeline.js'
import { LIMITS, series_key } from '@/lib/datasets/series.js'
import {
  ROW_H, TREE_PINS, CHILD_PAGE_SIZE, PIN_CONFIRM, PIN_MAX, metrics_under, find_path, reveal_plan, build_hierarchy, tree_rows, visible_range, sticky_rows, jump_offset,
  ancestor_indexes, subtree_end, devices_under, metric_chartable, line_path, fmt_value,
} from '@/lib/datasets/tree.js'
import { live_badge } from '@/components/Datasets/page/page-logic.js'
import { usePins, pinned_entries } from '@/components/Datasets/page/usePins.js'
import { useChartSeries } from '@/components/Datasets/page/useChartSeries.js'
import TimelineToolbar from '@/components/Datasets/timeline/TimelineToolbar.vue'
import { useTimelineData } from '@/components/Datasets/timeline/useTimelineData.js'
import TreeRowLabel from '@/components/Datasets/tree/TreeRowLabel.vue'
import TreePinsBar from '@/components/Datasets/tree/TreePinsBar.vue'
import { useTreeLatest } from '@/components/Datasets/tree/useTreeLatest.js'
import I3xAccessButton from '@/components/Access/I3xAccessButton.vue'

const ds = useDatasetsStore()
const isa95 = useISA95Store()
const router = useRouter()
const route = useRoute()
const access = useAccessStore()
const canGive = computed(() => can_give_i3x(access.check))

const FUTURE_HATCH = 'repeating-linear-gradient(135deg, rgba(241,245,249,0.7) 0 6px, rgba(248,250,252,0.7) 6px 12px)'
// The names column is wider than the timeline's: it holds the latest value too.
const TREE_LABEL_W = 380
// A collapsed level draws its devices' strip only up to one request's worth.
const STRIP_DEVICES = LIMITS.devices

/* ------------------------------------------------------------------
 * View state. Zoom, open rows and the names column's width are
 * remembered in this browser.
 * ------------------------------------------------------------------ */

const STORE_KEY = 'acs-admin.datasets.tree'

function load () {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') ?? {} }
  catch { return {} }
}
const saved = load()

const zoom = ref(saved.zoom in ZOOMS ? saved.zoom : 'hours')
// id -> true for open rows. Null until first shown: then the roots open.
const open = ref(saved.open && typeof saved.open === 'object' ? saved.open : null)
const labelWanted = ref(clamp_label_w(saved.label_w ?? TREE_LABEL_W))
// id -> how many children to show, after "Show more".
const limits = ref({})
const selected = ref(null)

watch([zoom, open, labelWanted], () => {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ zoom: zoom.value, open: open.value, label_w: labelWanted.value }))
  }
  catch { /* storage blocked: the view still works */ }
}, { deep: true })

const nowDate = useNow({ interval: 30 * 1000 })
const now = computed(() => nowDate.value.getTime())

const centre = ref(Date.now())
const range = computed(() => track_range(zoom.value, centre.value))
const allTicks = computed(() => ticks(zoom.value, range.value))
const fullWidth = computed(() => labelW.value + range.value.width)

/* ------------------------------------------------------------------
 * The tree
 * ------------------------------------------------------------------ */

const loading = computed(() => !ds.ready || (!ds.i3xReady && !ds.deviceIndex.length))
const roots = computed(() => build_hierarchy(ds.i3xLevels, ds.deviceIndex))

// The first time, open the top levels so there is more than one row.
watch(roots, r => {
  if (open.value || !r.length || !ds.i3xReady) return
  open.value = Object.fromEntries(r.filter(n => !n.unplaced).map(n => [n.id, true]))
}, { immediate: true })

const rows = computed(() => tree_rows(roots.value, { is_open: id => !!open.value?.[id], limits: limits.value }))
const selectedIndex = computed(() => selected.value == null ? -1 : rows.value.findIndex(r => r.key === selected.value))
// Rows under the selected row draw its guide column in blue.
const selectedEnd = computed(() => selectedIndex.value < 0 ? -1 : subtree_end(rows.value, selectedIndex.value))

function guideFor (row) {
  const s = selectedIndex.value
  return s >= 0 && row.index > s && row.index < selectedEnd.value ? rows.value[s].depth : null
}

function setOpen (row, value) {
  open.value = { ...(open.value ?? {}), [row.id]: value }
  if (!value) delete open.value[row.id]
}

/* Clicking a row selects it and opens or closes it. */
function activate (row) {
  selected.value = row.key
  if (row.expandable) setOpen(row, !row.open)
  frame.value?.focus({ preventScroll: true })
}

/* ⌘K search opens the Tree view with ?select=<elementId>: open the
 * path to it, page far enough to show it, select it and scroll to it,
 * held rows and all. Waits for the i3X levels, which give the path. */
watch(() => [route.query.select, roots.value, loading.value, ds.i3xReady || !!ds.i3xError], async ([id, r, busy, levels]) => {
  if (typeof id !== 'string' || !id || busy || !levels || !r.length) return
  router.replace({ query: { ...route.query, select: undefined } })
  const path = find_path(r, id)
  if (!path) {
    toast.error('That is not in the tree', { description: 'It may have moved, or you may not be able to read it.' })
    return
  }
  const plan = reveal_plan(path, id)
  open.value = { ...(open.value ?? {}), ...Object.fromEntries(plan.open.map(i => [i, true])) }
  limits.value = { ...limits.value, ...plan.limits }
  selected.value = id
  await nextTick()
  const i = rows.value.findIndex(row => row.key === id)
  if (i >= 0) frame.value?.scrollTo({ top: jump_offset(rows.value, i) })
  frame.value?.focus({ preventScroll: true })
}, { immediate: true })

function showMore (row) {
  limits.value = { ...limits.value, [row.parent]: row.shown + CHILD_PAGE_SIZE * 4 }
}

/* ------------------------------------------------------------------
 * Scroll position, read once per frame.
 * ------------------------------------------------------------------ */

const frame = ref(null)
const view = reactive({ left: 0, top: 0, width: 1200, height: 600 })

function readView () {
  const el = frame.value
  if (!el) return
  view.left = el.scrollLeft
  view.top = el.scrollTop
  view.width = el.clientWidth
  view.height = el.clientHeight
}

let raf = 0
function onScroll () {
  if (raf) return
  raf = requestAnimationFrame(() => { raf = 0; readView() })
}
onBeforeUnmount(() => cancelAnimationFrame(raf))
useResizeObserver(frame, readView)

const shownRows = computed(() => {
  const { first, last } = visible_range(rows.value.length, view.top, Math.max(0, view.height - HEADER_H))
  return rows.value.slice(first, last + 1)
})
// Rows actually on screen, for what costs a request per row.
const onScreen = computed(() => {
  const { first, last } = visible_range(rows.value.length, view.top, Math.max(0, view.height - HEADER_H), 0)
  return rows.value.slice(first, last + 1)
})
const held = computed(() => sticky_rows(rows.value, view.top))

function jumpTo (i) {
  selected.value = rows.value[i].key
  frame.value?.scrollTo({ top: jump_offset(rows.value, i), behavior: 'smooth' })
}

/* ------------------------------------------------------------------
 * The names column's width.
 * ------------------------------------------------------------------ */

const labelLimits = computed(() => label_w_limits(view.width))
const labelW = computed(() => clamp_label_w(labelWanted.value, view.width))

const RESIZE_STEP = 16
let resizeFrom = null
const resizing = ref(false)

function onResizeDown (e) {
  if (e.button !== 0) return
  e.preventDefault()
  e.stopPropagation()
  e.currentTarget.focus?.()
  e.currentTarget.setPointerCapture?.(e.pointerId)
  resizeFrom = { x: e.clientX, w: labelW.value }
  resizing.value = true
}
function onResizeMove (e) {
  if (!resizeFrom) return
  labelWanted.value = clamp_label_w(resizeFrom.w + e.clientX - resizeFrom.x, view.width)
}
function onResizeUp () {
  resizeFrom = null
  resizing.value = false
}
function onResizeKey (e) {
  const { min, max } = labelLimits.value
  const to = { ArrowLeft: labelW.value - RESIZE_STEP, ArrowRight: labelW.value + RESIZE_STEP, Home: min, End: max }[e.key]
  if (to == null) return
  e.preventDefault()
  labelWanted.value = clamp_label_w(to, view.width)
}
function resetLabelW () {
  labelWanted.value = TREE_LABEL_W
}

/* ------------------------------------------------------------------
 * The time axis
 * ------------------------------------------------------------------ */

const xWindow = computed(() => visible_x(view.left, view.width, null, labelW.value))
const shownTicks = computed(() => visible_ticks(allTicks.value, xWindow.value.x0, xWindow.value.x1))
const viewCentre = computed(() => view_centre(range.value, view.left, view.width, labelW.value))
const label = computed(() => centre_label(zoom.value, viewCentre.value, now.value))
const dateValue = computed(() => london_date_key(viewCentre.value))

const nowX = computed(() => {
  const r = range.value
  return now.value >= r.start && now.value <= r.end ? x_of(now.value, r) : null
})
const futureX = computed(() => Math.max(0, Math.min(range.value.width, x_of(now.value, range.value))))

// The stretch of track on screen: x and width, and the times at its ends.
const trackView = computed(() => {
  const w = Math.max(0, view.width - labelW.value)
  const x = Math.max(0, Math.min(view.left, range.value.width - w))
  return { x, w, from: t_of(x, range.value), to: t_of(x + w, range.value) }
})

function scrollTo (t, smooth) {
  const el = frame.value
  if (!el) return
  const left = scroll_left_for(t, range.value, el.clientWidth, 0.5, clamp_label_w(labelWanted.value, el.clientWidth))
  if (smooth) el.scrollTo({ left, behavior: 'smooth' })
  else el.scrollLeft = left
  readView()
}

// Where to scroll once the frame exists. Start with now near the right.
let pending = Date.now()

async function goTo (t) {
  if (frame.value && in_track(t, range.value)) {
    scrollTo(t, true)
    return
  }
  centre.value = t
  pending = t
  await nextTick()
  if (frame.value) { scrollTo(t, false); pending = null }
}

function stepBy (dir) {
  goTo(viewCentre.value + dir * ZOOMS[zoom.value].step)
}

async function setZoom (z) {
  if (!(z in ZOOMS) || z === zoom.value) return
  const c = frame.value ? viewCentre.value : (pending ?? now.value)
  zoom.value = z
  centre.value = c
  pending = c
  await nextTick()
  if (frame.value) { scrollTo(c, false); pending = null }
}

watch(frame, el => {
  if (!el || pending == null) return
  const t = pending
  nextTick(() => { scrollTo(t, false); pending = null })
}, { flush: 'post' })

/* ------------------------------------------------------------------
 * Data arrived: a device lane, or a closed level's devices summed.
 * useTimelineData takes the timeline's row kinds, so a closed level
 * is passed as equipment.
 * ------------------------------------------------------------------ */

const levelDevices = computed(() => {
  const out = {}
  for (const r of shownRows.value) {
    if (r.kind !== 'level' || r.open) continue
    const list = devices_under(r.node, STRIP_DEVICES + 1)
    if (list.length && list.length <= STRIP_DEVICES) out[r.id] = list.map(device => ({ device }))
  }
  return out
})
const stripRows = computed(() => shownRows.value.flatMap(r => {
  if (r.kind === 'device') return [{ kind: 'device', device: r.device }]
  if (levelDevices.value[r.id]) return [{ kind: 'equipment', uuid: r.id, open: false }]
  return []
}))
const data = useTimelineData({ zoom, range, xWindow, rows: stripRows, eqDevices: levelDevices })

function stripOf (row) {
  if (row.kind === 'device') return data.deviceCells(row.device)
  if (row.kind === 'level' && !row.open && levelDevices.value[row.id]) return data.equipmentCells(row.id)
  return null
}

/* ------------------------------------------------------------------
 * Metric lines. Rows in view get bucket means at about one bucket per
 * three pixels; pinned metrics get one per pixel and, at fine buckets,
 * i3X values as they arrive.
 * ------------------------------------------------------------------ */

const pins = usePins(TREE_PINS)
const pinSet = computed(() => new Set(pins.keys.value))
const keyOf = row => series_key(row.device, row.path)
// A metric row with a line: it draws one, and can be pinned.
const charts = row => row.kind === 'metric' && metric_chartable(row.node)

/* A level, device or component pins every metric with a line under it,
 * as subscribing to one does in the i3X Explorer. What is under a node
 * is worked out once per tree, up to one more than the most pins. */
const underCache = new WeakMap()
function under (node) {
  let hit = underCache.get(node)
  if (!hit) {
    hit = metrics_under(node, PIN_MAX + 1).map(m => series_key(m.device, m.path))
    underCache.set(node, hit)
  }
  return hit
}

// 'all', 'some' or 'none' of what pinning the row pins.
function pinState (row) {
  if (row.kind === 'metric') return charts(row) && pinSet.value.has(keyOf(row)) ? 'all' : 'none'
  const keys = row.node ? under(row.node) : []
  if (!keys.length) return 'none'
  let n = 0
  for (const k of keys) if (pinSet.value.has(k)) n++
  return n === keys.length ? 'all' : n ? 'some' : 'none'
}
const isPinned = row => pinState(row) === 'all'
const pinnable = row => row.kind === 'metric' ? charts(row) : row.kind !== 'more' && !!row.node && under(row.node).length > 0

// The question before pinning many. Kept after the dialog closes, which
// happens before Pin all's click is handled.
const pinAsk = ref(null)
const pinAskOpen = ref(false)

function togglePin (row) {
  if (row.kind === 'metric') {
    if (!isPinned(row) && pins.keys.value.length >= PIN_MAX) {
      toast.error(`Up to ${PIN_MAX.toLocaleString('en-GB')} metrics can be pinned`, { description: 'Unpin some to pin another.' })
      return
    }
    pins.toggle(row.device, row.path)
    return
  }
  const keys = under(row.node)
  if (pinState(row) === 'all') {
    pins.forget(keys)
    return
  }
  const more = keys.filter(k => !pinSet.value.has(k))
  if (keys.length > PIN_MAX || pins.keys.value.length + more.length > PIN_MAX) {
    toast.error(`Too many metrics to pin under ${row.name}`, {
      description: `Up to ${PIN_MAX.toLocaleString('en-GB')} metrics can be pinned. Pin a smaller level, or unpin some first.`,
    })
    return
  }
  if (more.length > PIN_CONFIRM) {
    pinAsk.value = { name: row.name, keys: more, devices: new Set(more.map(k => k.split('|')[0])).size }
    pinAskOpen.value = true
    return
  }
  pins.add(more)
}

function confirmPin () {
  if (pinAsk.value) pins.add(pinAsk.value.keys)
  pinAskOpen.value = false
}

const entryOf = row => ({ key: keyOf(row), device: row.device, path: row.path, type: row.node.type, unit: row.node.unit, elementId: row.id })
const SOURCE = {}
const laneEntries = computed(() => onScreen.value
  .filter(r => charts(r) && !isPinned(r))
  .slice(0, LIMITS.mean)
  .map(entryOf))
const pinEntries = computed(() => pinned_entries(pins.keys.value, ds.deviceByUuid))

const viewRange = () => ({ from: trackView.value.from, to: trackView.value.to })
const lanes = useChartSeries(SOURCE, laneEntries, {
  view: viewRange, width: () => Math.max(60, Math.round(trackView.value.w / 3)), stream: false,
})
// Only the pinned rows on screen are charted here, so a pinned level
// with hundreds of metrics costs no more than the rows in view.
const pinnedOnScreen = computed(() => onScreen.value
  .filter(r => charts(r) && isPinned(r))
  .slice(0, LIMITS.mean)
  .map(entryOf))
const pinned = useChartSeries(SOURCE, pinnedOnScreen, { view: viewRange, width: () => Math.max(60, trackView.value.w) })
const pinBadge = computed(() => live_badge(pinned.live.value, pinned.stream.value, pinned.liveStatus.value))
const lineError = computed(() => lanes.error.value ?? pinned.error.value)

// What each metric row on screen draws, worked out once per change.
const lines = computed(() => {
  void lanes.series.value
  void pinned.series.value
  const t = trackView.value
  const out = {}
  for (const r of shownRows.value) {
    if (!charts(r)) continue
    const k = keyOf(r)
    const src = pinSet.value.has(k) ? pinned : lanes
    const { rows: pts, step } = src.display(k)
    const d = line_path(pts, { from: t.from, to: t.to, width: t.w, height: ROW_H, step })
    if (!d) continue
    let live = null
    if (src === pinned && pinned.stream.value && pinned.liveKeys.value.includes(k)) {
      const m = /([\d.]+)[ V]([\d.]+)$/.exec(d)
      if (m) live = { x: +m[1], y: +m[2] }
    }
    out[k] = { d, live }
  }
  return out
})
const lineOf = row => charts(row) ? lines.value[keyOf(row)] ?? null : null

/* Latest values, from i3X, for the metric rows on screen. */
const latest = useTreeLatest(() => onScreen.value.filter(r => r.kind === 'metric').map(r => r.id))
function latestText (row) {
  if (row.kind !== 'metric') return ''
  return fmt_value(latest.value(row.id)?.value)
}

/* ------------------------------------------------------------------
 * Hover actions
 * ------------------------------------------------------------------ */

const copyable = row => row.kind !== 'more' && !row.node?.synthetic

async function copyId (row) {
  try {
    await navigator.clipboard.writeText(row.id)
    toast.success('Element ID copied', { description: row.id })
  }
  catch {
    toast.error('The element ID was not copied', { description: row.id })
  }
}

/* Manage access works on devices, and on levels whose names all match
 * the ISA-95 vocabulary (explorer_actions decides, as on the Explorer page). */
function accessFor (row) {
  if (row.kind !== 'device' && row.kind !== 'level') return null
  if (row.node.synthetic) return null
  const levels = ancestor_indexes(rows.value, row.index).map(i => rows.value[i].name)
  const selection = row.kind === 'device'
    ? { kind: 'device', object: { elementId: row.device, displayName: row.name }, levels }
    : { kind: 'level', object: { elementId: row.id, displayName: row.name }, levels: [...levels, row.name] }
  return explorer_actions(selection, isa95.data).find(a => a.id === 'access')?.access ?? null
}

const accessTarget = ref(null)
const accessOpen = ref(false)
function openAccess (row) {
  accessTarget.value = accessFor(row)
  accessOpen.value = !!accessTarget.value
}

/* ------------------------------------------------------------------
 * Pins bar
 * ------------------------------------------------------------------ */

function makeDataset () {
  const devices = [...new Set(pinEntries.value.map(e => e.device))]
  if (!devices.length) return
  const to = Math.min(trackView.value.to, Date.now())
  const from = Math.min(trackView.value.from, to - 60 * 60 * 1000)
  router.push({ path: '/datasets/new', query: make_dataset_query({ devices, from: Math.round(from), to: Math.round(to) }) })
}

/* ------------------------------------------------------------------
 * Keys, as in the i3X Explorer: up and down move, right opens or goes
 * in, left closes or goes up, Enter and Space open or close.
 * ------------------------------------------------------------------ */

function select (i) {
  const row = rows.value[i]
  if (!row) return
  selected.value = row.key
  const el = frame.value
  if (!el) return
  const top = i * ROW_H
  const cover = held.value.length * ROW_H
  if (top < el.scrollTop + cover) el.scrollTop = Math.max(0, top - cover)
  else if (top + ROW_H > el.scrollTop + el.clientHeight - HEADER_H) el.scrollTop = top + ROW_H - el.clientHeight + HEADER_H
}

function onKey (e) {
  if (e.target !== frame.value) return
  const i = selectedIndex.value
  const row = rows.value[i]
  const nodeAt = (from, dir) => {
    for (let j = from; j >= 0 && j < rows.value.length; j += dir) if (rows.value[j].kind !== 'more') return j
    return -1
  }
  let handled = true
  switch (e.key) {
    case 'ArrowDown': select(i < 0 ? nodeAt(0, 1) : nodeAt(i + 1, 1)); break
    case 'ArrowUp': select(i < 0 ? nodeAt(0, 1) : nodeAt(i - 1, -1)); break
    case 'ArrowRight':
      if (!row) break
      if (row.expandable && !row.open) setOpen(row, true)
      else if (row.open) select(i + 1)
      break
    case 'ArrowLeft':
      if (!row) break
      if (row.open) setOpen(row, false)
      else if (row.parentIndex >= 0) select(row.parentIndex)
      break
    case 'Enter': case ' ':
      if (row?.expandable) setOpen(row, !row.open)
      break
    default: handled = false
  }
  if (handled) e.preventDefault()
}
</script>

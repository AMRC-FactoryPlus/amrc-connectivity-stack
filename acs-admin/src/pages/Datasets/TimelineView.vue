<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Datasets timeline, the default view. One track you scroll
     sideways with the labels pinned on the left: ongoing datasets,
     each piece of equipment with its runs, its devices, and every other
     device. Drag across device lanes to select devices and a window,
     then make a dataset from it.

     Up to a few hundred device lanes can be open, so only the lanes,
     ticks and blocks near the view are rendered. Layout maths lives in
     lib/datasets/timeline.js. -->
<template>
  <div class="flex flex-col gap-3">
    <TimelineToolbar v-model:search="query" :zoom="zoom" :label="label" :date-value="dateValue" :now="now"
                     @go="goTo" @step="stepBy" @zoom="setZoom">
      <template #actions><slot name="actions"/></template>
    </TimelineToolbar>

    <!-- Loading -->
    <div v-if="!ds.ready" class="flex flex-col gap-px overflow-hidden rounded-md border border-slate-200 dark:border-slate-800 p-3">
      <Skeleton class="mb-2 h-6 w-full"/>
      <div v-for="i in 8" :key="i" class="flex gap-3 py-1.5">
        <Skeleton class="h-6 w-[236px]"/>
        <Skeleton class="h-6 flex-1"/>
      </div>
    </div>

    <template v-else>
      <!-- No equipment yet. Devices are still listed below so they can be selected. -->
      <div v-if="!ds.equipment.length"
           class="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 px-4 py-3 text-sm text-slate-700 dark:text-slate-200">
        <span><i class="fa-solid fa-industry mr-2 text-slate-500 dark:text-slate-400"></i>No equipment yet. Equipment groups devices so you can record runs on it.</span>
        <Button v-if="may.create" size="sm" variant="outline" @click="router.push({ path: '/datasets/new', query: { kind: 'equipment' } })">
          <i class="fa-solid fa-plus mr-1.5"></i>New equipment
        </Button>
      </div>

      <div ref="frame" class="relative select-none overflow-auto rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
           style="max-height: calc(100vh - 14rem)" @scroll.passive="onScroll">
        <!-- Header: label corner and tick labels -->
        <div class="sticky top-0 z-30 flex border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
             :style="{ height: `${HEADER_H}px`, width: `${fullWidth}px` }">
          <div class="sticky left-0 z-10 flex shrink-0 items-center border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 text-sm font-medium text-slate-500 dark:text-slate-400"
               :style="{ width: `${labelW}px` }">
            <span class="truncate">Equipment and devices</span>
            <!-- Drag (or focus and use the arrow keys) to change the
                 label column's width. It hangs off the header so it
                 stays pinned, and runs the height of the frame. -->
            <div role="separator" aria-orientation="vertical" tabindex="0" data-no-drag
                 aria-label="Width of the names column"
                 title="Drag to change the width of the names column. Double-click to reset it."
                 :aria-valuenow="labelW" :aria-valuemin="labelLimits.min" :aria-valuemax="labelLimits.max"
                 class="group absolute -right-[5px] top-0 z-20 w-[9px] cursor-col-resize touch-none outline-none"
                 :style="{ height: `${view.height}px` }"
                 @pointerdown="onResizeDown" @pointermove="onResizeMove"
                 @pointerup="onResizeUp" @pointercancel="onResizeUp"
                 @keydown="onResizeKey" @dblclick="resetLabelW">
              <span class="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 group-hover:bg-slate-400 dark:group-hover:bg-slate-500 group-focus-visible:bg-slate-900 dark:group-focus-visible:bg-slate-50"
                    :class="resizing ? '!bg-slate-900 dark:!bg-slate-50' : ''"></span>
            </div>
          </div>
          <div class="relative shrink-0 overflow-hidden text-xs text-slate-500 dark:text-slate-400" :style="{ width: `${range.width}px` }">
            <span v-for="t in shownTicks" :key="t.t"
                  class="absolute top-[9px] whitespace-nowrap"
                  :class="t.major ? 'translate-x-1 font-semibold' : '-translate-x-1/2'"
                  :style="{ left: `${t.x}px` }">{{ t.label }}</span>
            <span v-if="nowX != null"
                  class="absolute top-[11px] z-[1] whitespace-nowrap rounded bg-slate-900 px-1 text-[10px] font-bold text-slate-50"
                  :style="{ left: `${nowX + 4}px` }">Now {{ fmt_clock(now) }}</span>
          </div>
        </div>

        <!-- Lanes -->
        <div ref="lanes" class="relative" :style="{ height: `${layout.height}px`, width: `${fullWidth}px` }"
             @pointerdown="onPointerDown">
          <!-- Gridlines, future, now and selection sit over the track. -->
          <div class="pointer-events-none absolute inset-y-0" :style="{ left: `${labelW}px`, width: `${range.width}px` }">
            <span v-for="t in shownTicks" :key="t.t" class="absolute inset-y-0 z-[1] w-px"
                  :class="t.major ? 'bg-slate-400 dark:bg-slate-600' : 'bg-[#eef2f6] dark:bg-slate-800'" :style="{ left: `${t.x}px` }"></span>
            <div v-if="futureX < range.width" class="absolute inset-y-0 z-[2]"
                 :style="{ left: `${futureX}px`, width: `${range.width - futureX}px`, background: FUTURE_HATCH }">
              <span class="sticky ml-[72px] mt-1.5 inline-block text-[11px] text-slate-500 dark:text-slate-400" :style="{ left: `${labelW + 12}px` }">
                Future. No data yet. Selections here make a dataset that fills in as data arrives.
              </span>
            </div>
            <div v-if="nowX != null" class="absolute inset-y-0 z-[4] w-0.5 bg-slate-900" :style="{ left: `${nowX}px` }"></div>
            <div v-if="selection" class="absolute z-[5] rounded border-2 border-dashed border-slate-900 dark:border-slate-50 bg-slate-900/[.06] dark:bg-slate-50/[.06]"
                 :style="{ top: `${selection.top}px`, height: `${selection.height}px`, left: `${selX.left}px`, width: `${Math.max(2, selX.right - selX.left)}px` }"></div>
            <!-- While dragging: start, end and length, beside the edge being dragged. -->
            <div v-if="selection && sel?.dragging && selX.right > selX.left" class="absolute z-[6] whitespace-nowrap rounded bg-slate-900 px-2 py-1 text-xs text-white shadow"
                 :style="selTipStyle">{{ selTip }}</div>
          </div>

          <template v-for="row in shownRows" :key="row.key">
            <DeviceLane v-if="row.kind === 'device'" :row="row" :track-width="range.width" :label-width="labelW"
                        :strip="data.deviceCells(row.device)" :last="data.lastOf(row.device)"
                        :quiet="quietNote(row.device)" :now="now"/>
            <TimelineLane v-else :row="row" :track-width="range.width" :label-width="labelW"
                          :blocks="row.kind === 'equipment' ? placed(row.uuid) : undefined"
                          :strip="row.kind === 'equipment' && !row.open ? data.equipmentCells(row.uuid) : null"
                          @toggle="toggle"/>
          </template>

          <!-- On the page, not in the frame, so the frame's scroll area
               cannot clip it. -->
          <Teleport to="body">
            <SelectionCard v-if="selection && !sel.dragging" class="fixed z-50"
                           :style="{ top: `${cardPos.top}px`, left: `${cardPos.left}px` }"
                           :from="selection.from" :to="selection.to" :summary="summary" :now="now" :gaps="selGaps"
                           @close="sel = null" @make="makeDataset"/>
          </Teleport>
        </div>
      </div>

      <div v-if="query.trim() && !layout.matched" class="p-6 text-center text-sm text-gray-500 dark:text-slate-400">
        No equipment or devices match "{{ query.trim() }}".
      </div>

      <div v-if="data.stripNote.value" class="text-xs text-slate-500 dark:text-slate-400">
        <i class="fa-solid fa-circle-info mr-1"></i>{{ data.stripNote.value }}
      </div>
      <div v-if="data.error.value" class="text-xs text-red-700 dark:text-red-300">
        <i class="fa-solid fa-triangle-exclamation mr-1"></i>Data strips did not load. {{ data.error.value }}
      </div>

      <TimelineLegend/>
    </template>
  </div>
</template>

<script setup>
import { fmt_selection } from '@/lib/datasets/chart-view.js'
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useEventListener, useNow, useResizeObserver } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useDatasetsStore } from '@store/useDatasetsStore.js'
import {
  ZOOMS, track_range, ticks, centre_label, snap, fmt_clock, london_date_key,
  default_dataset_uuid,
} from '@/lib/datasets/model.js'
import {
  LABEL_W, HEADER_H, label_w_limits, clamp_label_w,
  x_of, t_of, scroll_left_for, view_centre, in_track, visible_x, visible_ticks,
  equipment_devices, build_rows, row_at, visible_rows,
  equipment_blocks, place_blocks, resolve_selection, selection_summary, make_dataset_query,
} from '@/lib/datasets/timeline.js'
import TimelineToolbar from '@/components/Datasets/timeline/TimelineToolbar.vue'
import TimelineLane from '@/components/Datasets/timeline/TimelineLane.vue'
import DeviceLane from '@/components/Datasets/timeline/DeviceLane.vue'
import SelectionCard from '@/components/Datasets/timeline/SelectionCard.vue'
import { window_gaps } from '@/lib/datasets/gaps.js'
import TimelineLegend from '@/components/Datasets/timeline/TimelineLegend.vue'
import { useTimelineData } from '@/components/Datasets/timeline/useTimelineData.js'
import { device_status, quiet_note } from '@/lib/datasets/series.js'
import { useAccessStore } from '@store/useAccessStore.js'
import { dataset_access } from '@/lib/datasets/access.js'

const ds = useDatasetsStore()
const router = useRouter()

/* Hide what the user's ACL can't do. */
const access = useAccessStore()
const may = computed(() => dataset_access(access.check))

const FUTURE_HATCH = 'repeating-linear-gradient(135deg, rgba(241,245,249,0.7) 0 6px, rgba(248,250,252,0.7) 6px 12px)'
const MIN_SELECTION_MS = 5 * 60 * 1000

/* ------------------------------------------------------------------
 * View state. Zoom, open groups and the label column's width are
 * remembered in this browser.
 * ------------------------------------------------------------------ */

const STORE_KEY = 'acs-admin.datasets.timeline'

function load () {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') ?? {} }
  catch { return {} }
}
const saved = load()

const zoom = ref(saved.zoom in ZOOMS ? saved.zoom : 'hours')
const expanded = ref(saved.expanded && typeof saved.expanded === 'object' ? saved.expanded : {})
// The width the person asked for. `labelW`, below, is what fits the frame.
const labelWanted = ref(clamp_label_w(saved.label_w))
const query = ref('')

watch([zoom, expanded, labelWanted], () => {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      zoom: zoom.value, expanded: expanded.value, label_w: labelWanted.value,
    }))
  }
  catch { /* storage blocked: the view still works */ }
}, { deep: true })

const nowDate = useNow({ interval: 30 * 1000 })
const now = computed(() => nowDate.value.getTime())

// The time the track is built around. It changes only when the track
// is rebuilt; scrolling moves the view, not the track.
const centre = ref(Date.now())
const range = computed(() => track_range(zoom.value, centre.value))
const allTicks = computed(() => ticks(zoom.value, range.value))
const fullWidth = computed(() => labelW.value + range.value.width)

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

/* ------------------------------------------------------------------
 * The label column's width. A narrow frame can hold it below what was
 * asked for; the asked-for width comes back when there is room.
 * ------------------------------------------------------------------ */

const labelLimits = computed(() => label_w_limits(view.width))
const labelW = computed(() => clamp_label_w(labelWanted.value, view.width))

const RESIZE_STEP = 16
// { x, w }: where the drag started and the width then.
let resizeFrom = null
const resizing = ref(false)

function onResizeDown (e) {
  if (e.button !== 0) return
  // Not a selection, and no text selection while dragging.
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
  const to = {
    ArrowLeft:  labelW.value - RESIZE_STEP,
    ArrowRight: labelW.value + RESIZE_STEP,
    Home:       min,
    End:        max,
  }[e.key]
  if (to == null) return
  // The frame would otherwise scroll on these keys.
  e.preventDefault()
  labelWanted.value = clamp_label_w(to, view.width)
}

function resetLabelW () {
  labelWanted.value = LABEL_W
}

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

/* ------------------------------------------------------------------
 * Moving through time
 * ------------------------------------------------------------------ */

function scrollTo (t, smooth) {
  const el = frame.value
  if (!el) return
  const left = scroll_left_for(t, range.value, el.clientWidth, 0.5, clamp_label_w(labelWanted.value, el.clientWidth))
  if (smooth) el.scrollTo({ left, behavior: 'smooth' })
  else el.scrollLeft = left
  readView()
}

// Where to scroll once the frame exists (it is not rendered while loading).
let pending = Date.now()

async function goTo (t) {
  sel.value = null
  if (frame.value && in_track(t, range.value)) {
    scrollTo(t, true)
    return
  }
  // Rebuild the track around t, then put t in the middle.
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
  sel.value = null
  zoom.value = z
  centre.value = c
  pending = c
  await nextTick()
  if (frame.value) { scrollTo(c, false); pending = null }
}

// Start centred on now, once the frame first appears.
watch(frame, el => {
  if (!el || pending == null) return
  const t = pending
  nextTick(() => { scrollTo(t, false); pending = null })
}, { flush: 'post' })

/* ------------------------------------------------------------------
 * Lanes
 * ------------------------------------------------------------------ */

// Datasets with no window at all. Equipment has its own lanes.
const ongoing = computed(() => ds.visible
  .filter(r => !r.from && !r.to && r.kind !== 'equipment' && r.kind !== 'device' && !r.invalid)
  .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
  .map(record => ({ record, devices: ds.devicesOf(record.uuid).devices.length })))

const eqDevices = computed(() => equipment_devices(ds.equipment, u => ds.devicesOf(u), ds.byUuid))

// Every placed device has a default dataset. A device row links to it
// when the person can read it.
function deviceDataset (device) {
  const uuid = default_dataset_uuid(device)
  return ds.byUuid[uuid]?.readable ? uuid : null
}

const layout = computed(() => build_rows({
  ongoing: ongoing.value,
  equipment: ds.equipment,
  eq_devices: eqDevices.value,
  devices: ds.deviceIndex,
  expanded: expanded.value,
  query: query.value,
  dataset_of: deviceDataset,
}))

const shownRows = computed(() => visible_rows(layout.value.rows, view.top, view.height))

function toggle (row) {
  sel.value = null
  expanded.value = { ...expanded.value, [row.uuid ?? row.key]: !row.open }
}

// Blocks per equipment, then placed for the visible stretch of track.
const blocksByEquipment = computed(() => {
  const out = {}
  for (const e of ds.equipment) {
    out[e.uuid] = equipment_blocks(e, ds.runsByEquipment[e.uuid] ?? [], ds.recordings[e.uuid] ?? null, now.value)
  }
  return out
})

function placed (uuid) {
  return place_blocks(blocksByEquipment.value[uuid] ?? [], range.value, xWindow.value.x0, xWindow.value.x1, view.left)
}

/* ------------------------------------------------------------------
 * Data: arrival strips at every zoom, and "quiet since" for every lane.
 * ------------------------------------------------------------------ */

const data = useTimelineData({ zoom, range, xWindow, rows: shownRows, eqDevices })

/* The amber note on a quiet lane, from the time its data stopped. It
 * stays in view when that time is off to the left, and is shown only
 * with the strips. */
function quietNote (device) {
  if (!data.strips.value) return null
  const last = data.lastOf(device)
  if (last === undefined) return null
  const row_status = ds.deviceIndexByUuid[device]?.status ?? null
  const st = device_status(row_status, last, now.value)
  if (st.state === 'live' || (last != null && st.since == null)) return null
  const r = range.value
  const viewLeft = Math.max(0, view.left)
  const x = last == null ? viewLeft : Math.max(viewLeft, x_of(Math.max(last, r.start), r))
  if (nowX.value != null && x > nowX.value) return null
  return { x, text: quiet_note(last, now.value) }
}

/* ------------------------------------------------------------------
 * Selection: press on a device lane and drag across lanes and time.
 * ------------------------------------------------------------------ */

// { k0, k1 } row keys, { t0, t1 } times as dragged, `dragging`.
const sel = ref(null)

const selection = computed(() => resolve_selection(sel.value, layout.value.rows))
const selX = computed(() => selection.value
  ? { left: x_of(selection.value.from, range.value), right: x_of(selection.value.to, range.value) }
  : { left: 0, right: 0 })
// The drag tooltip: at the edge being dragged, above the selection
// (below it near the top), kept inside the track in view.
const selTip = computed(() => selection.value ? fmt_selection(selection.value.from, selection.value.to) : '')
const selTipStyle = computed(() => {
  const s = selection.value
  if (!s) return {}
  const rightEdge = (sel.value?.t1 ?? 0) >= (sel.value?.t0 ?? 0)
  const x = rightEdge ? selX.value.right : selX.value.left
  const right = view.left + view.width - labelW.value
  // About the tooltip's width, so one opening rightwards stays in view.
  const room = rightEdge ? 0 : 260
  const left = Math.max(view.left + (rightEdge ? 260 : 0), Math.min(x, right - room))
  const top = s.top >= 28 ? s.top - 26 : s.top + s.height + 4
  return { left: `${left}px`, top: `${top}px`, transform: rightEdge ? 'translateX(-100%)' : 'none' }
})
const summary = computed(() => selection_summary(selection.value?.devices ?? [], ds.deviceIndexByUuid))

/* Gaps in the selection, from the strip counts. Only at Hours zoom,
 * where the counts exist; null leaves the line out. */
const selKey = computed(() => {
  const s = selection.value
  return s && !sel.value?.dragging ? `${s.devices.join(',')}|${s.from}|${s.to}` : ''
})
watch(selKey, () => {
  const s = selection.value
  if (selKey.value) data.ensure(s.devices, s.from, s.to)
  else data.ensure([], 0, 0)
})
const selGaps = computed(() => {
  const s = selection.value
  if (!selKey.value || s.from >= now.value) return null
  const got = data.countsFor(s.devices, s.from, s.to)
  if (!got) return null
  return window_gaps(got.counts, { from: s.from, to: s.to, every: got.every, now: now.value }).total
})

/* Where the selection card goes on screen: beside the selection, on
 * whichever side has room in the window, and kept inside the window.
 * It follows the frame's scroll (view) and the page's (winTick). */
const lanes = ref(null)
const winTick = ref(0)
const bumpWin = () => { winTick.value++ }
window.addEventListener('scroll', bumpWin, { passive: true, capture: true })
window.addEventListener('resize', bumpWin, { passive: true })
onBeforeUnmount(() => {
  window.removeEventListener('scroll', bumpWin, { capture: true })
  window.removeEventListener('resize', bumpWin)
})
const cardPos = computed(() => {
  void view.left; void view.top; void winTick.value
  const CARD_W = 300, CARD_H = 260, GAP = 12, EDGE = 8
  const el = lanes.value
  if (!el || !selection.value) return { left: 0, top: 0 }
  const r = el.getBoundingClientRect()
  const right = r.left + labelW.value + selX.value.right + GAP
  const left = r.left + labelW.value + selX.value.left - GAP - CARD_W
  const maxX = window.innerWidth - CARD_W - EDGE
  const x = right <= maxX ? right : left >= EDGE ? left : maxX
  const y = r.top + selection.value.top
  return {
    left: Math.max(EDGE, Math.min(maxX, x)),
    top: Math.max(EDGE, Math.min(window.innerHeight - CARD_H - EDGE, y)),
  }
})

function pointer (e) {
  const el = frame.value
  const rect = el.getBoundingClientRect()
  const vx = e.clientX - rect.left
  return {
    vx,
    x: vx + el.scrollLeft - labelW.value,
    y: e.clientY - rect.top + el.scrollTop - HEADER_H,
  }
}

function rowKeyAt (y) {
  const rows = layout.value.rows
  if (!rows.length) return null
  const yy = Math.max(0, Math.min(layout.value.height - 1, y))
  const i = row_at(rows, yy)
  return rows[i < 0 ? rows.length - 1 : i].key
}

function onPointerDown (e) {
  if (e.button !== 0 || !frame.value) return
  if (e.target.closest?.('a, button, [data-no-drag]')) return
  const p = pointer(e)
  if (p.vx < labelW.value) return
  const i = row_at(layout.value.rows, p.y)
  const row = layout.value.rows[i]
  if (!row || row.kind !== 'device') { sel.value = null; return }
  e.preventDefault()
  const t = snap(t_of(p.x, range.value))
  sel.value = { k0: row.key, k1: row.key, t0: t, t1: t, dragging: true }
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp, { once: true })
  window.addEventListener('pointercancel', onPointerUp, { once: true })
}

function onPointerMove (e) {
  if (!sel.value?.dragging || !frame.value) return
  const p = pointer(e)
  const k1 = rowKeyAt(p.y)
  if (!k1) return
  sel.value = { ...sel.value, k1, t1: snap(t_of(p.x, range.value)) }
}

function onPointerUp () {
  stopDrag()
  if (!sel.value) return
  // A click, not a drag.
  if (Math.abs(sel.value.t1 - sel.value.t0) < MIN_SELECTION_MS) { sel.value = null; return }
  sel.value = { ...sel.value, dragging: false }
}

function stopDrag () {
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerUp)
}
onBeforeUnmount(stopDrag)

// Escape clears the selection, and then does nothing else: caught
// first (capture), so the app's Escape-for-fullscreen does not also run.
useEventListener(window, 'keydown', e => {
  if (e.key !== 'Escape' || !sel.value) return
  sel.value = null
  e.stopPropagation()
}, { capture: true })

// A search or a change in the lanes can remove the selected rows.
watch(query, () => { sel.value = null })

function makeDataset () {
  if (!selection.value?.devices.length) return
  router.push({ path: '/datasets/new', query: make_dataset_query(selection.value) })
}
</script>

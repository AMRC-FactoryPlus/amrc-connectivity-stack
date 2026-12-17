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
  <div ref="rootEl" class="flex min-h-0 flex-col gap-3" :style="{ height: fitH ? `${fitH}px` : 'calc(100svh - 6rem)' }">
    <TimelineToolbar :zoom="zoom" :label="label" :date-value="dateValue" :now="now" fine-zooms
                     @go="goTo" @step="stepBy" @zoom="setZoom">
      <template #actions><slot name="actions"/></template>
    </TimelineToolbar>

    <div v-if="loading" class="flex min-h-0 flex-1 flex-col gap-px overflow-hidden rounded-md border border-slate-200 p-3">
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

      <div v-if="!roots.length" class="rounded-md border border-slate-200 p-8 text-center text-sm text-slate-500">
        No devices to show. Devices appear here once they are placed in the ISA-95 hierarchy and you can read them.
      </div>

      <!-- The frame fills the page; rows scroll inside it. -->
      <div v-else ref="frame" tabindex="0" role="tree" aria-label="Devices and metrics by ISA-95 level"
           :aria-activedescendant="selectedIndex >= 0 ? `tree-row-${selectedIndex}` : undefined"
           class="relative min-h-0 flex-1 overflow-auto rounded-md border border-[#dcdcdc] bg-white outline-none"
           @scroll.passive="onScroll" @keydown="onKey">
        <!-- Header: names column and tick labels. -->
        <div class="sticky top-0 z-30 flex border-b border-[#dcdcdc] bg-white"
             :style="{ height: `${HEADER_H}px`, width: `${fullWidth}px` }">
          <div class="sticky left-0 z-10 flex shrink-0 items-stretch border-r border-[#dcdcdc] bg-white text-sm font-medium text-slate-500"
               :style="{ width: `${labelW}px` }">
            <!-- The filter box, as the i3X Explorer's: typing filters the
                 tree and opens the matches' parents. Enter opens search
                 with the same text. -->
            <div class="relative min-w-0 flex-1">
              <TreeIcon name="search" :size="13" class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"/>
              <input v-model="filterText" type="text" placeholder="Filter" aria-label="Filter hierarchy"
                     title="Enter searches everything"
                     class="h-full w-full border-0 bg-transparent pl-8 text-[13px] font-normal text-[#333] placeholder:text-slate-400 focus:outline-none"
                     :class="filterText ? 'pr-[118px]' : 'pr-8'"
                     @keydown.enter.prevent="openSearch(filterText)" @keydown.esc="filterText = ''" @keydown.stop>
              <button v-if="filterText" type="button" aria-label="Search everything"
                      class="absolute right-8 top-1/2 flex h-5 -translate-y-1/2 items-center gap-1 whitespace-nowrap rounded-full bg-[rgba(51,51,51,0.07)] px-2 text-[11px] font-normal text-slate-500 hover:bg-[rgba(51,51,51,0.12)] hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3b82f6]"
                      @click="openSearch(filterText)">
                <span aria-hidden="true" class="text-[12px] leading-none">&#8629;</span>to search
              </button>
              <button v-if="filterText" type="button" aria-label="Clear the filter"
                      class="absolute right-2 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded text-slate-400 hover:bg-[rgba(51,51,51,0.08)] hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3b82f6]"
                      @click="filterText = ''">
                <i class="fa-solid fa-xmark text-[11px]"></i>
              </button>
            </div>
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
                  :style="{ left: `${nowX + 4}px` }">Now {{ fmt_clock(lineNow) }}</span>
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

        <p v-if="filter && !rows.length" class="sticky left-0 px-4 py-6 text-sm text-slate-500" :style="{ width: `${view.width}px` }">No matches</p>

        <!-- Rows. The frame's empty space below them keeps the names
             column's rule, the ticks and now. -->
        <div ref="rowsEl" class="relative" :class="pan.cursor.value"
             :style="{ height: `${rows.length * ROW_H}px`, width: `${fullWidth}px` }"
             @pointerdown="onSelectDown">
          <!-- A drag across the lanes moves the view. A ⌘-drag (Ctrl-drag
               off a Mac) selects the rows' devices over that time, to
               make a dataset of. -->
          <div v-if="selection" class="pointer-events-none absolute z-[7] rounded border-2 border-dashed border-slate-900 bg-slate-900/[.06]"
               :style="{ top: `${selection.first * ROW_H}px`, height: `${(selection.last - selection.first + 1) * ROW_H}px`, left: `${labelW + selX.left}px`, width: `${Math.max(2, selX.right - selX.left)}px` }"></div>
          <div v-if="selection && sel.dragging && selX.right > selX.left" class="pointer-events-none absolute z-[8] whitespace-nowrap rounded bg-slate-900 px-2 py-1 text-xs text-white shadow"
               :style="selTipStyle">{{ fmt_selection(selection.from, selection.to) }}</div>
          <!-- An open device's rows share a faint band in the timeline,
               so its components and metrics read as one group. -->
          <div v-for="g in shownGroups" :key="`group-${g.id}`" aria-hidden="true"
               class="pointer-events-none absolute border-y border-slate-200/70 bg-slate-500/[0.035]"
               :style="{ top: `${g.first * ROW_H}px`, height: `${(g.end - g.first) * ROW_H}px`, left: `${labelW}px`, width: `${range.width}px` }"></div>
          <div class="pointer-events-none absolute top-0" :style="{ left: `${labelW}px`, width: `${range.width}px`, height: `${rows.length * ROW_H + fillH}px` }">
            <span v-for="t in shownTicks" :key="t.t" class="absolute inset-y-0 z-[1] w-px"
                  :class="t.major ? 'bg-slate-300' : 'bg-[#eef2f6]'" :style="{ left: `${t.x}px` }"></span>
            <div v-if="futureX < range.width" class="absolute inset-y-0 z-[2]"
                 :style="{ left: `${futureX}px`, width: `${range.width - futureX}px`, background: FUTURE_HATCH }"></div>
            <div v-if="nowX != null" class="absolute inset-y-0 z-[4] w-0.5 bg-slate-900" :style="{ left: `${nowX}px` }"></div>
          </div>

          <div v-for="row in shownRows" :key="row.key" class="group absolute left-0 flex"
               :class="enteringRow(row) != null && 'tree-row-enter'"
               :style="{ top: `${row.index * ROW_H}px`, height: `${ROW_H}px`, width: `${fullWidth}px`, animationDelay: enteringRow(row) ? `${enteringRow(row)}ms` : undefined }">
            <TreeRowLabel :row="row" :label-width="labelW" :selected="row.index === selectedIndex"
                          :active-guide="guideFor(row)"
                          :pinnable="pinnable(row)" :pinned="isPinned(row)" :part-pinned="pinState(row) === 'some'"
                          :access="canGive && !!accessFor(row)" :viewable="pinnable(row)"
                          :latest="latestText(row)" :unit="row.node?.unit ?? ''"
                          @activate="activate" @pin="togglePin" @access="openAccess" @more="showMore" @view="openSelected"/>
            <!-- Hovering or selecting a row lights its lane too. -->
            <div class="relative shrink-0"
                 :class="row.index === selectedIndex ? 'bg-[rgba(59,130,246,0.07)]' : 'group-hover:bg-[rgba(51,51,51,0.04)]'"
                 :style="{ width: `${range.width}px` }">
              <!-- Still loading: placeholders where nothing has come yet. -->
              <template v-for="sk in [skelOf(row)]" :key="'skel'">
                <span v-for="c in sk?.cells ?? []" :key="`skel-${c.x}`" v-wave aria-hidden="true"
                      class="pointer-events-none absolute"
                      :class="sk.kind === 'line' ? 'skel-line top-[7px] h-3.5'
                        : sk.kind === 'text' ? 'skel-strip top-[7px] h-3.5'
                        : row.kind === 'device' ? 'skel-strip top-[9px] h-2.5'
                        : row.kind === 'component' ? 'skel-strip skel-purple top-[11px] h-1.5' : 'skel-strip top-[11px] h-1.5'"
                      :style="{ left: `${c.x}px`, width: `${c.w}px` }"></span>
              </template>
              <!-- Data arrived: a device, or every device under a level. -->
              <template v-if="stripOf(row)">
                <span v-for="c in stripOf(row)" :key="c.x" class="pointer-events-none absolute"
                      :class="row.kind === 'device' ? 'top-[9px] h-2.5' : 'top-[11px] h-1.5'"
                      :style="{ left: `${c.x}px`, width: `${c.w}px`, background: c.colour }"></span>
              </template>
              <!-- A component: when it sent data, darker for a bigger share of its device's data. -->
              <template v-else-if="groupOf(row)">
                <span v-for="c in groupOf(row)" :key="c.x" class="pointer-events-none absolute top-[11px] h-1.5"
                      :style="{ left: `${c.x}px`, width: `${c.w}px`, background: c.colour }"></span>
              </template>
              <!-- A text metric: its values as states, from i3X. -->
              <template v-else-if="statesOf(row)">
                <span v-for="b in statesOf(row)" :key="b.x" class="pointer-events-none absolute top-[7px] z-[5] h-3.5 overflow-hidden whitespace-nowrap border-l border-white px-1 text-[10px] leading-[14px] text-white"
                      :style="{ left: `${b.x}px`, width: `${b.w}px`, background: b.colour }" :title="b.label">{{ b.w > 30 ? b.label : '' }}</span>
              </template>
              <!-- A metric: bucket means, or full detail when pinned. -->
              <svg v-else-if="lineOf(row)" class="pointer-events-none absolute top-0 z-[5] overflow-visible"
                   :style="{ left: `${trackView.x}px` }" :width="trackView.w" :height="ROW_H" aria-hidden="true">
                <path :d="lineOf(row).d" fill="none" stroke-linejoin="round"
                      :stroke="isPinned(row) ? '#0f172a' : '#334155'" :stroke-width="isPinned(row) ? 1.25 : 1"/>
                <circle v-if="lineOf(row).live" :cx="lineOf(row).live.x" :cy="lineOf(row).live.y" r="3"
                        fill="#22c55e" stroke="white" stroke-width="1"/>
              </svg>
              <!-- No line to draw here: a faint rule keeps the row's place. -->
              <span v-else-if="(row.kind === 'metric' || row.kind === 'component') && !skelOf(row)" aria-hidden="true"
                    class="pointer-events-none absolute top-1/2 border-t border-dashed border-slate-300"
                    :style="{ left: `${trackView.x}px`, width: `${Math.max(0, Math.min(futureX, trackView.x + trackView.w) - trackView.x)}px` }"></span>
            </div>
          </div>
        </div>
        <div v-if="fillH" class="flex" :style="{ height: `${fillH}px`, width: `${fullWidth}px` }">
          <div class="sticky left-0 z-10 shrink-0 border-r border-[#dcdcdc] bg-white" :style="{ width: `${labelW}px` }"></div>
        </div>
      </div>

      <TreePinsBar v-if="pinEntries.length" class="shrink-0" :entries="pinEntries" :badge="pinBadge" :hint="pinned.live.value ? pinned.hint.value : null"
                   @clear="pins.clear()" @make="makeDataset" @open="openSheet"/>

      <div v-if="data.stripNote.value" class="text-xs text-slate-500">
        <i class="fa-solid fa-circle-info mr-1"></i>{{ data.stripNote.value }}
      </div>
      <div v-if="data.error.value" class="text-xs text-red-700">
        <i class="fa-solid fa-triangle-exclamation mr-1"></i>Data strips did not load. {{ data.error.value }}
      </div>
      <div v-if="lineError" class="text-xs text-red-700">
        <i class="fa-solid fa-triangle-exclamation mr-1"></i>Metric lines did not load. {{ lineError }}
      </div>

    </template>

    <I3xAccessButton v-if="accessTarget" v-model:open="accessOpen" headless v-bind="accessTarget"/>

    <PinnedSheet v-model:open="sheetOpen" :view="sheetView" :selected="sheetSelected" @access="openSheetAccess"/>

    <!-- On the page, not in the frame, so the frame cannot clip it. -->
    <Teleport to="body">
      <SelectionCard v-if="selection && !sel.dragging" class="fixed z-50"
                     :style="{ top: `${cardPos.top}px`, left: `${cardPos.left}px` }"
                     :from="selection.from" :to="selection.to" :summary="selSummary" :now="now"
                     @close="sel = null" @make="makeSelection"/>
    </Teleport>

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

<style scoped>
/* Rows revealed by opening a parent ease in, as in the i3X Explorer
   (index.css there). Rows that mount by scrolling do not. */
@keyframes tree-row-enter {
  from { opacity: 0; transform: translateX(-4px); }
  to { opacity: 1; transform: none; }
}
.tree-row-enter { animation: tree-row-enter 0.16s ease-out both; }
@media (prefers-reduced-motion: reduce) {
  .tree-row-enter { animation: none; }
}
</style>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useNow, useResizeObserver, refDebounced } from '@vueuse/core'
import { toast } from 'vue-sonner'
import { Skeleton } from '@/components/ui/skeleton'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useDatasetsStore } from '@store/useDatasetsStore.js'
import { needs_device_objects } from '@/lib/datasets/i3x-devices.js'
import { useISA95Store } from '@store/useISA95Store.js'
import { useAccessStore } from '@store/useAccessStore.js'
import { useLayoutStore } from '@store/layoutStore.js'
import { open_hierarchy_search } from '@/lib/hierarchy-search.js'
import { can_give_i3x } from '@/lib/access/perms-admin.js'
import { explorer_actions } from '@/lib/i3x-explorer-host.js'
import { TREE_ZOOMS as ZOOMS, track_range, ticks, centre_label, fmt_clock, london_date_key, snap } from '@/lib/datasets/model.js'
import { fmt_selection } from '@/lib/datasets/chart-view.js'
import SelectionCard from '@/components/Datasets/timeline/SelectionCard.vue'
import { useEventListener } from '@vueuse/core'
import {
  HEADER_H, label_w_limits, clamp_label_w, x_of, t_of, scroll_left_for, view_centre, in_track,
  visible_x, visible_ticks, make_dataset_query, selection_summary,
} from '@/lib/datasets/timeline.js'
import { LIMITS, series_key, spans_less } from '@/lib/datasets/series.js'
import { vWave } from '@/lib/datasets/wave.js'
import {
  ROW_H, TREE_PINS, CHILD_PAGE_SIZE, PIN_CONFIRM, PIN_MAX, metrics_under, find_path, reveal_plan, build_hierarchy, tree_rows, visible_range, sticky_rows, jump_offset,
  ancestor_indexes, subtree_end, devices_under, metric_chartable, metric_pinnable, line_path, fmt_value,
  filter_tree, device_groups, weighted_cells, state_bands, NOW_AT, rows_devices, SELECT_SNAP,
} from '@/lib/datasets/tree.js'
import { live_badge } from '@/components/Datasets/page/page-logic.js'
import { usePins, pinned_entries, stale_pins } from '@/components/Datasets/page/usePins.js'
import { useTextStates } from '@/components/Datasets/page/useTextStates.js'
import { useChartSeries } from '@/components/Datasets/page/useChartSeries.js'
import { useMetricCounts, COUNT_MAX } from '@/components/Datasets/tree/useMetricCounts.js'
import TimelineToolbar from '@/components/Datasets/timeline/TimelineToolbar.vue'
import { useTimelineData } from '@/components/Datasets/timeline/useTimelineData.js'
import TreeRowLabel from '@/components/Datasets/tree/TreeRowLabel.vue'
import TreePinsBar from '@/components/Datasets/tree/TreePinsBar.vue'
import TreeIcon from '@/components/Datasets/tree/TreeIcon.vue'
import PinnedSheet from '@/components/Datasets/tree/PinnedSheet.vue'
import { useTreeLatest } from '@/components/Datasets/tree/useTreeLatest.js'
import I3xAccessButton from '@/components/Access/I3xAccessButton.vue'
import { useDragPan } from '@/composables/useDragPan.js'

const ds = useDatasetsStore()
const isa95 = useISA95Store()
const router = useRouter()
const route = useRoute()
const access = useAccessStore()
const layout = useLayoutStore()

/* The page fills the space its scrolling parent has left below the
 * header, so the frame reaches the bottom and the page never scrolls.
 * Measured, because the Admin and its preview pad the page differently. */
const rootEl = ref(null)
const fitH = ref(null)
function scrollParent (el) {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p
  }
  return null
}
function fit () {
  const el = rootEl.value
  const sp = scrollParent(el)
  if (!el || !sp) return
  const top = el.getBoundingClientRect().top - sp.getBoundingClientRect().top + sp.scrollTop
  // The bottom padding of every wrapper up to and including the parent.
  let pad = 0
  for (let p = el.parentElement; p; p = p.parentElement) {
    pad += parseFloat(getComputedStyle(p).paddingBottom) || 0
    if (p === sp) break
  }
  // The Admin's main column is as tall as its content up to a max-height,
  // so its height now is this frame's own last height. Measure against
  // the max-height instead, or the frame could shrink but never grow.
  const most = parseFloat(getComputedStyle(sp).maxHeight)
  const room = Number.isFinite(most) ? Math.max(most, sp.clientHeight) : sp.clientHeight
  fitH.value = Math.max(320, Math.floor(room - top - pad))
}
useResizeObserver(() => scrollParent(rootEl.value), fit)
// A taller window does not resize a column sized by its content.
useEventListener(window, 'resize', fit)
watch(() => layout.fullscreen, () => nextTick(fit))
onMounted(fit)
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
const followClock = useNow({ interval: 1000 })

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
  open.value = Object.fromEntries(r.map(n => [n.id, true]))
}, { immediate: true })

/* The filter box. It filters a moment after typing stops and leaves
 * the rows you opened as they were. */
const filterText = ref('')
const filterQuery = refDebounced(filterText, 200)
const filter = computed(() => filter_tree(roots.value, filterQuery.value))
const openSearch = text => open_hierarchy_search(text.trim())

const rows = computed(() => tree_rows(roots.value, { is_open: id => !!open.value?.[id], limits: limits.value, filter: filter.value }))
const selectedIndex = computed(() => selected.value == null ? -1 : rows.value.findIndex(r => r.key === selected.value))
// Rows under the selected row draw its guide column in blue.
const selectedEnd = computed(() => selectedIndex.value < 0 ? -1 : subtree_end(rows.value, selectedIndex.value))

function guideFor (row) {
  const s = selectedIndex.value
  return s >= 0 && row.index > s && row.index < selectedEnd.value ? rows.value[s].depth : null
}

/* Children of a row just opened slide in, as in the i3X Explorer: a
 * little later each, for 400 ms after the click. */
const ENTER_MS = 400
const entering = ref(null)
let enterTimer = null

function setOpen (row, value) {
  open.value = { ...(open.value ?? {}), [row.id]: value }
  if (!value) delete open.value[row.id]
  if (value) {
    entering.value = row.id
    clearTimeout(enterTimer)
    enterTimer = setTimeout(() => { entering.value = null }, ENTER_MS)
  }
}
onBeforeUnmount(() => clearTimeout(enterTimer))

// The animation delay for a row that is entering, or null.
function enteringRow (row) {
  if (!entering.value || row.parentIndex < 0) return null
  if (rows.value[row.parentIndex]?.id !== entering.value) return null
  return Math.min(Math.max(row.index - row.parentIndex - 1, 0), 10) * 14
}

/* Clicking a row selects it and opens or closes it. */
function activate (row) {
  selected.value = row.key
  if (row.expandable) setOpen(row, !row.open)
  frame.value?.focus({ preventScroll: true })
}

/* ⌘K search opens the Tree view with ?select=<elementId>: open the
 * path to it, page far enough to show it, select it and scroll to it,
 * held rows and all. Waits for the i3X levels, which give the path.
 * With &view=1 it then opens the row in the Data view, as its eye
 * button does. */
watch(() => [route.query.select, roots.value, loading.value, ds.i3xReady || !!ds.i3xError], async ([id, r, busy, levels]) => {
  if (typeof id !== 'string' || !id || busy || !levels || !r.length) return
  const viewIt = route.query.view === '1'
  router.replace({ query: { ...route.query, select: undefined, view: undefined } })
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
  if (viewIt) viewWhenReady(id)
}, { immediate: true })

/* Open a row in the Data view once its metrics are known: a device
 * reached from another page may still be loading them. */
let stopViewWait = null
function viewWhenReady (id) {
  stopViewWait?.()
  let done = false
  const stop = watch(() => rows.value.find(r => r.key === id), row => {
    if (done || !row || !pinnable(row)) return
    done = true
    openSelected(row)
  }, { immediate: true })
  const timer = setTimeout(() => stopViewWait?.(), 20 * 1000)
  stopViewWait = () => { stop(); clearTimeout(timer); stopViewWait = null }
  if (done) stopViewWait()
}
onBeforeUnmount(() => stopViewWait?.())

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
  raf = requestAnimationFrame(() => {
    raf = 0
    // A sideways scroll we did not make lets go of the anchor.
    if (anchored && Math.abs((frame.value?.scrollLeft ?? 0) - anchored.left) > 2) anchored = null
    readView()
  })
}
onBeforeUnmount(() => cancelAnimationFrame(raf))
useResizeObserver(frame, () => {
  const w = frame.value?.clientWidth
  if (anchored && w !== view.width) scrollTo(anchored.t, false)
  else readView()
})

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
// A device on screen whose ConfigDB entry this person cannot read gets
// its components and metrics from i3X, so it opens like any other.
watch(onScreen, list => {
  for (const r of list) if (r.kind === 'device' && needs_device_objects(r.node.info)) ds.loadDeviceObjects(r.node.device)
}, { immediate: true })
// Empty frame below the last row.
const fillH = computed(() => Math.max(0, view.height - HEADER_H - rows.value.length * ROW_H))
// Open devices whose rows are near the view, for the group band.
const shownGroups = computed(() => {
  const first = shownRows.value[0]?.index ?? 0
  const last = shownRows.value[shownRows.value.length - 1]?.index ?? -1
  return device_groups(rows.value).filter(g => g.end > first && g.first <= last)
})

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

// The Now line: every second at the fine zooms, where it moves visibly.
const lineNow = computed(() => ZOOMS[zoom.value]?.fine ? followClock.value.getTime() : now.value)
const nowX = computed(() => {
  const r = range.value
  return lineNow.value >= r.start && lineNow.value <= r.end ? x_of(lineNow.value, r) : null
})
const futureX = computed(() => Math.max(0, Math.min(range.value.width, x_of(lineNow.value, range.value))))

// The stretch of track on screen: x and width, and the times at its ends.
const trackView = computed(() => {
  const w = Math.max(0, view.width - labelW.value)
  const x = Math.max(0, Math.min(view.left, range.value.width - w))
  return { x, w, from: t_of(x, range.value), to: t_of(x + w, range.value) }
})

/* Now sits near the right edge, so most of the view is the recent
 * past. Any other time sits in the middle. */
function anchorFor (t) {
  return Math.abs(t - Date.now()) < ZOOMS[zoom.value].step / 4 ? NOW_AT : 0.5
}

/* The time the view was last put at, held until the user scrolls
 * sideways, so a change of width (the page settling, the window or
 * the names column) puts it back where it was meant to be. */
let anchored = null

function scrollTo (t, smooth) {
  const el = frame.value
  if (!el) return
  const left = scroll_left_for(t, range.value, el.clientWidth, anchorFor(t), clamp_label_w(labelWanted.value, el.clientWidth))
  anchored = smooth ? null : { t, left }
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
  // Watching now: the new zoom keeps now near the right edge.
  const t = trackView.value
  const watching = frame.value && Date.now() >= t.from && Date.now() <= t.to
  const c = !frame.value ? (pending ?? now.value) : watching ? Date.now() : viewCentre.value
  zoom.value = z
  centre.value = c
  pending = c
  await nextTick()
  if (frame.value) { scrollTo(c, false); pending = null }
}

/* Following now: while the view is held at now (nobody has scrolled
 * it since), it moves with the clock, so now keeps its place even at
 * Seconds, where it moves 3 px a second. */
watch(followClock, () => {
  if (!anchored || anchorFor(anchored.t) !== NOW_AT || !frame.value) return
  const t = Date.now()
  if (in_track(t, range.value)) scrollTo(t, false)
  else goTo(t)
})

watch(frame, el => {
  if (!el || pending == null) return
  const t = pending
  nextTick(() => { scrollTo(t, false); pending = null })
}, { flush: 'post' })

/* ------------------------------------------------------------------
 * Data arrived: a device lane, or a level's devices summed, open or
 * closed.
 * useTimelineData takes the timeline's row kinds, so a level
 * is passed as equipment.
 * ------------------------------------------------------------------ */

const levelDevices = computed(() => {
  const out = {}
  for (const r of shownRows.value) {
    if (r.kind !== 'level') continue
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
// A level adds up to STRIP_DEVICES devices: hourly cells, from the coverage summary.
const data = useTimelineData({ zoom, range, xWindow, rows: stripRows, eqDevices: levelDevices, groupEvery: '1h' })

function stripOf (row) {
  if (row.kind === 'device') return data.deviceCells(row.device)
  if (row.kind === 'level' && levelDevices.value[row.id]) return data.equipmentCells(row.id)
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
// A text metric: drawn as states from i3X history, and pinnable.
const isText = row => row.kind === 'metric' && metric_pinnable(row.node) && !metric_chartable(row.node)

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
  if (row.kind === 'metric') return metric_pinnable(row.node) && pinSet.value.has(keyOf(row)) ? 'all' : 'none'
  const keys = row.node ? under(row.node) : []
  if (!keys.length) return 'none'
  let n = 0
  for (const k of keys) if (pinSet.value.has(k)) n++
  return n === keys.length ? 'all' : n ? 'some' : 'none'
}
const isPinned = row => pinState(row) === 'all'
const pinnable = row => row.kind === 'metric' ? metric_pinnable(row.node) : row.kind !== 'more' && !!row.node && under(row.node).length > 0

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
// The rows on screen, then the ten either side, so a short scroll finds
// its lines already fetched. The cache keeps every line it has had.
const laneEntries = computed(() => {
  const near = new Set(onScreen.value)
  return [...onScreen.value, ...shownRows.value.filter(r => !near.has(r))]
    .filter(r => charts(r) && !isPinned(r))
    .slice(0, LIMITS.mean)
    .map(entryOf)
})
const pinEntries = computed(() => pinned_entries(pins.keys.value, ds.deviceByUuid, null, { text: true }))

/* Pins for devices that are not in the tree any more (or never were:
 * a pin saved by another tool on this address) are dropped once the
 * devices have loaded. */
watch(() => [pins.keys.value, ds.ready, ds.deviceIndex.length], () => {
  if (!ds.ready || !ds.deviceIndex.length) return
  const stale = stale_pins(pins.keys.value, ds.deviceIndex.map(d => d.uuid))
  if (stale.length) pins.forget(stale)
}, { immediate: true })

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

/* A component's strip: when its metrics sent data, shaded by its share
 * of everything its device sent (weighted_cells), from the sample
 * counts Data Access returns with bucket means. Every chartable metric
 * of each open device with a component on screen is read, so the share
 * is of the whole device, at any depth. */
const GROUP_CELL = 6
const deviceNodes = computed(() => {
  const out = new Map()
  for (const r of rows.value) if (r.kind === 'device' && r.open) out.set(r.device, r.node)
  return out
})
const countDevices = computed(() => {
  const out = []
  for (const r of onScreen.value) {
    if (r.kind === 'component' && deviceNodes.value.has(r.device) && !out.includes(r.device)) out.push(r.device)
  }
  return out
})
const deviceKeys = computed(() => {
  const out = {}
  let n = 0
  for (const d of countDevices.value) {
    if (n >= COUNT_MAX) break
    const list = metrics_under(deviceNodes.value.get(d), COUNT_MAX - n, { lines: true })
    out[d] = list
    n += list.length
  }
  return out
})
const countEntries = computed(() => Object.values(deviceKeys.value).flat()
  .map(m => ({ device: m.device, path: m.path, type: m.type })))
const counts = useMetricCounts(countEntries, viewRange, () => Math.round(trackView.value.w / GROUP_CELL))
const groupCells = computed(() => {
  const metrics = counts.data.value.metrics
  const t = trackView.value
  const out = {}
  const pts = m => metrics[series_key(m.device, m.path)] ?? []
  for (const r of onScreen.value) {
    if (r.kind !== 'component' || !deviceKeys.value[r.device]) continue
    const all = deviceKeys.value[r.device].map(pts)
    const mine = metrics_under(r.node, Infinity, { lines: true }).map(pts)
    const cells = weighted_cells(mine, all, { from: t.from, to: t.to, step: counts.step(), x: t.x, width: t.w, cell: GROUP_CELL })
    if (cells.length) out[r.id] = cells
  }
  return out
})
const groupOf = row => row.kind === 'component' ? groupCells.value[row.id] ?? null : null

/* Text metrics on screen draw their values as states, from i3X. */
const textOnScreen = computed(() => onScreen.value.filter(isText).slice(0, LIMITS.mean))
const texts = useTextStates(() => textOnScreen.value.map(r => ({ id: r.id, device: r.device, path: r.path })), viewRange)
function statesOf (row) {
  if (!isText(row)) return null
  const pts = texts.points(row.id)
  if (!pts?.length) return null
  const t = trackView.value
  const bands = state_bands(pts, { from: t.from, to: t.to, end: now.value, x: t.x, width: t.w })
  return bands.length ? bands : null
}

/* Loading placeholders: only where a row's data is being fetched and
 * nothing for that time has come yet, so what has loaded stays. */
function skelCells (spans, minus = []) {
  const t = trackView.value
  const lo = t.x, hi = Math.min(t.x + t.w, futureX.value)
  const xs = spans.map(([a, b]) => [Math.max(lo, x_of(a, range.value)), Math.min(hi, x_of(b, range.value))])
  return spans_less(xs, minus).filter(([a, b]) => b - a >= 4).map(([a, b]) => ({ x: a, w: b - a }))
}
// Worked out once per change, for every row drawn.
const skels = computed(() => {
  const out = {}
  for (const r of shownRows.value) {
    const sk = skelFor(r)
    if (sk?.cells.length) out[r.key] = sk
  }
  return out
})
const skelOf = row => skels.value[row.key] ?? null
function skelFor (row) {
  if (row.kind === 'device') return { kind: 'strip', cells: skelCells(data.loadingSpans(row.device)) }
  if (row.kind === 'level' && levelDevices.value[row.id]) {
    const drawn = (stripOf(row) ?? []).map(c => [c.x, c.x + c.w])
    return { kind: 'strip', cells: skelCells(data.equipmentLoading(row.id), drawn) }
  }
  if (row.kind === 'component' && deviceKeys.value[row.device]) {
    const keys = deviceKeys.value[row.device].map(m => series_key(m.device, m.path))
    return { kind: 'strip', cells: skelCells(counts.loadingSpans(keys)) }
  }
  if (isText(row)) return { kind: 'text', cells: skelCells(texts.loadingSpans(row.id)) }
  if (charts(row)) {
    const k = keyOf(row)
    return { kind: 'line', cells: skelCells((pinSet.value.has(k) ? pinned : lanes).loadingSpans(k)) }
  }
  return null
}

/* Pinned metrics open in a sheet over the tree, at the time and zoom
 * the timeline shows. */
const sheetOpen = ref(false)
const sheetView = ref(null)
// What the eye button opened, or null for the pins.
const sheetSelected = ref(null)
function openSheet () {
  sheetSelected.value = null
  showSheet()
}
/* The eye button: the Data view on a selected set, apart from the
 * pins. One metric opens in expand mode; a level, device or component
 * opens on the metrics under it. The sheet offers the row's hover
 * actions too, as ⌘K opens a row here without showing it in the tree. */
function openSelected (row) {
  const keys = row.kind === 'metric' ? [keyOf(row)] : under(row.node).slice(0, PIN_MAX)
  if (!keys.length) return
  sheetSelected.value = {
    name: row.name, keys, expand: row.kind === 'metric' ? keys[0] : null,
    access: canGive.value ? accessFor(row) : null,
    device: row.kind === 'device' ? row.device : null,
  }
  showSheet()
}
function showSheet () {
  // Before the first scroll lands (or while the view is held at a
  // time) the scroll position is not yet where the view is meant to be.
  const held = pending ?? anchored?.t
  if (held != null) {
    sheetView.value = { zoom: zoom.value, centre: held, follow: anchorFor(held) === NOW_AT }
  } else {
    const t = trackView.value
    sheetView.value = { zoom: zoom.value, centre: viewCentre.value, follow: now.value >= t.from && now.value <= t.to }
  }
  sheetOpen.value = true
}

/* Latest values, from i3X, for the metric rows on screen. */
const latest = useTreeLatest(() => onScreen.value.filter(r => r.kind === 'metric').map(r => r.id))
function latestText (row) {
  if (row.kind !== 'metric') return ''
  return fmt_value(latest.value(row.id)?.value)
}

/* ------------------------------------------------------------------
 * Hover actions
 * ------------------------------------------------------------------ */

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
function openSheetAccess () {
  accessTarget.value = sheetSelected.value?.access ?? null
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
  router.push({ path: '/data-explorer/datasets/new', query: make_dataset_query({ devices, from: Math.round(from), to: Math.round(to) }) })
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

/* ------------------------------------------------------------------
 * Dragging a lane moves the view. A press that does not move clears the
 * selection, as a click always has.
 * ------------------------------------------------------------------ */

const pan = useDragPan(frame, { onClick: () => { sel.value = null } })

/* ------------------------------------------------------------------
 * Selection: hold ⌘ (Ctrl off a Mac), press on a lane and drag across
 * rows and time, as on the Timeline view, to make a dataset of the
 * rows' devices.
 * ------------------------------------------------------------------ */

// { i0, i1 } row indexes, { t0, t1 } times as dragged, `dragging`.
const sel = ref(null)
const rowsEl = ref(null)
const selStep = computed(() => SELECT_SNAP[zoom.value] ?? SELECT_SNAP.hours)
const selection = computed(() => {
  const s = sel.value
  if (!s || !rows.value.length) return null
  const step = selStep.value
  return {
    first: Math.min(s.i0, s.i1),
    last: Math.max(s.i0, s.i1),
    from: snap(Math.min(s.t0, s.t1), step),
    to: snap(Math.max(s.t0, s.t1), step),
    devices: rows_devices(rows.value, s.i0, s.i1, LIMITS.devices),
  }
})
const selX = computed(() => selection.value
  ? { left: x_of(selection.value.from, range.value), right: x_of(selection.value.to, range.value) }
  : { left: 0, right: 0 })
const selSummary = computed(() => selection_summary(selection.value?.devices ?? [], ds.deviceIndexByUuid))
// The drag tooltip, at the edge being dragged, above the selection.
const selTipStyle = computed(() => {
  const s = selection.value
  if (!s) return {}
  const rightEdge = sel.value.t1 >= sel.value.t0
  const x = labelW.value + (rightEdge ? selX.value.right : selX.value.left)
  const top = s.first * ROW_H >= 28 ? s.first * ROW_H - 26 : (s.last + 1) * ROW_H + 4
  return { left: `${x}px`, top: `${top}px`, transform: rightEdge ? 'translateX(-100%)' : 'none' }
})

function selPoint (e) {
  const r = rowsEl.value.getBoundingClientRect()
  return { x: e.clientX - r.left - labelW.value, y: e.clientY - r.top, vx: e.clientX - frame.value.getBoundingClientRect().left }
}
const rowAt = y => Math.max(0, Math.min(rows.value.length - 1, Math.floor(y / ROW_H)))

function onSelectDown (e) {
  if (e.button !== 0 || !rowsEl.value || !frame.value) return
  if (e.target.closest?.('a, button, input, [data-no-drag], [role=treeitem]')) return
  const p = selPoint(e)
  // The names column is sticky over the lanes.
  if (p.vx < labelW.value || p.x < 0) return
  if (!pan.wants_select(e)) {
    // Touch scrolls the frame itself.
    if (e.pointerType !== 'touch') pan.start(e)
    return
  }
  e.preventDefault()
  const i = rowAt(p.y)
  const t = t_of(p.x, range.value)
  sel.value = { i0: i, i1: i, t0: t, t1: t, dragging: true }
  window.addEventListener('pointermove', onSelectMove)
  window.addEventListener('pointerup', onSelectUp, { once: true })
  window.addEventListener('pointercancel', onSelectUp, { once: true })
}
function onSelectMove (e) {
  if (!sel.value?.dragging) return
  const p = selPoint(e)
  sel.value = { ...sel.value, i1: rowAt(p.y), t1: t_of(Math.max(0, p.x), range.value) }
}
function onSelectUp () {
  stopSelect()
  if (!sel.value) return
  // A click, not a drag.
  const s = selection.value
  if (!s || s.to - s.from < selStep.value || !s.devices.length) { sel.value = null; return }
  sel.value = { ...sel.value, dragging: false }
}
function stopSelect () {
  window.removeEventListener('pointermove', onSelectMove)
  window.removeEventListener('pointerup', onSelectUp)
  window.removeEventListener('pointercancel', onSelectUp)
}
onBeforeUnmount(stopSelect)
// Escape clears the selection first, before the app's own Escape.
useEventListener(window, 'keydown', e => {
  if (e.key !== 'Escape' || !sel.value) return
  sel.value = null
  e.stopPropagation()
}, { capture: true })
// The rows change under a selection when the tree opens or closes.
watch(() => rows.value.length, () => { if (sel.value && !sel.value.dragging) sel.value = null })

/* Where the card goes: beside the selection, inside the window. */
const winTick = ref(0)
useEventListener(window, 'scroll', () => { winTick.value++ }, { passive: true, capture: true })
useEventListener(window, 'resize', () => { winTick.value++ }, { passive: true })
const cardPos = computed(() => {
  void view.left; void view.top; void winTick.value
  const CARD_W = 300, CARD_H = 260, GAP = 12, EDGE = 8
  const el = rowsEl.value
  if (!el || !selection.value) return { left: 0, top: 0 }
  const r = el.getBoundingClientRect()
  const right = r.left + labelW.value + selX.value.right + GAP
  const left = r.left + labelW.value + selX.value.left - GAP - CARD_W
  const maxX = window.innerWidth - CARD_W - EDGE
  const x = right <= maxX ? right : left >= EDGE ? left : maxX
  const y = r.top + selection.value.first * ROW_H
  return {
    left: Math.max(EDGE, Math.min(maxX, x)),
    top: Math.max(EDGE, Math.min(window.innerHeight - CARD_H - EDGE, y)),
  }
})

function makeSelection () {
  const s = selection.value
  if (!s?.devices.length) return
  router.push({ path: '/data-explorer/datasets/new', query: make_dataset_query(s) })
}
</script>

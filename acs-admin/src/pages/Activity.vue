<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Live Activity: every device i3X shows the user, and how it is
     sending, as cards or as a table with a live stream beside it. The
     toggle at the top switches between them and is kept in the URL,
     so a link opens the same view.
     Both views read from i3X alone: the devices and their ISA-95 paths,
     the names of their data points, their values, and a subscription
     that streams each change. i3X shows each person only the devices
     they may read. A device shows once it sends an update after the
     page opens, as the MQTT page did, so the page lists what is
     sending now. Update times are kept outside Vue's reactivity, and the
     page redraws soon after each update and once a second
     (lib/activity.js). -->
<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Button } from '@components/ui/button'
import ActivityCards from '@components/Activity/ActivityCards.vue'
import ActivityTable from '@components/Activity/ActivityTable.vue'
import ActivityStream from '@components/Activity/ActivityStream.vue'
import ActivitySites from '@components/Activity/ActivitySites.vue'
import ActivityRate from '@components/Activity/ActivityRate.vue'
import { query_with } from '@/lib/display-query.js'
import { useI3xClient, REL } from '@/composables/useI3xClient.js'
import { useI3xLive } from '@/composables/useI3xLive.js'
import { serviceClientReady } from '@store/useServiceClientReady.js'
import { devices_from_tree, path_label, HAS_CHILDREN, ISA95_LEVEL_TYPE, NO_PATH } from '@/lib/datasets/i3x-devices.js'
import { apply_items, device_points, device_status, format_value, leaf_owners } from '@/lib/home/device-data.js'
import {
  RATE_WINDOW_MS, SERIES_STEPS, SERIES_STEP_MS,
  ago, buckets, clock, compact, new_stats, prune, rate, rate_series, record, seen_at, status_of,
} from '@/lib/activity.js'

const VIEWS = [
  { key: 'cards', label: 'Cards', icon: 'table-cells-large' },
  { key: 'table', label: 'Table', icon: 'table-list' },
]
const VIEW_KEY = 'acs-admin.activity.view'
const STREAM_KEY = 'acs-admin.activity.stream'
const GRAPH_KEY = 'acs-admin.activity.graph'
const GRAPH_HEIGHT_KEY = 'acs-admin.activity.graph-height'
/* The graph along the bottom: its height in pixels, as dragged, and
 * how far it can go. The arrow keys move it a step at a time. */
const GRAPH_HEIGHT = { initial: 200, min: 180, max: 800, step: 20 }

/* i3X takes this many ids in one bulk call. */
const PER_CALL = 500
/* Branches nest one level per schema section; stop well past that. */
const MAX_DEPTH = 6
/* How often the device list and values are read again, to pick up new
 * devices and repair anything the stream missed. */
const REPAIR = 60 * 1000
/* How often the rates are worked out again and the cards and rows
 * re-sort by them. Not every redraw, so the figures hold still long
 * enough to read and nothing moves under the pointer. Each rate counts
 * the 5 s before it (RATE_WINDOW_MS). */
const SORT = RATE_WINDOW_MS
/* Updates kept for the stream, and how many it shows. */
const MAX_EVENTS = 500
const SHOW_EVENTS = 60
const SHOW_POINTS = 3
/* Sites the rate graph draws a band each for. With more, the busiest
 * keep theirs and the rest share one as Other sites. */
const GRAPH_SITES = 5

/* A short blink, so a device that sends often blinks often rather than
 * staying lit. */
const FLASH = {
  cards: ['!bg-green-100 !border-green-400 dark:!bg-green-950 dark:!border-green-600', 180],
  table: ['shadow-[inset_3px_0_0_#22c55e]', 180],
}

const route = useRoute()
const router = useRouter()
const i3x = useI3xClient()

const stored = localStorage.getItem(VIEW_KEY)
const view = ref(VIEWS.some(v => v.key === route.query.view) ? route.query.view
  : VIEWS.some(v => v.key === stored) ? stored : 'cards')

const devices = shallowRef(null)
const error = ref(null)
const now = ref(Date.now())
const paused = ref(false)
/* The view, the stream, the graph, the site and the flashes are kept
 * in the address as view, stream (shown or hidden), graph (side or
 * bottom), site and flash (off), so a link opens the page the same
 * way, on a wall display for instance. The address wins. Without it,
 * the view, the stream and the graph are as this browser last left
 * them. */
const STREAMS = ['shown', 'hidden']
const text_param = v => typeof v === 'string' && v ? v : null
const show_stream = ref((STREAMS.includes(route.query.stream) ? route.query.stream
  : localStorage.getItem(STREAM_KEY)) !== 'hidden')
/* Where the table view's rate graph goes: in the column beside the
 * table, or along the bottom of the page at its full width, which
 * gives the table the width the column took. */
const GRAPHS = ['side', 'bottom']
const graph = ref(GRAPHS.includes(route.query.graph) ? route.query.graph
  : localStorage.getItem(GRAPH_KEY) === 'bottom' ? 'bottom' : 'side')
/* The bottom graph's height, kept in the address as graph_height, in
 * pixels, and in this browser. Null is the usual height. */
const clamp_height = n => Math.round(Math.min(GRAPH_HEIGHT.max, Math.max(GRAPH_HEIGHT.min, n)))
const height_param = v => {
  const n = Number.parseInt(v, 10)
  return Number.isFinite(n) ? clamp_height(n) : null
}
const graph_height = ref(height_param(route.query.graph_height)
  ?? height_param(localStorage.getItem(GRAPH_HEIGHT_KEY)))
/* The height while it is being dragged. It goes into graph_height, and
 * so into the address, when the drag ends. */
const dragged_height = ref(null)
const band_height = computed(() => dragged_height.value ?? graph_height.value ?? GRAPH_HEIGHT.initial)
const place = ref(text_param(route.query.site) ?? 'all')
/* Whether the stream's rows light up green as updates come in. On
 * unless the address says flash=off. The table's edge flash and the
 * cards' flash stay either way. */
const flashes = ref(route.query.flash !== 'off')
/* controls=hidden takes away the bar of site chips and buttons, for a
 * wall display. It comes only from the address, since nothing on the
 * page can bring the bar back. */
const controls = ref(route.query.controls !== 'hidden')
const order = shallowRef([])
/* Each device's rate as last worked out, every SORT ms. A device that
 * has none yet, at first or when it first sends, gets one worked out
 * at each redraw from the updates since the stream started. */
const rates = shallowRef(new Map())
/* Each site's updates a minute over the last ten minutes, for the
 * graph, worked out with the rates. `end` is when the last step ends. */
const series = shallowRef({ end: null, sites: new Map() })
const cards = ref(null)
const table = ref(null)

/* Outside reactivity: these change with every update, and the page
 * reads them when it redraws. */
let values = new Map()
let owners = new Map()
let children = new Map()
let names = new Map()
const stats = new Map()
const events = []
let seq = 0
/* When the first update came, so the first rates count from then. */
let started = null

const stats_of = uuid => {
  if (!stats.has(uuid)) stats.set(uuid, new_stats())
  return stats.get(uuid)
}

/* The stream names only the data point that changed. Count each batch
 * once for each device in it, as one Sparkplug message changes several
 * values. */
const live = useI3xLive(items => {
  const { values: next, sent } = apply_items(values, owners, items)
  if (!sent.size) return
  values = next
  const t = Date.now()
  if (started == null) {
    started = t
    start_rerate()
  }
  const by_device = new Map()
  for (const it of items) {
    const d = owners.get(it?.elementId)
    if (!d) continue
    if (!by_device.has(d)) by_device.set(d, [])
    by_device.get(d).push(it)
  }
  for (const [d, its] of by_device) {
    record(stats_of(d), t)
    events.push({ key: ++seq, t, uuid: d, items: its })
    if (!paused.value) {
      const comp = view.value === 'cards' ? cards.value : table.value
      comp?.flash(d, ...FLASH[view.value])
    }
  }
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS)
  redraw_soon()
}, { maxDepth: 0, name: 'ACS Admin Live Activity', tag: 'activity' })

/* Updates come many a second. Redraw on the next frame, once for all
 * that arrive before it, so the page moves with the stream. The 1 s
 * tick still runs, so the times move on while nothing arrives. A hidden
 * tab has no frames, so it does no work. */
let redraw = null
function redraw_soon () {
  if (redraw || paused.value) return
  redraw = requestAnimationFrame(() => {
    redraw = null
    if (!paused.value) now.value = Date.now()
  })
}

// A device opens in the Data Explorer's Data view, as its eye button does.
const data_view = uuid => ({ path: '/data-explorer/hierarchy', query: { select: uuid, view: '1' } })

/* The ISA-95 path starts at the enterprise, which every device shares.
 * The site is the level under it, and the location leaves the
 * enterprise out. */
const site_of = path => path?.[1] ?? path?.[0] ?? NO_PATH
const location_of = path => path?.length > 1 ? path.slice(1).join(' / ') : path_label(path)

const rows = computed(() => {
  const t = now.value
  return (devices.value ?? []).map(d => {
    const st = stats_of(d.uuid)
    const { state } = device_status(values.get(d.uuid))
    const r = rates.value.get(d.uuid) ?? (started == null ? 0 : rate(st, t, started))
    return {
      uuid: d.uuid,
      name: d.name,
      site: site_of(d.path),
      location: location_of(d.path),
      view: data_view(d.uuid),
      status: status_of(st, t, state === 'offline'),
      rate: r,
      count: st.count,
      rate_text: compact(r),
      count_text: compact(st.count),
      ago: ago(st.last == null ? null : t - st.last),
    }
  })
})

/* Devices that have sent since the page opened. The rest stay hidden. */
const heard = computed(() => rows.value.filter(r => r.count > 0))

const places = computed(() => {
  const counts = new Map()
  for (const r of heard.value) counts.set(r.site, (counts.get(r.site) ?? 0) + 1)
  return [...counts.keys()].sort((a, b) => (a === NO_PATH) - (b === NO_PATH) || a.localeCompare(b))
    .map(p => ({ key: p, label: p, n: counts.get(p) }))
})

/* In rate order, as last sorted, with a sparkline each. */
const shown = computed(() => {
  const rank = new Map(order.value.map((u, i) => [u, i]))
  const list = heard.value
    .filter(r => place.value === 'all' || r.site === place.value)
    .sort((a, b) => (rank.get(a.uuid) ?? Infinity) - (rank.get(b.uuid) ?? Infinity) || a.name.localeCompare(b.name))
  const bars = list.map(r => buckets(stats_of(r.uuid), now.value))
  const max = Math.max(1, ...bars.flat())
  return list.map((r, i) => ({
    ...r,
    bars: bars[i].map(v => v ? `${Math.max(10, v / max * 100)}%` : '3%'),
  }))
})

/* Updates a minute from every device that has sent, and the graph's
 * bands: one a site, in the order of the chips, the first at the
 * bottom. */
const total = computed(() => heard.value.reduce((n, r) => n + r.rate, 0))
const bands = computed(() => {
  const empty = () => new Array(SERIES_STEPS).fill(null)
  const all = places.value.map(p => ({
    key: p.key,
    label: p.label,
    values: series.value.sites.get(p.key) ?? empty(),
    rate: heard.value.filter(r => r.site === p.key).reduce((n, r) => n + r.rate, 0),
  }))
  if (all.length <= GRAPH_SITES) return all
  const keep = new Set(all.slice().sort((a, b) => b.rate - a.rate).slice(0, GRAPH_SITES - 1).map(b => b.key))
  const rest = all.filter(b => !keep.has(b.key))
  return [...all.filter(b => keep.has(b.key)), {
    key: 'other', label: `${rest.length} other sites`, other: true,
    rate: rest.reduce((n, b) => n + b.rate, 0),
    values: empty().map((_, i) => rest.every(b => b.values[i] == null) ? null
      : rest.reduce((n, b) => n + (b.values[i] ?? 0), 0)),
  }]
})

function pick_site (key) {
  place.value = place.value === key ? 'all' : key
}

const point_name = id => names.get(id) ?? id.slice(0, 8)

/* The newest updates up to the redraw. */
const stream = computed(() => {
  const t = now.value
  const by = new Map((devices.value ?? []).map(d => [d.uuid, d]))
  const out = []
  for (let i = events.length - 1; i >= 0 && out.length < SHOW_EVENTS; i--) {
    const e = events[i]
    if (e.t > t) continue
    out.push({
      key: e.key,
      time: clock(e.t),
      fresh: t - e.t < 500,
      device: by.get(e.uuid)?.name ?? e.uuid.slice(0, 8),
      view: data_view(e.uuid),
      points: e.items.slice(0, SHOW_POINTS).map(it => ({
        id: it.elementId, name: point_name(it.elementId), value: format_value(it.value), quality: it.quality,
      })),
      more: Math.max(0, e.items.length - SHOW_POINTS),
    })
  }
  return out
})

function set_view (v) {
  view.value = v
  localStorage.setItem(VIEW_KEY, v)
}

/* This page's path, so the address is only read and written while the
 * page is the one showing, not as the router leaves it. */
const here = route.path

/* A change in the page goes into the address. */
watch([view, show_stream, graph, graph_height, place, flashes], () => {
  if (route.path !== here) return
  const next = query_with(route.query, {
    view: view.value,
    stream: show_stream.value ? 'shown' : 'hidden',
    graph: graph.value,
    graph_height: graph.value === 'bottom' && graph_height.value ? String(graph_height.value) : null,
    site: place.value === 'all' ? null : place.value,
    flash: flashes.value ? null : 'off',
  })
  if (next) router.replace({ query: next })
})

/* A change to the address, typed or from a link, comes into the page. */
watch(() => route.query, q => {
  if (route.path !== here) return
  if (VIEWS.some(v => v.key === q.view)) view.value = q.view
  if (STREAMS.includes(q.stream)) show_stream.value = q.stream !== 'hidden'
  if (GRAPHS.includes(q.graph)) graph.value = q.graph
  if (q.graph_height != null) graph_height.value = height_param(q.graph_height)
  place.value = text_param(q.site) ?? 'all'
  flashes.value = q.flash !== 'off'
  controls.value = q.controls !== 'hidden'
})

function toggle_stream () {
  show_stream.value = !show_stream.value
  localStorage.setItem(STREAM_KEY, show_stream.value ? 'shown' : 'hidden')
}

function toggle_graph () {
  graph.value = graph.value === 'bottom' ? 'side' : 'bottom'
  localStorage.setItem(GRAPH_KEY, graph.value)
}

function set_graph_height (h) {
  graph_height.value = clamp_height(h)
  localStorage.setItem(GRAPH_HEIGHT_KEY, String(graph_height.value))
}

/* Dragging the handle above the bottom graph: up makes it taller. It
 * stops short of the top of the window, so the table always shows. */
function start_resize (e) {
  if (e.button !== 0) return
  e.preventDefault()
  const handle = e.currentTarget
  handle.setPointerCapture(e.pointerId)
  const y0 = e.clientY
  const h0 = band_height.value
  const top = Math.max(GRAPH_HEIGHT.min, window.innerHeight - 240)
  const move = ev => { dragged_height.value = Math.min(top, clamp_height(h0 + y0 - ev.clientY)) }
  const end = () => {
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('pointerup', end)
    handle.removeEventListener('pointercancel', end)
    if (dragged_height.value != null) set_graph_height(dragged_height.value)
    dragged_height.value = null
  }
  handle.addEventListener('pointermove', move)
  handle.addEventListener('pointerup', end)
  handle.addEventListener('pointercancel', end)
}

function resize_key (e) {
  const by = { ArrowUp: 1, ArrowDown: -1 }[e.key]
  if (!by) return
  e.preventDefault()
  set_graph_height(band_height.value + by * GRAPH_HEIGHT.step)
}

/* The column beside the table stays on screen as the table scrolls.
 * It fits under the bar of controls, if there is one. With the graph
 * along the bottom it also fits above the graph's band (ActivityRate's
 * wide height and the space round it) before the page scrolls, so a
 * wall display that never scrolls shows all of it. */
const column_height = computed(() => {
  if (graph.value === 'bottom')
    return `calc(100vh - ${controls.value ? '9rem' : '5.5rem'} - ${band_height.value + 32}px)`
  return `calc(100vh - ${controls.value ? '7rem' : '4rem'})`
})

/* Work out every rate afresh, then sort by them. */
function rerate () {
  if (started == null) return
  const t = Date.now()
  rates.value = new Map([...stats].filter(([, st]) => st.count).map(([u, st]) => [u, rate(st, t, started)]))
  const groups = new Map()
  for (const r of heard.value) {
    if (!groups.has(r.site)) groups.set(r.site, [])
    groups.get(r.site).push(stats_of(r.uuid))
  }
  series.value = { end: t, sites: rate_series(groups, t, started) }
  sort_rows()
}

function sort_rows () {
  order.value = rows.value.slice()
    .sort((a, b) => b.rate - a.rate || b.count - a.count || a.name.localeCompare(b.name))
    .map(r => r.uuid)
}

async function chunked (ids, fn) {
  const out = []
  for (let i = 0; i < ids.length; i += PER_CALL)
    out.push(...await fn(ids.slice(i, i + PER_CALL)))
  return out
}

async function load_devices () {
  const levels = await i3x.getObjects({ typeElementId: ISA95_LEVEL_TYPE }) ?? []
  const ids = levels.map(l => l.elementId).filter(Boolean)
  const related = await chunked(ids, part => i3x.getRelatedBulk(part, HAS_CHILDREN))
  return devices_from_tree(levels, related)
}

/* The branches and data points under each new device, a level at a
 * time, and the name of each data point: its branch, then its own. */
async function load_trees (uuids) {
  let frontier = uuids.filter(u => !children.has(u))
  const fresh = [...frontier]
  for (let depth = 0; frontier.length && depth < MAX_DEPTH; depth++) {
    const results = await chunked(frontier, part => i3x.getRelatedBulk(part, REL.HasComponent))
    frontier = []
    for (const r of results) {
      const kids = r.success ? r.result : []
      children.set(r.elementId, kids)
      for (const k of kids)
        if (k.isComposition && !children.has(k.elementId)) frontier.push(k.elementId)
    }
  }
  for (const u of fresh)
    for (const p of device_points(u, children, null))
      names.set(p.id, p.group ? `${p.group} / ${p.name}` : p.name)
}

/* Read every device's values, which also say which device each
 * streamed data point is in and when each device last sent. */
async function load_values (uuids) {
  const results = await chunked(uuids, async part => (await i3x.getValueBulk(part, 0)).results)
  const next = new Map(values)
  for (const r of results) if (r.success) next.set(r.elementId, r.result)
  values = next
  owners = leaf_owners(next)
  const t = Date.now()
  for (const u of uuids) {
    const { latest } = device_status(values.get(u))
    if (latest) seen_at(stats_of(u), Math.min(Date.parse(latest), t))
  }
}

/* The page shows once it has the devices and their values. The point
 * names, which only the stream and the current values use, follow in
 * the background: they take a bulk call for each level of every
 * device's schema. */
async function follow () {
  const list = await load_devices()
  if (gone) return
  const uuids = list.map(d => d.uuid)
  await load_values(uuids)
  if (gone) return
  devices.value = list
  now.value = Date.now()
  if (!order.value.length) sort_rows()
  await live.watch(uuids)
  if (gone) return
  load_trees(uuids)
    .then(() => { now.value = Date.now() })
    .catch(e => console.warn('Live Activity: point names did not load from i3X', e))
}

let tick = null
let sorter = null

/* The rates are worked out every SORT ms from the first update, so the
 * first full window is counted as soon as it ends, and the graph has
 * its first point SORT ms after data starts. */
function start_rerate () {
  if (gone || sorter) return
  sorter = setInterval(() => { if (!paused.value) rerate() }, SORT)
}
let repair = null
let gone = false

onMounted(async () => {
  await serviceClientReady()
  try {
    await follow()
  }
  catch (e) {
    console.warn('Live Activity: devices did not load from i3X', e)
    error.value = 'Your devices did not load from i3X.'
    devices.value ??= []
  }
  if (gone) return
  tick = setInterval(() => {
    if (paused.value) return
    now.value = Date.now()
    for (const st of stats.values()) prune(st, now.value)
  }, 1000)
  repair = setInterval(() => {
    if (!document.hidden)
      follow().catch(e => console.warn('Live Activity: refresh from i3X failed', e))
  }, REPAIR)
})

onBeforeUnmount(() => {
  gone = true
  clearInterval(tick)
  clearInterval(sorter)
  clearInterval(repair)
  cancelAnimationFrame(redraw)
})
</script>

<template>
  <div class="flex flex-col flex-1">
    <div v-if="devices" class="flex flex-col gap-4 p-4 lg:p-0">
      <div v-if="controls" class="flex flex-wrap items-center justify-between gap-3">
        <ActivitySites v-if="places.length > 1 || place !== 'all'" v-model="place" class="min-w-48 flex-1"
            :chips="[{ key: 'all', label: 'All sites', n: heard.length }, ...places]"/>
        <div class="ml-auto flex shrink-0 flex-wrap items-center gap-2">
          <!-- The stream hides from its own header, so this shows only
               to bring it back. -->
          <Button v-if="view === 'table'" variant="outline" size="sm" class="h-9 gap-2"
              :aria-pressed="graph === 'bottom'" @click="toggle_graph">
            <i :class="graph === 'bottom' ? 'fa-solid fa-table-columns' : 'fa-solid fa-chart-area'" class="text-xs" aria-hidden="true"></i>
            {{ graph === 'bottom' ? 'Graph at side' : 'Graph at bottom' }}
          </Button>
          <Button v-if="view === 'table' && !show_stream" variant="outline" size="sm" class="h-9 gap-2"
              @click="toggle_stream">
            <i class="fa-solid fa-eye text-xs" aria-hidden="true"></i>
            Show stream
          </Button>
          <div role="group" aria-label="View" class="inline-flex gap-0.5 rounded-lg border bg-slate-50 p-0.5 dark:border-graphite-800 dark:bg-graphite-900">
            <button v-for="v in VIEWS" :key="v.key" type="button" :aria-pressed="view === v.key"
                class="inline-flex h-8 items-center gap-2 rounded-md px-3 text-sm font-medium transition-colors"
                :class="view === v.key ? 'bg-white text-slate-900 shadow-sm dark:bg-graphite-700 dark:text-white' : 'text-slate-600 hover:text-slate-900 dark:text-graphite-400 dark:hover:text-white'"
                @click="set_view(v.key)">
              <i :class="`fa-solid fa-${v.icon} text-xs`" aria-hidden="true"></i>{{ v.label }}
            </button>
          </div>
          <Button variant="outline" size="sm" class="h-9 gap-2" @click="paused = !paused">
            <i :class="paused ? 'fa-solid fa-play' : 'fa-solid fa-pause'" class="text-xs" aria-hidden="true"></i>
            {{ paused ? 'Resume' : 'Pause' }}
          </Button>
        </div>
      </div>

      <p v-if="error" role="alert" class="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{{ error }}</p>
      <p v-else-if="live.status.value === 'unavailable'" role="status"
          class="rounded-lg border bg-slate-50 px-4 py-3 text-sm text-slate-700 dark:border-graphite-800 dark:bg-graphite-900 dark:text-graphite-300">
        Live updates from i3X are not coming through. The page tries again every 30 seconds.
      </p>
      <p v-else-if="live.status.value === 'denied'" role="status"
          class="rounded-lg border bg-slate-50 px-4 py-3 text-sm text-slate-700 dark:border-graphite-800 dark:bg-graphite-900 dark:text-graphite-300">
        You can see these devices but not their live values. Ask an administrator for i3X access to them.
      </p>

      <p v-if="!rows.length && !error" class="rounded-lg border px-4 py-10 text-center text-sm text-slate-500 dark:border-graphite-800 dark:text-graphite-400">
        i3X shows you no devices.
      </p>
      <p v-else-if="!shown.length && !error" class="rounded-lg border px-4 py-10 text-center text-sm text-slate-500 dark:border-graphite-800 dark:text-graphite-400">
        {{ paused ? 'Paused.' : 'Waiting for a device to send.' }}
        None of your {{ rows.length }} devices has sent an update since you opened this page.
      </p>
      <ActivityCards v-else-if="view === 'cards'" ref="cards" :rows="shown" :paused="paused"/>
      <template v-else>
        <div class="flex flex-wrap items-start gap-4">
          <ActivityTable ref="table" class="flex-[999_1_36rem] min-w-0" :rows="shown" :paused="paused"/>
          <div v-if="graph === 'side' || show_stream" class="flex min-w-0 flex-[1_1_22rem] flex-col gap-4 lg:sticky lg:top-0 lg:max-h-[--column-height]"
              :style="{ '--column-height': column_height }">
            <ActivityRate v-if="graph === 'side'" class="shrink-0" :bands="bands" :total="total" :place="place"
                :end="series.end" :step="SERIES_STEP_MS" @pick="pick_site"/>
            <ActivityStream v-if="show_stream" class="min-h-64 flex-1" :events="stream" :flashes="flashes"
                @flashes="flashes = $event" @hide="toggle_stream"/>
          </div>
        </div>
        <!-- Along the bottom, the graph stays on screen as the table
             scrolls under it. The band of page colour round it covers
             the gap above it and the page's padding below, so no rows
             show through. -->
        <div v-if="graph === 'bottom'" class="relative z-10 -my-4 bg-white py-4 dark:bg-graphite-950 lg:sticky lg:bottom-0">
          <!-- Drag the strip above the graph, or focus it and use the
               up and down arrows, to change its height. -->
          <div role="separator" aria-orientation="horizontal" aria-label="Graph height" tabindex="0"
              :aria-valuenow="band_height" :aria-valuemin="GRAPH_HEIGHT.min" :aria-valuemax="GRAPH_HEIGHT.max"
              class="group absolute inset-x-0 top-0 flex h-4 cursor-row-resize touch-none items-center justify-center outline-none"
              @pointerdown="start_resize" @keydown="resize_key">
            <span class="h-1 w-12 rounded-full bg-slate-200 transition-colors group-hover:bg-slate-400 group-focus-visible:bg-blue-500 dark:bg-graphite-800 dark:group-hover:bg-graphite-500"
                :class="dragged_height != null ? '!bg-slate-400 dark:!bg-graphite-500' : ''"></span>
          </div>
          <ActivityRate wide :height="band_height" :bands="bands" :total="total" :place="place"
              :end="series.end" :step="SERIES_STEP_MS" @pick="pick_site"/>
        </div>
      </template>
    </div>
    <div v-else role="status"
        class="flex min-h-[calc(100vh-8rem)] flex-1 flex-col items-center justify-center gap-2 animate-pulse">
      <div class="text-2xl font-semibold leading-none tracking-tight dark:text-graphite-100">Loading</div>
      <div class="text-sm text-slate-500 dark:text-graphite-400">Reading devices...</div>
    </div>
  </div>
</template>

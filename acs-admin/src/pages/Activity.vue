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
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Button } from '@components/ui/button'
import ActivityCards from '@components/Activity/ActivityCards.vue'
import ActivityTable from '@components/Activity/ActivityTable.vue'
import ActivityStream from '@components/Activity/ActivityStream.vue'
import StatusDot from '@components/Activity/StatusDot.vue'
import { useI3xClient, REL } from '@/composables/useI3xClient.js'
import { useI3xLive } from '@/composables/useI3xLive.js'
import { serviceClientReady } from '@store/useServiceClientReady.js'
import { devices_from_tree, path_label, HAS_CHILDREN, ISA95_LEVEL_TYPE, NO_PATH } from '@/lib/datasets/i3x-devices.js'
import { apply_items, device_points, device_status, format_value, leaf_owners } from '@/lib/home/device-data.js'
import {
  Status, STATUS_LABEL, ago, buckets, clock, compact, new_stats, prune, rate, record, seen_at, status_of,
} from '@/lib/activity.js'

const VIEWS = [
  { key: 'cards', label: 'Cards', icon: 'table-cells-large' },
  { key: 'table', label: 'Table', icon: 'table-list' },
]
const VIEW_KEY = 'acs-admin.activity.view'
const STREAM_KEY = 'acs-admin.activity.stream'

/* i3X takes this many ids in one bulk call. */
const PER_CALL = 500
/* Branches nest one level per schema section; stop well past that. */
const MAX_DEPTH = 6
/* How often the device list and values are read again, to pick up new
 * devices and repair anything the stream missed. */
const REPAIR = 60 * 1000
/* How often the cards and rows re-sort by rate. Not every redraw, so
 * nothing moves under the pointer. */
const SORT = 5 * 1000
/* Updates kept for the stream, and how many it shows. */
const MAX_EVENTS = 500
const SHOW_EVENTS = 60
const SHOW_POINTS = 3

/* A short blink, so a device that sends often blinks often rather than
 * staying lit. */
const FLASH = {
  cards: ['!bg-green-100 !border-green-400', 180],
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
const show_stream = ref(localStorage.getItem(STREAM_KEY) !== 'hidden')
const place = ref('all')
const selected = ref(null)
const order = shallowRef([])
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

const explorer = uuid => ({ path: '/explorer', query: { object: uuid } })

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
    return {
      uuid: d.uuid,
      name: d.name,
      site: site_of(d.path),
      location: location_of(d.path),
      explorer: explorer(d.uuid),
      status: status_of(st, t, state === 'offline'),
      rate: rate(st, t),
      count: st.count,
      rate_text: compact(rate(st, t)),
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

const summary = computed(() => {
  const n = s => heard.value.filter(r => r.status === s).length
  return {
    total: heard.value.length,
    silent: rows.value.length - heard.value.length,
    parts: [Status.Live, Status.Quiet, Status.Stale, Status.Offline]
      .map(s => ({ status: s, n: n(s), label: STATUS_LABEL[s].toLowerCase() }))
      .filter(p => p.n || p.status === Status.Live),
    rate: compact(heard.value.reduce((t, r) => t + r.rate, 0)),
  }
})

const picked = computed(() => rows.value.find(r => r.uuid === selected.value) ?? null)

const point_name = id => names.get(id) ?? id.slice(0, 8)

/* The picked device's values, from its component tree. */
const picked_points = computed(() => {
  void now.value
  if (!picked.value) return []
  return device_points(picked.value.uuid, children, values.get(picked.value.uuid))
    .map(p => ({ id: p.id, name: point_name(p.id), value: format_value(p.value), quality: p.quality }))
})

/* The newest updates up to the redraw, for the picked device or all. */
const stream = computed(() => {
  const t = now.value
  const by = new Map((devices.value ?? []).map(d => [d.uuid, d]))
  const out = []
  for (let i = events.length - 1; i >= 0 && out.length < SHOW_EVENTS; i--) {
    const e = events[i]
    if (e.t > t || (selected.value && e.uuid !== selected.value)) continue
    out.push({
      key: e.key,
      time: clock(e.t),
      fresh: t - e.t < 500,
      device: by.get(e.uuid)?.name ?? e.uuid.slice(0, 8),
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
  router.replace({ query: { ...route.query, view: v } })
}

function toggle_stream () {
  show_stream.value = !show_stream.value
  localStorage.setItem(STREAM_KEY, show_stream.value ? 'shown' : 'hidden')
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
  sorter = setInterval(() => { if (!paused.value) sort_rows() }, SORT)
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
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div role="group" aria-label="View" class="inline-flex gap-0.5 rounded-lg border bg-slate-50 p-0.5">
            <button v-for="v in VIEWS" :key="v.key" type="button" :aria-pressed="view === v.key"
                class="inline-flex h-8 items-center gap-2 rounded-md px-3 text-sm font-medium transition-colors"
                :class="view === v.key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'"
                @click="set_view(v.key)">
              <i :class="`fa-solid fa-${v.icon} text-xs`" aria-hidden="true"></i>{{ v.label }}
            </button>
          </div>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-600">
            <span><strong class="text-slate-900 tabular-nums">{{ summary.total }}</strong> sending</span>
            <span v-for="p in summary.parts" :key="p.status" class="inline-flex items-center gap-1.5">
              <StatusDot :status="p.status" still hide_label/>
              <strong class="text-slate-900 tabular-nums">{{ p.n }}</strong> {{ p.label }}
            </span>
            <span><strong class="text-slate-900 tabular-nums">{{ summary.rate }}</strong> updates a minute</span>
            <span v-if="summary.silent" class="text-slate-500"
                title="Devices that have sent nothing since you opened this page are left out">
              {{ summary.silent }} silent, hidden
            </span>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <Button v-if="view === 'table'" variant="outline" size="sm" class="h-9 gap-2" :aria-pressed="show_stream"
              @click="toggle_stream">
            <i :class="show_stream ? 'fa-solid fa-eye-slash' : 'fa-solid fa-eye'" class="text-xs" aria-hidden="true"></i>
            {{ show_stream ? 'Hide stream' : 'Show stream' }}
          </Button>
          <Button variant="outline" size="sm" class="h-9 gap-2" @click="paused = !paused">
            <i :class="paused ? 'fa-solid fa-play' : 'fa-solid fa-pause'" class="text-xs" aria-hidden="true"></i>
            {{ paused ? 'Resume' : 'Pause' }}
          </Button>
        </div>
      </div>

      <p v-if="error" role="alert" class="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{{ error }}</p>
      <p v-else-if="live.status.value === 'unavailable'" role="status"
          class="rounded-lg border bg-slate-50 px-4 py-3 text-sm text-slate-700">
        Live updates from i3X are not coming through. The page tries again every 30 seconds.
      </p>
      <p v-else-if="live.status.value === 'denied'" role="status"
          class="rounded-lg border bg-slate-50 px-4 py-3 text-sm text-slate-700">
        You can see these devices but not their live values. Ask an administrator for i3X access to them.
      </p>

      <div v-if="places.length > 1 || place !== 'all'" role="group" aria-label="Filter by site" class="flex flex-wrap gap-2">
        <button v-for="c in [{ key: 'all', label: 'All sites', n: heard.length }, ...places]" :key="c.key"
            type="button" :aria-pressed="place === c.key"
            class="inline-flex h-8 items-center gap-2 rounded-full border px-3 text-sm transition-colors"
            :class="place === c.key ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'"
            @click="place = c.key">
          {{ c.label }}
          <span class="text-xs tabular-nums" :class="place === c.key ? 'text-slate-300' : 'text-slate-500'">{{ c.n }}</span>
        </button>
      </div>

      <p v-if="!rows.length && !error" class="rounded-lg border px-4 py-10 text-center text-sm text-slate-500">
        i3X shows you no devices.
      </p>
      <p v-else-if="!shown.length && !error" class="rounded-lg border px-4 py-10 text-center text-sm text-slate-500">
        {{ paused ? 'Paused.' : 'Waiting for a device to send.' }}
        None of your {{ rows.length }} devices has sent an update since you opened this page.
      </p>
      <ActivityCards v-else-if="view === 'cards'" ref="cards" :rows="shown" :paused="paused"/>
      <div v-else class="flex flex-wrap items-start gap-4">
        <ActivityTable ref="table" class="flex-[999_1_36rem] min-w-0" :rows="shown" :selected="selected" :paused="paused"
            @select="selected = $event"/>
        <ActivityStream v-if="show_stream" class="flex-[1_1_22rem] lg:sticky lg:top-0 lg:max-h-[calc(100vh-7rem)]"
            :device="picked" :points="picked_points" :events="stream"
            @select="selected = $event"/>
      </div>
    </div>
    <div v-else class="flex flex-col gap-2 items-center justify-center flex-1 animate-pulse" role="status">
      <div class="text-2xl font-semibold leading-none tracking-tight">Loading...</div>
      <div class="text-sm text-slate-500 dark:text-slate-400">Reading your devices from i3X</div>
    </div>
  </div>
</template>

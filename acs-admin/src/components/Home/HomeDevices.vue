<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Home: the devices i3X shows the user, live. i3X shows each person
     only the devices they may read, so this works the same for an
     administrator and for someone granted one device. The block takes
     the room its devices need (lib/home/device-data.js): one device
     fills it with every value, a few get a card each, many get a list
     to scroll and search.

     The devices on screen are read with all their values, then
     subscribed to through i3X: each message blinks the device's dot
     and counts towards its message rate. A device that scrolls out of
     the list stops streaming. -->
<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import { Button } from '@components/ui/button'
import { Input } from '@components/ui/input'
import DeviceDot from '@components/Home/DeviceDot.vue'
import { useI3xClient, REL } from '@/composables/useI3xClient.js'
import { useI3xLive } from '@/composables/useI3xLive.js'
import { serviceClientReady } from '@store/useServiceClientReady.js'
import { devices_from_tree, path_label, HAS_CHILDREN, ISA95_LEVEL_TYPE } from '@/lib/datasets/i3x-devices.js'
import {
  DEVICE_CARDS, Rates, apply_items, device_points, device_status, device_view, format_rate, format_value,
  group_points, leaf_owners, main_points, search_devices,
} from '@/lib/home/device-data.js'

dayjs.extend(relativeTime)

/* i3X takes this many ids in one bulk call. */
const PER_CALL = 500
/* Branches nest one level per schema section; stop well past that. */
const MAX_DEPTH = 6
/* How often the values on screen are read again, to repair anything
 * the stream missed. */
const REPAIR = 60 * 1000
/* List rows watched before the list has been laid out. */
const FIRST_ROWS = 12

const i3x = useI3xClient()

const devices = shallowRef(null)
const error = ref(null)
const children = shallowRef(new Map())
const values = shallowRef(new Map())
const owners = shallowRef(new Map())
const blinks = shallowRef(new Map())
const search = ref('')
const now = ref(Date.now())
const rates = new Rates()

const view = computed(() => devices.value ? device_view(devices.value.length) : 'loading')
const shown = computed(() => {
  if (view.value === 'one') return devices.value.slice(0, 1)
  if (view.value === 'cards') return devices.value.slice(0, DEVICE_CARDS)
  return []
})
const found = computed(() => devices.value ? search_devices(devices.value, search.value) : [])

/* The list rows in view, as the IntersectionObserver reports them. */
const list = ref(null)
const in_view = shallowRef(null)
let observer = null

/* The devices on screen: read, streamed and counted. */
const on_screen = computed(() => {
  if (view.value !== 'list') return shown.value
  const seen = in_view.value
  return seen ? found.value.filter(d => seen.has(d.uuid)) : found.value.slice(0, FIRST_ROWS)
})

/* Each shown device with its points, and when it last reported. */
const cards = computed(() => shown.value.map(d => {
  const points = device_points(d.uuid, children.value, values.value.get(d.uuid))
  const times = points.map(p => p.timestamp).filter(Boolean).sort()
  return { ...d, points, groups: group_points(points), main: main_points(points), latest: times.at(-1) ?? null }
}))

const Said = { unknown: 'Checking', offline: 'Offline', nodata: 'No data yet', online: 'Online' }
function status (uuid) {
  const { state, latest } = device_status(values.value.get(uuid))
  const rate = rates.rate(uuid, now.value)
  const parts = [Said[state]]
  if (state === 'online' && rate != null) parts.push(`${format_rate(rate)} since you opened this page`)
  /* A device clock a little ahead of ours must not read as the future. */
  if (latest && state !== 'unknown') parts.push(`last value ${dayjs(Math.min(Date.parse(latest), now.value)).from(now.value)}`)
  return {
    state,
    blink: blinks.value.get(uuid) ?? 0,
    rate: format_rate(rate),
    title: parts.join(', ') + '.',
  }
}

const explorer = uuid => ({ path: '/data-explorer/hierarchy', query: { select: uuid } })
const when = t => t ? dayjs(t).fromNow() : 'No data yet'

/* Live updates for the devices on screen, each streaming its leaves. */
const live = useI3xLive(items => {
  const { values: next, sent } = apply_items(values.value, owners.value, items)
  if (!sent.size) return
  values.value = next
  const at = Date.now()
  const b = new Map(blinks.value)
  for (const d of sent) {
    rates.hit(d, at)
    b.set(d, (b.get(d) ?? 0) + 1)
  }
  blinks.value = b
}, { maxDepth: 0, name: 'ACS Admin Home', tag: 'home' })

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

/* The branches and data points under each device, a level at a time. */
async function load_trees (uuids) {
  const tree = new Map()
  let frontier = uuids
  for (let depth = 0; frontier.length && depth < MAX_DEPTH; depth++) {
    const results = await chunked(frontier, part => i3x.getRelatedBulk(part, REL.HasComponent))
    frontier = []
    for (const r of results) {
      const kids = r.success ? r.result : []
      tree.set(r.elementId, kids)
      for (const k of kids)
        if (k.isComposition && !tree.has(k.elementId)) frontier.push(k.elementId)
    }
  }
  children.value = tree
}

/* Read the values of the devices on screen, then stream them. Values
 * come first: they say which device each streamed data point is in. */
async function follow () {
  const uuids = on_screen.value.map(d => d.uuid)
  now.value = Date.now()
  if (uuids.length) {
    const { results } = await i3x.getValueBulk(uuids, 0)
    const next = new Map(values.value)
    for (const r of results) if (r.success) next.set(r.elementId, r.result)
    values.value = next
    owners.value = leaf_owners(next)
  }
  const at = Date.now()
  const keep = new Set(uuids)
  rates.keep_only(keep)
  for (const id of uuids) rates.watch(id, at)
  await live.watch(uuids)
}
const refresh = () => follow().catch(e => console.warn('Home: device values did not load', e))

/* Watch which list rows are in view; the list scrolls inside itself. */
function observe_rows () {
  observer?.disconnect()
  if (!list.value) return
  const seen = new Set()
  observer = new IntersectionObserver(entries => {
    for (const e of entries) {
      const id = e.target.dataset.uuid
      if (e.isIntersecting) seen.add(id)
      else seen.delete(id)
    }
    in_view.value = new Set(seen)
  }, { root: list.value })
  for (const row of list.value.querySelectorAll('[data-uuid]')) observer.observe(row)
}

let repair = null
let tick = null
let stop_watches = []
let gone = false

onMounted(async () => {
  await serviceClientReady()
  try {
    const list_ = await load_devices()
    if (gone) return
    devices.value = list_
    await Promise.all([load_trees(shown.value.map(d => d.uuid)), follow()])
    if (gone) return
    await nextTick()
    observe_rows()
    /* Made after an await, so stopped by hand. A search or a scroll
     * changes the rows on screen; follow them once it settles. */
    let settling = null
    stop_watches = [
      watch(() => on_screen.value.map(d => d.uuid).join(), () => {
        clearTimeout(settling)
        settling = setTimeout(refresh, 300)
      }),
      watch(found, () => nextTick(observe_rows)),
    ]
    tick = setInterval(() => { now.value = Date.now() }, 1000)
    repair = setInterval(() => { if (!document.hidden) refresh() }, REPAIR)
  }
  catch (e) {
    console.warn('Home: devices did not load from i3X', e)
    error.value = 'Your devices did not load from i3X.'
    devices.value ??= []
  }
})

onBeforeUnmount(() => {
  gone = true
  clearInterval(repair)
  clearInterval(tick)
  observer?.disconnect()
  for (const stop of stop_watches) stop()
})
</script>

<template>
  <section class="flex flex-col gap-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-lg font-semibold tracking-tight">
        {{ view === 'one' ? 'Your device' : 'Your devices' }}
        <span v-if="devices && devices.length > 1" class="ml-1 text-sm font-normal text-slate-500">{{ devices.length }}</span>
      </h2>
      <Button v-if="view !== 'loading'" as-child size="sm">
        <RouterLink to="/data-explorer/hierarchy">
          <i class="fa-solid fa-compass mr-2"></i>Open the Explorer
        </RouterLink>
      </Button>
    </div>

    <div v-if="view === 'loading'" class="flex justify-center rounded-lg border bg-white p-10 text-slate-400 shadow-sm"
        role="status" aria-label="Loading your devices">
      <i class="fa-solid fa-circle-notch animate-spin"></i>
    </div>

    <div v-else-if="view === 'none'" class="rounded-lg border bg-white px-5 py-6 text-sm text-slate-500 shadow-sm">
      {{ error ?? 'You cannot read any devices yet. Ask an administrator for access to the ones you need.' }}
    </div>

    <!-- One device: every value, a card per schema section -->
    <div v-else-if="view === 'one'" v-for="d in cards" :key="d.uuid" class="flex flex-col gap-4 rounded-lg border bg-white p-5 shadow-sm">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="flex items-center gap-2.5">
            <RouterLink :to="explorer(d.uuid)" class="text-xl font-semibold hover:underline underline-offset-2">{{ d.name }}</RouterLink>
            <DeviceDot v-bind="status(d.uuid)" large />
          </div>
          <div class="text-sm text-slate-500">{{ path_label(d.path) }}</div>
        </div>
        <span class="text-xs text-slate-400" :title="d.latest ?? ''">Updated {{ when(d.latest) }}</span>
      </div>
      <div v-if="!d.points.length" class="flex justify-center p-6 text-slate-400" role="status" aria-label="Loading values">
        <i class="fa-solid fa-circle-notch animate-spin"></i>
      </div>
      <div v-else class="gap-4 md:columns-2 xl:columns-3">
        <div v-for="g in d.groups" :key="g.name" class="mb-4 break-inside-avoid rounded-md border">
          <div class="border-b bg-slate-50 px-3 py-2 text-xs font-medium text-slate-500">{{ (g.name || 'Device').replaceAll('_', ' ') }}</div>
          <dl>
            <div v-for="(p, i) in g.points" :key="p.id" class="flex items-baseline justify-between gap-3 px-3 py-2" :class="i && 'border-t'">
              <dt class="min-w-0 truncate text-sm text-slate-500">{{ p.name.replaceAll('_', ' ') }}</dt>
              <dd class="truncate text-right font-medium tabular-nums"
                  :class="p.quality && p.quality !== 'Good' ? 'text-amber-600' : 'text-slate-900'"
                  :title="p.quality ? `${p.quality}, ${p.timestamp}` : 'No value read'">{{ format_value(p.value) }}</dd>
            </div>
          </dl>
        </div>
      </div>
    </div>

    <!-- A few devices: a card each with its first values. Two or four
         go two across, so no row is left half empty. -->
    <div v-else-if="view === 'cards'" class="grid gap-4 md:grid-cols-2" :class="[3, 5, 6].includes(cards.length) && 'xl:grid-cols-3'">
      <div v-for="d in cards" :key="d.uuid" class="flex flex-col rounded-lg border bg-white shadow-sm">
        <RouterLink :to="explorer(d.uuid)" class="flex items-start justify-between gap-2 border-b px-4 py-3 hover:bg-slate-50">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="truncate font-semibold">{{ d.name }}</span>
              <DeviceDot v-bind="status(d.uuid)" />
            </div>
            <div class="truncate text-xs text-slate-500">{{ path_label(d.path) }}</div>
          </div>
          <span class="shrink-0 text-xs text-slate-400" :title="d.latest ?? ''">{{ when(d.latest) }}</span>
        </RouterLink>
        <div v-if="!d.points.length" class="flex justify-center p-6 text-slate-400" role="status" aria-label="Loading values">
          <i class="fa-solid fa-circle-notch animate-spin"></i>
        </div>
        <dl v-else class="flex-1">
          <div v-for="(p, i) in d.main" :key="p.id" class="flex items-baseline justify-between gap-3 px-4 py-2" :class="i && 'border-t'">
            <dt class="min-w-0 truncate text-sm text-slate-500" :title="p.group">{{ p.name.replaceAll('_', ' ') }}</dt>
            <dd class="truncate text-right text-sm font-medium tabular-nums"
                :class="p.quality && p.quality !== 'Good' ? 'text-amber-600' : 'text-slate-900'"
                :title="p.quality ? `${p.quality}, ${p.timestamp}` : 'No value read'">{{ format_value(p.value) }}</dd>
          </div>
        </dl>
        <RouterLink v-if="d.points.length > d.main.length" :to="explorer(d.uuid)"
            class="border-t px-4 py-2 text-xs text-slate-500 hover:bg-slate-50 hover:text-slate-900">
          {{ d.points.length - d.main.length }} more in the Explorer
        </RouterLink>
      </div>
    </div>

    <!-- Many devices: a list to scroll and search -->
    <div v-else class="rounded-lg border bg-white shadow-sm">
      <div class="border-b p-3">
        <Input v-model="search" type="search" placeholder="Find a device by name or place" aria-label="Find a device" />
      </div>
      <ul v-if="found.length" ref="list" class="max-h-[26rem] overflow-y-auto">
        <li v-for="(d, i) in found" :key="d.uuid" :data-uuid="d.uuid" :class="i && 'border-t'">
          <RouterLink :to="explorer(d.uuid)" class="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-50">
            <i class="fa-solid fa-microchip fa-fw text-slate-400"></i>
            <span class="min-w-0 truncate font-medium">{{ d.name }}</span>
            <DeviceDot v-bind="status(d.uuid)" />
            <span class="ml-auto min-w-0 truncate text-xs text-slate-500">{{ path_label(d.path) }}</span>
          </RouterLink>
        </li>
      </ul>
      <div v-else class="px-4 py-6 text-sm text-slate-500">No device matches.</div>
    </div>
  </section>
</template>

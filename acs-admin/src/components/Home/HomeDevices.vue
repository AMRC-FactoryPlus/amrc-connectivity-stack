<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Home: the devices i3X shows the user, with their latest values.
     i3X shows each person only the devices they may read, so this
     works the same for an administrator and for someone granted one
     device. The block takes the room its devices need
     (lib/home/device-data.js): one device fills it with every value,
     a few get a card each, many get a searchable list. -->
<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import { Input } from '@components/ui/input'
import { useI3xClient, REL } from '@/composables/useI3xClient.js'
import { serviceClientReady } from '@store/useServiceClientReady.js'
import { devices_from_tree, path_label, HAS_CHILDREN, ISA95_LEVEL_TYPE } from '@/lib/datasets/i3x-devices.js'
import {
  DEVICE_CARDS, device_status, device_view, device_points, format_value, group_points, main_points,
  search_devices,
} from '@/lib/home/device-data.js'

dayjs.extend(relativeTime)

/* i3X takes this many ids in one bulk call. */
const PER_CALL = 500
/* Branches nest one level per schema section; stop well past that. */
const MAX_DEPTH = 6
/* How often the values shown are read again. */
const REFRESH = 15000
/* Rows of the device list shown before the search narrows it. */
const LIST_ROWS = 8

const i3x = useI3xClient()

const devices = shallowRef(null)
const error = ref(null)
const children = shallowRef(new Map())
const values = shallowRef(new Map())
const search = ref('')
const now = ref(Date.now())

const view = computed(() => devices.value ? device_view(devices.value.length) : 'loading')
const shown = computed(() => {
  if (view.value === 'one') return devices.value.slice(0, 1)
  if (view.value === 'cards') return devices.value.slice(0, DEVICE_CARDS)
  return []
})
const found = computed(() => devices.value ? search_devices(devices.value, search.value) : [])
const rows = computed(() => found.value.slice(0, LIST_ROWS))
/* The devices on screen: their values are read, and read again. */
const on_screen = computed(() => view.value === 'list' ? rows.value : shown.value)

/* The status dot of a device. */
const Dot = {
  unknown: { dot: 'bg-slate-200 animate-pulse', text: 'Checking' },
  offline: { dot: 'bg-slate-400', text: 'Offline' },
  nodata: { dot: 'bg-slate-200', text: 'No data yet' },
  active: { dot: 'bg-green-500', text: 'Active' },
  quiet: { dot: 'border-2 border-green-500', text: 'Online, quiet' },
}
function status (uuid) {
  const { state, latest } = device_status(values.value.get(uuid), now.value)
  const said = Dot[state]
  const title = latest && state !== 'unknown'
    ? `${said.text}. Last value ${dayjs(latest).from(now.value)}.`
    : `${said.text}.`
  return { dot: said.dot, title }
}

/* Each shown device with its points, and when it last reported. */
const cards = computed(() => shown.value.map(d => {
  const points = device_points(d.uuid, children.value, values.value.get(d.uuid))
  const times = points.map(p => p.timestamp).filter(Boolean).sort()
  return { ...d, points, groups: group_points(points), main: main_points(points), latest: times.at(-1) ?? null }
}))

const explorer = uuid => ({ path: '/explorer', query: { object: uuid } })
const when = t => t ? dayjs(t).fromNow() : 'No data yet'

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

async function load_values () {
  const uuids = on_screen.value.map(d => d.uuid)
  now.value = Date.now()
  if (!uuids.length) return
  const { results } = await i3x.getValueBulk(uuids, 0)
  const next = new Map(values.value)
  for (const r of results) if (r.success) next.set(r.elementId, r.result)
  values.value = next
}
const refresh = () => load_values().catch(e => console.warn('Home: device values did not refresh', e))

let timer = null
let stop_watch = null
let gone = false

onMounted(async () => {
  await serviceClientReady()
  try {
    const list = await load_devices()
    if (gone) return
    devices.value = list
    await Promise.all([load_trees(shown.value.map(d => d.uuid)), load_values()])
    if (gone) return
    /* A search shows other rows; read their values for the dots once
     * the typing stops. Made after an await, so stopped by hand. */
    let typing = null
    stop_watch = watch(() => on_screen.value.map(d => d.uuid).join(), () => {
      clearTimeout(typing)
      typing = setTimeout(refresh, 300)
    })
    timer = setInterval(() => { if (!document.hidden) refresh() }, REFRESH)
  }
  catch (e) {
    console.warn('Home: devices did not load from i3X', e)
    error.value = 'Your devices did not load from i3X.'
    devices.value ??= []
  }
})

onBeforeUnmount(() => {
  gone = true
  clearInterval(timer)
  stop_watch?.()
})
</script>

<template>
  <section class="flex flex-col gap-3">
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <h2 class="text-lg font-semibold tracking-tight">
        {{ view === 'one' ? 'Your device' : 'Your devices' }}
        <span v-if="devices && devices.length > 1" class="ml-1 text-sm font-normal text-slate-500">{{ devices.length }}</span>
      </h2>
      <RouterLink v-if="view !== 'loading'" to="/explorer" class="text-sm text-slate-500 hover:text-slate-900">
        Open the Explorer
      </RouterLink>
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
          <div class="flex items-center gap-2">
            <RouterLink :to="explorer(d.uuid)" class="text-xl font-semibold hover:underline underline-offset-2">{{ d.name }}</RouterLink>
            <span class="size-2.5 shrink-0 rounded-full" :class="status(d.uuid).dot" :title="status(d.uuid).title" role="img" :aria-label="status(d.uuid).title"></span>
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
              <span class="size-2 shrink-0 rounded-full" :class="status(d.uuid).dot" :title="status(d.uuid).title" role="img" :aria-label="status(d.uuid).title"></span>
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

    <!-- Many devices: a list to search -->
    <div v-else class="rounded-lg border bg-white shadow-sm">
      <div class="border-b p-3">
        <Input v-model="search" type="search" placeholder="Find a device by name or place" aria-label="Find a device" />
      </div>
      <ul v-if="found.length">
        <li v-for="(d, i) in rows" :key="d.uuid" :class="i && 'border-t'">
          <RouterLink :to="explorer(d.uuid)" class="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-50">
            <i class="fa-solid fa-microchip fa-fw text-slate-400"></i>
            <span class="min-w-0 truncate font-medium">{{ d.name }}</span>
            <span class="size-2 shrink-0 rounded-full" :class="status(d.uuid).dot" :title="status(d.uuid).title" role="img" :aria-label="status(d.uuid).title"></span>
            <span class="ml-auto min-w-0 truncate text-xs text-slate-500">{{ path_label(d.path) }}</span>
          </RouterLink>
        </li>
      </ul>
      <div v-else class="px-4 py-6 text-sm text-slate-500">No device matches.</div>
      <div v-if="found.length > LIST_ROWS" class="border-t px-4 py-2 text-xs text-slate-500">
        Showing {{ LIST_ROWS }} of {{ found.length }}. Search to narrow the list.
      </div>
    </div>
  </section>
</template>

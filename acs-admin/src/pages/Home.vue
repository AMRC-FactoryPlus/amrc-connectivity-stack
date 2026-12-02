<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Home page: this install's addresses, how the edge is doing,
     the active alerts, the user's devices, and every page the user can
     open. Each block shows only when the user can read what it is
     built from (lib/access/home-cards.js), so nobody sees a block that
     would sit empty or loading for ever, and each row is laid out for
     the blocks it holds, so a missing block leaves no gap.
     Someone without the edge cluster view sees their devices first;
     an administrator sees the edge first. -->
<script setup>
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import Copyable from '@components/Copyable.vue'
import HomeDevices from '@components/Home/HomeDevices.vue'
import { useServiceClientStore } from '@/store/serviceClientStore.js'
import { useAccessStore } from '@/store/useAccessStore.js'
import { useAlertStore } from '@/store/useAlertStore.js'
import { useEdgeClusterStore } from '@/store/useEdgeClusterStore.js'
import { useClusterOnlineStore } from '@/store/useClusterOnlineStore.js'
import { home_blocks, home_connections } from '@/lib/access/home-cards.js'
import { ACS_VERSION } from '@/lib/version.js'

dayjs.extend(relativeTime)

const ALERTS_SHOWN = 6

const s = useServiceClientStore()
const access = useAccessStore()
const alerts = useAlertStore()
const online = useClusterOnlineStore()

const blocks = computed(() => home_blocks(access.check))
const connections = computed(() => home_connections(s))

/* The cluster store is made only for someone who may read it: its
 * reads would be refused, and it would wait for ever. */
const clusters_store = shallowRef(null)
const clusters = computed(() => clusters_store.value
  ? clusters_store.value.data.toSorted((a, b) => a.name.localeCompare(b.name))
  : [])
const clusters_ready = computed(() => clusters_store.value?.ready ?? false)
const reporting = computed(() => clusters.value.filter(c => online.state[c.uuid]).length)

/* Grid classes for a row of n blocks, so the row is always full. */
const tiles = computed(() => [blocks.value.clusters, blocks.value.alerts, connections.value.length > 0].filter(Boolean).length)
const tile_cols = computed(() => ({ 1: '', 2: 'sm:grid-cols-2', 3: 'sm:grid-cols-2 xl:grid-cols-3' })[tiles.value] ?? '')
const lists_cols = computed(() => blocks.value.clusters && blocks.value.alerts ? 'lg:grid-cols-2' : '')
const area_cols = computed(() => ({
  1: '', 2: 'md:grid-cols-2', 3: 'md:grid-cols-2 xl:grid-cols-3',
})[blocks.value.areas.length] ?? 'md:grid-cols-2 xl:grid-cols-4')
const devices_first = computed(() => blocks.value.devices && !blocks.value.clusters)

const shown_alerts = computed(() =>
  alerts.alerts.toSorted((a, b) => b.since - a.since).slice(0, ALERTS_SHOWN))

let stop_alerts = null
let tracking = false

function start_blocks (b) {
  if (b.clusters && !clusters_store.value) {
    clusters_store.value = useEdgeClusterStore()
    clusters_store.value.start()
    online.start()
    tracking = true
  }
  if (b.alerts && !stop_alerts) stop_alerts = alerts.watchAlerts(s.client)
}

onMounted(() => {
  /* The ACL may still be loading; start each block once it may show. */
  watch(blocks, start_blocks, { immediate: true })
  watch(clusters, cs => online.track(cs.map(c => c.uuid)), { immediate: true })
})

onBeforeUnmount(() => {
  stop_alerts?.()
  if (tracking) online.stop()
})
</script>

<template>
  <div class="flex flex-col gap-8 px-4 pt-4 lg:px-2 lg:pt-2 max-w-[1400px]">

    <!-- This install -->
    <section class="flex flex-col gap-1">
      <h1 class="text-3xl font-semibold tracking-tight break-all">{{ s.baseUrl || 'Factory+' }}</h1>
      <p class="text-sm text-slate-500">
        Signed in as <span class="font-medium text-slate-700">{{ s.username }}</span>, ACS {{ ACS_VERSION }}
      </p>
    </section>

    <HomeDevices v-if="devices_first" />

    <!-- At a glance, and how to reach this install -->
    <section v-if="tiles" class="grid gap-4" :class="tile_cols">
      <div v-if="blocks.clusters" class="rounded-lg border bg-white p-5 shadow-sm">
        <div class="text-sm text-slate-500">Edge clusters reporting</div>
        <div class="mt-2 flex items-baseline gap-1.5">
          <span class="text-3xl font-semibold tabular-nums">{{ clusters_ready ? reporting : '–' }}</span>
          <span class="text-sm text-slate-500">of {{ clusters_ready ? clusters.length : '–' }}</span>
        </div>
      </div>
      <RouterLink v-if="blocks.alerts" to="/alerts"
          class="rounded-lg border bg-white p-5 shadow-sm transition-colors hover:bg-slate-50">
        <div class="flex items-center justify-between text-sm text-slate-500">
          Active alerts <i class="fa-solid fa-chevron-right text-xs text-slate-400"></i>
        </div>
        <div class="mt-2 text-3xl font-semibold tabular-nums"
            :class="alerts.alerts.length ? 'text-red-600' : 'text-slate-900'">
          {{ alerts.alerts.length }}
        </div>
      </RouterLink>
      <div v-if="connections.length" class="rounded-lg border bg-white py-1.5 shadow-sm"
          :class="tiles === 3 && 'sm:col-span-2 xl:col-span-1'">
        <div v-for="(c, i) in connections" :key="c.key"
            class="flex items-center gap-3 px-4 py-1.5" :class="i && 'border-t'">
          <span class="w-24 shrink-0 text-xs text-slate-500">{{ c.label }}</span>
          <Copyable :text="c.value" class="min-w-0 flex-1">
            <span class="block truncate font-mono text-[13px] text-slate-900">{{ c.value }}</span>
          </Copyable>
        </div>
      </div>
    </section>

    <!-- Alerts and clusters, side by side -->
    <section v-if="blocks.clusters || blocks.alerts" class="grid gap-4" :class="lists_cols">
      <div v-if="blocks.alerts" class="rounded-lg border bg-white shadow-sm">
        <div class="flex items-center justify-between border-b px-4 py-3">
          <h2 class="font-semibold">Active alerts</h2>
          <RouterLink to="/alerts" class="text-sm text-slate-500 hover:text-slate-900">View all</RouterLink>
        </div>
        <ul v-if="shown_alerts.length">
          <li v-for="(a, i) in shown_alerts" :key="a.uuid"
              class="flex items-start gap-3 px-4 py-2.5" :class="i && 'border-t'">
            <i class="fa-solid fa-triangle-exclamation mt-1 text-xs text-red-500"></i>
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm font-medium">{{ a.type }}</div>
              <div class="truncate text-xs text-slate-500">{{ a.device }}</div>
            </div>
            <span class="shrink-0 text-xs text-slate-400" :title="a.since.toLocaleString()">{{ dayjs(a.since).fromNow() }}</span>
          </li>
        </ul>
        <div v-else class="flex items-center gap-2 px-4 py-6 text-sm text-slate-500">
          <i class="fa-solid fa-circle-check text-green-600"></i> No active alerts you can see.
        </div>
      </div>

      <div v-if="blocks.clusters" class="rounded-lg border bg-white shadow-sm">
        <div class="flex items-center justify-between border-b px-4 py-3">
          <h2 class="font-semibold">Edge clusters</h2>
        </div>
        <div v-if="!clusters_ready" class="flex justify-center p-6 text-slate-400" role="status" aria-label="Loading clusters">
          <i class="fa-solid fa-circle-notch animate-spin"></i>
        </div>
        <ul v-else-if="clusters.length" class="max-h-80 overflow-y-auto">
          <li v-for="(c, i) in clusters" :key="c.uuid" :class="i && 'border-t'">
            <RouterLink :to="`/edge-clusters/${c.uuid}`"
                class="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-50">
              <span class="size-2 shrink-0 rounded-full"
                  :class="online.state[c.uuid] == null ? 'bg-slate-200' : online.state[c.uuid] ? 'bg-green-500' : 'bg-slate-400'"></span>
              <span class="min-w-0 flex-1 truncate">{{ c.name }}</span>
              <span class="text-xs text-slate-400">
                {{ online.state[c.uuid] == null ? 'Checking' : online.state[c.uuid] ? 'Reporting' : 'Not reporting' }}
              </span>
            </RouterLink>
          </li>
        </ul>
        <div v-else class="px-4 py-6 text-sm text-slate-500">No edge clusters yet.</div>
      </div>
    </section>

    <HomeDevices v-if="blocks.devices && !devices_first" />

    <!-- Every page the user can open -->
    <section v-if="blocks.areas.length" class="flex flex-col gap-3">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h2 class="text-lg font-semibold tracking-tight">Your pages</h2>
        <p v-if="blocks.reach.can != null && blocks.reach.can < blocks.reach.of" class="text-sm text-slate-500">
          You can open {{ blocks.reach.can }} of {{ blocks.reach.of }} pages.
          <template v-if="blocks.access">
            <RouterLink to="/access-control" class="underline underline-offset-2 hover:text-slate-900">Access Control</RouterLink>
            shows who can open what.
          </template>
          <template v-else>Ask an administrator if you need more.</template>
        </p>
      </div>
      <div class="grid gap-4" :class="area_cols">
        <div v-for="area in blocks.areas" :key="area.key" class="rounded-lg border bg-white shadow-sm">
          <div class="flex items-center gap-2 border-b px-4 py-3 text-sm font-semibold">
            <i :class="`fa-solid fa-${area.icon} fa-fw text-slate-400`"></i>{{ area.title }}
          </div>
          <ul class="p-1.5">
            <li v-for="item in area.items" :key="item.key">
              <RouterLink :to="item.href" class="flex flex-col rounded-md px-2.5 py-2 hover:bg-slate-50">
                <span class="text-sm font-medium">{{ item.title }}</span>
                <span class="text-xs text-slate-500">{{ item.blurb }}</span>
              </RouterLink>
            </li>
          </ul>
        </div>
      </div>
    </section>

    <div v-if="blocks.loading" class="flex justify-center p-10 text-slate-400" role="status" aria-label="Checking your access">
      <i class="fa-solid fa-circle-notch animate-spin"></i>
    </div>
  </div>
</template>

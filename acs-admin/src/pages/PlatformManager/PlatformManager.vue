<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Platform Manager: every edge cluster's k3s and Flux against the
     pin this ACS release sets. It answers, in order, what is stuck and
     why, what happens next and when, and whether the site is ready to
     upgrade ACS. Everything comes from the Cluster Manager. -->
<template>
  <GatewayDepotContainer>
    <div class="flex flex-col gap-6">
      <div v-if="estate" class="-mb-3 flex justify-end text-xs text-slate-500">
        {{ lastReport ? `Last report from an edge cluster ${moment(lastReport).fromNow()}` : 'No edge cluster has reported yet' }}
      </div>

      <div v-if="loading" class="flex flex-col gap-6" aria-busy="true">
        <div class="flex items-center gap-2 text-sm text-slate-500">
          <i class="fa-solid fa-circle-notch fa-spin"></i>Asking the Cluster Manager
        </div>
        <div class="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(300px,1fr))]">
          <Skeleton v-for="n in 3" :key="n" class="h-48"/>
        </div>
        <Skeleton class="h-40"/>
      </div>

      <EmptyState v-else-if="!estate"
          icon="triangle-exclamation"
          title="Can't reach the Cluster Manager"
          description="The Platform Manager comes from the Cluster Manager. This page tries again every 15 seconds."/>

      <template v-else>
        <p v-if="failed" class="flex items-center gap-2 rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-600">
          <i class="fa-solid fa-plug-circle-xmark text-slate-400"></i>
          The Cluster Manager stopped answering, so this page shows what it said last. It tries again every 15 seconds.
        </p>

        <div class="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(300px,1fr))]">
          <Card class="flex flex-col gap-2.5 p-5">
            <h4 class="text-sm font-medium text-slate-500">Current pin</h4>
            <div class="flex flex-wrap gap-x-5 gap-y-1 text-xl font-semibold">
              <span>k3s {{ short(estate.pin?.k3s) ?? '-' }}</span>
              <span>Flux {{ short(estate.pin?.flux) ?? '-' }}</span>
            </div>
            <p class="text-sm text-slate-500">
              Pinned by ACS {{ estate.pin?.release ?? estate.release?.running ?? 'this release' }}.
              Central ACS moves every edge cluster to this pair, one step at a time.
            </p>
            <p class="mt-auto text-sm font-medium">{{ pinCount }}</p>
          </Card>
          <ReleaseCheck :release="estate.release" @show="showFilter"/>
          <CentralCluster :central="estate.central"/>
        </div>

        <EmptyState v-if="!estate.clusters.length"
            icon="circle-nodes"
            title="No edge clusters to show"
            description="Edge clusters appear here once they report to central ACS, if you have Manage clusters or Manage edge cluster platform on them."/>

        <template v-else>
          <section class="flex flex-col gap-2" aria-labelledby="pm-attention">
            <div class="flex flex-wrap items-baseline gap-2">
              <h2 id="pm-attention" class="text-base font-semibold">Needs attention</h2>
              <Badge variant="secondary" class="tabular-nums">{{ attention.length }}</Badge>
              <span v-if="attention.length" class="text-sm text-slate-500">Blocked first, then anything waiting for you.</span>
            </div>
            <div v-if="!attention.length" class="flex items-center gap-2 rounded-md border border-slate-200 px-4 py-3 text-sm">
              <i class="fa-solid fa-circle-check text-green-600" aria-hidden="true"></i>
              Nothing needs attention. Every cluster is on the pin, stepping by itself or reported only.
            </div>
            <ul v-else class="rounded-md border border-slate-200">
              <li v-for="(a, i) in attention" :key="a.uuid"
                  class="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3.5"
                  :class="i < attention.length - 1 ? 'border-b border-slate-200' : ''">
                <div class="w-52 shrink-0"><PlatformStatus :view="a.view"/></div>
                <div class="w-44 shrink-0 text-sm">
                  <RouterLink :to="clusterLink(a.uuid)" class="font-medium underline underline-offset-2 break-words">{{ a.name }}</RouterLink>
                  <div class="text-slate-500">{{ a.meta }}</div>
                </div>
                <div class="min-w-0 flex-1 basis-80 text-sm">
                  <div>{{ a.text }}</div>
                  <div v-if="a.error" class="font-mono text-xs text-slate-500 [overflow-wrap:anywhere]">{{ a.error }}</div>
                  <div v-if="a.todo" class="text-slate-500">{{ a.todo }}</div>
                </div>
                <div class="shrink-0">
                  <Button v-if="a.action === 'approve'" size="sm" :disabled="busy === a.uuid" @click="approve(a)">
                    <i v-if="busy === a.uuid" class="fa-solid fa-circle-notch animate-spin mr-2"></i>Approve step
                  </Button>
                  <Button v-else-if="a.action === 'resume'" variant="outline" size="sm" @click="resume(a)">Resume</Button>
                  <Button v-else-if="a.action === 'depot'" variant="outline" size="sm" as-child>
                    <RouterLink to="/gateway-depot">Open Gateway Depot</RouterLink>
                  </Button>
                  <Button v-else-if="a.action === 'guide'" variant="outline" size="sm" as-child>
                    <a :href="FLOOR_GUIDE" target="_blank" rel="noopener">Read the guide</a>
                  </Button>
                  <Button v-else variant="outline" size="sm" as-child>
                    <RouterLink :to="clusterLink(a.uuid)">Open cluster</RouterLink>
                  </Button>
                </div>
              </li>
            </ul>
          </section>

          <section ref="table" class="flex flex-col gap-2" aria-label="All edge clusters">
            <DataTable :data="shown" :columns="clusterColumns" :filters="[]" :default-sort="[]"
                empty="No clusters match." @row-click="row => router.push(clusterLink(row.original.uuid))">
              <template #toolbar-left>
                <Tabs v-model="filter">
                  <TabsList class="h-auto flex-wrap" aria-label="Filter clusters">
                    <TabsTrigger v-for="f in FILTERS" :key="f.key" :value="f.key">{{ f.label }} {{ tally[f.key] }}</TabsTrigger>
                  </TabsList>
                </Tabs>
              </template>
              <template #toolbar-right>
                <div class="w-64">
                  <Input v-model="search" placeholder="Search clusters..." aria-label="Search clusters"/>
                </div>
              </template>
            </DataTable>
          </section>
        </template>
      </template>
    </div>
    <ResumeDialog ref="resumeDialog"/>
  </GatewayDepotContainer>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useNow } from '@vueuse/core'
import moment from 'moment'

import EmptyState from '@components/EmptyState.vue'
import GatewayDepotContainer from '@components/Containers/GatewayDepotContainer.vue'
import DataTable from '@components/ui/data-table/DataTable.vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import CentralCluster from '@components/PlatformManager/CentralCluster.vue'
import PlatformStatus from '@components/PlatformManager/PlatformStatus.vue'
import ReleaseCheck from '@components/PlatformManager/ReleaseCheck.vue'
import ResumeDialog from '@components/PlatformManager/ResumeDialog.vue'
import { usePlatformActions } from '@/composables/usePlatformActions.js'
import { usePlatformStore } from '@store/usePlatformStore.js'
import { useEdgeClusterStore } from '@store/useEdgeClusterStore.js'
import {
  FLOOR_GUIDE, attention_list, counts, estate_rows, last_report, resume_text, short,
} from '@/lib/platform-manager/model.js'
import { clusterColumns } from './clusterColumns.ts'

/* How often we ask again while the page is open. */
const POLL = 15000
const WATCHER = 'platform-manager-page'

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'attention', label: 'Needs attention' },
  { key: 'progress', label: 'In progress' },
  { key: 'on-pin', label: 'On pin' },
  { key: 'reported', label: 'Reported only' },
]

const router = useRouter()
const store = usePlatformStore()
const clusters = useEdgeClusterStore()
const now = useNow({ interval: 30000 })
const actions = usePlatformActions(() => store.load())

const filter = ref('all')
const search = ref('')
const busy = ref(null)
const table = ref(null)
const resumeDialog = ref(null)

const estate = computed(() => store.estate)
const loading = computed(() => store.loading)
const failed = computed(() => store.failed)

/* The Cluster Manager gives UUIDs. Names come from the cluster list
 * where it has them. */
const names = computed(() => new Map((clusters.data ?? []).map(c => [c.uuid, c.name])))
const rows = computed(() => estate_rows(estate.value?.clusters, names.value, now.value))
const attention = computed(() => attention_list(estate.value?.clusters, names.value, now.value))
const tally = computed(() => counts(rows.value))
const lastReport = computed(() => last_report(estate.value?.clusters))

const pinCount = computed(() => {
  const n = rows.value.filter(r => r.status === 'on-pin').length
  const total = rows.value.length
  return `${n} of ${total} edge cluster${total === 1 ? '' : 's'} ${n === 1 ? 'is' : 'are'} on the pin`
})

const shown = computed(() => {
  const q = search.value.trim().toLowerCase()
  return rows.value.filter(r =>
    (filter.value === 'all' || r.group === filter.value)
    && (!q || r.name.toLowerCase().includes(q)))
})

const clusterLink = uuid => ({ name: 'Cluster', params: { clusteruuid: uuid }, query: { tab: 'platform' } })

async function showFilter (key) {
  filter.value = key
  await nextTick()
  table.value?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
}

async function approve (a) {
  const step = a.cluster.state?.step
  if (!step) return
  busy.value = a.uuid
  await actions.approve({ uuid: a.uuid, name: a.name }, step)
  busy.value = null
}

function resume (a) {
  const c = a.cluster
  resumeDialog.value.open({ uuid: a.uuid, name: a.name },
    resume_text({ state: c.state, settings: c.settings, hosts: c.hosts }),
    () => actions.resume({ uuid: a.uuid, name: a.name }))
}

onMounted(() => store.watch(WATCHER, POLL))
onUnmounted(() => store.unwatch(WATCHER))
</script>

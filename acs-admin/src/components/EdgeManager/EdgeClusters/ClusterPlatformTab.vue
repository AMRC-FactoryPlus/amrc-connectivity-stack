<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Platform tab of an edge cluster: where it is against the pin,
     the path there, what each node is doing, and the steps so far.
     Approve, Hold and Resume are emitted for the page to handle, and
     show only to people who may manage the cluster's platform. -->
<template>
  <div class="flex flex-col gap-6">
    <div v-if="!platform && !failed" class="flex items-center gap-2 text-sm text-slate-500">
      <i class="fa-solid fa-circle-notch fa-spin"></i>Asking the Cluster Manager
    </div>
    <EmptyState v-else-if="!platform"
        icon="triangle-exclamation"
        title="Can't reach the Cluster Manager"
        description="This cluster's platform comes from the Cluster Manager. The tab tries again every 10 seconds."/>
    <template v-else>
      <p v-if="failed" class="flex items-center gap-2 rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-600">
        <i class="fa-solid fa-plug-circle-xmark text-slate-400"></i>
        The Cluster Manager stopped answering, so this shows what it said last.
      </p>

      <Card class="flex flex-col gap-3 p-5" aria-label="Platform status">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="flex min-w-0 flex-1 basis-80 flex-col gap-1.5">
            <PlatformStatus :view="view"/>
            <div class="text-lg font-semibold">{{ card.headline }}</div>
            <div v-if="card.quote" class="text-sm"><span class="text-slate-500">Reason:</span> {{ card.quote }}</div>
            <div class="text-sm text-slate-500">{{ card.detail }}</div>
          </div>
          <div v-if="card.actions.length" class="flex shrink-0 gap-2">
            <Button v-if="card.actions.includes('approve')" size="sm" class="gap-1.5" :disabled="approving" @click="$emit('approve')">
              <i class="fa-solid" :class="approving ? 'fa-circle-notch animate-spin' : 'fa-check'"></i>Approve step
            </Button>
            <Button v-if="card.actions.includes('resume')" size="sm" class="gap-1.5" @click="$emit('resume')">
              <i class="fa-solid fa-play"></i>Resume
            </Button>
            <Button v-if="card.actions.includes('hold')" variant="outline" size="sm" class="gap-1.5" @click="$emit('hold')">
              <i class="fa-solid fa-pause"></i>Hold
            </Button>
          </div>
        </div>
        <pre v-if="card.error" class="whitespace-pre-wrap rounded-md bg-slate-50 p-3 font-mono text-xs text-slate-800 [overflow-wrap:anywhere]">{{ card.error }}</pre>
        <div v-if="card.todo" class="flex flex-wrap items-start gap-x-4 gap-y-2 rounded-md border border-slate-200 p-3 text-sm">
          <span class="font-medium">What to do</span>
          <span class="min-w-0 flex-1 basis-64">{{ card.todo }}</span>
          <Button v-if="view.key === 'blocked' && state.reason === 'node-not-ready'" variant="outline" size="xs" @click="$emit('open-hosts')">Open the Hosts tab</Button>
          <Button v-else-if="view.key === 'below-floor'" size="xs" class="gap-1.5" as-child>
            <a :href="FLOOR_GUIDE" target="_blank" rel="noopener">Read the guide<i class="fa-solid fa-arrow-up-right-from-square"></i></a>
          </Button>
          <Button v-else-if="view.key === 'reinstall'" size="xs" class="gap-1.5" as-child>
            <RouterLink to="/gateway-depot"><i class="fa-solid fa-warehouse"></i>Open Gateway Depot</RouterLink>
          </Button>
        </div>
      </Card>

      <section v-if="path.length" class="flex flex-col gap-2" aria-labelledby="platform-path">
        <div class="flex flex-wrap items-baseline gap-x-3">
          <h3 id="platform-path" class="text-base font-semibold">Path to the pin</h3>
          <span class="text-sm text-slate-500">{{ pathSummary }}</span>
        </div>
        <div class="rounded-md border border-slate-200"><PinPath :items="path"/></div>
      </section>

      <section class="flex flex-col gap-2" aria-labelledby="platform-nodes">
        <h3 id="platform-nodes" class="text-base font-semibold">Nodes</h3>
        <DataTable :data="nodes" :columns="nodeColumns" :filters="[]" :default-sort="[{ id: 'hostname', desc: false }]" empty="No hosts reported."/>
      </section>

      <section v-if="history.length" class="flex flex-col gap-2" aria-labelledby="platform-history">
        <h3 id="platform-history" class="text-base font-semibold">Step history</h3>
        <div class="rounded-md border border-slate-200">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Started</TableHead>
                <TableHead>Step</TableHead>
                <TableHead>Result</TableHead>
                <TableHead>Took</TableHead>
                <TableHead>Started by</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="(h, i) in history" :key="`${h.id}-${i}`">
                <TableCell class="whitespace-nowrap">{{ h.started }}</TableCell>
                <TableCell class="whitespace-nowrap">{{ h.step }}</TableCell>
                <TableCell><PlatformStatus :view="RESULT[h.result]"/></TableCell>
                <TableCell class="whitespace-nowrap" :class="h.result === 'running' ? 'text-slate-500' : ''">{{ h.took ?? '-' }}</TableCell>
                <TableCell>{{ h.by }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </section>
    </template>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useNow } from '@vueuse/core'

import EmptyState from '@components/EmptyState.vue'
import DataTable from '@components/ui/data-table/DataTable.vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import PlatformStatus from '@components/PlatformManager/PlatformStatus.vue'
import PinPath from '@components/PlatformManager/PinPath.vue'
import { platformHostColumns } from '@/pages/EdgeManager/EdgeClusters/hostColumns.ts'
import {
  FLOOR_GUIDE, card_view, history_rows, node_rows, path_summary, path_view, short, status_view, when,
} from '@/lib/platform-manager/model.js'

const props = defineProps({
  platform: { type: Object, default: null },
  failed: { type: Boolean, default: false },
  hosts: { type: Array, default: () => [] },
  approving: { type: Boolean, default: false },
})
defineEmits(['approve', 'hold', 'resume', 'open-hosts'])

const RESULT = {
  running: { label: 'Running', icon: 'circle-notch', colour: 'text-slate-700', spin: true },
  done: { label: 'Done', icon: 'circle-check', colour: 'text-green-600' },
  failed: { label: 'Failed', icon: 'triangle-exclamation', colour: 'text-red-500' },
}

const now = useNow({ interval: 30000 })

const state = computed(() => props.platform?.state ?? null)
const settings = computed(() => props.platform?.settings ?? {})
const view = computed(() => status_view(state.value))
const card = computed(() => card_view({
  state: state.value, settings: settings.value, hosts: props.hosts,
  manage: props.platform?.manage === true, now: now.value,
}))
const path = computed(() => path_view(state.value, { settings: settings.value, hosts: props.hosts, now: now.value }))
const pathSummary = computed(() => path_summary(state.value, path.value))
const nodes = computed(() => node_rows(props.hosts, state.value))
const history = computed(() => history_rows(state.value, { settings: settings.value, now: now.value }))

/* The pull test is for the next k3s step, or the one under way. */
const target = computed(() => {
  const s = state.value
  if (s?.pull?.version) return short(s.pull.version)
  return s?.step?.kind === 'k3s' ? short(s.step.to) : null
})
const nodeColumns = computed(() => platformHostColumns(target.value, t => when(t, now.value)))
</script>

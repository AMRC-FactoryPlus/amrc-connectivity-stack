<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Every edge cluster's k3s: what it runs, this release's version, and
     where the Cluster Manager has got to with upgrading it. Choosing a
     cluster opens its page, where its settings are. -->
<template>
  <GatewayDepotContainer>
    <div v-if="rows === null" class="flex items-center gap-2 text-sm text-gray-500">
      <i class="fa-solid fa-circle-notch fa-spin"></i>Asking the Cluster Manager
    </div>
    <EmptyState v-else-if="failed"
        icon="triangle-exclamation"
        title="Can't reach the Cluster Manager"
        description="The estate view comes from the Cluster Manager. Try again in a minute."/>
    <EmptyState v-else-if="!rows.length"
        icon="circle-nodes"
        title="No edge clusters to show"
        description="Edge clusters appear here once they report their hosts, if you have Manage clusters or Manage edge cluster platform on them."/>
    <template v-else>
      <p class="mb-4 max-w-3xl text-sm text-gray-600">
        This release moves edge clusters to k3s <span class="font-mono">{{ pin ?? '-' }}</span>, one minor version at a time.
        {{ summary }}
        A cluster's own page is where you turn upgrades on, hold them, or set its ring and maintenance window.
      </p>
      <DataTable :data="rows" :columns="platformColumns" :filters="[]" :default-sort="[{ id: 'name', desc: false }]" @row-click="row => open(row.original.uuid)"/>
    </template>
  </GatewayDepotContainer>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'

import EmptyState from '@components/EmptyState.vue'
import DataTable from '@components/ui/data-table/DataTable.vue'
import GatewayDepotContainer from '@components/Containers/GatewayDepotContainer.vue'
import { useServiceClientStore } from '@store/serviceClientStore.js'
import { useEdgeClusterStore } from '@store/useEdgeClusterStore.js'
import { serviceClientReady } from '@store/useServiceClientReady.js'
import { list_platform, row_of } from '@/lib/edge-platform.js'
import { platformColumns } from './platformColumns.ts'

/* How often we ask again while the page is open. */
const POLL = 15000

const router = useRouter()
const clusters = useEdgeClusterStore()
const estate = ref(null)
const failed = ref(false)
let timer = null

const names = computed(() => new Map((clusters.data ?? []).map(c => [c.uuid, c.name])))
const rows = computed(() => estate.value && estate.value.map(c => row_of(c, names.value)))
const pin = computed(() => estate.value?.map(c => c.state?.k3s?.pin).find(p => p) ?? null)

const summary = computed(() => {
  const r = rows.value ?? []
  const following = r.filter(x => x.follow).length
  const done = r.filter(x => x.state === 'done').length
  const stuck = r.filter(x => x.tone === 'bad').length
  const parts = [`${following} of ${r.length} cluster${r.length === 1 ? '' : 's'} follow the release, and ${done} ${done === 1 ? 'is' : 'are'} up to date.`]
  if (stuck) parts.push(`${stuck} need${stuck === 1 ? 's' : ''} attention.`)
  return parts.join(' ')
})

const open = uuid => router.push({ name: 'Cluster', params: { clusteruuid: uuid } })

async function load () {
  await serviceClientReady()
  const list = await list_platform(useServiceClientStore().client)
  failed.value = list === null
  estate.value = list ?? []
}

function poll () {
  timer = setTimeout(async () => {
    await load()
    poll()
  }, POLL)
}

onMounted(async () => {
  await load()
  poll()
})
onUnmounted(() => clearTimeout(timer))
</script>

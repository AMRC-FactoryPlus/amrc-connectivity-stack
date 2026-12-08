<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Data Explorer: the Hierarchy view of devices
     (/data-explorer/hierarchy), the Datasets view, a list of every
     dataset (/data-explorer/datasets), or the Timeline view of
     equipment and runs (/data-explorer/timeline). -->
<template>
  <div class="flex flex-col gap-4">
    <div v-if="ds.error" class="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">
      <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ ds.error }}
    </div>

    <TreeView v-if="view === 'tree'">
      <template #actions><ViewActions v-model:view="view"/></template>
    </TreeView>
    <ListView v-else-if="view === 'list'">
      <template #actions><ViewActions v-model:view="view"/></template>
    </ListView>
    <TimelineView v-else>
      <template #actions><ViewActions v-model:view="view"/></template>
    </TimelineView>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useDatasetsStore } from '@store/useDatasetsStore.js'
import TreeView from './TreeView.vue'
import ListView from './ListView.vue'
import TimelineView from './TimelineView.vue'
import ViewActions from './ViewActions.vue'

const ds = useDatasetsStore()
const route = useRoute()
const router = useRouter()

// Each view's address. The tab switch keeps the query, as ?select= does.
const PATHS = { tree: '/data-explorer/hierarchy', list: '/data-explorer/datasets', timeline: '/data-explorer/timeline' }
const view = computed({
  get: () => Object.keys(PATHS).find(v => PATHS[v] === route.path) ?? 'tree',
  set: v => router.replace({ path: PATHS[v] ?? PATHS.tree, query: route.query }),
})

onMounted(() => ds.start())
onUnmounted(() => ds.stop())
</script>

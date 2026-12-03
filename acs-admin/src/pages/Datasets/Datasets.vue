<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Data Explorer: the Hierarchy view of devices (default) or the
     Datasets view, a timeline of equipment and runs. The view is kept in
     the URL (?view=timeline) so it survives a reload and the back
     button. The old ?view=list opens the Datasets view. -->
<template>
  <div class="flex flex-col gap-4">
    <div v-if="ds.error" class="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">
      <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ ds.error }}
    </div>

    <TreeView v-if="view === 'tree'">
      <template #actions><ViewActions v-model:view="view"/></template>
    </TreeView>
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
import TimelineView from './TimelineView.vue'
import ViewActions from './ViewActions.vue'

const ds = useDatasetsStore()
const route = useRoute()
const router = useRouter()

const VIEWS = ['tree', 'timeline']
const view = computed({
  get: () => route.query.view === 'list' ? 'timeline' : VIEWS.includes(route.query.view) ? route.query.view : 'tree',
  set: v => router.replace({ query: { ...route.query, view: v === 'tree' || !VIEWS.includes(v) ? undefined : v } }),
})

onMounted(() => ds.start())
onUnmounted(() => ds.stop())
</script>

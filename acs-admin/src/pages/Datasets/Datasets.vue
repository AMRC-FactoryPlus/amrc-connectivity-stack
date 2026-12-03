<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Datasets page: the tree of devices (default), the timeline of
     equipment and runs, or a list of every dataset. The view is kept in
     the URL (?view=timeline, ?view=list) so it survives a reload and
     the back button. -->
<template>
  <div class="flex flex-col gap-4">
    <div v-if="ds.error" class="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">
      <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ ds.error }}
    </div>

    <TreeView v-if="view === 'tree'">
      <template #actions><ViewActions v-model:view="view"/></template>
    </TreeView>
    <TimelineView v-else-if="view === 'timeline'">
      <template #actions><ViewActions v-model:view="view"/></template>
    </TimelineView>
    <ListView v-else>
      <template #actions><ViewActions v-model:view="view"/></template>
    </ListView>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useDatasetsStore } from '@store/useDatasetsStore.js'
import TreeView from './TreeView.vue'
import TimelineView from './TimelineView.vue'
import ListView from './ListView.vue'
import ViewActions from './ViewActions.vue'

const ds = useDatasetsStore()
const route = useRoute()
const router = useRouter()

const VIEWS = ['tree', 'timeline', 'list']
const view = computed({
  get: () => VIEWS.includes(route.query.view) ? route.query.view : 'tree',
  set: v => router.replace({ query: { ...route.query, view: v === 'tree' || !VIEWS.includes(v) ? undefined : v } }),
})

onMounted(() => ds.start())
onUnmounted(() => ds.stop())
</script>

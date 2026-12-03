<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Data view of the metrics pinned in the Tree view: the Data tab,
     fed by the tree's pins instead of a dataset. It reads each pinned
     device directly, as the tree's lanes do, and has no window of its
     own, so it starts on the last day and keeps up with now. -->
<template>
  <div class="flex min-w-0 flex-col">
    <div class="sticky top-0 z-10 flex flex-col gap-3 border-b border-slate-200 bg-white px-4 py-4">
      <nav class="flex min-w-0 items-center gap-2 text-sm text-slate-500" aria-label="Breadcrumb">
        <RouterLink to="/datasets" class="whitespace-nowrap hover:text-slate-900">
          <i class="fa-solid fa-database mr-1 text-xs"></i>Datasets
        </RouterLink>
        <i class="fa-solid fa-chevron-right text-[9px]"></i>
        <span class="truncate text-slate-900">Pinned metrics</span>
      </nav>
      <h1 class="text-2xl font-semibold leading-[30px] tracking-tight text-gray-900">Pinned metrics</h1>
    </div>

    <div class="flex flex-col gap-4 p-4">
      <div v-if="!devices.length" class="rounded-md border border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
        <i class="fa-solid fa-thumbtack mb-2 block text-slate-400"></i>
        Nothing is pinned. Pin metrics in the Datasets Tree view to chart them here.
        <div class="mt-3">
          <Button variant="outline" size="sm" as-child><RouterLink to="/datasets">Open the Tree view</RouterLink></Button>
        </div>
      </div>
      <DataTab v-else :record="record" :resolved="resolved"/>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted } from 'vue'
import { Button } from '@/components/ui/button'
import { useDatasetsStore } from '@store/useDatasetsStore.js'
import { split_key } from '@/lib/datasets/series.js'
import { TREE_PINS } from '@/lib/datasets/tree.js'
import { usePins } from '@/components/Datasets/page/usePins.js'
import DataTab from '@/components/Datasets/page/DataTab.vue'

const ds = useDatasetsStore()
const pins = usePins(TREE_PINS)

// The devices of the pins, kept while the page is open so that
// unpinning a device's last metric does not take it off the picker.
const seen = new Set()
const devices = computed(() => {
  for (const k of pins.keys.value) seen.add(split_key(k).device)
  return [...seen]
})

// A record with no UUID: the Data tab reads the devices, not a dataset.
const record = { uuid: null, pins: TREE_PINS, structure: true, title: 'Pinned in the Tree view' }
const resolved = computed(() => ({ devices: devices.value, unknown: [] }))

onMounted(() => ds.start())
onUnmounted(() => ds.stop())
</script>

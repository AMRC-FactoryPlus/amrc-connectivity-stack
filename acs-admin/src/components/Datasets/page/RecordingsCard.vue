<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Recordings on a piece of equipment: every run recorded on it,
     newest first. Hidden when there are none. -->
<template>
  <Card v-if="runs.length" class="flex flex-col gap-3 p-4">
    <span class="font-semibold">Recordings <span class="font-normal text-slate-500">{{ runs.length }}</span></span>

    <div class="flex flex-col">
      <RouterLink v-for="r in shown" :key="r.uuid" :to="`/data-explorer/datasets/${r.uuid}`"
                  class="grid grid-cols-1 gap-x-3 gap-y-0.5 rounded border-b border-slate-100 px-2 py-2 text-sm hover:bg-slate-50 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_minmax(0,0.8fr)_auto]">
        <span class="truncate font-medium" :title="ds.name(r.uuid)">
          {{ ds.name(r.uuid) }}
          <span v-if="r.reference" class="ml-1 rounded border border-slate-200 px-1 text-[10px] font-normal text-slate-500">{{ r.reference }}</span>
        </span>
        <span class="text-slate-700">
          {{ fmt_window(r.from, r.to) }}
          <span v-for="t in r.tags" :key="t" class="text-xs text-slate-500"> #{{ t }}</span>
        </span>
        <span class="truncate text-slate-700"><i class="fa-solid fa-user mr-1 text-xs text-slate-400"></i>{{ r.run?.operator ?? r.created_by ?? 'Unknown' }}</span>
        <span><StatusPill :record="r"/></span>
      </RouterLink>
      <Button v-if="runs.length > limit" variant="link" size="sm" class="self-start px-0" @click="limit = Infinity">
        Show all {{ runs.length }} recordings
      </Button>
    </div>
  </Card>
</template>

<script setup>
import { ref, computed } from 'vue'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { useDatasetsStore } from '@store/useDatasetsStore.js'
import { fmt_window } from '@/lib/datasets/model.js'
import StatusPill from '../StatusPill.vue'

const props = defineProps({ record: { type: Object, required: true } })

const ds = useDatasetsStore()
const limit = ref(8)

const runs = computed(() => ds.runsByEquipment[props.record.uuid] ?? [])
const shown = computed(() => runs.value.slice(0, limit.value))
</script>

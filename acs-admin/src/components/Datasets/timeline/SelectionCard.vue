<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The card beside a timeline selection: the window, how many devices
     and metrics, any gaps in the data (at Hours zoom), and Make
     dataset, which opens the builder pre-filled.
     There is no CSV button: a CSV needs a saved dataset. -->
<template>
  <div data-no-drag role="dialog" aria-label="Selection"
       class="flex w-[300px] cursor-default flex-col rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-950 dark:text-slate-50 shadow-md">
    <div class="flex items-start gap-2 border-b border-slate-100 dark:border-slate-800 py-3 pl-3.5 pr-3">
      <div class="min-w-0 flex-1">
        <div class="text-sm font-semibold leading-5">
          {{ fmt_time(from, now) }} <span class="font-normal text-slate-400 dark:text-slate-500">to</span> {{ fmt_time(to, now) }}
        </div>
        <div class="text-xs text-slate-500 dark:text-slate-400">
          {{ fmt_duration(to - from) }} · {{ summary.count }} {{ summary.count === 1 ? 'device' : 'devices' }}<template v-if="summary.metrics != null"> · {{ metric_count(summary.metrics) }}</template>
        </div>
      </div>
      <Button variant="ghost" size="plain" class="-mr-1 -mt-0.5 h-6 px-1.5" title="Clear selection" @click="emit('close')">
        <i class="fa-solid fa-xmark text-[11px] text-slate-500 dark:text-slate-400"></i>
        <span class="sr-only">Clear selection</span>
      </Button>
    </div>
    <div class="flex flex-col gap-1 px-3.5 py-2">
      <div v-for="d in summary.shown" :key="d.uuid"
           class="flex items-center gap-2 overflow-hidden whitespace-nowrap text-[13px] text-slate-700 dark:text-slate-200">
        <i class="fa-solid fa-microchip fa-fw text-[11px] text-slate-500 dark:text-slate-400"></i>
        <span class="truncate" :title="d.name">{{ d.name }}</span>
      </div>
      <div v-if="summary.more" class="pl-6 text-xs text-slate-500 dark:text-slate-400">and {{ summary.more }} more</div>
      <div v-if="gapLine" class="mt-0.5 flex items-center gap-1.5 text-xs" :class="gapLine.cls">
        <span class="size-1.5 shrink-0 rounded-full" :class="gapLine.dot"></span>{{ gapLine.text }}
      </div>
      <div v-if="to > now" class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
        <i class="fa-solid fa-clock text-[10px]"></i> Ends in the future. It fills in as data arrives.
      </div>
    </div>
    <div v-if="may.create" class="flex gap-1.5 rounded-b-md border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 px-3 py-2.5">
      <Button size="sm" class="flex-1" :disabled="!summary.count" @click="emit('make')">
        <i class="fa-solid fa-plus mr-1.5"></i>Make dataset
      </Button>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { fmt_time, fmt_duration } from '@/lib/datasets/model.js'
import { metric_count } from '@/lib/datasets/timeline.js'
import { selection_gap_line } from '@/lib/datasets/gaps.js'
import { useAccessStore } from '@store/useAccessStore.js'
import { dataset_access } from '@/lib/datasets/access.js'

/* Hide what the user's ACL can't do. */
const access = useAccessStore()
const may = computed(() => dataset_access(access.check))

const props = defineProps({
  from: { type: Number, required: true },
  to: { type: Number, required: true },
  // selection_summary() result.
  summary: { type: Object, required: true },
  now: { type: Number, required: true },
  // Gaps in the window, or null when not known (zooms other than Hours).
  gaps: { type: Number, default: null },
})
const gapLine = computed(() => props.gaps == null ? null : selection_gap_line(props.gaps))
const emit = defineEmits(['close', 'make'])
</script>

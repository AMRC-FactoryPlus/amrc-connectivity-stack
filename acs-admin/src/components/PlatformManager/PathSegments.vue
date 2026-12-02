<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- One small segment per step on the path to the pin, as segments()
     in lib/platform-manager/model.js makes them, then a few words. -->
<template>
  <span class="inline-flex items-center gap-2">
    <span v-if="segments.length" class="inline-flex shrink-0 gap-[3px]" role="img" :aria-label="summary">
      <i v-for="(s, i) in segments" :key="i" class="inline-block h-1.5 w-3.5 rounded-sm" :class="CLASSES[s]"></i>
    </span>
    <span class="text-slate-500">{{ text }}</span>
  </span>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  segments: { type: Array, default: () => [] },
  text: { type: String, default: '' },
})

const CLASSES = {
  done: 'bg-slate-900',
  current: 'bg-white ring-2 ring-inset ring-slate-900',
  blocked: 'bg-red-500',
  pending: 'bg-slate-200',
}

const summary = computed(() => {
  const done = props.segments.filter(s => s === 'done').length
  return `${done} of ${props.segments.length} steps done`
})
</script>

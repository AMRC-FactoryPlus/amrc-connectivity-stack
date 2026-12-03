<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The path to the pin as a horizontal stepper, one marker per step,
     from path_view() in lib/platform-manager/model.js. -->
<template>
  <ol class="flex overflow-x-auto px-4 pt-4 pb-3">
    <li v-for="(item, i) in items" :key="i" class="min-w-[8.5rem] flex-1">
      <div class="flex items-center">
        <span class="flex size-6 shrink-0 items-center justify-center rounded-full text-[0.65rem]" :class="MARKS[item.mark]?.class">
          <i v-if="MARKS[item.mark]?.icon" class="fa-solid" :class="[`fa-${MARKS[item.mark].icon}`, item.mark === 'running' ? 'fa-spin motion-reduce:animate-none' : '']" aria-hidden="true"></i>
        </span>
        <span v-if="i < items.length - 1" class="mx-2 h-0.5 flex-1" :class="item.mark === 'done' && items[i + 1].mark === 'done' ? 'bg-slate-900' : 'bg-slate-200'"></span>
      </div>
      <div class="mt-2 pr-3 text-sm font-medium text-slate-900">{{ item.label }}</div>
      <div class="pr-3 text-xs" :class="item.mark === 'running' || item.mark === 'blocked' ? 'text-slate-900' : 'text-slate-500'">
        <span class="sr-only">{{ MARKS[item.mark]?.name }}. </span>{{ item.sub }}
      </div>
    </li>
  </ol>
</template>

<script setup>
defineProps({
  items: { type: Array, required: true },
})

const MARKS = {
  done: { class: 'bg-slate-900 text-white', icon: 'check', name: 'Done' },
  running: { class: 'bg-white text-slate-900 ring-2 ring-slate-900', icon: 'circle-notch', name: 'Running' },
  waiting: { class: 'bg-white text-amber-600 ring-2 ring-amber-500', icon: 'clock', name: 'Waiting' },
  blocked: { class: 'bg-red-500 text-white', icon: 'exclamation', name: 'Blocked' },
  held: { class: 'bg-white text-slate-600 ring-2 ring-slate-400', icon: 'pause', name: 'Held' },
  pending: { class: 'bg-white ring-2 ring-slate-200', icon: null, name: 'Not started' },
}
</script>

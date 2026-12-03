<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The stream beside the table: each update i3X sends, newest first,
     with the values it changed. With a device picked, it shows only
     that device, and its current values above. -->
<template>
  <aside aria-label="Live stream" class="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-white dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100">
    <div class="flex flex-col gap-2.5 border-b px-4 py-3 dark:border-slate-800">
      <h3 class="text-base font-semibold">Live stream</h3>
      <div v-if="device" class="flex flex-wrap items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
        <span class="inline-flex h-7 items-center gap-1 rounded-full bg-slate-900 pl-3 pr-1 font-semibold text-white dark:bg-slate-700">
          {{ device.name }}
          <button type="button" class="inline-flex size-5 items-center justify-center rounded-full text-slate-300 hover:bg-slate-700"
              aria-label="Show all devices" @click="$emit('select', null)">
            <i class="fa-solid fa-xmark text-[10px]" aria-hidden="true"></i>
          </button>
        </span>
        <RouterLink :to="device.explorer" class="ml-auto text-xs font-medium text-slate-700 underline dark:text-slate-300">
          Open in Explorer
        </RouterLink>
      </div>
    </div>

    <div v-if="device" class="max-h-64 overflow-y-auto border-b bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/50">
      <h4 class="mb-2 text-xs font-semibold text-slate-500 dark:text-slate-400">Current values</h4>
      <dl v-if="points.length" class="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 text-xs">
        <template v-for="p in points" :key="p.id">
          <dt class="truncate font-mono text-slate-700 dark:text-slate-300" :title="p.name">{{ p.name }}</dt>
          <dd class="text-right font-mono font-medium" :class="p.quality === 'Bad' ? 'text-red-700 dark:text-red-400' : ''">{{ p.value }}</dd>
        </template>
      </dl>
      <p v-else class="text-xs text-slate-500">No values yet.</p>
    </div>

    <ol class="min-h-0 flex-1 overflow-y-auto">
      <li v-for="e in events" :key="e.key" class="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2.5 border-b border-slate-100 px-4 py-2 dark:border-slate-800"
          :class="{ arrived: e.fresh }">
        <time class="pt-px font-mono text-xs text-slate-500 dark:text-slate-400">{{ e.time }}</time>
        <div class="min-w-0">
          <div class="truncate text-sm font-semibold">{{ e.device }}</div>
          <div v-for="p in e.points" :key="p.id" class="flex justify-between gap-3 font-mono text-xs">
            <span class="truncate text-slate-600 dark:text-slate-400" :title="p.name">{{ p.name }}</span>
            <span class="shrink-0 font-medium" :class="p.quality === 'Bad' ? 'text-red-700 dark:text-red-400' : ''">{{ p.value }}</span>
          </div>
          <div v-if="e.more" class="text-xs text-slate-500">and {{ e.more }} more</div>
        </div>
      </li>
      <li v-if="!events.length" class="px-4 py-6 text-center text-sm text-slate-500">
        {{ device ? `No updates from ${device.name} since you opened this page.` : 'Waiting for updates.' }}
      </li>
    </ol>
  </aside>
</template>

<script>
export default {
  name: 'ActivityStream',

  props: {
    /* The picked device's row, or null for all devices. */
    device: { type: Object, default: null },
    /* Its current values: [{ id, name, value, quality }]. */
    points: { type: Array, default: () => [] },
    /* [{ key, time, fresh, device, points: [{ id, name, value, quality }], more }]
     * `fresh` updates flash green as they come in. */
    events: { type: Array, required: true },
  },

  emits: ['select'],
}
</script>

<style scoped>
.arrived {
  animation: arrived 0.8s ease-out;
}

@keyframes arrived {
  from { background-color: rgb(220 252 231); }
  to { background-color: transparent; }
}

/* Scoped, so .arrived gets this component's attribute and .dark is
 * the page's, from App.vue. */
.dark .arrived {
  animation-name: arrived-dark;
}

@keyframes arrived-dark {
  from { background-color: rgb(34 197 94 / 0.3); }
  to { background-color: transparent; }
}

@media (prefers-reduced-motion: reduce) {
  .arrived { animation: none; }
}
</style>

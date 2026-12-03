<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The stream beside the table: each update i3X sends, newest first,
     with the values it changed. A device's name opens it in Explorer,
     the bolt in the header turns its rows' green highlight off and on,
     and the eye beside it hides the stream. The table's edge flash
     stays either way. -->
<template>
  <aside aria-label="Live stream" class="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-white dark:border-graphite-800 dark:bg-graphite-900 dark:text-graphite-100">
    <div class="border-b px-4 py-3 dark:border-graphite-800">
      <div class="flex items-center justify-between gap-2">
        <h3 class="text-base font-semibold">Live stream</h3>
        <div class="-my-1 -mr-1.5 flex items-center gap-0.5">
          <button type="button" :aria-pressed="flashes" :aria-label="flashes ? 'Turn row highlights off' : 'Turn row highlights on'"
              :title="flashes ? 'Turn row highlights off' : 'Turn row highlights on'"
              class="inline-flex size-8 items-center justify-center rounded-md transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950 dark:hover:bg-graphite-800"
              :class="flashes ? 'text-slate-700 dark:text-graphite-200' : 'text-slate-400 dark:text-graphite-500'"
              @click="$emit('flashes', !flashes)">
            <!-- The icon kit has no crossed-out bolt, so off draws the line. -->
            <span class="relative inline-flex" aria-hidden="true">
              <i class="fa-solid fa-bolt"></i>
              <span v-if="!flashes" class="absolute left-1/2 top-1/2 h-[1.5px] w-[1.15rem] -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-full bg-current ring-2 ring-white dark:ring-graphite-900"></span>
            </span>
          </button>
          <button type="button" aria-label="Hide stream" title="Hide stream"
              class="inline-flex size-8 items-center justify-center rounded-md text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950 dark:text-graphite-200 dark:hover:bg-graphite-800"
              @click="$emit('hide')">
            <i class="fa-solid fa-eye-slash" aria-hidden="true"></i>
          </button>
        </div>
      </div>
    </div>

    <ol class="min-h-0 flex-1 overflow-y-auto">
      <li v-for="e in events" :key="e.key" class="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2.5 border-b border-slate-100 px-4 py-2 dark:border-graphite-800"
          :class="{ arrived: flashes && e.fresh }">
        <time class="pt-px font-mono text-xs text-slate-500 dark:text-graphite-400">{{ e.time }}</time>
        <div class="min-w-0">
          <RouterLink :to="e.explorer" class="block truncate text-sm font-semibold hover:underline">{{ e.device }}</RouterLink>
          <div v-for="p in e.points" :key="p.id" class="flex justify-between gap-3 font-mono text-xs">
            <span class="truncate text-slate-600 dark:text-graphite-400" :title="p.name">{{ p.name }}</span>
            <span class="shrink-0 font-medium" :class="p.quality === 'Bad' ? 'text-red-700 dark:text-red-400' : ''">{{ p.value }}</span>
          </div>
          <div v-if="e.more" class="text-xs text-slate-500">and {{ e.more }} more</div>
        </div>
      </li>
      <li v-if="!events.length" class="px-4 py-6 text-center text-sm text-slate-500">
        Waiting for updates.
      </li>
    </ol>
  </aside>
</template>

<script>
export default {
  name: 'ActivityStream',

  props: {
    /* [{ key, time, fresh, device, explorer, points: [{ id, name, value, quality }], more }]
     * `fresh` updates flash green as they come in. */
    events: { type: Array, required: true },
    /* Whether new updates' rows light up green. */
    flashes: { type: Boolean, default: true },
  },

  emits: ['flashes', 'hide'],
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

<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The card view of Live Activity: one card per device, with its
     status, its update rate, a sparkline of the last ten minutes and
     when it last sent. The page calls flash() on each update. -->
<template>
  <div class="grid gap-3 grid-cols-[repeat(auto-fill,minmax(20rem,1fr))]">
    <article v-for="row in rows" :key="row.uuid" :ref="el => set_ref(row.uuid, el)"
        class="flex flex-col gap-3 rounded-lg border px-4 pt-4 pb-3 transition-colors duration-700 ease-out"
        :class="CARD[row.status]">
      <div class="flex items-center justify-between">
        <StatusDot :status="row.status" :still="paused"/>
        <span class="text-xs text-slate-500 dark:text-graphite-400" :title="`${row.count} ${row.count === 1 ? 'update' : 'updates'} since you opened this page`">
          <span class="text-base font-semibold text-slate-900 tabular-nums dark:text-white">{{ row.rate_text }}</span> /min
        </span>
      </div>
      <div class="min-w-0">
        <h3 class="text-base font-semibold leading-tight line-clamp-2 break-words dark:text-graphite-100" :title="row.name">
          <RouterLink :to="row.view" class="hover:underline">{{ row.name }}</RouterLink>
        </h3>
        <p class="mt-1 text-xs text-slate-500 line-clamp-1 dark:text-graphite-400" :title="row.location">{{ row.location }}</p>
      </div>
      <div class="flex h-7 items-end gap-px" role="img"
          :aria-label="`Updates every 30 seconds over the last 10 minutes`">
        <span v-for="(h, i) in row.bars" :key="i" class="flex-1 rounded-[1px]"
            :class="BAR[row.status]" :style="{ height: h }"></span>
      </div>
      <div class="flex justify-between gap-2 border-t border-slate-100 pt-2.5 text-xs text-slate-500 dark:border-graphite-800 dark:text-graphite-400">
        <span class="tabular-nums">{{ row.count_text }} {{ row.count === 1 ? 'update' : 'updates' }}</span>
        <span class="tabular-nums whitespace-nowrap">{{ row.ago }}</span>
      </div>
    </article>
  </div>
</template>

<script>
import StatusDot from './StatusDot.vue'
import { Flasher } from './flasher.js'

const CARD = {
  live: 'bg-white border-slate-200 dark:bg-graphite-900 dark:border-graphite-800',
  /* Quiet looks like stale: the dot and the bars carry the amber. */
  quiet: 'bg-slate-50 border-slate-200 dark:bg-graphite-900/50 dark:border-graphite-800',
  stale: 'bg-slate-50 border-slate-200 dark:bg-graphite-900/50 dark:border-graphite-800',
  offline: 'bg-red-50 border-red-300 dark:bg-red-950/40 dark:border-red-900',
  nodata: 'bg-slate-50 border-slate-200 dark:bg-graphite-900/50 dark:border-graphite-800',
}

const BAR = {
  live: 'bg-slate-400 dark:bg-graphite-500',
  quiet: 'bg-amber-300 dark:bg-amber-600',
  stale: 'bg-slate-200 dark:bg-graphite-700',
  offline: 'bg-red-200 dark:bg-red-900',
  nodata: 'bg-slate-200 dark:bg-graphite-700',
}

export default {
  name: 'ActivityCards',

  components: { StatusDot },

  props: {
    rows: { type: Array, required: true },
    paused: { type: Boolean, default: false },
  },

  created () {
    this.CARD = CARD
    this.BAR = BAR
    this.flasher = new Flasher()
  },

  beforeUnmount () {
    this.flasher.stop()
  },

  methods: {
    set_ref (id, el) {
      this.flasher.set(id, el)
    },

    flash (id, cls, ms) {
      this.flasher.flash(id, cls, ms)
    },
  },
}
</script>

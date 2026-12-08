<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The table view of Live Activity: one row per device, for scanning
     many at once. On a wide screen the rows run down two or three tables
     side by side, in order down the first and then the next, so a wall
     display shows more devices at once. The columns have fixed widths, so
     they hold still as the numbers change length, and the sparkline goes
     when a table is too narrow for it. A device's name opens it in
     Explorer. The page calls flash() on each update, which marks the
     row's edge. -->
<template>
  <div ref="box" class="grid items-start gap-4" :style="{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }">
    <div v-for="(part, k) in parts" :key="k" class="overflow-x-auto rounded-lg border bg-white dark:border-graphite-800 dark:bg-graphite-900">
      <table class="w-full table-fixed border-collapse text-sm">
        <thead>
          <tr class="border-b bg-slate-50 text-left text-xs font-semibold text-slate-500 dark:border-graphite-800 dark:bg-graphite-800/50 dark:text-graphite-400">
            <th scope="col" class="w-24 px-3.5 py-2.5">Status</th>
            <th scope="col" class="px-3.5 py-2.5">Device</th>
            <th v-if="spark" scope="col" class="w-52 px-3.5 py-2.5">Updates, last 10 min</th>
            <th scope="col" class="w-24 px-3.5 py-2.5 text-right" title="Updates since you opened this page">Updates</th>
            <th scope="col" class="w-28 px-3.5 py-2.5 text-right">Rate</th>
            <th scope="col" class="w-28 px-3.5 py-2.5 text-right">Last update</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in part" :key="row.uuid" :ref="el => flasher.set(row.uuid, el)"
              class="border-b border-slate-100 transition-[box-shadow] duration-700 ease-out last:border-0 hover:bg-slate-50 dark:border-graphite-800 dark:hover:bg-graphite-800/50">
            <td class="px-3.5 py-2.5"><StatusDot :status="row.status" :still="paused"/></td>
            <td class="max-w-0 px-3.5 py-2">
              <RouterLink :to="row.view" class="group block" :title="`View ${row.name}`">
                <span class="block truncate font-semibold group-hover:underline dark:text-graphite-100">{{ row.name }}</span>
                <span class="mt-0.5 block truncate text-xs text-slate-500 dark:text-graphite-400">{{ row.location }}</span>
              </RouterLink>
            </td>
            <td v-if="spark" class="px-3.5 py-2.5">
              <div class="flex h-5 w-40 items-end gap-px" role="img" aria-label="Updates every 30 seconds over the last 10 minutes">
                <span v-for="(h, i) in row.bars" :key="i" class="flex-1 rounded-[1px]"
                    :class="BAR[row.status]" :style="{ height: h }"></span>
              </div>
            </td>
            <td class="px-3.5 py-2.5 text-right tabular-nums" :title="`${row.count} ${row.count === 1 ? 'update' : 'updates'} since you opened this page`">
              <span class="dark:text-graphite-200">{{ row.count_text }}</span>
            </td>
            <td class="px-3.5 py-2.5 text-right tabular-nums">
              <strong class="dark:text-white">{{ row.rate_text }}</strong><span class="text-slate-500 dark:text-graphite-400">/min</span>
            </td>
            <td class="whitespace-nowrap px-3.5 py-2.5 text-right text-xs text-slate-600 tabular-nums dark:text-graphite-400">{{ row.ago }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<script>
import StatusDot from './StatusDot.vue'
import { Flasher } from './flasher.js'
import { TABLE_GAP, SPARK_WIDTH, table_columns } from '@/lib/activity.js'

const BAR = {
  live: 'bg-slate-400 dark:bg-graphite-500',
  quiet: 'bg-amber-300 dark:bg-amber-600',
  stale: 'bg-slate-200 dark:bg-graphite-700',
  offline: 'bg-red-200 dark:bg-red-900',
  nodata: 'bg-slate-200 dark:bg-graphite-700',
}

export default {
  name: 'ActivityTable',

  components: { StatusDot },

  props: {
    rows: { type: Array, required: true },
    paused: { type: Boolean, default: false },
  },

  data () {
    return { width: 0 }
  },

  computed: {
    cols () {
      return Math.min(table_columns(this.width), Math.max(1, this.rows.length))
    },
    /* Down the first table, then the next. */
    parts () {
      const per = Math.ceil(this.rows.length / this.cols)
      return Array.from({ length: this.cols }, (_, k) => this.rows.slice(k * per, (k + 1) * per))
        .filter((p, k) => k === 0 || p.length)
    },
    spark () {
      /* Before the first measurement, keep the sparkline as wide screens had it. */
      if (!this.width) return true
      return (this.width - TABLE_GAP * (this.cols - 1)) / this.cols >= SPARK_WIDTH
    },
  },

  created () {
    this.BAR = BAR
    this.flasher = new Flasher()
  },

  mounted () {
    this.observer = new ResizeObserver(([e]) => { this.width = e.contentRect.width })
    this.observer.observe(this.$refs.box)
  },

  beforeUnmount () {
    this.observer?.disconnect()
    this.flasher.stop()
  },

  methods: {
    flash (id, cls, ms) {
      this.flasher.flash(id, cls, ms)
    },
  },
}
</script>

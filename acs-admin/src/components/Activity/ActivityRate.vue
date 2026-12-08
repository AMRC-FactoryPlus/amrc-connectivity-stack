<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Live Activity's message rate graph: updates a minute over the last
     ten minutes, stretched over what it has until it has ten minutes, one band per site stacked into the total, with a row
     for each site under it. Choosing a site's row picks that site, as
     its chip above the table does, and the other bands fade. The page
     works the figures out every 5 s (lib/activity.js rate_series).
     Wide, along the bottom of the page, the rows sit beside the graph
     rather than under it, so the band stays short. -->
<script setup>
import { computed, ref } from 'vue'
import { clock, nice_max } from '@/lib/activity.js'

const props = defineProps({
  /* Oldest first: { key, label, values: (number|null)[], rate, other }.
   * The first is drawn at the bottom. `other` is the sites past the
   * last colour, added together, which can't be picked. */
  bands: { type: Array, required: true },
  /* When the last step ends, and how long each step is. */
  end: { type: Number, default: null },
  step: { type: Number, required: true },
  /* Updates a minute from every device, as the table adds them up. */
  total: { type: Number, required: true },
  place: { type: String, default: 'all' },
  /* Laid out for the page's full width: the site rows to the right of
   * a shorter graph. */
  wide: { type: Boolean, default: false },
  /* When wide, the card's height in pixels. The graph takes what the
   * heading and the axis leave. */
  height: { type: Number, default: null },
})
/* move: the icon in the heading asks to move the graph, to the bottom
 * of the page or back to the side. */
defineEmits(['pick', 'move'])

/* Colours that differ in lightness as well as hue. Sites past the
 * fifth share the last, grey, as Other sites. */
const COLOURS = [
  { sw: 'bg-blue-600 dark:bg-blue-400', line: 'stroke-blue-600 dark:stroke-blue-400', fill: 'fill-blue-600/20 dark:fill-blue-400/20' },
  { sw: 'bg-amber-600 dark:bg-amber-400', line: 'stroke-amber-600 dark:stroke-amber-400', fill: 'fill-amber-600/25 dark:fill-amber-400/20' },
  { sw: 'bg-teal-600 dark:bg-teal-400', line: 'stroke-teal-600 dark:stroke-teal-400', fill: 'fill-teal-600/20 dark:fill-teal-400/20' },
  { sw: 'bg-violet-600 dark:bg-violet-400', line: 'stroke-violet-600 dark:stroke-violet-400', fill: 'fill-violet-600/20 dark:fill-violet-400/20' },
  { sw: 'bg-rose-600 dark:bg-rose-400', line: 'stroke-rose-600 dark:stroke-rose-400', fill: 'fill-rose-600/20 dark:fill-rose-400/20' },
]
const OTHER = { sw: 'bg-slate-500 dark:bg-graphite-400', line: 'stroke-slate-500 dark:stroke-graphite-400', fill: 'fill-slate-500/20 dark:fill-graphite-400/20' }

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const fmt = n => number.format(n)
const short = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

const steps = computed(() => props.bands[0]?.values.length ?? 0)

/* Each band's top: its own rate plus those under it. Null where no
 * band has a figure yet. */
const tops = computed(() => {
  const out = []
  let under = null
  for (const b of props.bands) {
    const top = b.values.map((v, i) => v == null && under?.[i] == null ? null : (v ?? 0) + (under?.[i] ?? 0))
    out.push({ top, under })
    under = top
  }
  return out
})

/* The graph spans from its first measured step to now, so it fills
 * the card from the first point. Once it has ten minutes it scrolls.
 * A single step is drawn flat across the width. */
const first = computed(() => tops.value.at(-1)?.top.findIndex(v => v != null) ?? -1)
const measured = computed(() => first.value >= 0)
const span = computed(() => measured.value ? steps.value - 1 - first.value : 0)
const ymax = computed(() => nice_max(Math.max(0, ...(tops.value.at(-1)?.top ?? []).filter(v => v != null))))

const scale = computed(() => [
  { top: '0%', text: short.format(ymax.value) },
  { top: '50%', text: short.format(ymax.value / 2) },
])

const frac = i => span.value ? (i - first.value) / span.value : 0
const y = v => (100 - v / ymax.value * 100).toFixed(2)
const at = (i, v) => span.value ? [`${(frac(i) * 100).toFixed(2)},${y(v)}`] : [`0,${y(v)}`, `100,${y(v)}`]

/* "45 s ago", "5 min ago": how long before now a point on the axis is. */
function ago_label (ms) {
  const s = Math.round(ms / 1000)
  return s < 120 ? `${s} s ago` : `${Math.round(s / 60)} min ago`
}
const axis = computed(() => {
  const ms = span.value * props.step
  return ms ? [ago_label(ms), ago_label(ms / 2), 'Now'] : ['', '', 'Now']
})

const drawn = computed(() => tops.value.map(({ top, under }, k) => {
  const b = props.bands[k]
  const idx = top.map((v, i) => v == null ? -1 : i).filter(i => i >= 0)
  const colour = b.other ? OTHER : COLOURS[k % COLOURS.length]
  const faded = props.place !== 'all' && props.place !== b.key
  if (!idx.length) return { key: b.key, colour, faded, line: '', area: '' }
  const upper = idx.flatMap(i => at(i, top[i]))
  const lower = idx.slice().reverse().flatMap(i => at(i, under?.[i] ?? 0).reverse())
  return {
    key: b.key, colour, faded,
    line: `M${upper.join(' L')}`,
    area: `M${upper.join(' L')} L${lower.join(' L')} Z`,
  }
}))

const rows = computed(() => props.bands.map((b, k) => ({
  ...b,
  colour: drawn.value[k].colour,
  faded: drawn.value[k].faded,
  share: props.total > 0 ? `${Math.round(b.rate / props.total * 100)}%` : '',
})).reverse())

/* The step under the pointer, and what was sent in it. */
const hover = ref(-1)
function move (e) {
  const r = e.currentTarget.getBoundingClientRect()
  const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
  hover.value = measured.value ? first.value + Math.round(f * span.value) : -1
}
const tip = computed(() => {
  const i = hover.value
  if (i < 0 || props.end == null || i >= steps.value) return null
  const f = span.value ? frac(i) : 1
  return {
    left: `${(f * 100).toFixed(2)}%`,
    shift: f > 0.7 ? '-100%' : f < 0.3 ? '0%' : '-50%',
    time: clock(props.end - (steps.value - 1 - i) * props.step),
    total: fmt(tops.value.at(-1).top[i] ?? 0),
    sites: props.bands.map((b, k) => ({ key: b.key, label: b.label, sw: drawn.value[k].colour.sw, value: fmt(b.values[i] ?? 0) })).reverse(),
  }
})
</script>

<template>
  <section aria-label="Message rate by site" class="group/rate flex rounded-lg border bg-white px-4 pb-2.5 pt-3.5 dark:border-graphite-800 dark:bg-graphite-900 dark:text-graphite-100"
      :class="wide ? 'flex-row gap-6' : 'flex-col gap-2.5'" :style="wide && height ? { height: `${height}px` } : null">
    <div class="flex min-w-0 flex-1 flex-col gap-2.5">
      <div class="flex items-baseline justify-between gap-2">
        <!-- The icon shows while the pointer is over the graph, or it
             has focus, so it stays out of the way on a wall display. -->
        <div class="flex items-center gap-1.5">
          <h3 class="text-base font-semibold">Message rate by site</h3>
          <button type="button" class="inline-flex size-6 items-center justify-center rounded text-slate-500 opacity-0 transition-opacity hover:bg-slate-100 hover:text-slate-900 focus-visible:opacity-100 group-hover/rate:opacity-100 dark:text-graphite-400 dark:hover:bg-graphite-800 dark:hover:text-white"
              :title="wide ? 'Move graph to the side' : 'Move graph to the bottom'"
              :aria-label="wide ? 'Move graph to the side' : 'Move graph to the bottom'" @click="$emit('move')">
            <i :class="wide ? 'fa-solid fa-table-columns' : 'fa-solid fa-arrows-down-to-line'" class="text-xs" aria-hidden="true"></i>
          </button>
        </div>
        <p class="tabular-nums" :title="`${fmt(total)} updates a minute from every device`">
          <strong class="text-xl font-bold">{{ fmt(total) }}</strong><span class="text-sm text-slate-500 dark:text-graphite-400">/min</span>
        </p>
      </div>

      <!-- The scale sits on its lines inside the graph, so the graph has
           the card's full width. The bottom line is 0. -->
      <div class="mt-3" :class="wide ? 'flex min-h-0 flex-1 flex-col' : ''">
        <div class="relative" :class="[wide ? 'min-h-12 flex-1' : 'h-32', measured ? 'cursor-crosshair' : '']" role="img"
            aria-label="Updates a minute for each site, stacked, over up to the last 10 minutes"
            @mousemove="move" @mouseleave="hover = -1">
          <div class="absolute inset-x-0 top-0 border-t border-slate-100 dark:border-graphite-800"></div>
          <div class="absolute inset-x-0 top-1/2 border-t border-slate-100 dark:border-graphite-800"></div>
          <div class="absolute inset-x-0 bottom-0 border-t border-slate-200 dark:border-graphite-700"></div>
          <span v-for="l in scale" :key="l.top" aria-hidden="true"
              class="pointer-events-none absolute left-0 z-[1] -translate-y-full pb-0.5 text-[10.5px] leading-none tabular-nums text-slate-500 dark:text-graphite-400"
              :style="{ top: l.top }">{{ l.text }}</span>
          <svg v-if="measured" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"
              class="absolute inset-0 size-full overflow-visible">
            <g v-for="d in drawn" :key="d.key" class="transition-opacity" :class="d.faded ? 'opacity-25' : ''">
              <path :d="d.area" :class="d.colour.fill"/>
              <path :d="d.line" fill="none" :class="d.colour.line" stroke-width="1.75" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
            </g>
          </svg>
          <p v-else class="absolute inset-0 flex items-center justify-center text-xs text-slate-500 dark:text-graphite-400">
            Measuring data rates...
          </p>
          <template v-if="tip">
            <div class="pointer-events-none absolute inset-y-0 border-l border-dashed border-slate-400" :style="{ left: tip.left }"></div>
            <div class="pointer-events-none absolute -top-1.5 z-10 whitespace-nowrap rounded-md bg-slate-900 px-2.5 py-1.5 text-xs text-white shadow-lg dark:bg-graphite-100 dark:text-graphite-900"
                :style="{ left: tip.left, transform: `translate(${tip.shift}, -100%)` }">
              <div class="mb-1 flex justify-between gap-4 tabular-nums">
                <span class="opacity-75">{{ tip.time }}</span><strong>{{ tip.total }}/min</strong>
              </div>
              <div v-for="s in tip.sites" :key="s.key" class="flex items-center gap-2 tabular-nums">
                <span class="size-2 rounded-sm" :class="s.sw"></span>{{ s.label }}<span class="ml-auto pl-3">{{ s.value }}</span>
              </div>
            </div>
          </template>
        </div>
      </div>
      <div class="flex justify-between text-[11px] text-slate-500 dark:text-graphite-400" aria-hidden="true">
        <span v-for="(t, i) in axis" :key="i">{{ t }}</span>
      </div>
    </div>

    <div role="group" aria-label="Sites" class="flex flex-col border-slate-100 dark:border-graphite-800"
        :class="wide ? 'w-80 shrink-0 overflow-y-auto border-l pl-4 [&>:first-child]:mt-auto [&>:last-child]:mb-auto' : 'border-t pt-1.5'">
      <component :is="r.other ? 'div' : 'button'" v-for="r in rows" :key="r.key"
          :type="r.other ? undefined : 'button'" :aria-pressed="r.other ? undefined : place === r.key"
          class="grid grid-cols-[0.75rem_minmax(0,1fr)_auto_2.75rem] items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm transition-opacity"
          :class="[r.faded ? 'opacity-50' : '', r.other ? '' : 'hover:bg-slate-50 dark:hover:bg-graphite-800']"
          @click="r.other || $emit('pick', r.key)">
        <span class="size-3 rounded-[3px]" :class="r.colour.sw"></span>
        <span class="truncate">{{ r.label }}</span>
        <span class="tabular-nums"><strong>{{ fmt(r.rate) }}</strong><span class="text-slate-500 dark:text-graphite-400">/min</span></span>
        <span class="text-right tabular-nums text-slate-500 dark:text-graphite-400">{{ r.share }}</span>
      </component>
    </div>
  </section>
</template>

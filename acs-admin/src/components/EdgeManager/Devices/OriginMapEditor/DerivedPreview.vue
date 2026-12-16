<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -
  - The derived metric form's preview. Manual runs the rule on values
  - typed here, and Recent data runs it on the inputs' stored history,
  - which is read only when asked for. Both run the rule in the rule
  - library's engine (lib/derived-preview.js).
  -->

<template>
  <Card class="min-w-0 overflow-hidden">
    <Tabs v-model="tab" class="grid">
      <div class="px-3 pt-3">
        <TabsList class="grid grid-cols-2 w-full">
          <TabsTrigger value="manual" data-tab="manual">Manual</TabsTrigger>
          <TabsTrigger value="recent" data-tab="recent">Recent data</TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="manual" class="mt-0 p-4 grid gap-4">
        <div>
          <div class="text-xs font-bold uppercase tracking-wide text-gray-500">
            {{ stateless ? 'Result' : `Result at ${lastReadingTime} s` }}
          </div>
          <div class="font-mono text-2xl break-all" :class="manual.value === null ? 'text-red-600' : 'text-gray-900'"
              data-result>{{ manual.error ? 'null' : resultText(manual.value) }}</div>
          <div v-if="manual.error" class="text-xs text-red-600 font-mono">{{ manual.error }}</div>
          <div v-else-if="manual.value === null && manual.reason" class="text-xs text-red-600 font-mono">{{ manual.reason }}</div>
        </div>

        <!-- One set of values for a rule with no history. -->
        <div v-if="stateless" class="grid gap-2">
          <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Inputs</div>
          <div v-for="n in inputNames" :key="n" class="grid grid-cols-[minmax(4rem,7rem)_1fr] gap-2 items-center">
            <label class="font-mono text-xs text-gray-600 truncate" :title="n">{{ n }}</label>
            <BoolSelect v-if="isBoolean(n)" :value="values[n]" :data-manual="n" @set="v => setValue(n, v)"/>
            <Input v-else :model-value="values[n] ?? ''" input-class="!h-8 font-mono" :data-manual="n"
                @update:model-value="v => setValue(n, v)"/>
          </div>
        </div>

        <!-- Timed readings for a rule that keeps history. -->
        <div v-else class="grid gap-2">
          <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Readings</div>
          <div class="overflow-x-auto">
            <table class="w-full text-xs">
              <thead>
                <tr class="text-left text-gray-500">
                  <th class="font-medium pr-1 pb-1 w-20">Time (s)</th>
                  <th v-for="n in inputNames" :key="n" class="font-mono font-medium pr-1 pb-1">{{ n }}</th>
                  <th class="w-8"></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(r, i) in readings" :key="i" data-reading>
                  <td class="pr-1 py-0.5">
                    <Input type="number" :model-value="r.t" input-class="!h-8 font-mono"
                        @update:model-value="v => r.t = v"/>
                  </td>
                  <td v-for="n in inputNames" :key="n" class="pr-1 py-0.5 min-w-[5rem]">
                    <BoolSelect v-if="isBoolean(n)" :value="r.values[n]" @set="v => r.values[n] = v"/>
                    <Input v-else :model-value="r.values[n] ?? ''" input-class="!h-8 font-mono"
                        @update:model-value="v => r.values[n] = v"/>
                  </td>
                  <td class="py-0.5">
                    <Button variant="ghost" size="sm" class="text-gray-500 hover:text-red-600 px-2"
                        aria-label="Remove reading" title="Remove reading" @click="readings.splice(i, 1)">
                      <i class="fa-solid fa-xmark text-xs"></i>
                    </Button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div>
            <Button variant="outline" size="xs" class="gap-1.5" @click="readings.push(nextReading(readings))">
              <i class="fa-solid fa-plus text-xs"></i>
              <span>Reading</span>
            </Button>
          </div>
        </div>
      </TabsContent>

      <TabsContent value="recent" class="mt-0 p-4 grid gap-3">
        <div v-if="loading" class="rounded-md border border-dashed border-gray-300 px-4 py-8 text-center text-sm text-gray-500">
          <i class="fa-solid fa-circle-notch animate-spin mr-1.5"></i>Loading
        </div>
        <div v-else-if="!recent" class="rounded-md border border-dashed border-gray-300 px-4 py-6 text-center grid gap-3 justify-items-center">
          <div class="font-mono text-xs text-gray-500 grid gap-0.5 break-all">
            <span v-for="s in sources" :key="s">{{ s }}</span>
          </div>
          <Button size="sm" data-load @click="load">Load last {{ spanMinutes }} min</Button>
        </div>
        <template v-else>
          <div>
            <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Would publish now</div>
            <div class="font-mono text-2xl break-all" :class="lastRecent?.value === null || !lastRecent ? 'text-red-600' : 'text-gray-900'"
                data-recent-result>{{ lastRecent ? resultText(lastRecent.value) : 'null' }}</div>
            <div v-if="recent.error" class="text-xs text-red-600 font-mono">{{ recent.error }}</div>
            <div v-else-if="!lastRecent" class="text-xs text-red-600 font-mono">no data</div>
            <div v-else-if="lastRecent.value === null && lastRecent.reason" class="text-xs text-red-600 font-mono">{{ lastRecent.reason }}</div>
          </div>

          <svg v-if="chart && chart.kind === 'line'" :viewBox="`0 0 ${W} ${H + 16}`" class="w-full" data-chart>
            <rect v-if="windowBox" :x="windowBox.x" y="0" :width="windowBox.w" :height="H" fill="#dbeafe"/>
            <path v-for="(d, i) in linePaths" :key="i" :d="d" fill="none" stroke="#2563eb" stroke-width="2"/>
            <circle v-for="(p, i) in linePoints" :key="`p${i}`" :cx="p[0]" :cy="p[1]" r="2.5" fill="#2563eb"/>
            <text :x="W - 2" y="10" text-anchor="end" font-size="10" fill="#6b7280">{{ resultText(chart.hi) }}</text>
            <text :x="W - 2" :y="H - 4" text-anchor="end" font-size="10" fill="#6b7280">{{ resultText(chart.lo) }}</text>
            <text x="2" :y="H + 13" font-size="10" fill="#6b7280">-{{ spanMinutes }} min</text>
            <text :x="W - 2" :y="H + 13" text-anchor="end" font-size="10" fill="#6b7280">now</text>
          </svg>
          <div v-else-if="chart && chart.kind === 'bands'" data-chart>
            <svg :viewBox="`0 0 ${W} 60`" class="w-full">
              <rect v-for="(b, i) in chart.bands" :key="i" :x="b.x0 * W" y="8" :width="Math.max(0.5, (b.x1 - b.x0) * W)" height="40"
                  :fill="bandColour(b.label)"/>
              <text x="2" y="58" font-size="10" fill="#6b7280">-{{ spanMinutes }} min</text>
              <text :x="W - 2" y="58" text-anchor="end" font-size="10" fill="#6b7280">now</text>
            </svg>
            <div class="flex flex-wrap gap-3 text-xs font-mono text-gray-600">
              <span v-for="l in chart.labels" :key="l" class="flex items-center gap-1">
                <i class="inline-block w-2.5 h-2.5 rounded-sm" :style="{ background: bandColour(l) }"></i>{{ l }}
              </span>
            </div>
          </div>

          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-mono text-gray-500">{{ recent.results.length }} {{ recent.results.length === 1 ? 'result' : 'results' }} · {{ nullCount }} null</span>
            <Button variant="outline" size="xs" data-load @click="load">Refresh</Button>
          </div>
        </template>
      </TabsContent>
    </Tabs>
  </Card>
</template>

<script>
import { h } from 'vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ruleInputs } from '@/lib/derived-rules.js'
import {
  chartShape, historyPaths, isBooleanInput, isStateless, lastValues, manualResult, nextReading,
  noHistory, recentResults, recentSpan, resultText, startReadings,
} from '@/lib/derived-preview.js'

/* true or false, or nothing. */
const BoolSelect = {
  props: { value: { default: '' } },
  emits: ['set'],
  setup (props, { emit }) {
    return () => h('select', {
      class: 'h-8 w-full rounded-md border border-input bg-white px-2 font-mono text-sm',
      value: props.value === true || props.value === 'true' ? 'true'
        : props.value === false || props.value === 'false' ? 'false' : '',
      onChange: e => emit('set', e.target.value),
    }, ['', 'true', 'false'].map(v => h('option', { value: v }, v)))
  },
}

/* Band colours: blue-500, emerald-400, amber-400, red-400, violet-400,
 * pink-400. False is slate-200 and null red-900. */
const PALETTE = ['#3b82f6', '#34d399', '#fbbf24', '#f87171', '#a78bfa', '#f472b6']

export default {
  name: 'DerivedPreview',

  components: { BoolSelect, Button, Card, Input, Tabs, TabsContent, TabsList, TabsTrigger },

  props: {
    rule: { type: Object, required: true },
    /* The rule's text, as the form gives it back. */
    text: { type: String, required: true },
    path: { type: String, required: true },
    type: { type: String, default: '' },
    spec: { type: Object, required: true },
    /* (paths, from, to) => Promise<Map<path, [{ t, value }]>>: the
     * inputs' stored history. */
    readHistory: { type: Function, default: noHistory },
  },

  emits: ['values'],

  data () {
    return {
      tab: 'manual',
      values: {},
      readings: startReadings(Object.keys(this.rule?.Inputs ?? {})),
      loading: false,
      recent: null,
      W: 400,
      H: 140,
    }
  },

  computed: {
    inputNames () {
      return ruleInputs(this.rule).map(i => i.name)
    },

    stateless () {
      return isStateless(this.rule)
    },

    lastReadingTime () {
      const ts = this.readings.map(r => Number(r.t)).filter(Number.isFinite)
      return ts.length ? Math.max(...ts) : 0
    },

    manual () {
      return manualResult({
        spec: this.spec, path: this.path, type: this.type, text: this.text, rule: this.rule,
        values: this.values, readings: this.readings,
      })
    },

    sources () {
      return ruleInputs(this.rule).map(({ input }) => input.Metric || input.Address || '')
    },

    span () {
      return recentSpan(this.rule)
    },

    spanMinutes () {
      return Math.round((this.recent?.span ?? this.span) / 60000)
    },

    lastRecent () {
      return this.recent?.results.at(-1) ?? null
    },

    nullCount () {
      return this.recent?.results.filter(r => r.value === null).length ?? 0
    },

    chart () {
      if (!this.recent?.results.length) return null
      return chartShape(this.recent.results, this.recent.span)
    },

    linePaths () {
      const { W, H } = this
      return (this.chart?.segments ?? []).map(seg =>
        seg.map(([x, y], i) => `${i ? 'L' : 'M'}${(x * W).toFixed(1)},${(H - 4 - y * (H - 8)).toFixed(1)}`).join(''))
    },

    /* A segment of one result has no line, so it is a dot. */
    linePoints () {
      const { W, H } = this
      return (this.chart?.segments ?? []).filter(seg => seg.length === 1)
        .map(([[x, y]]) => [x * W, H - 4 - y * (H - 8)])
    },

    /* The period a window covers at the end of the chart. */
    windowBox () {
      if (this.rule?.Kind !== 'Window' || !this.recent) return null
      const p = Math.min(Number(this.rule.Period) || 0, this.recent.span)
      if (!p) return null
      const w = this.W * p / this.recent.span
      return { x: this.W - w, w }
    },
  },

  watch: {
    /* A change of kind between one with history and one without, or of
     * the inputs, starts the readings again. */
    stateless () {
      this.readings = startReadings(this.inputNames)
    },
    inputNames (now, was) {
      if (now.join('\n') === was.join('\n')) return
      for (const r of this.readings) for (const n of now) r.values[n] ??= ''
    },
    /* The rule changed, so loaded results no longer match it. */
    text () {
      this.recent = null
    },
    values: {
      deep: true,
      handler (v) { this.$emit('values', { ...v }) },
    },
  },

  methods: {
    resultText,
    nextReading,

    isBoolean (n) {
      return isBooleanInput(this.rule, this.spec, n)
    },

    setValue (n, v) {
      this.values = { ...this.values, [n]: v }
    },

    bandColour (label) {
      if (label === 'false') return '#e2e8f0'
      if (label === 'null') return '#7f1d1d'
      const i = this.chart?.labels?.indexOf(label) ?? 0
      return PALETTE[Math.max(0, i) % PALETTE.length]
    },

    async load () {
      const to = Date.now()
      const span = this.span
      const from = to - span
      const text = this.text
      this.loading = true
      try {
        const history = await this.readHistory(historyPaths(this.rule), from, to)
        const run = recentResults({
          spec: this.spec, path: this.path, type: this.type, text, rule: this.rule,
          history, from, to,
        })
        this.recent = { ...run, span }
        const last = lastValues(this.rule, history)
        if (Object.keys(last).length) this.values = { ...this.values, ...last }
      }
      catch (e) {
        this.recent = { results: [], error: e?.message ?? String(e), samples: 0, span }
      }
      finally {
        this.loading = false
      }
    },
  },
}
</script>

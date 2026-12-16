<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The form for a derived metric's rule (section 13.3 of
   - docs/design/2026-12-01-derived-metrics-design.md). It edits the rule
   - as an object and gives it back whole as text, which the metric holds
   - under Derived. Every edit is checked by the rule library with the
   - rest of the device, and each problem or warning is shown beside the
   - field it concerns. The preview beside it runs the rule.
   -
   - Breakpoints are container queries on this pane, as in
   - SparkplugMetric.vue: the preview sits beside the form from @4xl,
   - and the form's own rows spread out from @xl. -->
<template>
  <div class="@container grid gap-4">
    <div v-if="agentRules === 'no'"
        class="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 flex items-center gap-2">
      <i class="fa-solid fa-triangle-exclamation text-xs"></i>
      <span>Edge Agent does not run derived metrics</span>
    </div>

    <!-- Text that is not a JSON object is shown as it is. -->
    <div v-if="!rule" class="grid gap-2">
      <Control label="Rule (JSON)">
        <textarea :value="rawText" rows="8" spellcheck="false"
            class="w-full rounded-md border border-input bg-white px-3 py-2 font-mono text-xs"
            @input="onRaw($event.target.value)"></textarea>
      </Control>
      <Issues :problems="check.problems.map(i => i.message)" :warnings="[]"/>
    </div>

    <div v-else class="grid gap-4">
      <div class="@container grid gap-6 min-w-0 rounded-lg border border-gray-300 bg-white p-4">
        <!-- Kind -->
        <section class="grid gap-2">
          <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Kind</div>
          <DerivedKindPicker :kind="rule.Kind" @pick="onKind"/>
          <Issues :problems="issues.at('Kind')"/>
        </section>

        <!-- Inputs -->
        <section class="grid gap-2">
          <div class="flex items-center justify-between gap-2">
            <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Inputs</div>
            <span v-if="canAddInput" class="text-xs text-gray-500">{{ inputNames.length }} of {{ MAX_INPUTS }}</span>
          </div>
          <div v-for="name in inputNames" :key="name"
              class="rounded-md border border-gray-200 bg-gray-50 p-3 grid gap-2">
            <div class="grid gap-2 @md:grid-cols-[8rem_9rem_1fr_auto] items-end">
              <Control label="Name">
                <Input :model-value="name" @change="e => renameInput(name, e.target.value)"/>
              </Control>
              <Control label="Source">
                <Select :model-value="isDirect(name) ? 'address' : 'metric'"
                    @update:model-value="v => setSourceKind(name, v)">
                  <SelectTrigger><SelectValue/></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="metric">Metric</SelectItem>
                    <SelectItem value="address">Address</SelectItem>
                  </SelectContent>
                </Select>
              </Control>
              <Control v-if="!isDirect(name)" label="Metric">
                <Select :model-value="input(name).Metric || null" @update:model-value="v => setInputKey(name, 'Metric', v)">
                  <SelectTrigger :class="issues.at(`Inputs.${name}`).length ? 'bg-red-100' : ''">
                    <SelectValue placeholder="Choose a metric"/>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="p in metricChoices" :key="p" :value="p">{{ p }}</SelectItem>
                  </SelectContent>
                </Select>
              </Control>
              <Control v-else-if="connections.length > 1" label="Connection">
                <Select :model-value="inputConnection(name)" @update:model-value="v => setInputConnection(name, v)">
                  <SelectTrigger><SelectValue placeholder="Choose a connection"/></SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="c in connections" :key="c.uuid" :value="c.uuid">
                      {{ c.name }}<span v-if="c.driverName" class="text-gray-500"> ({{ c.driverName }})</span>
                    </SelectItem>
                  </SelectContent>
                </Select>
              </Control>
              <div v-else></div>
              <Button variant="ghost" size="sm" class="text-gray-500 hover:text-red-600"
                  aria-label="Remove input" title="Remove input" @click="removeInput(name)">
                <i class="fa-solid fa-trash text-xs"></i>
              </Button>
            </div>
            <!-- A direct read: the address fields of its connection's driver. -->
            <div v-if="isDirect(name)" class="grid gap-2 @md:grid-cols-[2fr_1fr_9rem] items-end">
              <Control :label="presentation(name).address">
                <div class="flex items-center gap-2">
                  <Input :model-value="input(name).Address" class="flex-1 min-w-0"
                      @update:model-value="v => setInputKey(name, 'Address', v ?? '')"/>
                  <Button v-if="pickConnections.includes(inputConnection(name))"
                      variant="outline" size="sm" class="shrink-0 gap-1.5"
                      title="Pick from scan" aria-label="Pick from scan"
                      @click="$emit('pick-input', { name, connection: inputConnection(name) })">
                    <i class="fa-solid fa-sitemap text-xs"></i>
                  </Button>
                </div>
              </Control>
              <Control v-if="!presentation(name).hidePath" :label="presentation(name).path">
                <Input :model-value="input(name).Path ?? ''"
                    @update:model-value="v => setInputKey(name, 'Path', v === '' ? undefined : v)"/>
              </Control>
              <div v-else></div>
              <Control label="Type">
                <Select :model-value="input(name).Type || null" @update:model-value="v => setInputKey(name, 'Type', v)">
                  <SelectTrigger><SelectValue placeholder="Type"/></SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="t in INPUT_TYPES" :key="t" :value="t">{{ t }}</SelectItem>
                  </SelectContent>
                </Select>
              </Control>
            </div>
            <Issues :problems="issues.at(`Inputs.${name}`)" :warnings="warns.at(`Inputs.${name}`)"/>
          </div>
          <div v-if="canAddInput">
            <Button variant="outline" size="sm" class="gap-1.5" @click="addInput">
              <i class="fa-solid fa-plus text-xs"></i>
              <span>Input</span>
            </Button>
          </div>
          <Issues :problems="issues.at('Inputs')" :warnings="warns.at('Inputs')"/>
        </section>

        <!-- The kind's own fields -->
        <section v-if="rule.Kind === 'Scale'" class="grid gap-3">
          <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Scale</div>
          <div class="flex flex-wrap items-center gap-2">
            <div class="rounded-md border border-gray-300 bg-gray-50 px-2.5 py-1.5 min-w-0 basis-full @xl:basis-auto">
              <div class="text-[11px] text-gray-500 font-mono">{{ inputNames[0] }}</div>
              <div class="font-mono text-sm truncate">{{ inputSource(inputNames[0]) || '-' }}</div>
            </div>
            <span class="font-mono text-lg text-gray-400">×</span>
            <div class="w-28 shrink-0">
              <Input type="number" input-class="font-mono" placeholder="1" data-field="Scale"
                  :model-value="numText('Scale')" @update:model-value="v => setNumber('Scale', v)"/>
            </div>
            <span class="font-mono text-lg text-gray-400">+</span>
            <div class="w-28 shrink-0">
              <Input type="number" input-class="font-mono" placeholder="0" data-field="Offset"
                  :model-value="numText('Offset')" @update:model-value="v => setNumber('Offset', v)"/>
            </div>
            <span class="font-mono text-lg text-gray-400">→</span>
            <div class="rounded-md border border-gray-300 bg-gray-50 px-2.5 py-1.5">
              <div class="text-[11px] text-gray-500">Output</div>
              <div class="font-mono text-sm">{{ type || '-' }}</div>
            </div>
          </div>
          <div class="flex flex-wrap gap-1.5">
            <Button v-for="p in SCALE_PRESETS" :key="p.id" size="xs" class="px-2.5"
                :variant="presetId === p.id ? 'default' : 'outline'"
                :data-preset="p.id"
                @click="onPreset(p.id)">{{ p.label }}</Button>
            <span class="inline-flex items-center h-8 px-2.5 rounded-md text-sm font-medium"
                :class="presetId ? 'text-gray-400' : 'bg-slate-900 text-slate-50'">Custom</span>
          </div>
          <label class="flex items-center gap-2 text-sm">
            <Checkbox :model-value="rule.Round === true" @update:model-value="v => setKey('Round', v ? true : undefined)"/>
            <span>Round</span>
          </label>
          <Issues :problems="[...issues.at('Scale'), ...issues.at('Offset'), ...issues.at('Round')]"
              :warnings="[...warns.at('Scale'), ...warns.at('Offset'), ...warns.at('Round')]"/>
        </section>

        <section v-if="rule.Kind === 'Bit'" class="grid gap-3">
          <div class="flex items-center justify-between gap-2">
            <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Bit</div>
            <span class="font-mono text-xs text-gray-600" data-bits-label>{{ bitsLabel }}</span>
          </div>
          <DerivedBitGrid :width="firstWidth" :bit="bitOf" :count="countOf"
              :value="liveValues[inputNames[0]] ?? null" :name="inputNames[0] ?? ''"
              @pick="onBit"/>
          <Issues :problems="[...issues.at('Bit'), ...issues.at('Count')]" :warnings="[...warns.at('Bit'), ...warns.at('Count')]"/>
        </section>

        <section v-if="rule.Kind === 'Map'" class="grid gap-3">
          <div class="flex items-center justify-between gap-2">
            <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Map</div>
            <div v-if="!firstIsBoolean" class="flex items-center rounded-md border border-input overflow-hidden" role="group" aria-label="Map">
              <button v-for="m in MAP_MODES" :key="m.id" type="button"
                  class="px-2 h-6 text-sm border-l first:border-l-0 border-input"
                  :class="mapMode === m.id ? 'bg-gray-900 text-white' : 'text-gray-500 hover:bg-gray-100'"
                  :aria-pressed="mapMode === m.id"
                  :data-map-mode="m.id"
                  @click="onMapMode(m.id)">{{ m.label }}</button>
            </div>
          </div>
          <DerivedBitGrid v-if="mapMode === 'bits'" :width="firstWidth" :bit="bitOf" :count="countOf"
              :value="liveValues[inputNames[0]] ?? null" :name="inputNames[0] ?? ''"
              @pick="onBit"/>
          <div class="rounded-md border border-gray-300 overflow-hidden">
            <table class="w-full text-sm">
              <thead class="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
                <tr>
                  <th class="px-2 py-1.5 font-semibold">{{ mapMode === 'bits' ? 'Bits' : 'When' }} <span class="font-mono normal-case">{{ inputNames[0] }}</span> is</th>
                  <th class="w-6"></th>
                  <th class="px-2 py-1.5 font-semibold">Publish</th>
                  <th class="w-10"></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(e, i) in mapEntries" :key="i" class="border-t border-gray-200" data-map-row>
                  <td class="px-1.5 py-1">
                    <Input :model-value="scalarText(e?.From)" input-class="!h-8 font-mono"
                        @change="ev => setMapEntry(i, 'From', ev.target.value)"/>
                  </td>
                  <td class="text-center text-gray-400">→</td>
                  <td class="px-1.5 py-1">
                    <Input :model-value="scalarText(e?.To)" input-class="!h-8"
                        @change="ev => setMapEntry(i, 'To', ev.target.value)"/>
                  </td>
                  <td class="pr-1">
                    <Button variant="ghost" size="sm" class="text-gray-500 hover:text-red-600 px-2"
                        aria-label="Remove row" title="Remove row" @click="removeMapEntry(i)">
                      <i class="fa-solid fa-xmark text-xs"></i>
                    </Button>
                  </td>
                </tr>
                <tr class="border-t border-gray-200">
                  <td colspan="4" class="px-1.5 py-1">
                    <Button variant="outline" size="xs" class="gap-1.5" @click="addMapEntry">
                      <i class="fa-solid fa-plus text-xs"></i>
                      <span>Row</span>
                    </Button>
                  </td>
                </tr>
                <tr class="border-t border-gray-200 bg-gray-50" data-map-default>
                  <td class="px-3 py-1 text-gray-500">Anything else</td>
                  <td class="text-center text-gray-400">→</td>
                  <td class="px-1.5 py-1">
                    <Input :model-value="scalarText(rule.Default)" input-class="!h-8" placeholder="null"
                        @change="ev => setKey('Default', ev.target.value === '' ? undefined : parseScalar(ev.target.value))"/>
                  </td>
                  <td></td>
                </tr>
              </tbody>
            </table>
          </div>
          <Issues :problems="[...issues.at('Map'), ...issues.at('Default'), ...issues.at('Bit'), ...issues.at('Count')]"
              :warnings="[...warns.at('Map'), ...warns.at('Default'), ...warns.at('Bit'), ...warns.at('Count')]"/>
        </section>

        <section v-if="rule.Kind === 'Formula'" class="grid gap-2">
          <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Formula</div>
          <textarea ref="formula" :value="rule.Formula ?? ''" rows="3" spellcheck="false" data-field="Formula"
              class="w-full rounded-md border border-input bg-white px-3 py-2 font-mono text-sm resize-y"
              @input="setKey('Formula', $event.target.value)"></textarea>
          <div class="flex flex-wrap gap-1.5">
            <button v-for="n in inputNames" :key="n" type="button" :data-chip="n"
                class="rounded border border-gray-300 bg-white px-2 py-0.5 font-mono text-xs hover:border-gray-500"
                @click="insert('formula', n)">{{ n }}</button>
          </div>
          <div class="flex flex-wrap gap-1">
            <button v-for="f in FORMULA_FUNCTIONS" :key="f" type="button" :data-chip="f"
                class="rounded border border-gray-200 bg-gray-50 px-1.5 font-mono text-[11px] text-gray-700 hover:border-gray-400"
                @click="insert('formula', formulaChipText(f))">{{ f }}</button>
          </div>
          <Issues :problems="issues.at('Formula')" :warnings="warns.at('Formula')"/>
        </section>

        <section v-if="rule.Kind === 'Window'" class="grid gap-3">
          <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Window</div>
          <div class="flex flex-wrap w-fit max-w-full rounded-md border border-input overflow-hidden" role="group" aria-label="Function">
            <button v-for="f in WINDOW_FUNCTIONS" :key="f" type="button"
                class="flex items-center gap-1.5 px-2.5 h-8 text-sm border-r last:border-r-0 border-input"
                :class="rule.Function === f ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-100'"
                :aria-pressed="rule.Function === f"
                :data-function="f"
                @click="setKey('Function', f)">
              <span class="inline-block w-4 h-3 [&>svg]:w-full [&>svg]:h-full" v-html="WINDOW_ICONS[f]"></span>
              <span>{{ kindLabel(f) }}</span>
            </button>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-sm font-semibold text-gray-700 mr-1">Over the last</span>
            <Button v-for="p in PERIOD_PRESETS" :key="p.ms" size="xs" class="px-2.5"
                :variant="rule.Period === p.ms ? 'default' : 'outline'"
                :data-period="p.ms"
                @click="setKey('Period', p.ms)">{{ p.label }}</Button>
            <div class="w-28 shrink-0">
              <Input type="number" input-class="!h-8 font-mono" data-field="Period"
                  :model-value="numText('Period')" @update:model-value="v => setNumber('Period', v)"/>
            </div>
            <span class="text-xs text-gray-500">ms</span>
          </div>
          <Issues :problems="[...issues.at('Function'), ...issues.at('Period')]"
              :warnings="[...warns.at('Function'), ...warns.at('Period')]"/>
          <div class="grid gap-1.5">
            <div class="text-sm font-semibold text-gray-700">Of <span class="font-normal text-gray-400">({{ ofWhat }}, from the inputs)</span></div>
            <input ref="of" :value="rule.Of ?? ''" :placeholder="inputNames[0] ?? ''" spellcheck="false" data-field="Of"
                class="h-10 w-full max-w-md rounded-md border border-input bg-white px-3 font-mono text-sm"
                @input="setKey('Of', $event.target.value || undefined)"/>
            <OfChips :names="inputNames" @insert="t => insert('of', t)"/>
          </div>
        </section>

        <section v-if="SENTENCES[rule.Kind]" class="grid gap-2">
          <div class="text-xs font-bold uppercase tracking-wide text-gray-500">{{ kindLabel(rule.Kind) }}</div>
          <div class="text-sm text-gray-700 leading-loose flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>{{ SENTENCES[rule.Kind][0] }}</span>
            <input ref="of" :value="rule.Of ?? ''" :placeholder="inputNames[0] ?? ''" spellcheck="false" data-field="Of"
                class="h-9 w-64 max-w-full rounded-md border border-input bg-white px-3 font-mono text-sm"
                @input="setKey('Of', $event.target.value || undefined)"/>
            <span>{{ SENTENCES[rule.Kind][1] }}</span>
          </div>
          <OfChips :names="inputNames" @insert="t => insert('of', t)"/>
        </section>

        <template v-if="OF_KINDS.includes(rule.Kind)">
          <div v-if="copySources.length" class="max-w-xs -mt-3">
            <Control label="Copy from">
              <Select :model-value="null" @update:model-value="copyFrom">
                <SelectTrigger><SelectValue placeholder="Metric"/></SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="p in copySources" :key="p" :value="p">{{ p }}</SelectItem>
                </SelectContent>
              </Select>
            </Control>
          </div>
          <Issues :problems="issues.at('Of')" :warnings="warns.at('Of')"/>
        </template>

        <!-- When the rule is calculated -->
        <section class="grid gap-2">
          <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Calculate</div>
          <DerivedTrigger :trigger="rule.Trigger ?? null" :input-names="inputNames"
              @on="onTriggerOn" @from="onTriggerFrom" @time="onTriggerTime"/>
          <Issues :problems="issues.at('Trigger')" :warnings="warns.at('Trigger')"/>
        </section>

        <!-- Stale after and group -->
        <section class="grid gap-2">
          <div class="flex flex-wrap items-end gap-x-8 gap-y-3">
            <Control label="Stale after">
              <div class="flex flex-wrap items-center gap-1.5">
                <Button v-for="p in STALE_PRESETS" :key="String(p.ms)" size="xs" class="px-2.5"
                    :variant="(rule.Stale_After ?? null) === p.ms ? 'default' : 'outline'"
                    :data-stale="String(p.ms)"
                    @click="setKey('Stale_After', p.ms ?? undefined)">{{ p.label }}</Button>
                <div class="w-24 shrink-0">
                  <Input type="number" input-class="!h-8 font-mono" data-field="Stale_After"
                      :model-value="numText('Stale_After')" @update:model-value="v => setNumber('Stale_After', v)"/>
                </div>
                <span class="text-xs text-gray-500">ms</span>
              </div>
            </Control>
            <Control label="Group">
              <div class="w-40 shrink-0">
                <Input input-class="!h-8 font-mono" data-field="Group"
                    :model-value="rule.Group ?? ''" :disabled="OF_KINDS.includes(rule.Kind)"
                    :placeholder="OF_KINDS.includes(rule.Kind) ? '' : 'None'"
                    @update:model-value="v => setKey('Group', v ? v : undefined)"/>
              </div>
            </Control>
          </div>
          <Issues :problems="[...issues.at('Stale_After'), ...issues.at('Group')]"
              :warnings="[...warns.at('Stale_After'), ...warns.at('Group')]"/>
        </section>

        <Issues :problems="issues.rest" :warnings="warns.rest"/>

        <!-- The rule run over typed values or recent history. Kept
             mounted while closed, so the bit grid still gets the
             live values it shades. -->
        <section class="grid gap-2">
          <button type="button" class="text-xs font-bold uppercase tracking-wide text-gray-500 hover:text-gray-800 flex items-center gap-1.5 w-fit"
              :aria-expanded="previewOpen" data-preview-toggle
              @click="previewOpen = !previewOpen">
            <i class="fa-solid text-[10px]" :class="previewOpen ? 'fa-chevron-down' : 'fa-chevron-right'"></i>
            <span>Preview</span>
          </button>
          <DerivedPreview v-show="previewOpen"
              :rule="rule" :text="rawText" :path="path" :type="type" :spec="spec"
              :read-history="readHistory ?? undefined"
              @values="v => liveValues = v"/>
        </section>

        <!-- The rule as JSON, to read or edit. -->
        <section class="grid gap-2">
          <button type="button" class="text-xs font-bold uppercase tracking-wide text-gray-500 hover:text-gray-800 flex items-center gap-1.5 w-fit"
              :aria-expanded="rawOpen" data-json-toggle
              @click="rawOpen = !rawOpen">
            <i class="fa-solid text-[10px]" :class="rawOpen ? 'fa-chevron-down' : 'fa-chevron-right'"></i>
            <span>JSON</span>
          </button>
          <template v-if="rawOpen">
            <textarea :value="rawText" rows="8" spellcheck="false" data-json
                class="w-full rounded-md border border-input bg-gray-50 px-3 py-2 font-mono text-xs"
                @input="onRaw($event.target.value)"></textarea>
          </template>
        </section>
      </div>

    </div>
  </div>
</template>

<script>
import { h } from 'vue'
import { Limits, WINDOW_FUNCTIONS } from '@amrc-factoryplus/derived-metrics'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useConnectionStore } from '@/store/useConnectionStore'
import Control from './Control.vue'
import DerivedBitGrid from './DerivedBitGrid.vue'
import DerivedKindPicker from './DerivedKindPicker.vue'
import DerivedPreview from './DerivedPreview.vue'
import DerivedTrigger from './DerivedTrigger.vue'
import { WINDOW_ICONS } from './derived-icons.js'
import {
  FORMULA_FUNCTIONS, OF_KINDS, PERIOD_PRESETS, SCALE_PRESETS, SINGLE_INPUT_KINDS, STALE_PRESETS,
  applyScalePreset, bitWidth, copyFormula, ensureTrigger, formulaChipText, issuesByField, kindLabel,
  mapsBits, newInputName, parseRule, parseScalar, pickBits, ruleCheck, ruleText, scalarText,
  setKind, setMapBits, setTriggerOn, setTriggerTime, toggleTriggerFrom,
} from '@/lib/derived-rules.js'
import { inputType } from '@/lib/derived-preview.js'

/* The types a direct read may declare. Integers and floats may name
 * their byte order. */
const ORDERED = ['Int16', 'Int32', 'Int64', 'UInt16', 'UInt32', 'UInt64', 'Float', 'Double']
const INPUT_TYPES = [
  'Boolean', 'Int8', 'UInt8',
  ...ORDERED.flatMap(t => [t, `${t}LE`, `${t}BE`]),
  'String', 'Text', 'UUID', 'DateTime',
]

/* The fields the form shows issues beside. */
const FIELDS = [
  'Kind', 'Inputs', 'Trigger', 'Stale_After', 'Group',
  'Scale', 'Offset', 'Round', 'Bit', 'Count', 'Map', 'Default', 'Formula',
  'Function', 'Period', 'Of',
]

/* The words around Of for the kinds that count over time. */
const SENTENCES = {
  Count: ['Count each time', 'becomes true'],
  Time_Between: ['Seconds from one time', 'becomes true to the next'],
  Time_In_State: ['Seconds', 'has been true'],
}

const MAP_MODES = [
  { id: 'value', label: 'Whole value' },
  { id: 'bits', label: 'Bits' },
]

/* A list of problems and warnings under a field. */
const Issues = {
  props: { problems: { type: Array, default: () => [] }, warnings: { type: Array, default: () => [] } },
  setup (props) {
    return () => (props.problems.length || props.warnings.length)
      ? h('ul', { class: 'grid gap-1 text-xs' }, [
        ...props.problems.map(m => h('li', { class: 'rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-red-700' }, m)),
        ...props.warnings.map(m => h('li', { class: 'rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-amber-700' }, m)),
      ])
      : null
  },
}

/* Chips that put an input's name, or a comparison, into Of. */
const OfChips = {
  props: { names: { type: Array, default: () => [] } },
  emits: ['insert'],
  setup (props, { emit }) {
    const chip = (text, label, mono) => h('button', {
      type: 'button',
      class: `rounded border border-gray-300 bg-white px-2 py-0.5 text-xs hover:border-gray-500${mono ? ' font-mono' : ''}`,
      'data-chip': label,
      onClick: () => emit('insert', text),
    }, label)
    return () => h('div', { class: 'flex flex-wrap gap-1.5' }, [
      ...props.names.map(n => chip(n, n, true)),
      chip(' == ', '==', true),
      chip('not ', 'not', false),
    ])
  },
}

export default {
  name: 'DerivedRuleForm',

  components: {
    Button, Checkbox, Control, DerivedBitGrid, DerivedKindPicker, DerivedPreview, DerivedTrigger,
    Input, Issues, OfChips, Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  },

  setup () {
    return { conn: useConnectionStore() }
  },

  props: {
    /* The rule's text, as Derived holds it. */
    text: { type: String, default: '' },
    /* The metric's path and type. */
    path: { type: String, required: true },
    type: { type: String, default: '' },
    /* The device, from deviceSpec, with the editor's unsaved changes. */
    spec: { type: Object, required: true },
    /* The device's connections, first connection first, each
     * `{ uuid, name, driverName }`. */
    connections: { type: Array, default: () => [] },
    /* The connections a scan is loaded for. */
    pickConnections: { type: Array, default: () => [] },
    /* Whether the node's Edge Agent runs rules: yes, no or unknown. */
    agentRules: { type: String, default: 'unknown' },
    /* The inputs' stored history for the preview's Recent data:
     * (paths, from, to) => Promise<Map<path, [{ t, value }]>>. */
    readHistory: { type: Function, default: null },
  },

  emits: ['update', 'unit', 'pick-input'],

  data () {
    return {
      WINDOW_FUNCTIONS, OF_KINDS, SCALE_PRESETS, INPUT_TYPES, FORMULA_FUNCTIONS, PERIOD_PRESETS,
      STALE_PRESETS, SENTENCES, MAP_MODES, WINDOW_ICONS, MAX_INPUTS: Limits.inputs,
      rule: parseRule(this.text),
      rawText: this.text,
      rawOpen: false,
      previewOpen: false,
      /* The inputs' values in the preview, by name, for the bit grid. */
      liveValues: {},
    }
  },

  computed: {
    check () {
      return ruleCheck(this.spec, this.path, this.rawText, this.type)
    },

    issues () {
      return issuesByField(this.check.problems, [...FIELDS, ...this.inputNames.map(n => `Inputs.${n}`)])
    },

    warns () {
      return issuesByField(this.check.warnings, [...FIELDS, ...this.inputNames.map(n => `Inputs.${n}`)])
    },

    inputNames () {
      const i = this.rule?.Inputs
      return i && typeof i === 'object' ? Object.keys(i) : []
    },

    /* A kind of one input has no Input button once it has one. */
    canAddInput () {
      return !(SINGLE_INPUT_KINDS.includes(this.rule?.Kind) && this.inputNames.length >= 1)
    },

    /* Metrics an input may take: those of the device that are not
     * derived, this one aside. */
    metricChoices () {
      return Object.entries(this.spec.metrics ?? {})
        .filter(([p, m]) => p !== this.path && m.derived === undefined)
        .map(([p]) => p)
        .sort()
    },

    /* Derived metrics whose formula can be copied into Of. */
    copySources () {
      return Object.entries(this.spec.metrics ?? {})
        .filter(([p, m]) => p !== this.path && m.derived !== undefined)
        .map(([p]) => p)
        .sort()
    },

    firstConnection () {
      return this.connections[0]?.uuid ?? null
    },

    firstType () {
      return inputType(this.rule, this.spec, this.inputNames[0])
    },

    firstWidth () {
      return bitWidth(this.firstType)
    },

    firstIsBoolean () {
      return /^Boolean/.test(String(this.firstType ?? ''))
    },

    bitOf () {
      return Number.isInteger(this.rule?.Bit) ? this.rule.Bit : 0
    },

    countOf () {
      return Number.isInteger(this.rule?.Count) ? this.rule.Count : 1
    },

    bitsLabel () {
      return this.countOf > 1
        ? `bits ${this.bitOf} to ${this.bitOf + this.countOf - 1}`
        : `bit ${this.bitOf}`
    },

    mapMode () {
      return mapsBits(this.rule) ? 'bits' : 'value'
    },

    mapEntries () {
      return Array.isArray(this.rule?.Map) ? this.rule.Map : []
    },

    ofWhat () {
      return ['Time_True', 'Edges'].includes(this.rule?.Function) ? 'true or false' : 'a number'
    },

    presetId () {
      const scale = this.rule?.Scale ?? 1
      const offset = this.rule?.Offset ?? 0
      return SCALE_PRESETS.find(p => p.Scale === scale && p.Offset === offset)?.id ?? null
    },
  },

  watch: {
    /* A change from outside the form, such as a pick from a scan. */
    text (t) {
      if (t === this.rawText) return
      this.rawText = t
      this.rule = parseRule(t)
    },
  },

  methods: {
    parseScalar,
    scalarText,
    kindLabel,
    formulaChipText,

    /* Write the rule back as text. */
    commit () {
      this.rawText = ruleText(this.rule)
      this.$emit('update', this.rawText)
    },

    onRaw (text) {
      this.rawText = text
      const r = parseRule(text)
      if (r) this.rule = r
      this.$emit('update', text)
    },

    onKind (kind) {
      if (kind === this.rule.Kind) return
      setKind(this.rule, kind)
      this.commit()
    },

    input (name) {
      return this.rule.Inputs[name]
    },

    /* What an input reads: its metric or its address. */
    inputSource (name) {
      const i = this.rule.Inputs?.[name]
      return i?.Metric || i?.Address || ''
    },

    isDirect (name) {
      return typeof this.input(name)?.Address === 'string'
    },

    inputConnection (name) {
      const c = this.input(name)?.Connection
      return typeof c === 'string' && c !== '' ? c : this.firstConnection
    },

    /* The address field titles of a direct read's driver, and whether
     * it takes a path. */
    presentation (name) {
      const c = this.conn.data.find(x => x.uuid === this.inputConnection(name))
      const driver = c?.configuration?.driver
      const p = driver?.presentation
      return {
        address: p?.address?.title || 'Address',
        path: p?.path?.title || 'Path',
        hidePath: p?.path?.hidden === true || driver?.metricPaths === false,
      }
    },

    setKey (key, value) {
      if (value === undefined) delete this.rule[key]
      else this.rule[key] = value
      this.commit()
    },

    numText (key) {
      return this.rule[key] === undefined ? '' : this.rule[key]
    },

    setNumber (key, v) {
      this.setKey(key, v === '' || v === null || v === undefined ? undefined : Number(v))
    },

    setInputKey (name, key, value) {
      const i = this.input(name)
      if (value === undefined) delete i[key]
      else i[key] = value
      /* A second input that can change needs a trigger: the one its
       * sources suggest. */
      ensureTrigger(this.rule, this.spec)
      this.commit()
    },

    setInputConnection (name, uuid) {
      const i = this.input(name)
      if (!uuid || uuid === this.firstConnection) delete i.Connection
      else i.Connection = uuid
      this.commit()
    },

    setSourceKind (name, kind) {
      const type = this.input(name)?.Type
      this.rule.Inputs[name] = kind === 'address'
        ? { Address: '', Type: type ?? 'Double' }
        : { Metric: '' }
      this.commit()
    },

    addInput () {
      this.rule.Inputs ??= {}
      this.rule.Inputs[newInputName(this.rule)] = { Metric: '' }
      this.commit()
    },

    removeInput (name) {
      delete this.rule.Inputs[name]
      const from = this.rule.Trigger?.From
      if (Array.isArray(from)) this.rule.Trigger.From = from.filter(f => f !== name)
      this.commit()
    },

    /* Rename an input, keeping its place and the trigger's list. */
    renameInput (from, to) {
      to = String(to ?? '').trim()
      if (!to || to === from || to in this.rule.Inputs) return
      this.rule.Inputs = Object.fromEntries(Object.entries(this.rule.Inputs)
        .map(([k, v]) => [k === from ? to : k, v]))
      const list = this.rule.Trigger?.From
      if (Array.isArray(list)) this.rule.Trigger.From = list.map(f => (f === from ? to : f))
      this.commit()
    },

    onPreset (id) {
      const p = SCALE_PRESETS.find(x => x.id === id)
      if (!p) return
      applyScalePreset(this.rule, p)
      this.commit()
      if (p.unit) this.$emit('unit', p.unit)
    },

    onBit (bit, extend) {
      pickBits(this.rule, bit, extend)
      this.commit()
    },

    onMapMode (mode) {
      setMapBits(this.rule, mode === 'bits')
      this.commit()
    },

    setMapEntry (i, key, text) {
      this.rule.Map[i] = { ...this.rule.Map[i], [key]: parseScalar(text) }
      this.commit()
    },

    addMapEntry () {
      if (!Array.isArray(this.rule.Map)) this.rule.Map = []
      this.rule.Map.push({ From: this.rule.Map.length, To: '' })
      this.commit()
    },

    removeMapEntry (i) {
      this.rule.Map.splice(i, 1)
      this.commit()
    },

    /* Put text into the Formula or Of field at the cursor. */
    insert (field, text) {
      const el = this.$refs[field]
      const key = field === 'formula' ? 'Formula' : 'Of'
      const now = this.rule[key] ?? ''
      const start = el?.selectionStart ?? now.length
      const end = el?.selectionEnd ?? start
      this.setKey(key, now.slice(0, start) + text + now.slice(end))
      this.$nextTick(() => {
        const e = this.$refs[field]
        if (!e) return
        e.focus()
        e.selectionStart = e.selectionEnd = start + text.length
      })
    },

    copyFrom (path) {
      if (!path) return
      if (copyFormula(this.rule, parseRule(this.spec.metrics?.[path]?.derived))) {
        ensureTrigger(this.rule, this.spec)
        this.commit()
      }
    },

    onTriggerOn (on) {
      setTriggerOn(this.rule, on, this.spec)
      this.commit()
    },

    onTriggerFrom (name) {
      toggleTriggerFrom(this.rule, name)
      this.commit()
    },

    onTriggerTime (key, value) {
      setTriggerTime(this.rule, key, value)
      this.commit()
    },
  },
}
</script>

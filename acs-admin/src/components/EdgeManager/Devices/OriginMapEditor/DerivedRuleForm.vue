<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The form for a derived metric's rule (section 13.3 of
   - docs/design/2026-12-01-derived-metrics-design.md). It edits the rule
   - as an object and gives it back whole as text, which the metric holds
   - under Derived. Every edit is checked by the rule library with the
   - rest of the device, and each problem or warning is shown beside the
   - field it concerns. -->
<template>
  <div class="grid gap-4">
    <div v-if="agentRules === 'no'"
        class="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 flex items-center gap-2">
      <i class="fa-solid fa-triangle-exclamation text-xs"></i>
      <span>Edge Agent does not run derived metrics</span>
    </div>

    <!-- Text that is not a JSON object is shown as it is. -->
    <div v-if="!rule || rawOpen" class="grid gap-2">
      <Control label="Rule (JSON)">
        <textarea :value="rawText" rows="8" spellcheck="false"
            class="w-full rounded-md border border-input bg-white px-3 py-2 font-mono text-xs"
            @input="onRaw($event.target.value)"></textarea>
      </Control>
      <Issues :problems="check.problems.map(i => i.message)" :warnings="[]"/>
      <div v-if="rule">
        <Button variant="outline" size="sm" @click="rawOpen = false">Form</Button>
      </div>
    </div>

    <template v-else>
      <!-- Kind -->
      <div class="grid gap-3 @md:grid-cols-[1fr_auto] items-end">
        <Control label="Kind">
          <Select :model-value="rule.Kind" @update:model-value="onKind">
            <SelectTrigger :class="issues.at('Kind').length ? 'bg-red-100' : ''"><SelectValue placeholder="Kind"/></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="k in KINDS" :key="k" :value="k">{{ kindLabel(k) }}</SelectItem>
            </SelectContent>
          </Select>
        </Control>
        <Button variant="outline" size="sm" @click="rawOpen = true">JSON</Button>
      </div>
      <Issues :problems="issues.at('Kind')"/>

      <!-- Inputs -->
      <div class="grid gap-2">
        <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Inputs</div>
        <div v-for="name in inputNames" :key="name"
            class="rounded-md border border-gray-300 bg-white p-3 grid gap-2">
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
        <div>
          <Button variant="outline" size="sm" class="gap-1.5" @click="addInput">
            <i class="fa-solid fa-plus text-xs"></i>
            <span>Input</span>
          </Button>
        </div>
        <Issues :problems="issues.at('Inputs')" :warnings="warns.at('Inputs')"/>
      </div>

      <!-- The kind's own fields -->
      <div class="grid gap-3">
        <template v-if="rule.Kind === 'Scale'">
          <Control label="Conversion">
            <Select :model-value="presetId" @update:model-value="onPreset">
              <SelectTrigger><SelectValue placeholder="None"/></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="p in SCALE_PRESETS" :key="p.id" :value="p.id">{{ p.label }}</SelectItem>
              </SelectContent>
            </Select>
          </Control>
          <div class="grid gap-3 @md:grid-cols-3 items-end">
            <Control label="Scale">
              <Input type="number" :model-value="numText('Scale')" @update:model-value="v => setNumber('Scale', v)"/>
            </Control>
            <Control label="Offset">
              <Input type="number" :model-value="numText('Offset')" @update:model-value="v => setNumber('Offset', v)"/>
            </Control>
            <label class="flex items-center gap-2 h-10 text-sm">
              <Checkbox :model-value="rule.Round === true" @update:model-value="v => setKey('Round', v ? true : undefined)"/>
              <span>Round</span>
            </label>
          </div>
          <Issues :problems="[...issues.at('Scale'), ...issues.at('Offset'), ...issues.at('Round')]"
              :warnings="[...warns.at('Scale'), ...warns.at('Offset'), ...warns.at('Round')]"/>
        </template>

        <template v-if="rule.Kind === 'Bit' || rule.Kind === 'Map'">
          <div class="grid gap-3 @md:grid-cols-2">
            <Control label="Bit">
              <Input type="number" :model-value="numText('Bit')" @update:model-value="v => setNumber('Bit', v)"/>
            </Control>
            <Control label="Count">
              <Input type="number" :model-value="numText('Count')" @update:model-value="v => setNumber('Count', v)"/>
            </Control>
          </div>
          <Issues :problems="[...issues.at('Bit'), ...issues.at('Count')]" :warnings="[...warns.at('Bit'), ...warns.at('Count')]"/>
        </template>

        <template v-if="rule.Kind === 'Map'">
          <div class="grid gap-2">
            <div class="grid grid-cols-[1fr_1fr_auto] gap-2 text-sm font-semibold text-gray-700">
              <div>From</div><div>To</div><div></div>
            </div>
            <div v-for="(e, i) in mapEntries" :key="i" class="grid grid-cols-[1fr_1fr_auto] gap-2">
              <Input :model-value="scalarText(e?.From)" @change="ev => setMapEntry(i, 'From', ev.target.value)"/>
              <Input :model-value="scalarText(e?.To)" @change="ev => setMapEntry(i, 'To', ev.target.value)"/>
              <Button variant="ghost" size="sm" class="text-gray-500 hover:text-red-600"
                  aria-label="Remove entry" title="Remove entry" @click="removeMapEntry(i)">
                <i class="fa-solid fa-trash text-xs"></i>
              </Button>
            </div>
            <div>
              <Button variant="outline" size="sm" class="gap-1.5" @click="addMapEntry">
                <i class="fa-solid fa-plus text-xs"></i>
                <span>Entry</span>
              </Button>
            </div>
            <Control label="Default">
              <Input :model-value="scalarText(rule.Default)"
                  @change="ev => setKey('Default', ev.target.value === '' ? undefined : parseScalar(ev.target.value))"/>
            </Control>
            <Issues :problems="[...issues.at('Map'), ...issues.at('Default')]" :warnings="[...warns.at('Map'), ...warns.at('Default')]"/>
          </div>
        </template>

        <template v-if="rule.Kind === 'Formula'">
          <Control label="Formula">
            <Input :model-value="rule.Formula ?? ''" class="font-mono"
                @update:model-value="v => setKey('Formula', v ?? '')"/>
          </Control>
          <Issues :problems="issues.at('Formula')" :warnings="warns.at('Formula')"/>
        </template>

        <template v-if="rule.Kind === 'Window'">
          <div class="grid gap-3 @md:grid-cols-2">
            <Control label="Function">
              <Select :model-value="rule.Function ?? null" @update:model-value="v => setKey('Function', v)">
                <SelectTrigger><SelectValue placeholder="Function"/></SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="f in WINDOW_FUNCTIONS" :key="f" :value="f">{{ f }}</SelectItem>
                </SelectContent>
              </Select>
            </Control>
            <Control label="Period (ms)">
              <Input type="number" :model-value="numText('Period')" @update:model-value="v => setNumber('Period', v)"/>
            </Control>
          </div>
          <Issues :problems="[...issues.at('Function'), ...issues.at('Period')]"
              :warnings="[...warns.at('Function'), ...warns.at('Period')]"/>
        </template>

        <template v-if="OF_KINDS.includes(rule.Kind)">
          <div class="grid gap-3 @md:grid-cols-[1fr_12rem] items-end">
            <Control label="Of">
              <Input :model-value="rule.Of ?? ''" class="font-mono"
                  @update:model-value="v => setKey('Of', v ? v : undefined)"/>
            </Control>
            <Control v-if="copySources.length" label="Copy from">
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
      </div>

      <!-- When the rule is calculated, and its group -->
      <div v-if="showTrigger" class="grid gap-3">
        <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Trigger</div>
        <Control label="Calculate">
          <Select :model-value="choice" @update:model-value="onChoice">
            <SelectTrigger :class="issues.at('Trigger').length ? 'bg-red-100' : ''">
              <SelectValue placeholder="Choose"/>
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="c in TRIGGER_CHOICES" :key="c.id" :value="c.id">{{ c.label }}</SelectItem>
            </SelectContent>
          </Select>
        </Control>
        <div v-if="choice === 'from'" class="flex flex-wrap gap-3">
          <label v-for="n in inputNames" :key="n" class="flex items-center gap-2 text-sm">
            <Checkbox :model-value="fromList.includes(n)" @update:model-value="v => toggleFrom(n, v)"/>
            <span>{{ n }}</span>
          </label>
        </div>
        <div class="grid gap-3 @md:grid-cols-3">
          <Control v-if="choice === 'wait' || choice === 'from'" label="Wait (ms)">
            <Input type="number" :model-value="triggerText('Wait')" @update:model-value="v => setTriggerNumber('Wait', v)"/>
          </Control>
          <Control v-if="choice === 'interval'" label="Every (ms)">
            <Input type="number" :model-value="triggerText('Every')" @update:model-value="v => setTriggerNumber('Every', v)"/>
          </Control>
          <Control label="Stale after (ms)">
            <Input type="number" :model-value="numText('Stale_After')" @update:model-value="v => setNumber('Stale_After', v)"/>
          </Control>
          <Control v-if="!OF_KINDS.includes(rule.Kind)" label="Group">
            <Input :model-value="rule.Group ?? ''" @update:model-value="v => setKey('Group', v ? v : undefined)"/>
          </Control>
        </div>
        <Issues :problems="[...issues.at('Trigger'), ...issues.at('Stale_After'), ...issues.at('Group')]"
            :warnings="[...warns.at('Trigger'), ...warns.at('Stale_After'), ...warns.at('Group')]"/>
        <div v-if="choice === 'all'">
          <button type="button" class="text-xs text-gray-500 hover:text-gray-800 flex items-center gap-1"
              @click="advancedOpen = !advancedOpen">
            <i class="fa-solid text-[10px]" :class="advancedOpen ? 'fa-chevron-down' : 'fa-chevron-right'"></i>
            <span>Advanced</span>
          </button>
          <div v-if="advancedOpen" class="mt-2 grid gap-3 @md:grid-cols-3">
            <Control label="Within (ms)">
              <Input type="number" :model-value="triggerText('Within')" @update:model-value="v => setTriggerNumber('Within', v)"/>
            </Control>
          </div>
        </div>
      </div>
      <div v-else-if="!OF_KINDS.includes(rule.Kind)" class="grid gap-3 @md:grid-cols-3">
        <Control label="Group">
          <Input :model-value="rule.Group ?? ''" @update:model-value="v => setKey('Group', v ? v : undefined)"/>
        </Control>
      </div>

      <Issues :problems="issues.rest" :warnings="warns.rest"/>
    </template>

    <!-- Test panel -->
    <div v-if="rule" class="rounded-md border border-gray-300">
      <button type="button" class="w-full flex items-center gap-2 px-3 py-2 text-xs font-bold uppercase tracking-wide text-gray-500"
          @click="testOpen = !testOpen">
        <i class="fa-solid text-[10px]" :class="testOpen ? 'fa-chevron-down' : 'fa-chevron-right'"></i>
        <span>Test</span>
      </button>
      <div v-if="testOpen" class="grid gap-2 px-3 pb-3">
        <div class="grid grid-cols-[6rem_1fr_1fr_auto] gap-2 text-sm font-semibold text-gray-700">
          <div>Time (ms)</div><div>Input</div><div>Value</div><div></div>
        </div>
        <div v-for="(s, i) in samples" :key="i" class="grid grid-cols-[6rem_1fr_1fr_auto] gap-2">
          <Input type="number" :model-value="s.t" @update:model-value="v => s.t = v"/>
          <Select :model-value="s.input" @update:model-value="v => s.input = v">
            <SelectTrigger><SelectValue placeholder="Input"/></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="n in inputNames" :key="n" :value="n">{{ n }}</SelectItem>
            </SelectContent>
          </Select>
          <Input :model-value="s.value" @update:model-value="v => s.value = v"/>
          <Button variant="ghost" size="sm" class="text-gray-500 hover:text-red-600"
              aria-label="Remove sample" title="Remove sample" @click="samples.splice(i, 1)">
            <i class="fa-solid fa-trash text-xs"></i>
          </Button>
        </div>
        <div class="flex gap-2">
          <Button variant="outline" size="sm" class="gap-1.5" @click="addSample">
            <i class="fa-solid fa-plus text-xs"></i>
            <span>Sample</span>
          </Button>
          <Button size="sm" :disabled="!samples.length || check.problems.length > 0" @click="runTest">Run</Button>
        </div>
        <div v-if="testError" class="text-xs text-red-700">{{ testError }}</div>
        <table v-if="testResults" class="text-sm">
          <thead>
            <tr class="text-left text-gray-700">
              <th class="pr-4 font-semibold">Time (ms)</th>
              <th class="pr-4 font-semibold">Value</th>
              <th class="font-semibold">Reason</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in testResults" :key="i">
              <td class="pr-4 tabular-nums">{{ r.t }}</td>
              <td class="pr-4 font-mono">{{ r.value === null ? 'null' : String(r.value) }}</td>
              <td class="text-gray-500">{{ r.reason ?? '' }}</td>
            </tr>
            <tr v-if="!testResults.length"><td colspan="3" class="text-gray-500">No results</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<script>
import { h } from 'vue'
import { KINDS, WINDOW_FUNCTIONS } from '@amrc-factoryplus/derived-metrics'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useConnectionStore } from '@/store/useConnectionStore'
import Control from './Control.vue'
import {
  OF_KINDS, SCALE_PRESETS, TRIGGER_CHOICES,
  applyScalePreset, chooseTrigger, copyFormula, ensureTrigger, issuesByField, liveInputs,
  newInputName, parseRule, parseScalar, ruleCheck, ruleText, scalarText,
  setKind, triggerChoice,
} from '@/lib/derived-rules.js'
import { runTest } from '@/lib/derived-test-panel.js'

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

/* A list of problems and warnings under a field. */
const Issues = {
  props: { problems: { type: Array, default: () => [] }, warnings: { type: Array, default: () => [] } },
  setup (props) {
    return () => (props.problems.length || props.warnings.length)
      ? h('ul', { class: 'grid gap-1 text-xs' }, [
        ...props.problems.map(m => h('li', { class: 'text-red-700' }, m)),
        ...props.warnings.map(m => h('li', { class: 'text-amber-700' }, m)),
      ])
      : null
  },
}

export default {
  name: 'DerivedRuleForm',

  components: {
    Button, Checkbox, Control, Input, Issues,
    Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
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
  },

  emits: ['update', 'unit', 'pick-input'],

  data () {
    return {
      KINDS, WINDOW_FUNCTIONS, OF_KINDS, SCALE_PRESETS, TRIGGER_CHOICES, INPUT_TYPES,
      rule: parseRule(this.text),
      rawText: this.text,
      rawOpen: false,
      advancedOpen: false,
      testOpen: false,
      samples: [],
      testResults: null,
      testError: null,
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

    showTrigger () {
      return !!this.rule?.Trigger || liveInputs(this.rule, this.spec) > 1
    },

    choice () {
      return triggerChoice(this.rule?.Trigger)
    },

    fromList () {
      return Array.isArray(this.rule?.Trigger?.From) ? this.rule.Trigger.From : []
    },

    mapEntries () {
      return Array.isArray(this.rule?.Map) ? this.rule.Map : []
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

    kindLabel (k) {
      return k.replace(/_/g, ' ')
    },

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
      setKind(this.rule, kind)
      this.commit()
    },

    input (name) {
      return this.rule.Inputs[name]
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

    copyFrom (path) {
      if (!path) return
      if (copyFormula(this.rule, parseRule(this.spec.metrics?.[path]?.derived))) {
        ensureTrigger(this.rule, this.spec)
        this.commit()
      }
    },

    onChoice (choice) {
      chooseTrigger(this.rule, choice, this.spec)
      this.commit()
    },

    toggleFrom (name, on) {
      const list = this.fromList.filter(f => f !== name)
      if (on) list.push(name)
      this.rule.Trigger.From = this.inputNames.filter(n => list.includes(n))
      this.commit()
    },

    triggerText (key) {
      return this.rule.Trigger?.[key] ?? ''
    },

    setTriggerNumber (key, v) {
      if (!this.rule.Trigger) return
      if (v === '' || v === null || v === undefined) delete this.rule.Trigger[key]
      else this.rule.Trigger[key] = Number(v)
      this.commit()
    },

    addSample () {
      const last = this.samples[this.samples.length - 1]
      this.samples.push({ t: last ? Number(last.t) + 1000 : 0, input: this.inputNames[0] ?? null, value: '' })
    },

    runTest () {
      const metrics = { ...this.spec.metrics, [this.path]: { type: this.type, derived: this.rawText } }
      const { results, error } = runTest({ ...this.spec, metrics }, this.path, this.samples)
      this.testResults = results
      this.testError = error
    },
  },
}
</script>

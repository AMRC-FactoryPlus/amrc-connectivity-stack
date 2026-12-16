<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -
  - When a derived metric is calculated: a card for each trigger, with a
  - picture of when it publishes, and the chosen trigger's own settings.
  -->

<template>
  <div class="grid gap-3">
    <div class="grid gap-2 @xl:grid-cols-3" role="radiogroup" aria-label="Calculate">
      <button v-for="c in TRIGGER_CARDS" :key="c.on" type="button" role="radio"
          class="rounded-md border bg-white px-3 py-2 text-left transition-colors min-w-0
            grid grid-cols-[5rem_1fr] gap-x-3 items-center @xl:block"
          :class="on === c.on
            ? 'border-gray-900 ring-1 ring-gray-900'
            : 'border-gray-300 hover:border-gray-400 hover:bg-gray-50'"
          :aria-checked="on === c.on"
          :data-trigger="c.on"
          @click="$emit('on', c.on)">
        <span class="block h-7 row-span-2 [&>svg]:w-full [&>svg]:h-full" v-html="TRIGGER_ICONS[c.on]"></span>
        <span class="block text-sm font-semibold text-gray-900 @xl:mt-1">{{ c.title }}</span>
        <span class="block text-xs text-gray-500">{{ c.sub }}</span>
      </button>
    </div>

    <div class="flex flex-wrap items-end gap-x-6 gap-y-3">
      <template v-if="on === 'Change'">
        <Control v-if="inputNames.length > 1" label="Inputs that start it">
          <div class="flex flex-wrap gap-1.5">
            <button v-for="n in inputNames" :key="n" type="button"
                class="rounded border px-2 py-0.5 font-mono text-xs"
                :class="starts(n) ? 'bg-blue-50 border-blue-300 text-blue-800' : 'bg-white border-gray-300 text-gray-500'"
                :aria-pressed="starts(n)"
                :data-from="n"
                @click="$emit('from', n)">{{ n }}</button>
          </div>
        </Control>
        <Control label="Wait">
          <TimeField :value="trigger?.Wait" :max="2000" data-time="Wait" @set="v => $emit('time', 'Wait', v)"/>
        </Control>
      </template>
      <Control v-else-if="on === 'All'" label="Within">
        <TimeField :value="trigger?.Within" :max="5000" data-time="Within" @set="v => $emit('time', 'Within', v)"/>
      </Control>
      <Control v-else label="Every">
        <div class="flex flex-wrap items-center gap-1.5">
          <Button v-for="p in EVERY_PRESETS" :key="p.ms" size="xs" class="px-2.5"
              :variant="trigger?.Every === p.ms ? 'default' : 'outline'"
              :data-every="p.ms"
              @click="$emit('time', 'Every', p.ms)">{{ p.label }}</Button>
          <div class="w-24 shrink-0">
            <Input type="number" input-class="!h-8 font-mono" :model-value="trigger?.Every ?? ''"
                data-time="Every"
                @change="e => $emit('time', 'Every', e.target.value)"/>
          </div>
          <span class="text-xs text-gray-500">ms</span>
        </div>
      </Control>
    </div>
  </div>
</template>

<script>
import { h } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { EVERY_PRESETS, triggerOn } from '@/lib/derived-rules.js'
import Control from './Control.vue'
import { TRIGGER_CARDS, TRIGGER_ICONS } from './derived-icons.js'

/* A time in ms: a slider and a field. An empty field is no time. */
const TimeField = {
  props: { value: { default: undefined }, max: { type: Number, default: 2000 } },
  emits: ['set'],
  setup (props, { emit }) {
    return () => h('div', { class: 'flex items-center gap-2' }, [
      h('input', {
        type: 'range', min: 0, max: props.max, value: props.value ?? 0,
        class: 'w-32 @xl:w-40 accent-gray-900',
        'aria-label': 'ms',
        onChange: e => emit('set', Number(e.target.value) || ''),
      }),
      h('div', { class: 'w-24 shrink-0' }, h(Input, {
        type: 'number', inputClass: '!h-8 font-mono', modelValue: props.value ?? '',
        onChange: e => emit('set', e.target.value),
      })),
      h('span', { class: 'text-xs text-gray-500' }, 'ms'),
    ])
  },
}

export default {
  name: 'DerivedTrigger',

  components: { Button, Control, Input, TimeField },

  props: {
    trigger: { type: Object, default: null },
    inputNames: { type: Array, default: () => [] },
  },

  emits: ['on', 'from', 'time'],

  data () {
    return { TRIGGER_CARDS, TRIGGER_ICONS, EVERY_PRESETS }
  },

  computed: {
    on () {
      return triggerOn(this.trigger)
    },
  },

  methods: {
    starts (n) {
      const from = this.trigger?.From
      return !Array.isArray(from) || from.includes(n)
    },
  },
}
</script>

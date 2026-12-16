<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -
  - The derived metric form's kind picker: a card with a picture for
  - each kind, in two groups.
  -->

<template>
  <div class="grid gap-x-4 gap-y-3 @xl:grid-cols-2" role="radiogroup" aria-label="Kind">
    <div v-for="g in KIND_GROUPS" :key="g.label" class="min-w-0">
      <div class="text-[11px] uppercase tracking-wide text-gray-400 border-b border-gray-200 pb-0.5 mb-2">{{ g.label }}</div>
      <div class="grid grid-cols-4 gap-1.5">
        <button v-for="k in g.kinds" :key="k" type="button" role="radio"
            class="rounded-md border px-1 pt-2 pb-1.5 text-center bg-white transition-colors min-w-0"
            :class="kind === k
              ? 'border-gray-900 ring-1 ring-gray-900 text-gray-900'
              : 'border-gray-300 text-gray-600 hover:border-gray-400 hover:bg-gray-50'"
            :aria-checked="kind === k"
            :data-kind="k"
            @click="$emit('pick', k)">
          <span class="block h-6 [&>svg]:w-full [&>svg]:h-full"
              :class="kind === k ? 'text-blue-600' : 'text-gray-400'"
              v-html="KIND_ICONS[k]"></span>
          <span class="block text-xs font-semibold leading-tight mt-1 break-words">{{ kindLabel(k) }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script>
import { KIND_GROUPS, kindLabel } from '@/lib/derived-rules.js'
import { KIND_ICONS } from './derived-icons.js'

export default {
  name: 'DerivedKindPicker',

  props: {
    kind: { type: String, default: null },
  },

  emits: ['pick'],

  data () {
    return { KIND_GROUPS, KIND_ICONS }
  },

  methods: { kindLabel },
}
</script>

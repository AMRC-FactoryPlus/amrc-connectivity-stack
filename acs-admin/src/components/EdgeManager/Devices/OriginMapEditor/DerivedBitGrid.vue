<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -
  - The bits of an input value, highest first, for a Bit rule or a Map
  - rule by bits. The picked field is filled, and the bits that are set
  - in the input's value are shaded when the value is known. A click
  - picks a bit and a shift-click extends the field to it.
  -->

<template>
  <div class="grid gap-2 min-w-0">
    <div class="grid gap-1 max-w-[36rem]" :style="{ gridTemplateColumns: `repeat(${Math.min(width, 16)}, minmax(0, 1fr))` }">
      <button v-for="i in order" :key="i" type="button"
          class="aspect-square rounded border text-[10px] font-mono grid place-items-center select-none"
          :class="cellClass(i)"
          :data-bit="i"
          :aria-pressed="picked(i)"
          @click="e => $emit('pick', i, e.shiftKey)">{{ i }}</button>
    </div>
    <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
      <span>Click a bit. Shift-click to extend.</span>
      <span v-if="known" class="font-mono">{{ name }} = {{ value }} = {{ binary }}</span>
    </div>
  </div>
</template>

<script>
export default {
  name: 'DerivedBitGrid',

  props: {
    width: { type: Number, default: 16 },
    bit: { type: Number, default: 0 },
    count: { type: Number, default: 1 },
    /* The input's value, when known. */
    value: { default: null },
    /* The input's name. */
    name: { type: String, default: '' },
  },

  emits: ['pick'],

  computed: {
    order () {
      return Array.from({ length: this.width }, (_, i) => this.width - 1 - i)
    },

    known () {
      return typeof this.value === 'number' && Number.isInteger(this.value)
        || (typeof this.value === 'string' && /^-?\d+$/.test(this.value.trim()))
    },

    big () {
      if (!this.known) return null
      const n = BigInt(String(this.value).trim())
      const mod = 1n << BigInt(this.width)
      return ((n % mod) + mod) % mod
    },

    binary () {
      return this.big.toString(2).padStart(this.width, '0').replace(/(.{4})(?=.)/g, '$1 ')
    },
  },

  methods: {
    picked (i) {
      return i >= this.bit && i < this.bit + this.count
    },

    set (i) {
      return this.known && ((this.big >> BigInt(i)) & 1n) === 1n
    },

    cellClass (i) {
      if (this.picked(i))
        return this.set(i) ? 'bg-blue-800 border-blue-800 text-white' : 'bg-blue-600 border-blue-600 text-white'
      return this.set(i)
        ? 'bg-gray-200 border-gray-300 text-gray-900 hover:border-gray-500'
        : 'bg-white border-gray-300 text-gray-400 hover:border-gray-500'
    },
  },
}
</script>

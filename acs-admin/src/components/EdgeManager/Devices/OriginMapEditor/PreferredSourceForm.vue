<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -
  - A read metric's preferred source: a connection, and the address and
  - path fields of that connection's driver. See section 11 of
  - docs/design/2026-12-10-preferred-source-design.md.
  -->

<template>
  <div class="mt-3">
    <Button v-if="!open" variant="outline" size="sm" class="gap-1.5"
        @click="add">
      <i class="fa-solid fa-plus text-xs"></i>
      Add preferred source
    </Button>
    <div v-else class="rounded-md border border-gray-300 bg-white p-3 grid gap-3">
      <div class="flex items-center justify-between gap-2">
        <div class="text-xs font-bold uppercase tracking-wide text-gray-500">Preferred source</div>
        <Button variant="ghost" size="sm" class="text-gray-500" @click="remove">Remove</Button>
      </div>
      <div class="grid gap-3 @4xl:grid-cols-[1fr_2fr_1fr]">
        <Control label="Connection">
          <Select :model-value="missing ? null : model.Preferred_Connection" @update:model-value="setConnection">
            <SelectTrigger :class="missing || !model.Preferred_Connection ? 'bg-red-200' : ''">
              <SelectValue placeholder="Choose a connection"/>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem v-for="c in connections" :key="c.uuid" :value="c.uuid">
                  {{ c.name }}<span v-if="c.driverName" class="text-gray-500"> ({{ c.driverName }})</span>
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Control>
        <Control :label="presentation?.address?.title || 'Device Address'">
          <Input v-model="model.Preferred_Address"
              :placeholder="presentation?.address?.placeholder || 'Enter address'"
              :icon="`fa-solid fa-${presentation?.address?.icon || 'globe-europe'}`"/>
        </Control>
        <Control v-if="!hidePath" :label="presentation?.path?.title || 'Metric Path'">
          <Input v-model="model.Preferred_Path"
              :placeholder="presentation?.path?.placeholder || 'Enter path'"
              :icon="`fa-solid fa-${presentation?.path?.icon || 'folder-tree'}`"/>
        </Control>
      </div>
    </div>
  </div>
</template>

<script>
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import Control from './Control.vue'
import { useConnectionStore } from '@/store/useConnectionStore'
import {
  addPreferred, hasPreferred, preferredStart, removePreferred, setPreferredConnection,
} from '@/lib/preferred-source.js'

export default {
  name: 'PreferredSourceForm',

  components: {
    Input, Button, Control,
    Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue,
  },

  setup () {
    return { conn: useConnectionStore() }
  },

  props: {
    /* The metric, changed in place as the editor keeps it. */
    model: { type: Object, required: true },
    /* The device's connections, first first, each `{ uuid, name, driverName }`. */
    connections: { type: Array, default: () => [] },
    /* The connection the metric reads through. */
    own: { type: String, default: null },
  },

  computed: {
    open () {
      return hasPreferred(this.model)
    },

    missing () {
      const u = this.model.Preferred_Connection
      return !!u && !this.connections.some(c => c.uuid === u)
    },

    presentation () {
      const c = this.conn.data.find(x => x.uuid === this.model.Preferred_Connection)
      return c?.configuration?.driver?.presentation ?? null
    },

    hidePath () {
      return this.presentation?.path?.hidden === true
    },
  },

  methods: {
    add () {
      const start = preferredStart(this.connections.map(c => c.uuid), this.own)
      addPreferred(this.model, start, { hidePath: this.hidePathOf(start) })
    },

    remove () {
      removePreferred(this.model)
    },

    setConnection (uuid) {
      setPreferredConnection(this.model, uuid, { hidePath: this.hidePathOf(uuid) })
    },

    hidePathOf (uuid) {
      const c = this.conn.data.find(x => x.uuid === uuid)
      return c?.configuration?.driver?.presentation?.path?.hidden === true
    },
  },
}
</script>

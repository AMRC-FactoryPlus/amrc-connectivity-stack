<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -
  - What changed since the previous scan, and which mapped metrics the
  - current scan cannot find. Each count is a filter on the tree.
  -->

<template>
  <div v-if="show" class="flex flex-col gap-2 rounded-md border border-border bg-background p-2 text-xs">
    <div class="flex flex-wrap items-center gap-1.5">
      <button v-for="chip in chips" :key="chip.key"
          type="button"
          class="rounded-full border px-2 py-0.5 transition-colors"
          :class="active === chip.key
            ? 'border-primary bg-primary text-primary-foreground'
            : `${chip.class} hover:border-foreground/40`"
          :disabled="!chip.count"
          :aria-pressed="active === chip.key"
          @click="$emit('filter', active === chip.key ? null : chip.key)"
      >
        {{ chip.label }} <span class="font-semibold">{{ chip.count.toLocaleString('en-GB') }}</span>
      </button>
    </div>
    <p v-if="note" class="text-muted-foreground">{{ note }}</p>

    <!-- Metrics are not tree rows, so the missing ones are listed here. -->
    <ul v-if="active === 'missing' || active === 'unseen_metrics'" class="max-h-40 overflow-auto divide-y divide-border">
      <li v-for="m in metric_list" :key="m.path.join('/')"
          class="flex items-center justify-between gap-2 py-1"
      >
        <button type="button" class="truncate text-left hover:underline" @click="$emit('select-metric', m.path)">
          {{ m.path.join(' / ') }}
        </button>
        <span class="font-mono text-muted-foreground truncate max-w-[50%]" :title="m.metric.Address">{{ m.metric.Address }}</span>
      </li>
    </ul>

    <!-- Gone and not-seen addresses were in the previous scan, so they
       - are not in the tree either. -->
    <ul v-if="active === 'gone' || active === 'unseen'" class="max-h-40 overflow-auto divide-y divide-border">
      <li v-for="it in item_list" :key="it.id" class="flex items-center justify-between gap-2 py-1">
        <span class="truncate">{{ it.name }}</span>
        <span class="font-mono text-muted-foreground truncate max-w-[60%]" :title="it.address ?? it.id">{{ it.address ?? it.id }}</span>
      </li>
    </ul>
  </div>
</template>

<script>
import { comparable_text } from '@/lib/scout/text.js'

export default {
  name: 'ScoutChangeBar',

  props: {
    /* From model.diff, or null without a previous scan. */
    changes: { type: Object, default: null },
    /* From model.mapped_but_missing. */
    missing: { type: Object, default: null },
    active:  { type: String, default: null },
  },

  emits: ['filter', 'select-metric'],

  computed: {
    chips () {
      const c = this.changes
      const m = this.missing
      const out = []
      if (c) {
        out.push({ key: 'new', label: 'New', count: c.added.size, class: 'border-info/30 bg-info/10 text-info' })
        out.push({ key: 'changed', label: 'Changed', count: new Set([...c.changed.keys(), ...c.renamed]).size,
          class: 'border-warning/30 bg-warning/10 text-warning' })
        if (c.comparable)
          out.push({ key: 'gone', label: 'Gone', count: c.gone.length, class: 'border-destructive/30 bg-destructive/10 text-destructive' })
        else
          out.push({ key: 'unseen', label: 'Not seen this time', count: c.not_seen.length,
            class: 'border-border bg-muted text-muted-foreground' })
      }
      if (m) {
        out.push({ key: 'missing', label: 'Mapped but missing', count: m.missing.length,
          class: 'border-destructive/30 bg-destructive/10 text-destructive' })
        if (m.not_seen.length)
          out.push({ key: 'unseen_metrics', label: 'Mapped, not seen', count: m.not_seen.length,
            class: 'border-border bg-muted text-muted-foreground' })
      }
      return out
    },

    show () {
      return this.chips.some(c => c.count > 0)
    },

    note () {
      if (!this.changes || this.changes.comparable) return null
      return comparable_text(this.changes.reason)
    },

    item_list () {
      const c = this.changes
      if (!c) return []
      return (this.active === 'gone' ? c.gone : c.not_seen).slice(0, 500)
    },

    metric_list () {
      if (this.active === 'missing') return this.missing?.missing ?? []
      return this.missing?.not_seen ?? []
    },
  },
}
</script>

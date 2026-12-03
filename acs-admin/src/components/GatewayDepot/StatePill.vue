<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- A gateway's state as a pill. `tone` is action (waiting for a
     person), busy, ok, bad or off. -->
<template>
  <Badge variant="outline" class="gap-1.5 whitespace-nowrap uppercase tracking-wide" :class="TONES[tone] ?? TONES.off">
    <i v-if="tone === 'busy'" class="fa-solid fa-circle-notch animate-spin motion-reduce:animate-none"></i>
    <i v-else-if="tone === 'bad'" class="fa-solid fa-triangle-exclamation"></i>
    <span v-else class="size-2 rounded-full" :class="DOTS[tone] ?? DOTS.off"></span>
    <span>{{ label }}</span>
  </Badge>
</template>

<script setup>
import { Badge } from '@/components/ui/badge'

defineProps({
  label: { type: String, required: true },
  tone: { type: String, default: 'off' },
})

const TONES = {
  action: 'border-warning/50 bg-warning/10 text-warning',
  busy: 'border-border bg-muted text-muted-foreground',
  ok: 'border-success/50 bg-success/10 text-success',
  bad: 'border-destructive/50 bg-destructive/10 text-destructive',
  off: 'border-border bg-background text-muted-foreground',
}
const DOTS = {
  action: 'bg-warning',
  ok: 'bg-success',
  off: 'border-2 border-muted-foreground',
}
</script>

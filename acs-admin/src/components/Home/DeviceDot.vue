<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- A device's live status: a solid green dot that blinks each time a
     message comes in from i3X, with the message rate beside it in the
     same colour. A hollow red ring means i3X says the device is
     offline. -->
<script setup>
import { computed } from 'vue'

const props = defineProps({
  /* unknown, offline, nodata or online: see device_status. */
  state: { type: String, required: true },
  /* Counts the messages; each change blinks the dot. */
  blink: { type: Number, default: 0 },
  /* The rate as written by format_rate, or "". */
  rate: { type: String, default: '' },
  title: { type: String, default: '' },
  large: { type: Boolean, default: false },
})

const Dot = {
  unknown: 'bg-slate-200 animate-pulse',
  offline: 'border-2 border-red-500',
  nodata: 'bg-slate-300',
  online: 'bg-green-500',
}
const dot = computed(() => Dot[props.state] ?? Dot.unknown)
</script>

<template>
  <span class="inline-flex shrink-0 items-center gap-1.5" :title="title" role="img" :aria-label="title">
    <!-- Keyed on the count, so each message starts the blink again. -->
    <span :key="blink" class="shrink-0 rounded-full" :class="[dot, large ? 'size-2.5' : 'size-2', blink && state === 'online' && 'device-blink']"></span>
    <span v-if="rate && state === 'online'" class="font-mono text-[11px] leading-none text-green-600 tabular-nums">{{ rate }}</span>
  </span>
</template>

<style scoped>
.device-blink {
  animation: device-blink 600ms ease-out;
}
@keyframes device-blink {
  0% { box-shadow: 0 0 0 0 rgb(34 197 94 / 0.7); filter: brightness(1.4); }
  100% { box-shadow: 0 0 0 6px rgb(34 197 94 / 0); filter: none; }
}
@media (prefers-reduced-motion: reduce) {
  .device-blink { animation: none; }
}
</style>

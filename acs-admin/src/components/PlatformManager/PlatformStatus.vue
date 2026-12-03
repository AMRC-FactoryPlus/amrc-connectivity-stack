<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- A platform status: the icon carries the colour and the label stays
     slate, so the status never depends on colour alone. `view` comes
     from status_view() or RELEASE_STATUS in lib/platform-manager. -->
<template>
  <span class="inline-flex items-center gap-1.5 font-medium whitespace-nowrap" :class="view.muted ? 'text-slate-500' : 'text-slate-900'">
    <i class="fa-solid fa-fw" :class="[`fa-${view.icon}`, view.colour, view.spin ? 'fa-spin motion-reduce:animate-none' : '']" aria-hidden="true"></i>
    <span>{{ view.label }}</span>
  </span>
</template>

<script setup>
defineProps({
  view: { type: Object, required: true },
})
</script>

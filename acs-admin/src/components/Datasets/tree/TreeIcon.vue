<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The i3X Explorer's tree icons (i3x-explorer/src/components/common/icons.tsx):
     24 px paths drawn at 15 px with a 1.8 stroke. Pin and shield follow
     the same style for the Tree view's own actions. -->
<template>
  <svg v-if="name === 'chevron'" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor"
       stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M3.5 1.5 L7 5 L3.5 8.5"/>
  </svg>
  <svg v-else :width="size" :height="size" viewBox="0 0 24 24" :fill="filled ? 'currentColor' : 'none'" stroke="currentColor"
       stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <template v-if="name === 'cube'">
      <path d="M21 8.2a1.8 1.8 0 0 0-.9-1.56l-7.2-4.1a1.8 1.8 0 0 0-1.8 0l-7.2 4.1A1.8 1.8 0 0 0 3 8.2v7.6a1.8 1.8 0 0 0 .9 1.56l7.2 4.1a1.8 1.8 0 0 0 1.8 0l7.2-4.1a1.8 1.8 0 0 0 .9-1.56z"/>
      <path d="M3.3 7.3 12 12.2l8.7-4.9"/>
      <path d="M12 22v-9.8"/>
    </template>
    <path v-else-if="name === 'activity'" d="M22 12h-3.5L15 21 9 3l-3.5 9H2"/>
    <template v-else-if="name === 'copy'">
      <rect x="9" y="9" width="12" height="12" rx="2"/>
      <path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"/>
    </template>
    <template v-else-if="name === 'pin'">
      <path d="M12 17v5"/>
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>
    </template>
    <path v-else-if="name === 'shield'" d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>
  </svg>
</template>

<script setup>
defineProps({
  name: { type: String, required: true },
  size: { type: Number, default: 15 },
  filled: { type: Boolean, default: false },
})
</script>

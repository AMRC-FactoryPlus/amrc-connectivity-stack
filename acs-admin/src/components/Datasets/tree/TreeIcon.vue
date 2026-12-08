<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The i3X Explorer's tree icons (i3x-explorer/src/components/common/icons.tsx):
     24 px paths drawn at 15 px with a 1.8 stroke. The level, device and
     action icons follow the same style. row_icon() in lib/datasets/tree.js
     picks one for a row. -->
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
    <!-- ISA-95 levels, a device and a text metric: lucide's building-2,
         factory, warehouse, workflow, wrench, cpu and type, in the same
         stroke. -->
    <template v-else-if="name === 'enterprise'">
      <path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/>
      <path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/>
      <path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/>
      <path d="M10 6h4M10 10h4M10 14h4M10 18h4"/>
    </template>
    <template v-else-if="name === 'site'">
      <path d="M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/>
      <path d="M17 18h1M12 18h1M7 18h1"/>
    </template>
    <template v-else-if="name === 'area'">
      <path d="M22 8.35V20a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.35A2 2 0 0 1 3.26 6.5l8-3.2a2 2 0 0 1 1.48 0l8 3.2A2 2 0 0 1 22 8.35Z"/>
      <path d="M6 18h12M6 14h12"/>
      <rect width="12" height="12" x="6" y="10"/>
    </template>
    <template v-else-if="name === 'work-center'">
      <rect width="8" height="8" x="3" y="3" rx="2"/>
      <path d="M7 11v4a2 2 0 0 0 2 2h4"/>
      <rect width="8" height="8" x="13" y="13" rx="2"/>
    </template>
    <path v-else-if="name === 'work-unit'" d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>
    <template v-else-if="name === 'device'">
      <rect width="16" height="16" x="4" y="4" rx="2"/>
      <rect width="6" height="6" x="9" y="9" rx="1"/>
      <path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/>
    </template>
    <path v-else-if="name === 'text'" d="M4 7V4h16v3M9 20h6M12 4v16"/>
    <template v-else-if="name === 'search'">
      <circle cx="11" cy="11" r="8"/>
      <path d="m21 21-4.3-4.3"/>
    </template>
    <template v-else-if="name === 'eye'">
      <path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/>
      <circle cx="12" cy="12" r="3"/>
    </template>
    <template v-else-if="name === 'copy'">
      <rect x="9" y="9" width="12" height="12" rx="2"/>
      <path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5"/>
    </template>
    <template v-else-if="name === 'pin'">
      <path d="M12 17v5"/>
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>
    </template>
    <!-- lucide's database, for a device's datasets. -->
    <template v-else-if="name === 'database'">
      <ellipse cx="12" cy="5" rx="9" ry="3"/>
      <path d="M3 5v14a9 3 0 0 0 18 0V5"/>
      <path d="M3 12a9 3 0 0 0 18 0"/>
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

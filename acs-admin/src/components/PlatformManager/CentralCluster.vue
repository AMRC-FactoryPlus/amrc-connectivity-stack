<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The central cluster's Kubernetes and Flux, which ACS reports and
     never upgrades. -->
<template>
  <Card class="flex flex-col gap-2.5 p-5">
    <div class="flex items-center justify-between gap-2">
      <h4 class="text-sm font-medium text-slate-500">Central cluster</h4>
      <span class="rounded-full border border-slate-200 px-2 py-0.5 text-xs text-slate-600">Reported only</span>
    </div>
    <div class="text-xl font-semibold">{{ view.version }}</div>
    <div v-if="view.distribution || view.flux" class="flex flex-wrap gap-1.5">
      <Badge v-if="view.distribution" variant="outline">{{ view.distribution }}</Badge>
      <Badge v-if="view.flux" variant="outline">{{ view.flux }}</Badge>
    </div>
    <ul class="flex flex-col gap-1.5 text-sm">
      <li v-for="(w, i) in view.warnings" :key="i" class="flex gap-2">
        <i class="fa-solid fa-fw fa-triangle-exclamation mt-0.5 text-amber-600" role="img" aria-label="Warning"></i>
        <span>{{ w }}</span>
      </li>
      <li v-if="!view.warnings.length" class="flex gap-2">
        <i class="fa-solid fa-fw fa-check mt-0.5 text-green-600" aria-hidden="true"></i>
        <span>No warnings about its Kubernetes version.</span>
      </li>
    </ul>
    <p class="mt-auto text-sm text-slate-500">ACS never upgrades the central cluster.</p>
  </Card>
</template>

<script setup>
import { computed } from 'vue'

import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { central_view } from '@/lib/platform-manager/model.js'

const props = defineProps({
  central: { type: Object, default: null },
})

const view = computed(() => central_view(props.central))
</script>

<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- A cluster's platform settings in the page's right-hand rail, read
     only, with Edit, Hold and Resume for people who may manage the
     cluster's platform and a line saying why for everyone else. -->
<template>
  <div v-if="platform" class="space-y-3 border-t p-4" aria-label="Platform settings">
    <div class="flex items-center gap-1.5">
      <i class="fa-fw fa-solid fa-layer-group" style="font-size: 0.6rem"></i>
      <span class="text-xs font-medium">Platform settings</span>
      <div v-if="manage" class="ml-auto flex gap-1.5">
        <Button v-if="s.hold" variant="outline" size="xs" @click="$emit('resume')">Resume</Button>
        <Button v-else variant="outline" size="xs" @click="$emit('hold')">Hold</Button>
        <Button variant="outline" size="xs" @click="$emit('edit')">Edit</Button>
      </div>
    </div>
    <dl class="divide-y divide-slate-100 text-sm">
      <div v-for="r in rows" :key="r.label" class="flex items-start justify-between gap-3 py-2">
        <dt class="min-w-0">
          <div class="font-medium">{{ r.label }}</div>
          <div class="text-xs text-slate-500">{{ r.means }}</div>
        </dt>
        <dd class="text-right">{{ r.value }}</dd>
      </div>
    </dl>
    <p v-if="!manage" class="flex gap-2 text-xs text-slate-500">
      <i class="fa-solid fa-lock mt-0.5" aria-hidden="true"></i>
      <span>You can read these settings. Changing them, approving a step, and holding or resuming need the Manage platform permission, because steps run as root on every node.</span>
    </p>
  </div>
</template>

<script setup>
import { computed } from 'vue'

import { Button } from '@/components/ui/button'
import { MODE, RING, held_by, settings_view, window_text } from '@/lib/platform-manager/model.js'

const props = defineProps({
  platform: { type: Object, default: null },
})
defineEmits(['edit', 'hold', 'resume'])

const manage = computed(() => props.platform?.manage === true)
const s = computed(() => settings_view(props.platform?.settings))

const rows = computed(() => [
  { label: 'Mode', means: MODE[s.value.mode].means, value: MODE[s.value.mode].label },
  { label: 'Ring', means: RING[s.value.ring], value: s.value.ring },
  { label: 'Maintenance window', means: 'Nodes restart only inside it.', value: window_text(s.value.window, { zone: true }) },
  {
    label: 'Hold',
    means: s.value.hold?.reason ? `"${s.value.hold.reason}"` : 'Stops new steps. A running step finishes.',
    value: s.value.hold ? held_by(s.value.hold) : 'Not held',
  },
])
</script>

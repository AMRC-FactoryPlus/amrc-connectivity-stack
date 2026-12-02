<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The edge cluster page's tabs, repeated in each tab's toolbar. -->
<template>
  <TabsList>
    <TabsTrigger value="nodes">
      {{ nodes ? `${nodes}  Node${nodes > 1 ? 's' : ''}` : 'No Nodes' }}
    </TabsTrigger>
    <TabsTrigger value="deployments">
      {{ deployments ? `${deployments}  Deployment${deployments > 1 ? 's' : ''}` : 'No Deployments' }}
    </TabsTrigger>
    <TabsTrigger value="hosts" :disabled="hosts === 0">
      {{ hosts ? `${hosts} Host${hosts > 1 ? 's' : ''}` : 'No Hosts' }}
    </TabsTrigger>
    <TabsTrigger v-if="platform" value="platform">Platform</TabsTrigger>
  </TabsList>
</template>

<script setup>
import { TabsList, TabsTrigger } from '@/components/ui/tabs'

defineProps({
  nodes: { type: Number, default: 0 },
  deployments: { type: Number, default: 0 },
  hosts: { type: Number, default: 0 },
  platform: { type: Boolean, default: false },
})
</script>

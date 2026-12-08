<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The right-hand toolbar of the Data Explorer's views:
     Hierarchy | Datasets | Timeline, New dataset. -->
<template>
  <div class="flex items-center gap-2">
    <Tabs :model-value="view" @update:model-value="v => emit('update:view', v)">
      <TabsList>
        <TabsTrigger value="tree"><i class="fa-solid fa-sitemap mr-1.5"></i>Hierarchy</TabsTrigger>
        <TabsTrigger value="list"><i class="fa-solid fa-table-list mr-1.5"></i>Datasets</TabsTrigger>
        <TabsTrigger value="timeline"><i class="fa-solid fa-bars-staggered mr-1.5"></i>Timeline</TabsTrigger>
      </TabsList>
    </Tabs>
    <Button v-if="may.create" size="sm" @click="router.push('/data-explorer/datasets/new')">
      <i class="fa-solid fa-plus mr-1.5"></i>New dataset
    </Button>
  </div>
</template>

<script setup>
import { useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { computed } from 'vue'
import { useAccessStore } from '@store/useAccessStore.js'
import { dataset_access } from '@/lib/datasets/access.js'

defineProps({ view: { type: String, required: true } })
const emit = defineEmits(['update:view'])
const router = useRouter()

/* Hide what the user's ACL can't do. */
const access = useAccessStore()
const may = computed(() => dataset_access(access.check))
</script>

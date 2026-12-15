<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- A download button that asks which format: CSV or Parquet. Emits
     `download` with the format's name, a DOWNLOAD_FORMATS key. -->
<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <Button :size="size" variant="outline" :disabled="disabled || downloading">
        <i :class="['fa-solid mr-2', downloading ? 'fa-circle-notch animate-spin' : 'fa-download']"></i>{{ label }}
        <i class="fa-solid fa-chevron-down ml-2 text-[10px] text-slate-500"></i>
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent :align="align" class="w-72">
      <DropdownMenuItem v-for="(f, name) in DOWNLOAD_FORMATS" :key="name" class="flex-col items-start gap-0"
                        @select="$emit('download', name)">
        <span class="flex items-center gap-2"><i :class="`fa-solid fa-fw ${ICONS[name]} text-xs`"></i>{{ f.label }}</span>
        <span class="pl-6 text-xs text-slate-500">{{ f.hint }}</span>
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

<script setup>
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { DOWNLOAD_FORMATS } from '@/lib/datasets/api.js'

const ICONS = { csv: 'fa-file-csv', parquet: 'fa-table-columns' }

defineProps({
  label: { type: String, default: 'Download' },
  downloading: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  size: { type: String, default: 'sm' },
  align: { type: String, default: 'end' },
})
defineEmits(['download'])
</script>

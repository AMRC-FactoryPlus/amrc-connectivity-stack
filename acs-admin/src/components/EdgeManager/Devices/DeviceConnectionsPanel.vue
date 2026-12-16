<!--
  - ACS Admin
  - The Connections panel of the device sidebar.
  - Copyright 2026 University of Sheffield AMRC
  -->

<template>
  <!-- The first connection listed is the device's first connection,
       which a metric with no Connection reads through. -->
  <div class="flex items-center justify-between gap-2 p-4 border-b">
    <div class="font-semibold text-lg">Connections</div>
    <Button title="Add connection" aria-label="Add connection"
        v-if="canEdit && canRead"
        @click="$emit('add')"
        size="sm"
        variant="ghost"
        class="flex items-center justify-center gap-2"
    >
      <i class="fa-solid fa-plus text-sm"></i>
    </Button>
  </div>
  <div v-if="!canRead" class="p-4 text-sm text-gray-500">
    No access to connections
  </div>
  <div v-else-if="!rows.length" class="flex flex-col items-start gap-3 p-4">
    <span class="text-sm text-gray-500">No connections</span>
    <Button v-if="canEdit" variant="outline" size="sm" @click="$emit('add')">Add connection</Button>
  </div>
  <template v-else>
    <div data-summary class="flex flex-col gap-1 py-3 px-4 border-b"
        :class="summary.offline ? 'bg-red-50' : 'bg-gray-50'">
      <span class="text-xs font-medium" :class="summary.offline ? 'text-red-800' : 'text-gray-500'">
        {{ summary.label }}
      </span>
      <span class="text-sm" :class="summary.offline ? 'text-red-900' : ''">{{ summary.text }}</span>
    </div>
    <div v-for="row in shown" :key="row.uuid" data-connection-row
        class="flex items-center gap-2 px-4 py-3 border-b"
        :class="row.required && row.live === 'down' ? 'bg-red-50' : ''">
      <div class="flex flex-col gap-1 flex-1 min-w-0">
        <div class="flex items-center gap-2 min-w-0">
          <span class="text-sm font-medium truncate" :class="row.missing ? 'text-red-800' : ''">
            {{ row.missing ? 'Missing connection' : row.name }}
          </span>
          <Badge v-if="row.required && !row.preferredOnly" variant="secondary" class="shrink-0">Required</Badge>
          <Badge v-if="row.preferred" variant="outline" class="shrink-0">Preferred source</Badge>
        </div>
        <div class="flex items-center gap-1.5 text-xs text-gray-500 min-w-0">
          <template v-if="row.status">
            <span class="size-2 rounded-full shrink-0" :class="STATUS_CLASSES[row.status.tone].dot"></span>
            <span :class="STATUS_CLASSES[row.status.tone].word">{{ row.status.word }}</span>
            <span>&middot;</span>
          </template>
          <template v-if="row.missing">
            <span class="font-mono truncate min-w-0">{{ row.uuid }}</span>
            <span>&middot;</span>
          </template>
          <span :class="row.missing ? 'shrink-0' : 'truncate'">{{ row.meta }}</span>
        </div>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button variant="ghost" size="icon" class="shrink-0"
              :aria-label="`Actions for ${row.missing ? 'missing connection' : row.name}`">
            <i class="fa-solid fa-ellipsis"></i>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="w-56">
          <template v-for="(item, i) in row.menu" :key="i">
            <DropdownMenuSeparator v-if="item.separator"/>
            <DropdownMenuItem v-else
                :disabled="item.disabled"
                :class="item.action === 'remove' ? 'text-red-600 focus:text-red-700' : ''"
                @select="$emit('action', item.action, row)">
              {{ item.label }}
              <DropdownMenuShortcut v-if="item.shortcut" class="tracking-normal">{{ item.shortcut }}</DropdownMenuShortcut>
            </DropdownMenuItem>
          </template>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  </template>
</template>

<script setup>
import { computed } from 'vue'
import { Badge } from '@components/ui/badge/index.js'
import { Button } from '@components/ui/button/index.js'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuShortcut, DropdownMenuTrigger,
} from '@components/ui/dropdown-menu/index.js'
import {
  connectionMenu, connectionMeta, connectionStatus, connectionSummary, STATUS_CLASSES,
} from '@/lib/device-connections.js'

const props = defineProps({
  /* Rows from connectionPanelRows. */
  rows: { type: Array, required: true },
  /* Whether the device is alive, or null when not known. */
  online: { type: null, default: null },
  canRead: { type: Boolean, default: false },
  canEdit: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
})

defineEmits(['add', 'action'])

const summary = computed(() => connectionSummary(props.rows, props.online))

const shown = computed(() => props.rows.map(row => ({
  ...row,
  status: connectionStatus(row),
  meta: connectionMeta(row),
  menu: connectionMenu(row, { busy: props.busy, canEdit: props.canEdit }),
})))
</script>

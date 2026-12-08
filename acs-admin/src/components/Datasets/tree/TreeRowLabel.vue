<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- One row of the Tree view's names column, drawn as the i3X Explorer
     draws a tree row (TreeNode.tsx and index.css there): indent guides,
     chevron, an icon for the ISA-95 level, device, component or metric,
     name and count pill, 28 px high.
     Hovering shows Manage access (levels and devices), Datasets
     (devices: the Datasets view filtered to the datasets that include
     the device), View and Copy element ID left of the value or count. The pin checkbox is last on every
     row, so they line up in one column. A metric row also shows its
     latest value. -->
<template>
  <div class="sticky left-0 z-10 flex shrink-0 items-center border-r border-[#dcdcdc] bg-white px-1"
       :style="{ width: `${labelWidth}px`, height: `${ROW_H}px` }">
    <span v-for="i in row.depth" :key="i" aria-hidden="true"
          class="pointer-events-none absolute inset-y-0 z-[1] w-px"
          :style="{ left: `${4 + (i - 1) * INDENT + GUIDE_X}px`, background: i - 1 === activeGuide ? 'rgba(59,130,246,0.5)' : 'rgba(220,220,220,0.8)' }"></span>

    <button v-if="row.kind === 'more'" type="button" data-no-drag
            class="h-6 truncate rounded px-2 text-left text-[13px] text-[#3b82f6] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3b82f6]"
            :style="{ marginLeft: `${row.depth * INDENT + 8 + 16 + 8}px` }"
            @click="emit('more', row)">
      Show {{ row.hidden.toLocaleString('en-GB') }} more
    </button>

    <div v-else :id="domId" role="treeitem" :aria-level="row.depth + 1" :aria-expanded="row.expandable ? row.open : undefined"
         :aria-selected="selected" :title="title"
         class="relative flex h-7 min-w-0 flex-1 cursor-pointer select-none items-center gap-2 rounded-md pr-2"
         :class="selected
           ? 'bg-[rgba(59,130,246,0.15)] text-[#3b82f6] shadow-[inset_2px_0_0_#3b82f6] outline outline-1 -outline-offset-1 outline-[rgba(59,130,246,0.55)]'
           : held ? 'text-[#333] hover:bg-[rgba(51,51,51,0.06)]' : 'text-[#333] group-hover:bg-[rgba(51,51,51,0.06)]'"
         :style="{ paddingLeft: `${row.depth * INDENT + 8}px` }"
         @click="emit('activate', row)">
      <span class="flex w-4 shrink-0 items-center justify-center text-[#6b7280]">
        <TreeIcon v-if="row.expandable" name="chevron" class="transition-transform duration-150" :class="row.open && 'rotate-90'"/>
      </span>
      <TreeIcon :name="icon" class="shrink-0" :style="{ color: iconColour }"/>
      <!-- The name opens the row in the Data view, as the eye button does. -->
      <span class="min-w-0 flex-1 truncate text-sm" :class="component && !selected && 'text-[#6d28d9]'"><a
            v-if="viewable && !held" href="#" tabindex="-1" class="underline-offset-2 hover:underline"
            @click.prevent.stop="emit('view', row)">{{ row.name }}</a><template v-else>{{ row.name }}</template></span>

      <!-- Hover actions sit left of the value or count, so nothing to
           their right moves when they appear. -->
      <template v-if="!held">
        <button v-if="access" type="button" data-no-drag
                class="hidden size-5 shrink-0 place-items-center rounded text-[#6b7280] hover:bg-[rgba(51,51,51,0.08)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3b82f6] group-hover:grid"
                :title="`Manage access to ${row.name}`" :aria-label="`Manage access to ${row.name}`"
                @click.stop="emit('access', row)">
          <TreeIcon name="shield" :size="13"/>
        </button>
        <RouterLink v-if="row.kind === 'device'" data-no-drag
                    :to="{ path: '/data-explorer/datasets', query: { device: row.device } }"
                    class="hidden size-5 shrink-0 place-items-center rounded text-[#6b7280] hover:bg-[rgba(51,51,51,0.08)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3b82f6] group-hover:grid"
                    :title="`Datasets that include ${row.name}`" :aria-label="`Datasets that include ${row.name}`"
                    @click.stop>
          <TreeIcon name="database" :size="13"/>
        </RouterLink>
        <button v-if="viewable" type="button" data-no-drag
                class="hidden size-5 shrink-0 place-items-center rounded text-[#6b7280] hover:bg-[rgba(51,51,51,0.08)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3b82f6] group-hover:grid"
                :title="viewTitle" :aria-label="viewLabel"
                @click.stop="emit('view', row)">
          <TreeIcon name="eye" :size="13"/>
        </button>
        <button v-if="copyable" type="button" data-no-drag
                class="hidden size-5 shrink-0 place-items-center rounded text-[#6b7280] hover:bg-[rgba(51,51,51,0.08)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3b82f6] group-hover:grid"
                title="Copy element ID" :aria-label="`Copy the element ID of ${row.name}`"
                @click.stop="emit('copy', row)">
          <TreeIcon name="copy" :size="13"/>
        </button>
      </template>
      <span v-if="row.kind === 'metric'" class="min-w-[92px] max-w-[60%] shrink-0 truncate text-right text-[13px] tabular-nums"
            :class="selected ? 'text-[#3b82f6]' : 'text-[#333]'" :title="latest ? `Latest: ${latest}${unit ? ` ${unit}` : ''}` : undefined">
        {{ latest }}<span v-if="latest && unit" class="ml-1 text-[11px] text-[#6b7280]">{{ unit }}</span>
      </span>
      <span v-else-if="row.count"
            class="shrink-0 rounded-full px-1.5 text-[11px] leading-[1.15rem] tabular-nums"
            :class="component ? 'bg-[rgba(109,40,217,0.15)] text-[#6d28d9]' : 'bg-[rgba(51,51,51,0.07)] text-[#6b7280]'">{{ row.count }}</span>
      <!-- The pin: a checkbox, always shown, last on every row so they
           line up in one column. Partly pinned shows a dash. -->
      <span class="grid size-5 shrink-0 place-items-center">
        <button v-if="pinnable && !held" type="button" role="checkbox" data-no-drag
                class="grid size-3.5 place-items-center rounded-[3px] border text-[9px] text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3b82f6] focus-visible:ring-offset-1"
                :class="pinned || partPinned ? 'border-[#3b82f6] bg-[#3b82f6]' : 'border-[#9ca3af] bg-white hover:border-[#3b82f6]'"
                :title="pinTitle" :aria-label="pinLabel" :aria-checked="pinned ? 'true' : partPinned ? 'mixed' : 'false'"
                @click.stop="emit('pin', row)">
          <i v-if="pinned" class="fa-solid fa-check" aria-hidden="true"></i>
          <i v-else-if="partPinned" class="fa-solid fa-minus" aria-hidden="true"></i>
        </button>
      </span>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { ROW_H, INDENT, GUIDE_X, row_icon, level_name } from '@/lib/datasets/tree.js'
import TreeIcon from './TreeIcon.vue'

const props = defineProps({
  // A tree_rows() row.
  row: { type: Object, required: true },
  labelWidth: { type: Number, required: true },
  selected: { type: Boolean, default: false },
  // The guide column to draw in blue: the selected row's depth, for rows under it.
  activeGuide: { type: Number, default: null },
  // Pinnable: a metric with a line. Pinned: one of the tree's pins.
  pinnable: { type: Boolean, default: false },
  pinned: { type: Boolean, default: false },
  // Some, not all, of the metrics under a level, device or component are pinned.
  partPinned: { type: Boolean, default: false },
  // Offer Manage access on hover.
  access: { type: Boolean, default: false },
  // Offer View on hover: open the Data view on this row's metrics.
  viewable: { type: Boolean, default: false },
  // Offer Copy element ID on hover (rows with a real i3X elementId).
  copyable: { type: Boolean, default: true },
  latest: { type: String, default: '' },
  unit: { type: String, default: '' },
  // Held in the sticky header: no hover actions.
  held: { type: Boolean, default: false },
})
const emit = defineEmits(['activate', 'pin', 'access', 'copy', 'more', 'view'])

const component = computed(() => props.row.kind === 'component')
const iconColour = computed(() => component.value ? '#6d28d9' : props.row.kind === 'metric' ? '#8b5cf6' : '#64748b')
const icon = computed(() => row_icon(props.row.node, props.row.depth))
const title = computed(() => {
  if (props.held) return `Jump to ${props.row.name}`
  if (component.value) return `Component: ${props.row.name}`
  if (props.row.kind === 'level' && level_name(props.row.depth)) return `${level_name(props.row.depth)}: ${props.row.name}`
  if (props.row.kind === 'device') return `Device: ${props.row.name}`
  if (props.row.kind === 'metric' && props.row.node?.recorded === false) return `${props.row.name}: not recorded to the historian`
  return props.row.name
})
const viewTitle = computed(() => props.row.kind === 'metric' ? 'View this metric' : 'View the metrics under this')
const viewLabel = computed(() => props.row.kind === 'metric' ? `View ${props.row.name}` : `View the metrics under ${props.row.name}`)
const pinTitle = computed(() => {
  if (!props.pinned) return 'Load full history and pin'
  return props.row.kind === 'metric' ? 'Unpin' : 'Unpin every metric under this'
})
const pinLabel = computed(() => {
  const n = props.row.name
  if (props.row.kind === 'metric') return props.pinned ? `Unpin ${n}` : `Load the full history of ${n} and pin it`
  if (props.pinned) return `Unpin every metric under ${n}`
  return props.partPinned ? `Load the full history of the rest of the metrics under ${n} and pin them` : `Load the full history of every metric under ${n} and pin them`
})
const domId = computed(() => props.held ? undefined : `tree-row-${props.row.index}`)
</script>

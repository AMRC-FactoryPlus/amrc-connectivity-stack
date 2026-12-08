<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Tree view's Data view, in a sheet that slides up over the tree
     (vaul-vue, the Vue port of Vaul). It is the Data tab on the tree's
     pins, or on a selected set the eye button opened (the metrics under
     a row, or one metric in expand mode), which leaves the pins alone.
     It opens at the time and zoom the timeline shows. Drag the handle
     down, press Escape or click outside to close it. A row's sheet
     offers that row's Manage access and Datasets actions. -->
<template>
  <DrawerRoot v-model:open="open" handle-only>
    <DrawerPortal>
      <DrawerOverlay class="fixed inset-0 z-40 bg-black/40"/>
      <DrawerContent class="fixed inset-x-0 bottom-0 z-50 flex h-[88svh] flex-col rounded-t-[10px] border-t border-slate-200 bg-white shadow-lg outline-none">
        <div class="relative flex shrink-0 items-center gap-4 px-4 pb-3 pt-6">
          <div class="flex min-w-0 max-w-[300px] shrink-0 items-center gap-1 2xl:w-[300px]">
            <div class="min-w-0 truncate text-sm font-semibold text-slate-900">{{ heading }}</div>
            <button v-if="selected?.access" type="button"
                    class="grid size-7 shrink-0 place-items-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950"
                    :title="`Manage access to ${selected.name}`" :aria-label="`Manage access to ${selected.name}`"
                    @click="emit('access')">
              <TreeIcon name="shield" :size="15"/>
            </button>
            <RouterLink v-if="selected?.device" :to="{ path: '/data-explorer/datasets', query: { device: selected.device } }"
                        class="grid size-7 shrink-0 place-items-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950"
                        :title="`Datasets that include ${selected.name}`" :aria-label="`Datasets that include ${selected.name}`">
              <TreeIcon name="database" :size="15"/>
            </RouterLink>
          </div>
          <!-- The Data view's time controls go here. -->
          <div id="data-sheet-tools" class="flex min-w-0 flex-1 items-center"></div>
          <DrawerHandle class="!absolute !left-1/2 !top-3 !h-1.5 !w-12 !-translate-x-1/2 !rounded-full !bg-slate-300"/>
          <Button v-if="selected && keys.length && !(selected.expand && keys.length === 1)" size="sm" variant="outline" @click="pinAll">
            <i class="fa-solid fa-thumbtack mr-2"></i>Pin {{ keys.length === 1 ? 'it' : `all ${keys.length}` }}
          </Button>
          <DrawerClose class="grid size-8 place-items-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950"
                       aria-label="Close the Data view">
            <i class="fa-solid fa-xmark"></i>
          </DrawerClose>
        </div>
        <DrawerTitle class="sr-only">{{ heading }}</DrawerTitle>
        <DrawerDescription class="sr-only">{{ selected ? 'The selected metrics over time.' : 'The pinned metrics over time.' }}</DrawerDescription>

        <div class="min-h-0 flex-1 px-4 pb-4">
          <div v-if="!keys.length" class="rounded-md border border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
            Nothing pinned
          </div>
          <DataTab v-else-if="open" :key="record.pins" :record="record" :resolved="resolved" sheet :start="view" :expand="selected?.expand ?? null"/>
        </div>
      </DrawerContent>
    </DrawerPortal>
  </DrawerRoot>
</template>

<script setup>
import { computed, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { DrawerClose, DrawerContent, DrawerDescription, DrawerHandle, DrawerOverlay, DrawerPortal, DrawerRoot, DrawerTitle } from 'vaul-vue'
import { split_key } from '@/lib/datasets/series.js'
import { toast } from 'vue-sonner'
import { PIN_MAX, TREE_PINS, TREE_SELECTED } from '@/lib/datasets/tree.js'
import { Button } from '@/components/ui/button'
import { usePins } from '@/components/Datasets/page/usePins.js'
import DataTab from '@/components/Datasets/page/DataTab.vue'
import TreeIcon from './TreeIcon.vue'

const open = defineModel('open', { type: Boolean, default: false })
const props = defineProps({
  // { zoom, centre, follow }: where the timeline was.
  view: { type: Object, default: null },
  // What the eye button opened, or null for the pins: { name, keys,
  // expand, access, device }, where `expand` is the key to open in
  // expand mode, `access` the row's Manage access target and `device`
  // its device UUID, either null when the row has no such action.
  selected: { type: Object, default: null },
})
// Manage access on the selected row: TreeView opens the dialog.
const emit = defineEmits(['access'])

const treePins = usePins(TREE_PINS)
const chosen = usePins(TREE_SELECTED)
const pins = computed(() => props.selected ? chosen : treePins)
const keys = computed(() => pins.value.keys.value)
// Each opening on a row starts the selected set from that row.
watch(() => [open.value, props.selected], ([o, sel]) => {
  if (o && sel) chosen.replace(sel.keys)
}, { immediate: true })
function pinAll () {
  const more = keys.value.filter(k => !treePins.has(k))
  if (treePins.keys.value.length + more.length > PIN_MAX) {
    toast.error(`Up to ${PIN_MAX.toLocaleString('en-GB')} metrics can be pinned`, { description: 'Unpin some first.' })
    return
  }
  treePins.add(more)
  toast.success(more.length === 1 ? 'Pinned' : `Pinned ${more.length.toLocaleString('en-GB')} metrics`)
}

const heading = computed(() => props.selected ? props.selected.name : 'Pinned metrics')

// The devices of the pins, kept while the sheet is open so that
// unpinning a device's last metric does not take it off the picker.
let seen = new Set()
watch(open, v => { if (v) seen = new Set() })
const devices = computed(() => {
  for (const k of keys.value) seen.add(split_key(k).device)
  return [...seen]
})

// A record with no UUID: the Data tab reads the devices, not a dataset.
const record = computed(() => props.selected
  ? { uuid: null, pins: TREE_SELECTED, structure: true, title: props.selected.name }
  : { uuid: null, pins: TREE_PINS, structure: true, title: 'Pinned metrics' })
const resolved = computed(() => ({ devices: devices.value, unknown: [] }))
</script>

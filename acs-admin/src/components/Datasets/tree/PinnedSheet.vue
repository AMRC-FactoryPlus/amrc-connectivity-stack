<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The Tree view's pinned metrics, in a sheet that slides up over the
     tree (vaul-vue, the Vue port of Vaul). It is the Data tab on the
     tree's pins, opened at the time and zoom the timeline shows. Drag
     the handle down, press Escape or click outside to close it. -->
<template>
  <DrawerRoot v-model:open="open" handle-only>
    <DrawerPortal>
      <DrawerOverlay class="fixed inset-0 z-40 bg-black/40"/>
      <DrawerContent class="fixed inset-x-0 bottom-0 z-50 flex h-[88svh] flex-col rounded-t-[10px] border-t border-slate-200 bg-white shadow-lg outline-none">
        <div class="flex shrink-0 items-center gap-3 px-4 pb-2 pt-2">
          <div class="w-8"></div>
          <DrawerHandle class="!mx-auto !h-1.5 !w-12 !rounded-full !bg-slate-300"/>
          <DrawerClose class="grid size-8 place-items-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950"
                       aria-label="Close pinned metrics">
            <i class="fa-solid fa-xmark"></i>
          </DrawerClose>
        </div>
        <DrawerTitle class="sr-only">Pinned metrics</DrawerTitle>
        <DrawerDescription class="sr-only">The metrics pinned in the Tree view, charted over time.</DrawerDescription>

        <div class="min-h-0 flex-1 px-4 pb-4">
          <div v-if="!devices.length" class="rounded-md border border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
            Nothing is pinned. Hover a row in the tree and click its pin.
          </div>
          <DataTab v-else-if="open" :record="record" :resolved="resolved" sheet :start="view"/>
        </div>
      </DrawerContent>
    </DrawerPortal>
  </DrawerRoot>
</template>

<script setup>
import { computed, watch } from 'vue'
import { DrawerClose, DrawerContent, DrawerDescription, DrawerHandle, DrawerOverlay, DrawerPortal, DrawerRoot, DrawerTitle } from 'vaul-vue'
import { split_key } from '@/lib/datasets/series.js'
import { TREE_PINS } from '@/lib/datasets/tree.js'
import { usePins } from '@/components/Datasets/page/usePins.js'
import DataTab from '@/components/Datasets/page/DataTab.vue'

const open = defineModel('open', { type: Boolean, default: false })
defineProps({
  // { zoom, centre, follow }: where the timeline was.
  view: { type: Object, default: null },
})

const pins = usePins(TREE_PINS)

// The devices of the pins, kept while the sheet is open so that
// unpinning a device's last metric does not take it off the picker.
let seen = new Set()
watch(open, v => { if (v) seen = new Set() })
const devices = computed(() => {
  for (const k of pins.keys.value) seen.add(split_key(k).device)
  return [...seen]
})

// A record with no UUID: the Data tab reads the devices, not a dataset.
const record = { uuid: null, pins: TREE_PINS, structure: true, title: 'Pinned in the Tree view' }
const resolved = computed(() => ({ devices: devices.value, unknown: [] }))
</script>

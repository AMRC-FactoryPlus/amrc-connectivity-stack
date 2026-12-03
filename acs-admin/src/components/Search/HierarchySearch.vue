<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- ⌘K search, ported from the i3X Explorer's search (SearchModal.tsx
     there): levels, devices, components and metrics by name or element
     ID, with their place in the hierarchy. Choosing one opens the
     Datasets Tree view at it. It searches the same tree the Tree view
     shows, so it costs no i3X calls of its own. -->
<template>
  <div v-if="open" class="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-24" @click="close">
    <div role="dialog" aria-modal="true" aria-label="Search the hierarchy"
         class="w-full max-w-lg rounded-lg border border-[#dcdcdc] bg-white shadow-xl"
         @click.stop @keydown="onKey">
      <div class="flex items-center gap-3 border-b border-[#dcdcdc] px-4 py-3">
        <i class="fa-solid fa-magnifying-glass shrink-0 text-sm text-slate-400" aria-hidden="true"></i>
        <input ref="input" v-model="query" type="text" placeholder="Search by name or element ID…"
               aria-label="Search by name or element ID" aria-controls="hierarchy-search-results"
               class="min-w-0 flex-1 bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400"
               @input="active = 0">
        <span v-if="busy" class="flex shrink-0 items-center gap-1.5 text-xs text-slate-500">
          <i class="fa-solid fa-circle-notch fa-spin text-[11px]" aria-hidden="true"></i>{{ waiting ? 'Loading…' : 'Searching…' }}
        </span>
        <button type="button" aria-label="Close search"
                class="shrink-0 rounded text-slate-400 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3b82f6]"
                @click="close">
          <i class="fa-solid fa-xmark text-sm" aria-hidden="true"></i>
        </button>
      </div>

      <div v-if="results.length" id="hierarchy-search-results" ref="list" role="listbox" class="max-h-80 overflow-y-auto py-1">
        <button v-for="(r, i) in results" :key="r.id" type="button" role="option"
                :aria-selected="i === active" :data-active="i === active"
                class="flex w-full items-start gap-3 px-4 py-2.5 text-left transition-colors"
                :class="i === active ? 'bg-slate-50' : ''"
                @click="go(r)" @mouseenter="active = i">
          <TreeIcon :name="row_icon(r.node, r.path.length)" :size="16" class="mt-0.5 shrink-0" :style="{ color: COLOUR[r.kind] }"/>
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-2">
              <span class="truncate text-sm text-slate-900">{{ r.name }}</span>
              <span class="shrink-0 rounded border border-green-600/20 bg-green-600/10 px-1.5 py-0.5 text-xs text-green-700">{{ kindOf(r) }}</span>
            </span>
            <span v-if="r.path.length" class="mt-0.5 block truncate text-xs text-slate-500">{{ r.path.join(' › ') }}</span>
            <span v-if="!r.node.synthetic" class="mt-0.5 block truncate font-mono text-xs text-slate-400">{{ r.id }}</span>
          </span>
        </button>
      </div>

      <div v-if="query.trim() && !busy && !results.length" class="px-4 py-8 text-center text-sm text-slate-500">
        Nothing found matching "{{ query.trim() }}"
      </div>
      <div v-if="!query.trim()" class="px-4 py-5 text-center text-sm text-slate-500">
        Search levels, devices, components and metrics
      </div>

      <div class="flex items-center justify-between border-t border-[#dcdcdc] px-4 py-2 text-xs text-slate-500">
        <span>{{ results.length ? `${results.length} ${results.length === 1 ? 'result' : 'results'}` : '' }}</span>
        <span class="flex gap-3"><span>↑↓ move</span><span>↵ open</span><span>Esc close</span></span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useDatasetsStore } from '@store/useDatasetsStore.js'
import { build_hierarchy, search_tree, row_icon, level_name } from '@/lib/datasets/tree.js'
import TreeIcon from '@/components/Datasets/tree/TreeIcon.vue'

const open = defineModel('open', { type: Boolean, default: false })
// Text already typed when it opens: the filter box's, after Enter.
const props = defineProps({ initialQuery: { type: String, default: '' } })

const KIND = { level: 'Level', device: 'Device', component: 'Component', metric: 'Metric' }
// A level says which ISA-95 level it is.
const kindOf = r => r.kind === 'level' ? (level_name(r.path.length) ?? 'Level') : KIND[r.kind]
const COLOUR = { level: '#64748b', device: '#64748b', component: '#6d28d9', metric: '#8b5cf6' }
// As in the i3X Explorer: search a moment after typing stops.
const DEBOUNCE_MS = 250

const ds = useDatasetsStore()
const router = useRouter()

const query = ref('')
const results = ref([])
const active = ref(0)
const searching = ref(false)
const input = ref(null)
const list = ref(null)

/* The store loads while the dialog is open, and lingers after, so a
 * second search is quick. */
let started = false
watch(open, v => {
  if (v && !started) { started = true; ds.start() }
  if (!v && started) { started = false; ds.stop() }
  if (v) {
    query.value = props.initialQuery ?? ''
    results.value = []
    active.value = 0
    nextTick(() => input.value?.focus())
  }
}, { immediate: true })
onBeforeUnmount(() => { if (started) ds.stop() })

// The hierarchy is ready once the devices and the i3X levels are in.
const waiting = computed(() => !ds.ready || (!ds.i3xReady && !ds.i3xError))
const roots = computed(() => waiting.value ? [] : build_hierarchy(ds.i3xLevels, ds.deviceIndex))
const busy = computed(() => !!query.value.trim() && (waiting.value || searching.value))

let timer = null
watch([query, roots], () => {
  clearTimeout(timer)
  if (!query.value.trim()) { results.value = []; return }
  searching.value = true
  timer = setTimeout(() => {
    results.value = search_tree(roots.value, query.value)
    active.value = 0
    searching.value = false
  }, DEBOUNCE_MS)
})
onBeforeUnmount(() => clearTimeout(timer))

watch(active, () => nextTick(() => list.value?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })))

function close () {
  open.value = false
}

function go (r) {
  router.push({ path: '/data-explorer/hierarchy', query: { select: r.id, view: '1' } })
  close()
}

function onKey (e) {
  switch (e.key) {
    case 'Escape':
      e.preventDefault()
      close()
      break
    case 'ArrowDown':
      e.preventDefault()
      active.value = Math.min(active.value + 1, results.value.length - 1)
      break
    case 'ArrowUp':
      e.preventDefault()
      active.value = Math.max(active.value - 1, 0)
      break
    case 'Enter':
      if (results.value[active.value]) go(results.value[active.value])
      break
  }
}
</script>

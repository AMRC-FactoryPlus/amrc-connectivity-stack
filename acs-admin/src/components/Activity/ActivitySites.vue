<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Live Activity's site chips, on one line. The chips that would
     wrap go into an "N other sites" menu at the end of the line. When
     the picked site is one of those, the menu's button shows its name
     instead, so the line always says which site is picked. -->
<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

const props = defineProps({
  /* [{ key, label, n }], with All sites first. */
  chips: { type: Array, required: true },
  modelValue: { type: String, required: true },
})
const emit = defineEmits(['update:modelValue'])

const GAP = 8

const box = ref(null)
const sizer = ref(null)
const more_sizer = ref(null)
/* How many chips fit on the line before the menu. All when all fit. */
const fit = ref(props.chips.length)

/* The chips are measured in an invisible copy of the line, so a chip
 * that moves into the menu still has a width to come back with. */
function measure () {
  const el = box.value
  if (!el || !sizer.value) return
  const widths = [...sizer.value.children].map(c => c.offsetWidth)
  const room = el.clientWidth
  const all = widths.reduce((a, w) => a + w, 0) + GAP * (widths.length - 1)
  if (all <= room) { fit.value = widths.length; return }
  const more = (more_sizer.value?.offsetWidth ?? 120) + GAP
  let used = 0, k = 0
  while (k < widths.length && used + widths[k] + more <= room) used += widths[k++] + GAP
  fit.value = Math.max(1, k)
}

let observer
onMounted(() => {
  observer = new ResizeObserver(measure)
  observer.observe(box.value)
  measure()
})
onBeforeUnmount(() => observer?.disconnect())
watch(() => props.chips, () => nextTick(measure), { deep: true })

const shown = computed(() => props.chips.slice(0, fit.value))
const rest = computed(() => props.chips.slice(fit.value))
const picked_rest = computed(() => rest.value.find(c => c.key === props.modelValue))
const others = computed(() => rest.value.length === 1 ? '1 other site' : `${rest.value.length} other sites`)

const chip = 'inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3 text-sm transition-colors'
const on = 'border-slate-900 bg-slate-900 text-white dark:border-graphite-100 dark:bg-graphite-100 dark:text-graphite-900'
const off = 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-graphite-700 dark:bg-graphite-900 dark:text-graphite-300 dark:hover:border-graphite-500'
const count_on = 'text-slate-300 dark:text-graphite-500'
const count_off = 'text-slate-500 dark:text-graphite-400'
</script>

<template>
  <div ref="box" class="relative min-w-0">
    <div role="group" aria-label="Filter by site" class="flex items-center gap-2">
      <button v-for="c in shown" :key="c.key" type="button" :aria-pressed="modelValue === c.key"
          :class="[chip, modelValue === c.key ? on : off]" @click="emit('update:modelValue', c.key)">
        {{ c.label }}
        <span class="text-xs tabular-nums" :class="modelValue === c.key ? count_on : count_off">{{ c.n }}</span>
      </button>
      <DropdownMenu v-if="rest.length">
        <DropdownMenuTrigger as-child>
          <button type="button" :class="[chip, picked_rest ? on : off]"
              :aria-label="picked_rest ? `${picked_rest.label}, picked from ${others}` : others">
            <template v-if="picked_rest">
              {{ picked_rest.label }}
              <span class="text-xs tabular-nums" :class="count_on">{{ picked_rest.n }}</span>
            </template>
            <template v-else>{{ others }}</template>
            <i class="fa-solid fa-chevron-down text-[10px]" aria-hidden="true"></i>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" class="max-h-80 min-w-48 overflow-y-auto">
          <DropdownMenuRadioGroup :model-value="modelValue" @update:model-value="emit('update:modelValue', $event)">
            <DropdownMenuRadioItem v-for="c in rest" :key="c.key" :value="c.key" class="gap-3">
              <span class="flex-1">{{ c.label }}</span>
              <span class="text-xs tabular-nums text-slate-500 dark:text-graphite-400">{{ c.n }}</span>
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>

    <!-- The copy that is measured. -->
    <div class="pointer-events-none invisible absolute left-0 top-0 flex gap-2" aria-hidden="true">
      <div ref="sizer" class="flex gap-2">
        <span v-for="c in chips" :key="c.key" :class="[chip, off]">{{ c.label }}<span class="text-xs">{{ c.n }}</span></span>
      </div>
      <span ref="more_sizer" :class="[chip, off]">{{ chips.length }} other sites<i class="fa-solid fa-chevron-down text-[10px]"></i></span>
    </div>
  </div>
</template>

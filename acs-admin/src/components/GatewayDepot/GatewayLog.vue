<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- A gateway log, one row per line, with the UTC time of each line in
     a column of its own. It follows new lines unless the person has
     scrolled up to read. The log is untrusted text, so it only ever
     goes into text nodes. -->
<template>
  <div class="flex flex-col gap-2">
    <div v-if="rows.length" class="flex flex-wrap items-center gap-2">
      <input v-model="filter" type="search" placeholder="Filter" :aria-label="'Filter the ' + label.toLowerCase()"
          class="h-8 w-48 min-w-0 rounded-md border border-slate-200 bg-white px-2 text-xs placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950">
      <span v-if="filtering" class="text-xs tabular-nums text-slate-500">{{ shown.length }} / {{ rows.length }}</span>
      <div class="ml-auto flex items-center gap-1">
        <Button variant="ghost" size="xs" class="gap-2 px-2 text-xs" :class="wrap ? 'bg-slate-100' : ''" :aria-pressed="wrap" @click="wrap = !wrap">
          <i class="fa-solid fa-arrow-turn-down" aria-hidden="true"></i>Wrap
        </Button>
        <Button variant="ghost" size="xs" class="gap-2 px-2 text-xs" @click="copy_text(text, label)">
          <i class="fa-solid fa-copy" aria-hidden="true"></i>Copy
        </Button>
        <Button variant="ghost" size="xs" class="gap-2 px-2 text-xs" @click="download">
          <i class="fa-solid fa-download" aria-hidden="true"></i>Download
        </Button>
      </div>
    </div>
    <div v-show="rows.length" class="relative">
      <div ref="box" tabindex="0" role="region" :aria-label="label"
          class="h-80 overflow-auto rounded-md border border-slate-200 bg-slate-50 py-2 font-mono text-xs leading-[1.125rem]"
          @scroll="on_scroll">
        <div :class="wrap ? '' : 'w-max min-w-full'">
          <div v-for="(row, i) in shown" :key="i" class="flex gap-3 px-3 hover:bg-slate-100">
            <span v-if="timed" class="w-[4.5rem] shrink-0 select-none tabular-nums text-slate-400" :title="row.at || undefined">{{ row.clock }}</span>
            <span class="min-w-0 flex-1" :class="wrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre'">{{ row.text }}</span>
          </div>
        </div>
      </div>
      <Button v-if="!follow" variant="outline" size="sm" class="absolute bottom-3 right-4 gap-2 shadow-lg" @click="to_end">
        <i class="fa-solid fa-arrow-down" aria-hidden="true"></i>Latest
      </Button>
    </div>
    <p v-if="!rows.length" class="text-sm text-slate-500">No log lines yet</p>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { copy_text } from '@/lib/gateway-depot/copy.js'
import { filter_rows, log_file_name, parse_log } from '@/lib/gateway-depot/log.js'

const props = defineProps({
  text: { type: String, default: '' },
  /* What the log is, as in "Installer log". Names the box for screen
   * readers and the copy notice. */
  label: { type: String, default: 'Gateway log' },
  /* The gateway's name, for the name of a downloaded file. */
  name: { type: String, default: '' },
})

const box = ref(null)
const filter = ref('')
const wrap = ref(true)
const follow = ref(true)

const rows = computed(() => parse_log(props.text))
const shown = computed(() => filter_rows(rows.value, filter.value))
const filtering = computed(() => filter.value.trim() !== '')
/* The installer's journal has no times, so it needs no time column. */
const timed = computed(() => rows.value.some(r => r.clock))

const at_end = el => el.scrollHeight - el.scrollTop - el.clientHeight < 24

function on_scroll () {
  follow.value = at_end(box.value)
}

function to_end () {
  box.value.scrollTop = box.value.scrollHeight
  follow.value = true
  box.value.focus()
}

/* The box is hidden while there is no log, and has no height to scroll
 * until it shows, so wait for the update before scrolling. */
function keep_up () {
  nextTick(() => {
    if (follow.value && box.value) box.value.scrollTop = box.value.scrollHeight
  })
}

function download () {
  const url = URL.createObjectURL(new Blob([props.text], { type: 'text/plain;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = log_file_name(props.name, props.label)
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

onMounted(keep_up)
watch(shown, keep_up)
watch(wrap, keep_up)
</script>

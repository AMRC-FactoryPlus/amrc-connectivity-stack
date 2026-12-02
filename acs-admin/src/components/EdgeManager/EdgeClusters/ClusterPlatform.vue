<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- A cluster's k3s: where the Cluster Manager has got to, and, for
     people with Manage edge cluster platform on the cluster, whether
     it follows the release, hold, ring and maintenance window. -->
<template>
  <div v-if="platform" class="p-4 border-t space-y-3" aria-label="k3s upgrades">
    <div class="flex items-center gap-1.5">
      <i class="fa-fw fa-solid fa-arrow-up-from-bracket" style="font-size: 0.6rem"></i>
      <span class="text-xs font-medium">k3s upgrades</span>
      <StatePill class="ml-auto" :label="view.label" :tone="view.tone"/>
    </div>
    <p v-if="detail" class="text-sm text-gray-600">{{ detail }}</p>
    <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
      <dt class="text-gray-500">Running</dt>
      <dd class="font-mono text-xs self-center">{{ version ?? '-' }}<span v-if="mixed" class="ml-1 font-sans text-gray-500">(oldest host)</span></dd>
      <template v-if="k3s?.pin">
        <dt class="text-gray-500">This release</dt>
        <dd class="font-mono text-xs self-center">{{ k3s.pin }}</dd>
      </template>
      <template v-if="!manage">
        <dt class="text-gray-500">Ring</dt>
        <dd>{{ settings.ring ?? 0 }}</dd>
        <dt class="text-gray-500">Window</dt>
        <dd>{{ windowText }}</dd>
      </template>
    </dl>

    <form v-if="manage" class="space-y-3 pt-1" @submit.prevent="save">
      <label class="flex items-center justify-between gap-2 text-sm">
        <span>Keep k3s up to date</span>
        <Switch v-model="form.follow" aria-label="Keep k3s up to date"/>
      </label>
      <template v-if="form.follow">
        <label class="flex items-center justify-between gap-2 text-sm">
          <span>Hold new steps</span>
          <Switch v-model="form.hold" aria-label="Hold new steps"/>
        </label>
        <label class="flex items-center justify-between gap-2 text-sm">
          <span>Ring <span class="text-gray-500">(0 goes first)</span></span>
          <div class="w-20 shrink-0"><Input v-model="form.ring" type="number" min="0" step="1" aria-label="Ring"/></div>
        </label>
        <label class="flex items-center justify-between gap-2 text-sm">
          <span>Only in a maintenance window</span>
          <Switch v-model="form.windowed" aria-label="Only in a maintenance window"/>
        </label>
        <fieldset v-if="form.windowed" class="space-y-2">
          <legend class="sr-only">Maintenance window</legend>
          <div class="flex flex-wrap gap-1">
            <button v-for="d in DAYS" :key="d" type="button"
                class="rounded-md border px-2 py-0.5 text-xs capitalize"
                :class="form.days.includes(d) ? 'border-slate-800 bg-slate-800 text-white' : 'border-slate-300 text-slate-600'"
                :aria-pressed="form.days.includes(d)"
                @click="toggleDay(d)">{{ d }}</button>
          </div>
          <div class="flex items-center gap-2 text-sm">
            <div class="w-24"><Input v-model="form.start" input-class="font-mono" aria-label="Window opens" placeholder="22:00"/></div>
            <span>to</span>
            <div class="w-24"><Input v-model="form.end" input-class="font-mono" aria-label="Window closes" placeholder="04:00"/></div>
          </div>
          <Input v-model="form.timezone" aria-label="Time zone" placeholder="Europe/London"/>
          <p class="text-xs text-gray-500">The cluster starts no upgrade outside the window. One already started carries on.</p>
        </fieldset>
      </template>
      <p v-if="problem && dirty" class="text-sm text-red-600">{{ problem }}</p>
      <Button type="submit" size="sm" class="w-full" :disabled="!dirty || !!problem || saving">
        <i v-if="saving" class="fa-solid fa-circle-notch fa-spin mr-2"></i>Save
      </Button>
    </form>
  </div>
</template>

<script setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import { toast } from 'vue-sonner'

import StatePill from '@/components/GatewayDepot/StatePill.vue'
import { Button } from '@components/ui/button/index.js'
import { Input } from '@components/ui/input/index.js'
import { Switch } from '@components/ui/switch/index.js'
import {
  DAYS, form_of, form_problem, get_platform, mixed_versions, oldest_version,
  put_platform, settings_of, state_detail, state_view, window_text,
} from '@/lib/edge-platform.js'

const props = defineProps({
  client: { type: Object, default: null },
  cluster: { type: String, required: true },
  hosts: { type: Array, default: () => [] },
})

/* How often we ask again while the page is open. */
const POLL = 10000

const platform = ref(null)
const form = ref(form_of({}))
const saved = ref(JSON.stringify(settings_of(form.value)))
const saving = ref(false)
let timer = null

const settings = computed(() => platform.value?.settings ?? {})
const k3s = computed(() => platform.value?.state?.k3s)
const manage = computed(() => platform.value?.manage === true)
const view = computed(() => state_view(k3s.value))
const detail = computed(() => state_detail(k3s.value))
const version = computed(() => oldest_version(props.hosts))
const mixed = computed(() => mixed_versions(props.hosts))
const windowText = computed(() => window_text(settings.value.window))
const problem = computed(() => form_problem(form.value))
const dirty = computed(() => JSON.stringify(settings_of(form.value)) !== saved.value)

async function load (cluster) {
  if (!props.client) return
  const p = await get_platform(props.client, cluster)
  if (cluster !== props.cluster) return
  platform.value = p
  /* Don't overwrite what someone is part way through changing. */
  if (p && !dirty.value) {
    form.value = form_of(p.settings)
    saved.value = JSON.stringify(settings_of(form.value))
  }
}

function poll () {
  clearTimeout(timer)
  timer = setTimeout(async () => {
    await load(props.cluster)
    poll()
  }, POLL)
}

watch(() => [props.cluster, props.client], async ([cluster]) => {
  platform.value = null
  form.value = form_of({})
  saved.value = JSON.stringify(settings_of(form.value))
  await load(cluster)
  poll()
}, { immediate: true })

onUnmounted(() => clearTimeout(timer))

function toggleDay (d) {
  const days = form.value.days
  form.value.days = days.includes(d) ? days.filter(x => x !== d) : [...days, d]
}

async function save () {
  if (problem.value) return
  saving.value = true
  try {
    const next = settings_of(form.value)
    await put_platform(props.client, props.cluster, next)
    saved.value = JSON.stringify(next)
    toast.success(next.k3s === 'follow'
      ? 'Saved. The Cluster Manager checks this cluster within a minute.'
      : 'Saved. The Cluster Manager leaves this cluster\'s k3s alone.')
    await load(props.cluster)
  }
  catch (e) {
    toast.error(e.message)
  }
  finally {
    saving.value = false
  }
}
</script>

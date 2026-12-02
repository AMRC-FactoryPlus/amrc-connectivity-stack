<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Edit a cluster's platform settings: mode, ring and maintenance
     window. Call open(cluster, settings, submit) through a ref, where
     submit(body) sends it and resolves true when it was taken. -->
<template>
  <Dialog :open="!!cluster" @update:open="v => !v && close()">
    <DialogContent class="max-h-[90vh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Platform settings for {{ cluster?.name }}</DialogTitle>
        <DialogDescription>
          These decide when central ACS runs steps on this cluster. Steps run as root on every node.
        </DialogDescription>
      </DialogHeader>

      <form id="platform-settings" class="flex flex-col gap-5" @submit.prevent="save">
        <fieldset class="flex flex-col gap-2">
          <legend class="mb-2 text-sm font-medium">Mode</legend>
          <label v-for="m in MODES" :key="m"
              class="flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2"
              :class="form.mode === m ? 'border-slate-900' : 'border-slate-200'">
            <input v-model="form.mode" type="radio" name="platform-mode" :value="m" class="mt-1 accent-slate-900">
            <span class="flex flex-col">
              <span class="text-sm font-medium">{{ MODE[m].label }}</span>
              <span class="text-sm text-slate-500">{{ MODE[m].long }}</span>
            </span>
          </label>
        </fieldset>

        <div class="flex flex-col gap-1.5">
          <Label for="platform-ring">Ring</Label>
          <Select v-model="form.ring">
            <SelectTrigger id="platform-ring">
              <SelectValue>{{ form.ring }}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem v-for="r in RINGS" :key="r" :value="r">{{ r }}</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          <p class="text-xs text-slate-500">A step reaches canary first, then early, then main. A failure stops the rings after it.</p>
        </div>

        <fieldset class="flex flex-col gap-2">
          <legend class="mb-2 text-sm font-medium">Maintenance window</legend>
          <div class="flex flex-wrap gap-4 text-sm">
            <label class="flex items-center gap-2"><input v-model="form.windowed" type="radio" :value="false" class="accent-slate-900">Any time</label>
            <label class="flex items-center gap-2"><input v-model="form.windowed" type="radio" :value="true" class="accent-slate-900">Only inside a window</label>
          </div>
          <div v-if="form.windowed" class="flex flex-col gap-3 rounded-md border border-slate-200 p-3">
            <div class="flex flex-col gap-1.5">
              <span class="text-sm font-medium" id="platform-days">Days</span>
              <div class="flex flex-wrap gap-1" role="group" aria-labelledby="platform-days">
                <button v-for="d in DAYS" :key="d" type="button"
                    class="rounded-md border px-2.5 py-1 text-xs capitalize"
                    :class="form.days.includes(d) ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-300 text-slate-600'"
                    :aria-pressed="form.days.includes(d)"
                    @click="toggle(d)">{{ d }}</button>
              </div>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div class="flex flex-col gap-1.5">
                <Label for="platform-from">From</Label>
                <Input id="platform-from" v-model="form.start" input-class="font-mono" placeholder="22:00"/>
              </div>
              <div class="flex flex-col gap-1.5">
                <Label for="platform-to">To</Label>
                <Input id="platform-to" v-model="form.end" input-class="font-mono" placeholder="02:00"/>
              </div>
            </div>
            <div class="flex flex-col gap-1.5">
              <Label for="platform-zone">Time zone</Label>
              <Input id="platform-zone" v-model="form.timezone" placeholder="Europe/London"/>
            </div>
          </div>
          <p class="text-xs text-slate-500">Nodes restart only inside the window. A window that ends earlier than it starts runs past midnight.</p>
        </fieldset>

        <p v-if="problem" class="text-sm text-red-600">{{ problem }}</p>
      </form>

      <DialogFooter>
        <Button variant="outline" @click="close">Cancel</Button>
        <Button type="submit" form="platform-settings" :disabled="busy || !!problem">
          <i v-if="busy" class="fa-solid fa-circle-notch animate-spin mr-2"></i>Save
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup>
import { computed, ref } from 'vue'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DAYS, MODE, MODES, RINGS, form_of, form_problem, settings_of } from '@/lib/platform-manager/model.js'

const cluster = ref(null)
const form = ref(form_of({}))
const busy = ref(false)
let submit = null

const problem = computed(() => form_problem(form.value))

function open (c, settings, send) {
  cluster.value = c
  form.value = form_of(settings)
  submit = send
  busy.value = false
}

function close () { cluster.value = null }

function toggle (d) {
  const days = form.value.days
  form.value.days = days.includes(d) ? days.filter(x => x !== d) : [...days, d]
}

async function save () {
  if (problem.value || busy.value) return
  busy.value = true
  const ok = await submit(settings_of(form.value))
  busy.value = false
  if (ok) close()
}

defineExpose({ open })
</script>

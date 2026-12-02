<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Hold a cluster, with a reason. Call open(cluster, submit) through a
     ref, where submit(reason) resolves true when the hold was taken. -->
<template>
  <Dialog :open="!!cluster" @update:open="v => !v && close()">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Hold {{ cluster?.name }}</DialogTitle>
        <DialogDescription>A hold stops new steps on this cluster. A step that is already running finishes.</DialogDescription>
      </DialogHeader>

      <form id="platform-hold" class="flex flex-col gap-1.5" @submit.prevent="save">
        <Label for="platform-hold-reason">Reason</Label>
        <textarea id="platform-hold-reason" v-model="reason" rows="3" placeholder="For example, customer trial runs until 12 Dec"
            class="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950 focus-visible:ring-offset-2"></textarea>
        <p class="text-xs text-slate-500">Your name, the time and this reason show on the cluster page and on Platform Manager until someone resumes it.</p>
        <p v-if="touched && problem" class="text-sm text-red-600">{{ problem }}</p>
      </form>

      <DialogFooter>
        <Button variant="outline" @click="close">Cancel</Button>
        <Button type="submit" form="platform-hold" :disabled="busy || !!problem">
          <i v-if="busy" class="fa-solid fa-circle-notch animate-spin mr-2"></i>Hold cluster
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup>
import { computed, ref, watch } from 'vue'

import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { hold_problem } from '@/lib/platform-manager/model.js'

const cluster = ref(null)
const reason = ref('')
const touched = ref(false)
const busy = ref(false)
let submit = null

const problem = computed(() => hold_problem(reason.value))
watch(reason, () => { touched.value = true })

function open (c, send) {
  cluster.value = c
  reason.value = ''
  submit = send
  busy.value = false
  queueMicrotask(() => { touched.value = false })
}

function close () { cluster.value = null }

async function save () {
  touched.value = true
  if (problem.value || busy.value) return
  busy.value = true
  const ok = await submit(reason.value.trim())
  busy.value = false
  if (ok) close()
}

defineExpose({ open })
</script>

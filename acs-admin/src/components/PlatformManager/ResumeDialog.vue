<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Resume a held cluster, repeating who held it, why, and what the
     next step does. Call open(cluster, text, submit) through a ref,
     where text comes from resume_text() and submit() resolves true
     when the Cluster Manager took it. -->
<template>
  <Dialog :open="!!cluster" @update:open="v => !v && close()">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Resume {{ cluster?.name }}</DialogTitle>
        <DialogDescription>{{ text }}</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" @click="close">Cancel</Button>
        <Button :disabled="busy" @click="save">
          <i v-if="busy" class="fa-solid fa-circle-notch animate-spin mr-2"></i>Resume
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup>
import { ref } from 'vue'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

const cluster = ref(null)
const text = ref('')
const busy = ref(false)
let submit = null

function open (c, words, send) {
  cluster.value = c
  text.value = words
  submit = send
  busy.value = false
}

function close () { cluster.value = null }

async function save () {
  if (busy.value) return
  busy.value = true
  const ok = await submit()
  busy.value = false
  if (ok) close()
}

defineExpose({ open })
</script>

<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The platform dialogs for one edge cluster, shared by its Platform
     tab and its settings rail. Call edit(), hold(), resume() or
     approve() through a ref. Emits changed after the Cluster Manager
     takes a change, so the page can ask again. -->
<template>
  <SettingsDialog ref="settingsDialog"/>
  <HoldDialog ref="holdDialog"/>
  <ResumeDialog ref="resumeDialog"/>
</template>

<script setup>
import { ref } from 'vue'

import HoldDialog from '@components/PlatformManager/HoldDialog.vue'
import ResumeDialog from '@components/PlatformManager/ResumeDialog.vue'
import SettingsDialog from '@components/PlatformManager/SettingsDialog.vue'
import { usePlatformActions } from '@/composables/usePlatformActions.js'
import { resume_text } from '@/lib/platform-manager/model.js'

const props = defineProps({
  cluster: { type: Object, required: true },
  platform: { type: Object, default: null },
  hosts: { type: Array, default: () => [] },
})
const emit = defineEmits(['changed'])

const settingsDialog = ref(null)
const holdDialog = ref(null)
const resumeDialog = ref(null)
const approving = ref(false)

const actions = usePlatformActions(async () => emit('changed'))
const who = () => ({ uuid: props.cluster.uuid, name: props.cluster.name })

function edit () {
  settingsDialog.value.open(who(), props.platform?.settings, body => actions.save(who(), body))
}

function hold () {
  holdDialog.value.open(who(), reason => actions.hold(who(), reason))
}

function resume () {
  const p = props.platform
  resumeDialog.value.open(who(),
    resume_text({ state: p?.state, settings: p?.settings, hosts: props.hosts }),
    () => actions.resume(who()))
}

async function approve () {
  const step = props.platform?.state?.step
  if (!step || approving.value) return
  approving.value = true
  await actions.approve(who(), step)
  approving.value = false
}

defineExpose({ edit, hold, resume, approve, approving })
</script>

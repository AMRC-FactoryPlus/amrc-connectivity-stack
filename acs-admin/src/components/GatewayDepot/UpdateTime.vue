<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The time a gateway installs updates and reboots if one needs it, as
     a row of a description list, with a way to move it. The gateway
     moves it itself, so a move shows until the gateway says it is done. -->
<template>
  <dt class="text-slate-500">Update time</dt>
  <dd class="flex flex-col gap-1.5">
    <form v-if="editing" class="flex flex-wrap items-center gap-2" novalidate autocomplete="off" @submit.prevent="save">
      <input ref="field" v-model="draft" inputmode="numeric" aria-label="Update time" :placeholder="time"
          class="flex h-9 w-24 rounded-md border border-input bg-background px-3 py-1 text-base ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 lg:text-sm"
          :class="problem ? 'border-red-500' : ''">
      <Button type="submit" size="sm" class="gap-2" :disabled="busy">
        <i v-if="busy" class="fa-solid fa-circle-notch animate-spin"></i>Save
      </Button>
      <Button type="button" variant="ghost" size="sm" :disabled="busy" @click="editing = false">Cancel</Button>
    </form>
    <div v-else class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>{{ time }}</span>
      <span v-if="moving" class="flex items-center gap-2 text-slate-500" role="status">
        <i class="fa-solid fa-circle-notch animate-spin" aria-hidden="true"></i>Moving to {{ change.to }}
      </span>
      <Button v-else-if="!fixed" variant="link" size="sm" class="h-auto p-0" :disabled="!gateway.online" @click="edit">Change</Button>
    </div>
    <p v-if="problem" class="text-xs font-medium text-red-500" role="alert">{{ problem }}</p>
    <p v-else-if="change && change.error && !editing" class="break-words text-xs font-medium text-red-500" role="alert">{{ change.error }}</p>
  </dd>
</template>

<script setup>
import { computed, nextTick, ref } from 'vue'
import { Button } from '@/components/ui/button'
import { useGatewayDepotStore } from '@store/useGatewayDepotStore.js'
import { clean, fixed_update_time, update_change_of, update_time_of } from '@/lib/gateway-depot/model.js'
import { valid_update_time } from '@/lib/gateway-depot/onboard.js'

const props = defineProps({
  gateway: { type: Object, required: true },
})

const depot = useGatewayDepotStore()

const time = computed(() => update_time_of(props.gateway))
const change = computed(() => update_change_of(props.gateway))
const moving = computed(() => !!change.value && !change.value.error)
/* An agent from before update times cannot move its own. */
const fixed = computed(() => fixed_update_time(props.gateway))

const editing = ref(false)
const draft = ref('')
const busy = ref(false)
const problem = ref('')
const field = ref(null)

async function edit () {
  draft.value = ''
  problem.value = ''
  editing.value = true
  await nextTick()
  field.value?.focus()
}

async function save () {
  problem.value = ''
  const want = clean(draft.value)
  if (!want || !valid_update_time(want)) {
    problem.value = 'Enter a time from 00:00 to 23:59.'
    return
  }
  busy.value = true
  try {
    await depot.setUpdateTime(props.gateway.id, want)
    editing.value = false
  }
  catch (err) {
    problem.value = err.message
  }
  finally {
    busy.value = false
  }
}
</script>

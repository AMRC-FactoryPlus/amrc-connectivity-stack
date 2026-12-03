<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The ACS release check: whether a newer ACS release exists, whether
     the site is ready for it, and the change that upgrades central ACS.
     Emits show(filter) when someone asks to see the clusters a check
     names. -->
<template>
  <Card class="flex flex-col gap-2.5 p-5">
    <div class="flex items-center justify-between gap-2">
      <h4 class="text-sm font-medium text-slate-500">ACS release check</h4>
      <PlatformStatus :view="RELEASE_STATUS[view.state]"/>
    </div>

    <template v-if="view.state === 'unreachable'">
      <div class="text-xl font-semibold">Can't read the ACS release list</div>
      <p class="text-sm text-slate-500">
        Installed: {{ view.running ?? 'unknown' }}. Central ACS tries again by itself, and this card updates when it can read the list.
      </p>
      <p v-if="view.error" class="font-mono text-xs text-slate-500 [overflow-wrap:anywhere]">{{ view.error }}</p>
    </template>

    <template v-else-if="view.state === 'newest'">
      <div class="text-xl font-semibold">ACS {{ view.newest }} is the newest release</div>
      <p class="text-sm text-slate-500">Nothing to change.{{ checkedText }}</p>
      <p class="text-sm text-slate-500">Readiness checks appear here when a newer release exists.</p>
    </template>

    <template v-else>
      <div class="text-xl font-semibold">ACS {{ view.newest }} is available</div>
      <ul class="flex flex-col gap-1.5 text-sm">
        <li v-for="c in view.checks" :key="c.id" class="flex gap-2">
          <i class="fa-solid fa-fw mt-0.5" :class="c.ok ? 'fa-check text-green-600' : 'fa-xmark text-red-500'"
              role="img" :aria-label="c.ok ? 'Passing' : 'Failing'"></i>
          <div>
            <div>{{ c.label }}</div>
            <div v-if="c.detail && !c.ok" class="text-slate-500">{{ c.detail }}</div>
          </div>
        </li>
      </ul>
      <div class="mt-auto pt-1">
        <Button variant="outline" size="sm" @click="open = true">Show the change to make</Button>
      </div>
    </template>
  </Card>

  <Dialog :open="open" @update:open="v => open = v">
    <DialogContent class="max-h-[90vh] overflow-y-auto sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>ACS {{ view.newest }} is available</DialogTitle>
        <DialogDescription>
          Installed: {{ view.running }}.
          <template v-if="view.next">ACS {{ view.newest }} pins k3s {{ short(view.next.k3s) }} and Flux {{ short(view.next.flux) }}.</template>
          Upgrading central ACS is the only thing that moves the edges.{{ checkedText }}
        </DialogDescription>
      </DialogHeader>

      <ul class="flex flex-col gap-3 text-sm">
        <li v-for="c in view.checks" :key="c.id" class="flex gap-2">
          <i class="fa-solid fa-fw mt-0.5" :class="c.ok ? 'fa-check text-green-600' : 'fa-xmark text-red-500'"
              role="img" :aria-label="c.ok ? 'Passing' : 'Failing'"></i>
          <div>
            <div class="font-medium">{{ c.label }}</div>
            <div v-if="c.detail || SHOW[c.id]" class="text-slate-500">
              {{ c.detail }}
              <button v-if="!c.ok && SHOW[c.id]" type="button" class="font-medium text-slate-900 underline underline-offset-2"
                  @click="show(SHOW[c.id])">Show them</button>
            </div>
          </div>
        </li>
      </ul>

      <div class="flex flex-col gap-2 rounded-md border border-slate-200 p-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-sm font-medium">The change to make</span>
          <Button v-if="change" :variant="view.state === 'ready' ? 'default' : 'outline'" size="xs" class="gap-1.5" @click="copy">
            <i class="fa-solid fa-copy"></i>Copy
          </Button>
        </div>
        <template v-if="change">
          <p class="text-sm text-slate-500">
            {{ change.how }}
            {{ view.state === 'ready' ? (view.change?.kind === 'flux' ? 'Change the version line and commit it.' : '') : 'Make the change once every check passes.' }}
          </p>
          <pre class="overflow-x-auto rounded-md bg-slate-50 p-3 font-mono text-xs text-slate-800">{{ change.text }}</pre>
        </template>
        <p v-else class="text-sm text-slate-500">
          Central ACS couldn't tell how ACS was installed, so upgrade it to {{ view.newest }} the way you installed it.
        </p>
        <p v-if="view.state === 'ready' && view.next" class="text-sm text-slate-500">
          After the upgrade, edge clusters start stepping to k3s {{ short(view.next.k3s) }} and Flux {{ short(view.next.flux) }}, canary first.
        </p>
      </div>

      <DialogFooter>
        <Button variant="outline" @click="open = false">Close</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup>
import { computed, ref } from 'vue'
import { toast } from 'vue-sonner'
import moment from 'moment'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import PlatformStatus from './PlatformStatus.vue'
import { RELEASE_STATUS, change_text, release_view, short } from '@/lib/platform-manager/model.js'

const props = defineProps({
  release: { type: Object, default: null },
})
const emit = defineEmits(['show'])

/* Which filter tab shows the clusters a failing check is about. */
const SHOW = { 'edges-on-pin': 'all', 'no-stuck-steps': 'attention' }

const open = ref(false)
const view = computed(() => release_view(props.release))
const change = computed(() => change_text(view.value.change))
const checkedText = computed(() => view.value.checked ? ` Checked ${moment(view.value.checked).fromNow()}.` : '')

function show (filter) {
  open.value = false
  emit('show', filter)
}

async function copy () {
  try {
    await navigator.clipboard.writeText(change.value.text)
    toast.success('Copied the change.')
  }
  catch {
    toast.error("Couldn't copy. Select the text and copy it by hand.")
  }
}
</script>

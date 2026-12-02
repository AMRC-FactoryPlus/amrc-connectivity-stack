<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Share: grant "Read dataset" on this dataset to a principal, and
     "Use for session" when ticked, which is all they need to make
     session datasets from it. The form shows only to someone whose ACL
     lets them make the grants; who it is shared with shows to everyone. -->
<template>
  <Card class="flex flex-col gap-3 p-5">
    <div class="font-semibold"><i class="fa-solid fa-user-plus mr-2 text-slate-500 dark:text-slate-400"></i>Share</div>
    <p class="text-sm text-slate-600 dark:text-slate-300">
      Let another account read this dataset, through the CSV download or the API.
      Tick Use for sessions to let them make session datasets from it too.
    </p>

    <template v-if="may.share">
    <div class="flex flex-wrap items-start gap-2">
      <div class="relative w-full max-w-md">
        <input v-model="query" placeholder="Search accounts by name or username" aria-label="Account to share with"
               class="flex h-10 w-full rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-sm placeholder:text-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950 dark:focus-visible:ring-slate-300 focus-visible:ring-offset-2"
               @focus="open = true" @input="open = true" @blur="close"/>
        <div v-if="open && suggestions.length && !picked"
             class="absolute z-10 mt-1 max-h-64 w-full overflow-auto rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 py-1 shadow-md">
          <button v-for="p in suggestions" :key="p.uuid" type="button"
                  class="flex w-full flex-col items-start px-3 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
                  @mousedown.prevent="pick(p)">
            <span class="font-medium">{{ label(p) }}</span>
            <span class="text-xs text-slate-500 dark:text-slate-400">{{ p.kerberos ?? p.uuid }}</span>
          </button>
        </div>
      </div>
      <Button :disabled="!picked || busy" @click="share">
        <i v-if="busy" class="fa-solid fa-circle-notch animate-spin mr-2"></i>Share
      </Button>
    </div>
    <label v-if="may.share_sessions" class="flex w-fit cursor-pointer items-center gap-2 text-sm">
      <input v-model="session" type="checkbox" class="accent-slate-900">
      Use for sessions
    </label>
    <div v-if="principals.loading && !principals.data.length" class="text-xs text-slate-500 dark:text-slate-400">
      <i class="fa-solid fa-circle-notch animate-spin mr-1"></i>Loading accounts
    </div>
    <p v-if="error" class="text-sm text-red-600 dark:text-red-400">{{ error }}</p>
    </template>

    <div v-if="lists.some(l => l.grants.length)" class="flex flex-wrap gap-x-8 gap-y-3">
      <div v-for="l in lists.filter(l => l.grants.length)" :key="l.id" class="flex flex-col gap-1">
        <div class="text-xs text-slate-500 dark:text-slate-400">{{ l.label }}</div>
        <div class="flex flex-wrap gap-1">
          <span v-for="g in l.grants" :key="g.uuid" class="rounded bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-xs text-slate-700 dark:text-slate-200">
            <i class="fa-solid fa-user mr-1 text-slate-400 dark:text-slate-500"></i>{{ nameOf(g.principal) }}
          </span>
        </div>
      </div>
    </div>
  </Card>
</template>

<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { toast } from 'vue-sonner'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { useServiceClientStore } from '@store/serviceClientStore.js'
import { usePrincipalStore } from '@store/usePrincipalStore.js'
import { useObjectStore } from '@store/useObjectStore.js'
import { useAccessStore } from '@store/useAccessStore.js'
import { dataset_access } from '@/lib/datasets/access.js'
import { share_grants, share_lists, load_share_grants } from './share-logic.js'

const props = defineProps({ record: { type: Object, required: true } })

/* Hide what the user's ACL can't do. */
const access = useAccessStore()
const may = computed(() => dataset_access(access.check, props.record.uuid))

const principals = usePrincipalStore()
const query = ref('')
const open = ref(false)
const picked = ref(null)
const busy = ref(false)
const error = ref(null)
const grants = ref([])
const session = ref(false)
const lists = computed(() => share_lists(grants.value, props.record.uuid))

// The principal store's start is not idempotent, and for people who
// cannot list principals it retries, so stop it again if we started it.
let started = false
onMounted(async () => {
  await useObjectStore().start()
  if (!principals.rxsub) { started = true; principals.start() }
})
onUnmounted(() => { if (started) principals.stop() })

const label = p => p.name && p.name !== 'UNKNOWN' ? p.name : (p.kerberos ?? p.uuid)
const nameOf = uuid => {
  const p = principals.data.find(x => x.uuid === uuid)
  return p ? label(p) : uuid
}

const suggestions = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return principals.data.slice(0, 8)
  return principals.data
    .filter(p => `${p.name} ${p.kerberos ?? ''} ${p.uuid}`.toLowerCase().includes(q))
    .slice(0, 8)
})

watch(query, q => { if (picked.value && q !== label(picked.value)) picked.value = null })

function pick (p) {
  picked.value = p
  query.value = label(p)
  open.value = false
}

function close () { setTimeout(() => { open.value = false }, 100) }

function failed (err) {
  console.error('Share failed', err)
  error.value = err?.status === 403
    ? 'Only administrators can share datasets at the moment.'
    : `The share failed${err?.status ? ` (HTTP ${err.status})` : ''}.`
}

async function share () {
  busy.value = true
  error.value = null
  try {
    const auth = useServiceClientStore().client.Auth
    for (const g of share_grants({ principal: picked.value.uuid, dataset: props.record.uuid, session: session.value }))
      await auth.add_grant(g)
    toast.success(session.value
      ? `${label(picked.value)} can now read this dataset and use it for sessions`
      : `${label(picked.value)} can now read this dataset`)
    picked.value = null
    query.value = ''
  }
  catch (err) {
    failed(err)
  }
  finally {
    busy.value = false
    loadGrants()
  }
}

// Existing grants, when the Auth service lets you read them. Anyone
// else sees no list, which is fine.
async function loadGrants () {
  try {
    grants.value = await load_share_grants(useServiceClientStore().client.Auth, props.record.uuid)
  }
  catch {
    grants.value = []
  }
}

watch(() => props.record.uuid, loadGrants, { immediate: true })
</script>

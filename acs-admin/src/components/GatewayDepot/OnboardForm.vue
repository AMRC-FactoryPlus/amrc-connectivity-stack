<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Step 4: onboard a gateway that is at the edge. It creates a new
     edge cluster, joins an existing one, or (for a replacement) takes
     over the old gateway's cluster. Also shown after onboarding failed,
     to try again.

     The choices are kept in the store so the periodic refresh leaves
     them alone. The join token is a secret: it is held in this
     component only, and is gone once it has been sent. -->
<template>
  <div class="flex flex-col gap-4">
    <template v-if="failed">
      <Alert variant="destructive">
        <AlertTitle class="font-semibold">Onboarding failed.</AlertTitle>
        <AlertDescription class="break-words">{{ reason }}</AlertDescription>
      </Alert>
      <details v-if="gateway.log" open>
        <summary class="cursor-pointer py-1 text-sm font-medium">Log from the gateway</summary>
        <GatewayLog class="mt-2" :text="gateway.log" label="Onboarding log" :name="name_of(gateway)"/>
      </details>
      <p v-if="!replacing" class="text-sm">Correct the details below and try again.</p>
    </template>

    <div class="flex flex-col gap-2 rounded-lg bg-slate-100 p-4 text-sm">
      <h3 class="font-semibold">Install the gateway at the edge first</h3>
      <p>The cluster permanently records this gateway’s northbound address when you onboard it, so only onboard it once it is at the edge.</p>
    </div>

    <div>
      <h3 class="mb-2 text-sm font-semibold">Ports</h3>
      <PortTiles :gateway-id="gateway.id" :nics="ports.nics" :role="ports.role" copy/>
    </div>

    <div v-if="kind === 'replace'" class="flex flex-col gap-2 rounded-lg bg-slate-100 p-4 text-sm">
      <h3 class="font-semibold">This gateway replaces another</h3>
      <p>{{ takeover }}</p>
    </div>
    <div v-else-if="kind === 'leader'" class="flex flex-col gap-2 rounded-lg bg-slate-100 p-4 text-sm">
      <h3 class="font-semibold">Takes over {{ taken.cluster?.name }} from {{ taken.host }}</h3>
      <p>Switch {{ taken.host }} off first.</p>
    </div>
    <div v-else-if="kind === 'worker'" class="flex flex-col gap-2 rounded-lg bg-slate-100 p-4 text-sm">
      <h3 class="font-semibold">Takes the place of {{ taken.host }} in {{ taken.cluster?.name }}</h3>
    </div>

    <Alert v-if="!gateway.online" variant="destructive">
      <AlertDescription>
        This gateway is not in contact, so it cannot be onboarded yet.{{ gateway.last_seen ? ' It was last seen ' + ago(gateway.last_seen, now.getTime()) + '.' : '' }}
        Check that it is powered on and that its northbound cable is plugged in.
      </AlertDescription>
    </Alert>

    <form class="flex max-w-xl flex-col gap-5" novalidate autocomplete="off" ref="form" @submit.prevent="submit">
      <OptionList v-if="kind === 'new'" legend="How to onboard" :options="MODES" :model-value="F.mode"
          @update:model-value="v => F.mode = v"/>

      <FormField v-if="replacing && !rejoin" label="Sealing keys" optional
          info="Without them, the cluster’s saved secrets must be entered again.">
        <div class="flex flex-wrap items-center gap-3">
          <input ref="keyInput" type="file" accept=".json,application/json" class="hidden" @change="pick_keys"/>
          <Button type="button" variant="outline" size="sm" class="gap-2" @click="keyInput?.click()">
            <i class="fa-solid fa-key"></i>{{ keyFile ? 'Choose another file' : 'Choose file' }}
          </Button>
          <span v-if="keyFile" class="text-sm">{{ keyFile }} · {{ keyCount === null ? 'not a sealing key file' : plural(keyCount, 'key') }}</span>
          <Button v-if="keyFile" type="button" variant="ghost" size="sm" @click="clear_keys">Remove</Button>
        </div>
        <template #after>
          <p class="text-xs text-slate-500">{{ kind === 'replace' ? 'From the old gateway’s page.' : 'On the old control plane:' }}</p>
          <div v-if="kind === 'leader'" class="flex flex-wrap items-center gap-2">
            <code class="min-w-0 flex-1 basis-52 select-all break-all rounded-md bg-slate-100 px-3 py-2 font-mono text-[0.8125rem]">{{ SEALING_KEY_COMMAND }}</code>
            <Button type="button" variant="outline" size="sm" class="gap-2" aria-label="Copy the command" @click="copy_text(SEALING_KEY_COMMAND, 'Command')">
              <i class="fa-solid fa-copy"></i>Copy
            </Button>
          </div>
        </template>
      </FormField>
      <FormField v-else-if="!replacing && F.mode === 'create'" label="Cluster name" :invalid="v$.cluster.$error">
        <Input :model-value="F.cluster" input-class="text-base lg:text-sm" :v="v$.cluster"
            @update:model-value="v => { F.cluster = v; F.touchedCluster = true }"/>
        <template #after>
          <p v-if="name_taken" class="text-xs font-medium text-amber-700">
            Factory+ already has a cluster with this name. Choose another name unless you mean that cluster.
          </p>
        </template>
      </FormField>
      <template v-else-if="!replacing">
        <OptionList legend="Which edge cluster is this gateway joining?"
            info="The cluster’s control plane gateway must be in service and in contact."
            :options="server_options" :model-value="F.server" :error="message('server')"
            @update:model-value="v => F.server = v"/>
        <template v-if="takes_control_plane(picked)">
          <OptionList legend="Join as" :options="ROLES" :model-value="F.role" :error="message('role')"
              @update:model-value="v => F.role = v"/>
          <p v-if="even" class="-mt-3 text-xs font-medium text-amber-700">
            This makes {{ even }} control planes, which survive no more failures than {{ even - 1 }} would.
          </p>
        </template>
        <template v-if="manual">
          <FormField label="Address of the cluster" :invalid="v$.url.$error">
            <Input :model-value="F.url" type="url" placeholder="https://host:6443" input-class="text-base lg:text-sm" :v="v$.url"
                @update:model-value="v => F.url = v"/>
          </FormField>
          <FormField label="Join token" :error="message('token')"
              info="To get the join token, run this command on the cluster’s control plane gateway:">
            <SecretInput v-model="token" :invalid="v$.token.$error"/>
            <template #after>
              <div class="flex flex-wrap items-center gap-2">
                <code class="min-w-0 flex-1 basis-52 select-all break-all rounded-md bg-slate-100 px-3 py-2 font-mono text-[0.8125rem]">{{ TOKEN_COMMAND }}</code>
                <Button type="button" variant="outline" size="sm" class="gap-2" aria-label="Copy the command" @click="copy_text(TOKEN_COMMAND, 'Command')">
                  <i class="fa-solid fa-copy"></i>Copy
                </Button>
              </div>
            </template>
          </FormField>
        </template>
      </template>

      <FormField v-if="!fixed_update_time(gateway)" label="Update time" optional :invalid="v$.updateTime.$error">
        <Input :model-value="F.updateTime" inputmode="numeric" :placeholder="update_default" input-class="!w-28 text-base lg:text-sm" :v="v$.updateTime"
            @update:model-value="v => F.updateTime = v"/>
      </FormField>

      <details v-if="(replacing && !rejoin) || (!replacing && F.mode === 'create')" :open="!!F.podGc || v$.podGc.$error">
        <summary class="cursor-pointer py-1 text-sm font-medium">K3s settings</summary>
        <div class="mt-2 flex flex-col gap-5">
          <FormField label="Finished pods to keep" optional :invalid="v$.podGc.$error"
              info="K3s deletes the oldest finished pods above this number.">
            <Input :model-value="F.podGc" inputmode="numeric" :placeholder="String(POD_GC_DEFAULT)" input-class="text-base lg:text-sm" :v="v$.podGc"
                @update:model-value="v => F.podGc = v"/>
          </FormField>
        </div>
      </details>

      <Alert v-if="failure" variant="destructive">
        <AlertDescription class="break-words">{{ failure }}</AlertDescription>
      </Alert>

      <div class="flex flex-wrap items-center gap-3">
        <Button type="submit" class="gap-2" :disabled="busy || !gateway.online">
          <i v-if="busy" class="fa-solid fa-circle-notch animate-spin"></i>
          {{ busy ? 'Starting' : failed ? 'Try again' : 'Start onboarding' }}
        </Button>
      </div>
    </form>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, ref, toRef, watch, watchEffect } from 'vue'
import { useNow } from '@vueuse/core'
import useVuelidate from '@vuelidate/core'
import { helpers } from '@vuelidate/validators'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useGatewayDepotStore } from '@store/useGatewayDepotStore.js'
import { copy_text } from '@/lib/gateway-depot/copy.js'
import { ago, clean, cluster_name, configured_ports, fixed_update_time, host_of, label_for, name_of, plural } from '@/lib/gateway-depot/model.js'
import {
  MANUAL, POD_GC_DEFAULT, ROLES, SEALING_KEY_COMMAND, TOKEN_COMMAND, cluster_name_taken, count_sealing_keys, default_update_time,
  even_control_planes, join_choices, join_options, needs_manual, new_onboard_form, onboard_body, onboard_kind, takes_control_plane, validate_onboard,
} from '@/lib/gateway-depot/onboard.js'
import FormField from './FormField.vue'
import GatewayLog from './GatewayLog.vue'
import OptionList from './OptionList.vue'
import PortTiles from './PortTiles.vue'
import SecretInput from './SecretInput.vue'

const props = defineProps({
  gateway: { type: Object, required: true },
  /* Onboarding was tried and failed. */
  failed: { type: Boolean, default: false },
})

const MODES = [
  { value: 'create', title: 'Create a new edge cluster' },
  { value: 'join', title: 'Join an existing edge cluster' },
]

const depot = useGatewayDepotStore()
const now = useNow({ interval: 10000 })

const slot = depot.form(props.gateway.id)
if (!slot.onboard) slot.onboard = new_onboard_form(props.gateway)
const F = slot.onboard

/* Set at approval, so it does not change under the form. */
const kind = onboard_kind(props.gateway)
const taken = props.gateway.takes_over ?? {}
/* It takes over a cluster rather than creating or joining one. */
const replacing = kind === 'replace' || kind === 'leader'
/* A replacement for one of several control planes joins one that is left. */
const rejoin = computed(() => kind === 'replace' && !!props.gateway.rejoin_via)

/* The sealing keys are a secret like the join token: held here only. */
const keyInput = ref(null)
const keyFile = ref('')
const keyText = ref('')
const keyCount = computed(() => count_sealing_keys(keyText.value))

async function pick_keys (ev) {
  const file = ev.target.files?.[0]
  ev.target.value = ''
  if (!file) return
  keyText.value = await file.text()
  keyFile.value = file.name
}

function clear_keys () {
  keyText.value = ''
  keyFile.value = ''
}

const form = ref(null)
const token = ref('')
const busy = ref(false)
const failure = ref('')

const reason = computed(() => clean(props.gateway.onboard && props.gateway.onboard.error) || 'The gateway did not report a reason.')
const ports = computed(() => configured_ports(props.gateway))
const takeover = computed(() => {
  const from = depot.byId.get(props.gateway.replaces)
  const old = from ? label_for(from) : 'the gateway it replaces'
  const name = from && cluster_name(from) ? cluster_name(from) + ' ' : ''
  if (rejoin.value) return 'The gateway takes the place of ' + old + ' as a control plane of the edge cluster ' + name + 'and joins it through ' + props.gateway.rejoin_via + '.'
  return 'The gateway takes over the edge cluster ' + name + 'from ' + old + '.'
})

/* A gateway that takes the place of a worker joins that worker's cluster only. */
const choices = computed(() => join_choices(depot.clusters, depot.gateways, props.gateway)
  .filter(c => kind !== 'worker' || c.key === taken.cluster?.uuid))
const server_options = computed(() => join_options(choices.value, now.value.getTime()))
const picked = computed(() => choices.value.find(c => c.key === F.server) ?? null)
const manual = computed(() => needs_manual(F.server, picked.value))
const even = computed(() => even_control_planes(F, picked.value))
const name_taken = computed(() => !replacing && cluster_name_taken(F.cluster, depot.clusters, props.gateway))
const update_default = computed(() => default_update_time(F, picked.value, props.gateway, replacing))

/* The cluster list is short-lived, so ask again as the gateway reports. */
onMounted(() => depot.loadClusters())
watch(() => props.gateway, () => depot.loadClusters())

watchEffect(() => {
  /* The hostname is the usual cluster name, once the gateway reports it. */
  const host = host_of(props.gateway)
  if (!F.touchedCluster && !F.cluster && host) F.cluster = host
  /* A cluster that has gone from the list cannot stay chosen. */
  if (F.server && F.server !== MANUAL && !choices.value.some(c => c.key === F.server)) F.server = null
})

const problems = computed(() => validate_onboard(F, token.value, choices.value, replacing))
const rule = field => ({
  valid: helpers.withMessage(() => problems.value[field] ?? '', () => !problems.value[field]),
})
const v$ = useVuelidate({
  cluster: rule('cluster'), podGc: rule('podGc'), updateTime: rule('updateTime'), server: rule('server'), role: rule('role'), url: rule('url'), token: rule('token'),
}, { cluster: toRef(F, 'cluster'), podGc: toRef(F, 'podGc'), updateTime: toRef(F, 'updateTime'), server: toRef(F, 'server'), role: toRef(F, 'role'), url: toRef(F, 'url'), token })
const message = field => (v$.value[field].$error ? problems.value[field] ?? null : null)

async function submit () {
  failure.value = ''
  if (busy.value || !props.gateway.online) return
  if (!await v$.value.$validate()) {
    await nextTick()
    const first = form.value?.querySelector('[data-invalid="true"]')
    first?.scrollIntoView({ block: 'center' })
    first?.querySelector('input:not(:disabled)')?.focus({ preventScroll: true })
    return
  }
  const body = onboard_body(F, token.value, choices.value, replacing, keyText.value, rejoin.value)
  busy.value = true
  try {
    await depot.onboard(props.gateway.id, body)
    token.value = ''
    clear_keys()
  }
  catch (err) {
    failure.value = err.message
  }
  finally {
    busy.value = false
  }
}
</script>

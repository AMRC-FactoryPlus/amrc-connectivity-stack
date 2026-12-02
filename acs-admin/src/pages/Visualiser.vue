<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- The visualiser, inside the Admin: live Sparkplug traffic drawn as
     a graph of groups, nodes and devices. It signs in with the Admin's
     own session, so there is no second login. The standalone
     visualiser (acs-visualiser) still runs at its own address for
     wall screens; the drawing code here is ported from it. -->
<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Button } from '@components/ui/button'
import { useServiceClientStore } from '@/store/serviceClientStore.js'
import { useLayoutStore } from '@/store/layoutStore.js'
import { useAccessStore } from '@/store/useAccessStore.js'
import { serviceClientReady } from '@store/useServiceClientReady.js'
import { ConfigDB } from '@/lib/access/perms.js'
import SparkplugGraph from '@/lib/visualiser/sparkplug-graph.js'
import Vis from '@/lib/visualiser/vis.js'
import Icons, { SchemaIcon } from '@/lib/visualiser/icons.js'
import Style from '@/lib/visualiser/style.js'

const s = useServiceClientStore()
const l = useLayoutStore()
const access = useAccessStore()

const canvas = ref(null)
const state = ref('connecting')

/* The packet colours, for the key. */
const legend = [
  { name: 'Birth', colour: Style.BIRTH },
  { name: 'Data', colour: Style.DATA },
  { name: 'Death', colour: Style.DEATH },
  { name: 'Command', colour: Style.CMD },
]

const standalone = computed(() =>
  s.scheme && s.baseUrl ? `${s.scheme}://visualiser.${s.baseUrl}` : null)

let graph = null
let vis = null
let gone = false

onMounted(async () => {
  await serviceClientReady()
  if (gone) return
  const fplus = s.client

  const root = SparkplugGraph.graph('Factory+')
  graph = new SparkplugGraph({ fplus, graph: root })
  /* Icons need the Schema icon app; without it nodes draw as plain
   * circles. */
  const icons = new Icons({
    fplus,
    enabled: access.check.can(ConfigDB.ReadApp, SchemaIcon),
  })
  vis = new Vis(root, canvas.value, icons, null)
  vis.run()

  graph.on('packet', ([path, kind, stopping]) => vis.make_active(path, kind, stopping))
  graph.on('graph', () => vis.reset_soon())
  graph.on('schema', ([uuid]) => icons.request_icon(uuid))

  try {
    await graph.run()
    if (gone) return
    graph.mqtt.on('connect', () => state.value = 'live')
    graph.mqtt.on('offline', () => state.value = 'connecting')
    if (graph.mqtt.connected) state.value = 'live'
  }
  catch (e) {
    console.error(`Visualiser MQTT failed: ${e}`)
    state.value = 'failed'
  }
})

onBeforeUnmount(() => {
  gone = true
  vis?.stop()
  graph?.stop()
})
</script>

<template>
  <div class="relative overflow-hidden lg:rounded-lg"
      :class="l.fullscreen ? 'fixed inset-0 z-30' : 'h-[calc(100vh-5rem)] lg:h-[calc(100vh-6rem)]'"
      :style="{ background: Style.background }">
    <canvas ref="canvas" class="absolute inset-0 w-full h-full" aria-label="Live graph of Sparkplug traffic"></canvas>

    <div class="absolute top-3 left-3 right-3 flex flex-wrap items-start justify-between gap-2 pointer-events-none">
      <div class="flex flex-wrap items-center gap-3 rounded-md bg-black/50 px-3 py-1.5 text-xs text-slate-200 pointer-events-auto">
        <span class="flex items-center gap-1.5" role="status">
          <span class="size-2 rounded-full"
              :class="state === 'live' ? 'bg-green-500' : state === 'failed' ? 'bg-red-500' : 'bg-slate-400 animate-pulse'"></span>
          {{ state === 'live' ? 'Live' : state === 'failed' ? 'Not connected' : 'Connecting' }}
        </span>
        <span class="h-3 w-px bg-slate-600"></span>
        <span v-for="item in legend" :key="item.name" class="flex items-center gap-1.5">
          <span class="size-2 rounded-full" :style="{ background: item.colour }"></span>
          {{ item.name }}
        </span>
      </div>
      <div class="flex items-center gap-1 pointer-events-auto">
        <Button v-if="standalone" as-child variant="ghost" size="sm"
            class="text-slate-200 hover:bg-white/10 hover:text-white">
          <a :href="standalone" target="_blank" rel="noopener">
            <i class="fa-solid fa-arrow-up-right-from-square mr-1.5"></i>Open on its own
          </a>
        </Button>
        <Button variant="ghost" size="icon" class="text-slate-200 hover:bg-white/10 hover:text-white"
            :title="l.fullscreen ? 'Leave full screen (Esc)' : 'Full screen (Esc)'"
            @click="l.toggleFullscreen()">
          <i :class="l.fullscreen ? 'fa-solid fa-compress' : 'fa-solid fa-expand'"></i>
        </Button>
      </div>
    </div>

    <p class="absolute bottom-3 left-3 max-w-md rounded-md bg-black/50 px-3 py-1.5 text-xs text-slate-300">
      Nodes fade after two quiet minutes. More than five devices on one node draw as a ring.
    </p>
  </div>
</template>

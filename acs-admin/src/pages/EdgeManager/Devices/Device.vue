<!--
  - Copyright (c) University of Sheffield AMRC 2025.
  -->

<template>
  <ChangeSchemaDialog
      v-if="device.deviceInformation"
      v-model:show="showSchemaDialog"
      :device-id="device.uuid"
      :current-schema-uuid="device?.deviceInformation.schema"
      @download-config="downloadConfig"
      @schema-changed="handleSchemaChanged"
  />
  <AddConnectionDialog
      v-if="device.deviceInformation"
      v-model:show="showConnectionDialog"
      :device="device"
  />
  <Dialog :open="!!metricsFor" @update:open="v => { if (!v) metricsFor = null }">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{{ metricsFor?.name }}</DialogTitle>
      </DialogHeader>
      <div class="flex flex-col gap-4 max-h-[60vh] overflow-y-auto">
        <div v-if="!metricsFor?.metrics.length && !metricsFor?.preferred.length" class="text-sm text-gray-500">
          No metrics
        </div>
        <div v-if="metricsFor?.metrics.length" class="flex flex-col gap-1">
          <div class="text-xs font-medium text-gray-500">Metrics</div>
          <div v-for="p in metricsFor.metrics" :key="p" class="text-sm font-mono break-all">{{ p }}</div>
        </div>
        <div v-if="metricsFor?.preferred.length" class="flex flex-col gap-1">
          <div class="text-xs font-medium text-gray-500">Preferred source</div>
          <div v-for="p in metricsFor.preferred" :key="p" class="text-sm font-mono break-all">{{ p }}</div>
        </div>
      </div>
    </DialogContent>
  </Dialog>
  <EdgeContainer padding="p-0">
    <EdgePageSkeleton v-if="reads.loading"/>
    <!-- Someone who can't read device configuration, such as a user
         with only Device data on this device, gets what they can use. -->
    <div v-else-if="!reads.device" class="flex flex-col flex-1 h-full">
      <div class="flex items-center justify-start gap-2 p-4 border-b">
        <i class="fa-fw fa-solid fa-microchip"></i>
        <div class="font-semibold text-xl">{{ objectName }}</div>
      </div>
      <NoAccess noun="this device's configuration">
        <template #actions>
          <div v-if="reads.explore || reads.build" class="flex gap-2">
            <Button v-if="reads.explore" variant="outline" class="gap-2"
                @click="$router.push({ path: '/data-explorer/hierarchy', query: { select: deviceUuid } })">
              <i class="fa-solid fa-compass text-sm"></i>
              <span>Open in the Data Explorer</span>
            </Button>
            <Button v-if="reads.build" variant="outline" class="gap-2"
                @click="$router.push({ path: '/data-explorer/datasets/new', query: { devices: deviceUuid } })">
              <i class="fa-solid fa-database text-sm"></i>
              <span>Build dataset</span>
            </Button>
          </div>
        </template>
      </NoAccess>
    </div>
    <EdgePageSkeleton v-else-if="loadingDetails"/>
    <EmptyState v-else-if="!device.deviceInformation"
        icon="microchip"
        title="Device not found"
        description="There is no device configured with this UUID."
    />
    <div v-else class="flex flex-1 h-full">
      <!-- Main content -->
      <div class="flex-1 flex flex-col gap-4 relative">
        <!-- An Edge Agent on the earlier release cannot read the config
             a save writes, so saves on this node are refused. -->
        <div v-if="agentState === 'old'"
            class="mx-4 mt-4 -mb-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 flex items-center gap-2">
          <i class="fa-solid fa-triangle-exclamation text-xs"></i>
          <span>{{ AGENT_OLD_TEXT }}</span>
        </div>
        <!-- A rule in the origin map that the stored Edge Agent config
             does not hold, as a page from before derived metrics writes
             a device. Saving the device here writes it again. -->
        <div v-if="rulesMissing.length"
            class="mx-4 mt-4 -mb-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 flex items-center gap-2">
          <i class="fa-solid fa-triangle-exclamation text-xs"></i>
          <span>Not in the Edge Agent config: {{ rulesMissing.join(', ') }}</span>
        </div>
        <!-- Speech Bubble -->
        <Transition name="speech">
          <div v-if="robotBeep"
               class="absolute z-10 left-1/2 top-[32%] transform -translate-x-1/2 bg-white dark:bg-graphite-800 px-4 py-2 rounded-lg shadow-md border border-slate-200 dark:border-graphite-700">
            <div class="text-sm font-medium">{{ robotBeep }}</div>
            <!-- Speech bubble triangle -->
            <div class="absolute bottom-0 left-1/2 transform -translate-x-1/2 translate-y-1/2 rotate-45 w-2 h-2 bg-white dark:bg-graphite-800 border-r border-b border-slate-200 dark:border-graphite-700"></div>
          </div>
        </Transition>
        <EmptyState
            v-if="!device.deviceInformation.schema"
            icon="robot"
            :title="`Configure ${device.name}`"
            description="Get started by assigning this device a schema."
        >
            <template #actions>
                <div class="flex gap-2">
                    <Button
                        v-if="can.edit"
                        @click="changeSchema"
                        class="flex items-center justify-center gap-2"
                    >
                        <i class="fa-solid fa-code text-sm"></i>
                        <span>Choose Schema</span>
                    </Button>
                </div>
            </template>
        </EmptyState>
        <NoAccess v-else-if="!reads.schemas" noun="this device's schema">
          <template #actions>
            <Button v-if="reads.build" variant="outline" class="gap-2"
                @click="$router.push({ path: '/data-explorer/datasets/new', query: { devices: device.uuid } })">
              <i class="fa-solid fa-database text-sm"></i>
              <span>Build dataset</span>
            </Button>
          </template>
        </NoAccess>
        <OriginMapEditor :device="device" :device-schema="schema" v-else
            @scout-open="open => scoutOpen = open"
            @add-connection="addConnection">
          <!-- Who can read this device through i3X -->
          <template #actions>
            <!-- The labels hide on a narrow metric pane, leaving the icons
                 with the label as a tooltip. -->
            <I3xAccessButton v-if="device.uuid" :target="device.uuid" device :via="isa95Via" noun="device"
                             :name="device.name" :path="isa95Path" label-class="hidden @3xl/pane:inline"/>
            <!-- Opens the dataset builder with this device picked. -->
            <Button v-if="device.uuid" variant="outline" size="sm" class="gap-2"
                    title="Build dataset" aria-label="Build dataset"
                    @click="$router.push({ path: '/data-explorer/datasets/new', query: { devices: device.uuid } })">
              <i class="fa-solid fa-database text-sm"></i>
              <span class="hidden @3xl/pane:inline">Build dataset</span>
            </Button>
          </template>
        </OriginMapEditor>
      </div>

      <!-- Sidebar. The Addresses panel replaces it while open, and takes
           its width. -->
      <div v-if="!scoutOpen" class="w-96 border-l border-border hidden xl:block overflow-y-auto">
        <div>
          <div class="flex items-center justify-start gap-2 p-4 border-b">
            <i :class="`fa-fw fa-solid fa-microchip`"></i>
            <div class="font-semibold text-xl">{{device.name}}</div>
          </div>
          <div class="space-y-4 p-4">
            <SidebarDetail
                icon="fas fa-key"
                label="Device UUID"
                :value="device.uuid"
            />
            <SidebarDetail
                icon="fas fa-bolt-lightning"
                label="Sparkplug Device ID"
                :value="device.name"
            />
            <SidebarDetail
                v-if="device.createdAt"
                :title="device.createdAt"
                icon="clock"
                label="Created"
                :value="moment(device.createdAt).fromNow()"
            />
            <!-- An administrator can disable a device. The Edge Agent
                 then leaves it out, so it reads and publishes nothing. -->
            <div class="flex flex-col gap-1">
              <div class="flex items-center gap-1.5">
                <div class="flex items-center text-xs font-medium">Publishing</div>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm text-gray-500">
                  {{ enabled ? 'On' : 'Off' }}
                </span>
                <Switch
                  :model-value="enabled"
                  :disabled="enabledToggleBusy || !can.editEa"
                  @update:model-value="setEnabled"
                />
              </div>
            </div>
            <!-- Device-level historian override. On by default. Off
                 suppresses recording for every metric on this device
                 regardless of the per-metric settings; the per-metric
                 flags are kept, so switching back restores them. -->
            <div class="flex flex-col gap-1">
              <div class="flex items-center gap-1.5">
                <div class="flex items-center text-xs font-medium">Allow historian writes</div>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm text-gray-500">
                  {{ recordToHistorian ? 'On. Metrics record per their own settings.'
                    : 'Off. Nothing from this device is recorded.' }}
                </span>
                <Switch
                  :model-value="recordToHistorian"
                  :disabled="historianToggleBusy || !can.editEa"
                  @update:model-value="setRecordToHistorian"
                />
              </div>
            </div>
          </div>
          <!-- Schema section -->
          <div class="flex items-center justify-between gap-2 p-4 border-b">
            <div class="font-semibold text-lg">Schema</div>
            <Button title="Change schema"
                v-if="device.deviceInformation?.schema && can.edit"
                @click="changeSchema"
                size="sm"
                variant="ghost"
                class="flex items-center justify-center gap-2"
            >
              <i class="fa-solid fa-sync text-sm"></i>
            </Button>
          </div>
          <div class="space-y-4 p-4">
            <div v-if="!reads.schemas" class="text-sm text-gray-500">
              You don't have access to schemas.
            </div>
            <template v-else>
              <SidebarDetail
                  icon="fas fa-code"
                  label="Schema Type"
                  :value="schema?.schemaInformation?.name"
              />
              <SidebarDetail
                  icon="fas fa-square-v"
                  label="Schema Version"
                  :value="schema?.schemaInformation?.version"
              />
            </template>
            <!-- Lineage flag only. Moving a device between versions is a
                 deliberate origin map edit, not something to offer here.
                 A slate glyph and three words: worth knowing on a scan,
                 not competing with device status. -->
            <RouterLink v-if="newerSchema" :to="`/schemas/${newerSchema.uuid}`"
                class="inline-flex items-center gap-1.5 text-xs text-gray-500
                       hover:text-slate-900">
              <i class="fa-solid fa-circle-arrow-up text-[11px] text-slate-400"></i>
              <span>Version {{ newerSchemaVersion }} exists</span>
            </RouterLink>
          </div>
          <DeviceConnectionsPanel
              :rows="deviceConnectionRows"
              :online="liveState?.state.online ?? null"
              :can-read="reads.connections"
              :can-edit="can.editEa"
              :busy="connectionBusy"
              @add="addConnection"
              @action="connectionAction"/>
          <!-- ISA-95 placement section -->
          <ISA95HierarchyPanel :device="device"/>
        </div>
      </div>
    </div>
  </EdgeContainer>
</template>

<script>
import EdgeContainer from '@components/Containers/EdgeContainer.vue'
import { Button } from '@components/ui/button/index.js'
import DetailCard from '@components/DetailCard.vue'
import { toast } from 'vue-sonner'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card/index.js'
import Copyable from '@components/Copyable.vue'
import { storeReady } from '@store/useStoreReady.js'
import { useDeviceStore } from '@store/useDeviceStore.js'
import EdgePageSkeleton from '@components/EdgeManager/EdgePageSkeleton.vue'
import { inop } from '@utils/inop.js'
import SidebarDetail from '@/components/SidebarDetail.vue'
import moment from 'moment'
import EmptyState from '@components/EmptyState.vue'
import { useSchemaStore } from '@store/useSchemaStore.js'
import { newestVersion, versionOf } from '@/lib/schema/registry.js'
import ChangeSchemaDialog from '@components/EdgeManager/Devices/ChangeSchemaDialog.vue'
import { Switch } from '@components/ui/switch/index.js'
import { saveDeviceInformation, saveErrorText } from '@/utils/edgeAgentConfigUpdater.js'
import { useConnectionStore } from '@store/useConnectionStore.js'
import { useDriverStore } from '@store/useDriverStore.js'
import AddConnectionDialog from '@components/EdgeManager/Devices/AddConnectionDialog.vue'
import { useEdgeAgentFormat } from '@/composables/useEdgeAgentFormat.js'
import { rulesMissingFromConfig } from '@/lib/derived-rules.js'
import { UUIDs } from '@amrc-factoryplus/service-client'
import { useServiceClientStore } from '@store/serviceClientStore.js'
import {
  AGENT_OLD_TEXT, connectionMetricPaths, connectionPanelRows, metricCounts, pausedPatch,
  preferredCounts, removeConnectionPatch, requiredPatch,
} from '@/lib/device-connections.js'
import { useDeviceLiveState } from '@/composables/useDeviceLiveState.js'
import DeviceConnectionsPanel from '@components/EdgeManager/Devices/DeviceConnectionsPanel.vue'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@components/ui/dialog/index.js'
import { useNodeStore } from '@store/useNodeStore.js'
import OriginMapEditor      from '@components/EdgeManager/Devices/OriginMapEditor/OriginMapEditor.vue'
import ISA95HierarchyPanel  from '@components/EdgeManager/Devices/ISA95HierarchyPanel.vue'
import I3xAccessButton      from '@components/Access/I3xAccessButton.vue'
import { useISA95Store }    from '@store/useISA95Store.js'
import { placement_chain }  from '@/lib/isa95-placement.js'
import { useAccessStore }   from '@store/useAccessStore.js'
import { useObjectStore }   from '@store/useObjectStore.js'
import NoAccess             from '@components/NoAccess.vue'
import { can_edit_device, can_edit_device_ea } from '@/lib/access/perms-edge.js'
import { Status }           from '@/lib/access/acl.js'
import { DataAccess }       from '@/lib/access/perms.js'
import {
  can_read_connections, can_read_devices, can_read_isa95, can_read_schemas, can_see,
} from '@/lib/access/sections.js'

export default {
  components: {
    OriginMapEditor,
    EmptyState,
    NoAccess,
    EdgePageSkeleton,
    Button,
    CardContent,
    Card,
    EdgeContainer,
    CardDescription,
    CardFooter,
    CardTitle,
    CardHeader,
    Copyable,
    DetailCard,
    SidebarDetail,
    ChangeSchemaDialog,
    Switch,
    AddConnectionDialog,
    ISA95HierarchyPanel,
    I3xAccessButton,
    DeviceConnectionsPanel,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
  },

  setup () {
    return {
      d: useDeviceStore(),
      sch: useSchemaStore(),
      conn: useConnectionStore(),
      drivers: useDriverStore(),
      nodes: useNodeStore(),
      isa95: useISA95Store(),
      access: useAccessStore(),
      obj: useObjectStore(),
      inop,
      moment,
      AGENT_OLD_TEXT,
    }
  },

  watch: {
    async '$route.params.deviceuuid' (newUuid) {
      /* Another device's editor starts with its Addresses panel shut,
       * so give the sidebar back. */
      this.scoutOpen = false
      if (this.reads.device) await this.getDeviceDetails(newUuid)
    },

    /* Each store starts once the user's permissions show they can read
     * it. One they can't read would never finish loading. The device
     * store is usually started by the cluster tree, which a user who
     * can't read clusters doesn't have. */
    'reads.device': {
      immediate: true,
      handler (can) {
        if (!can) return
        if (!this.d.rxsub) this.d.start()
        this.getDeviceDetails(this.$route.params.deviceuuid)
      },
    },
    'reads.schemas': {
      immediate: true,
      handler (can) { if (can && !this.sch.rxsub) this.sch.start() },
    },
    'reads.connections': {
      immediate: true,
      handler (can) {
        if (can && !this.conn.rxsub) this.conn.start()
        if (can) this.drivers.start()
      },
    },

    /* Follow the node's Edge Agent, for the needs upgrading mark, and
     * read its stored config, for rules it does not hold. */
    'device.deviceInformation.node': {
      immediate: true,
      handler (node) {
        this.agentFormat = node ? useEdgeAgentFormat().state(node) : null
        this.loadAgentConfig(node)
      },
    },
    /* Follow whether the device is alive, for the Connections
     * summary, and the Edge Agent's metrics of its connections where
     * the panel shows them. */
    liveWatch: {
      immediate: true,
      handler (w, was) {
        if (w?.uuid === was?.uuid && w?.metrics === was?.metrics) return
        this.liveState?.stop()
        this.liveState = w ? useDeviceLiveState(w.uuid, { metrics: w.metrics }) : null
      },
    },
    'reads.isa95': {
      immediate: true,
      handler (can) { if (can) this.isa95.start() },
    },

    // Stop beeping when a schema is assigned
    'device.deviceInformation': {
      handler(newInfo) {
        /* A save writes the Edge Agent config after Device Information. */
        this.loadAgentConfig(newInfo?.node, { later: true })
        if (newInfo?.schema) {
          this.stopRobotBeep()
        } else if (!this.beepInterval) {
          this.startRobotBeep()
        }
      },
      deep: true
    }
  },

  mounted () {
    this.startRobotBeep()
    this.obj.start()
  },

  beforeUnmount() {
    clearTimeout(this.agentConfigTimer)
    this.liveState?.stop()
    this.stopRobotBeep()
  },

  computed: {
    /* Every change here is a merge patch to the device's
     * DeviceInformation; editEa ones also rewrite the Edge Agent config. */
    can () {
      const c = this.access.check
      return {
        edit: can_edit_device(c),
        editEa: can_edit_device_ea(c),
      }
    },

    deviceUuid () {
      return this.$route.params.deviceuuid
    },

    /* What the user's permissions let this page read. ConfigDB checks
     * reads on the Application, never on the device, so a grant on
     * this device alone can't show its configuration. */
    reads () {
      const c = this.access.check
      return {
        loading: c.status === Status.Loading,
        device: can_read_devices(c),
        schemas: can_read_schemas(c),
        connections: can_read_connections(c),
        isa95: can_read_isa95(c),
        explore: can_see(c, 'datasets'),
        /* A grant on the device or on an ISA-95 node above it. */
        build: [this.deviceUuid, ...this.isa95Via.map(n => n.uuid)]
          .some(t => c.can(DataAccess.UseDevice, t)),
      }
    },

    /* The device's name from Info, which everyone may read. */
    objectName () {
      return this.obj.data.find(o => o.uuid === this.deviceUuid)?.name ?? this.deviceUuid
    },

    enabled () {
      return this.device?.deviceInformation?.enabled !== false
    },
    recordToHistorian () {
      return this.device?.deviceInformation?.recordToHistorian !== false
    },
    device() {
      return this.d.data.find(e => e.uuid === this.$route.params.deviceuuid) || {}
    },

    schema() {
      const schemaUuid = this.device?.deviceInformation?.schema
      if (!schemaUuid) return null

      return this.sch.data.find(s => s.uuid === schemaUuid) || null
    },

    /* The newest schema in this one's lineage, when it is not this one.
     * Follows the `replaces` chain written at publication. */
    newerSchema() {
      const schemaUuid = this.device?.deviceInformation?.schema
      if (!schemaUuid) return null

      const newest = newestVersion(this.sch.data, schemaUuid)
      return newest && newest.uuid !== schemaUuid ? newest : null
    },

    newerSchemaVersion() {
      return versionOf(this.newerSchema)
    },

    /* The ISA-95 vocabulary nodes from the Enterprise down to this
     * device's placement: grants on them let people read this device. */
    isa95Via() {
      return placement_chain(this.isa95.vocabulary, this.device.placement)
    },

    isa95Path() {
      return this.isa95Via.map(n => n.name).join(' / ')
    },

    /* The device to follow, and whether to follow its connection
     * metrics: only a device with more than one active connection, or
     * with preferred sources, has any. */
    liveWatch () {
      const info = this.device?.deviceInformation
      if (!info || !this.device.uuid) return null
      const metrics = metricCounts(info).size > 1 || preferredCounts(info).size > 0
      return { uuid: this.device.uuid, metrics }
    },

    /* The device's connections, first connection first, for the
     * Connections panel. */
    deviceConnectionRows () {
      return connectionPanelRows(this.device?.deviceInformation, {
        connections: this.conn.data,
        ready: !!this.conn.ready,
        driverName: uuid => this.drivers.data.find(d => d.uuid === uuid)?.name,
        entries: this.agentConfig?.connections ?? [],
        online: this.liveState?.state.online ?? null,
        values: this.liveState?.state.values ?? {},
      })
    },

    /* Derived metrics whose rules the stored Edge Agent config does
     * not hold. */
    rulesMissing () {
      if (!this.device?.deviceInformation) return []
      return rulesMissingFromConfig(this.device.deviceInformation, this.agentConfig,
        { uuid: this.device.uuid, name: this.device.name })
    },

    /* Whether the node's Edge Agent can read the config a save writes. */
    agentState () {
      /* A ref kept in data is unwrapped when read. */
      const v = this.agentFormat
      return typeof v === 'string' ? v : (v?.value ?? 'unknown')
    },
  },

  methods: {
    async setEnabled (value) {
      this.enabledToggleBusy = true
      try {
        await saveDeviceInformation(this.device, { enabled: !!value })
        toast.success(value ? 'Device enabled' : 'Device disabled')
      } catch (err) {
        console.error(err)
        toast.error('Unable to change whether the device publishes', { description: saveErrorText(err), pauseOnHover: true })
      } finally {
        this.enabledToggleBusy = false
      }
    },
    /* The node's stored Edge Agent config, or null if it can't be read.
     * `later` reads it again once the save has had time to write it. */
    async loadAgentConfig (node, { later = false } = {}) {
      clearTimeout(this.agentConfigTimer)
      if (!node) {
        this.agentConfig = null
        return
      }
      const read = async () => {
        try {
          const cfg = await useServiceClientStore().client.ConfigDB
            .get_config(UUIDs.App.EdgeAgentConfig, node, { cache: 'no-cache' })
          if (this.device?.deviceInformation?.node === node) this.agentConfig = cfg ?? null
        }
        catch {
          this.agentConfig = null
        }
      }
      await read()
      if (later) this.agentConfigTimer = setTimeout(read, 3000)
    },

    setRecordToHistorian (value) {
      this.applyRecordToHistorian(value)
    },
    async applyRecordToHistorian (value) {
      this.historianToggleBusy = true
      try {
        await saveDeviceInformation(this.device, { recordToHistorian: !!value })
        toast.success(value
          ? 'Historian recording enabled for this device'
          : 'Historian recording suppressed for this device')
      } catch (err) {
        console.error(err)
        toast.error('Unable to update historian recording', { description: saveErrorText(err), pauseOnHover: true })
      } finally {
        this.historianToggleBusy = false
      }
    },
    downloadConfig() {
      const blob = new Blob([JSON.stringify(this.device, null, 2)], { type: 'application/json' })
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `device-${this.device.name}-${this.device.uuid}-config.json`
      document.body.appendChild(a)
      a.click()
      window.URL.revokeObjectURL(url)
      document.body.removeChild(a)
    },

    changeSchema () {
      this.showSchemaDialog = true
    },

    addConnection () {
      this.showConnectionDialog = true
    },

    connectionAction (action, row) {
      if (action === 'required') this.setRequired(row, !row.required)
      else if (action === 'paused') this.setPaused(row, !row.paused)
      else if (action === 'edit') this.editConnection(row)
      else if (action === 'metrics') this.showMetrics(row)
      else if (action === 'remove') this.removeConnection(row)
    },

    editConnection (row) {
      const node = this.nodes.data.find(n => n.uuid === this.device.deviceInformation?.node)
      if (!node || !row.connection) return
      window.events.emit('show-new-connection-dialog-for-node', { node, existingConnection: row.connection })
    },

    showMetrics (row) {
      this.metricsFor = {
        name: row.missing ? row.uuid : row.name,
        ...connectionMetricPaths(this.device.deviceInformation, row.uuid),
      }
    },

    async removeConnection (row) {
      const { patch, error } = removeConnectionPatch(this.device.deviceInformation, row.uuid)
      if (error) {
        toast.error('Unable to remove the connection', { description: error, pauseOnHover: true })
        return
      }
      await this.saveConnections(patch, 'Connection removed', 'Unable to remove the connection')
    },

    async setRequired (row, value) {
      await this.saveConnections(requiredPatch(this.device.deviceInformation, row.uuid, value),
        value ? `${row.name} is required` : `${row.name} is optional`,
        'Unable to change the connection')
    },

    async setPaused (row, value) {
      await this.saveConnections(pausedPatch(this.device.deviceInformation, row.uuid, value),
        value ? `${row.name}'s preferred sources are paused` : `${row.name}'s preferred sources are on`,
        'Unable to change the connection')
    },

    async saveConnections (patch, done, failed) {
      this.connectionBusy = true
      try {
        await saveDeviceInformation(this.device, patch)
        toast.success(done)
      }
      catch (err) {
        console.error(err)
        toast.error(failed, { description: saveErrorText(err), pauseOnHover: true })
      }
      finally {
        this.connectionBusy = false
      }
    },

    async getDeviceDetails (uuid) {
      this.loadingDetails = true
      await storeReady(this.d)

      if (!this.device) {
        toast.error('Device not found')
      }

      this.loadingDetails = false
    },

    startRobotBeep() {
      if (this.device?.deviceInformation?.schema) return

      this.beepInterval = setInterval(() => {
        this.robotBeep = this.robotMessages[this.currentMessageIndex]
        this.currentMessageIndex = (this.currentMessageIndex + 1) % this.robotMessages.length
        setTimeout(() => {
          this.robotBeep = null
        }, 5000)
      }, 10000)
    },

    stopRobotBeep() {
      if (this.beepInterval) {
        clearInterval(this.beepInterval)
        this.beepInterval = null
        this.robotBeep = null
        this.currentMessageIndex = 0  // Reset the index when stopping
      }
    },

    handleSchemaChanged(schemaUuid) {
      // Force refresh the device data
      this.d.stop()
      this.d.start()
      storeReady(this.d).then(() => {
        // Notify the user that the schema has been changed and the origin map cleared
        toast.success('Schema updated and origin map cleared')
      })
    },
  },

  data () {
    return {
      /* The origin map editor's Addresses panel is open. */
      scoutOpen: false,
      historianToggleBusy: false,
      enabledToggleBusy: false,
      connectionBusy: false,
      agentFormat: null,
      /* The node's stored Edge Agent config. */
      agentConfig: null,
      agentConfigTimer: null,
      /* What the Edge Agent publishes about the device. */
      liveState: null,
      /* The connection whose metrics are shown. */
      metricsFor: null,
      showSchemaDialog: false,
      showConnectionDialog: false,
      loadingDetails: true,
      robotBeep: null,
      beepInterval: null,
      currentMessageIndex: 0,
      robotMessages: [
        "Beep Boop! What am I?",
        "ERROR 404: Identity not found",
        "01001000 01000101 01001100 01010000",
        "Searching for meaning... and schemas... and connections...",
        "I think, therefore I... wait, what am I?",
        "404: Purpose not found",
        "Existential crisis mode: Activated",
      ],
    }
  },
}
</script>

<style scoped>
.speech-enter-active,
.speech-leave-active {
  transition: all 0.1s ease;
}

.speech-enter-from,
.speech-leave-to {
  opacity: 0;
  transform: translate(-50%, 10px) scale(0.95);
}

.speech-enter-to,
.speech-leave-from {
  opacity: 1;
  transform: translate(-50%, 0) scale(1);
}
</style>

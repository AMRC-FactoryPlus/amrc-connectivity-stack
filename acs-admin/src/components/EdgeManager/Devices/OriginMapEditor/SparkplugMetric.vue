<!--
  - Copyright (c) University of Sheffield AMRC 2025.
  -->

<template>
  <div>
  <!-- The connection the metric reads through. It sits above the
     - address fields, and a driver's own interface below cannot set it.
     - With one connection there is nothing to choose, so it is hidden
     - unless the metric names a connection the device does not have. -->
  <div v-if="showConnectionField" class="mb-3">
    <Control label="Connection">
      <Select :model-value="connectionMissing ? null : metricConnection" @update:model-value="onConnectionChange">
        <SelectTrigger :class="connectionMissing || !metricConnection ? 'bg-red-200' : ''">
          <SelectValue placeholder="Choose a connection"/>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem v-for="c in connections" :key="c.uuid" :value="c.uuid">
              {{ c.name }}<span v-if="c.driverName" class="text-gray-500"> ({{ c.driverName }})</span>
            </SelectItem>
            <SelectItem :value="ADD_CONNECTION">Add connection</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
    </Control>
    <div v-if="connectionMissing"
        class="mt-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
      This metric reads through a connection the device does not have.
    </div>
  </div>
  <!-- A driver may supply its own interface for the per-metric fields. It
     - replaces this region only; the rest of the origin map editor is
     - untouched. We fall back to the standard fields whenever the driver
     - ships no UI, the operator asks for them, or the document misbehaves. -->
  <div v-if="showCustomUI" class="flex justify-end mb-2">
    <div class="flex items-center rounded-md border border-input overflow-hidden" role="group" aria-label="Value from">
      <button v-for="m in MODES" :key="m.id" type="button"
          class="px-2 h-6 text-sm border-l first:border-l-0 border-input"
          :class="mode === m.id ? 'bg-gray-900 text-white' : 'text-gray-500 hover:bg-gray-100'"
          :aria-pressed="mode === m.id"
          @click="setMode(m.id)">{{ m.label }}</button>
    </div>
  </div>
  <DriverCustomUI
      v-if="showCustomUI"
      :key="customUIKey"
      :document="driverUiDocument"
      :version="driverUiVersion"
      :share-samples="driverInfo?.scout?.share_samples === true"
      :config="driverConfig"
      :config-schema="driverConfigSchema"
      :metric="localModel"
      :allowed-types="allowedTypeNames"
      @propose="on_driver_propose"
      @use-standard="useStandardFields = true"
      @unavailable="on_ui_unavailable"
  />
  <PreferredSourceForm v-if="showCustomUI"
      :model="localModel" :connections="connections" :own="metricConnection"/>
  <!-- Breakpoints here are container queries on this pane, not the
     - viewport, because the Addresses panel and the schema tree take
     - width from it without the window changing size. -->
  <div v-else class="@container">
  <div class="flex flex-col mb-3">
    <div class="flex items-end justify-between gap-2 w-full mb-2 h-6">
      <div class="flex items-center gap-2 text-gray-500">
        <i class="fa-solid fa-timeline text-xs"></i>
        <div class="text-xs font-bold uppercase tracking-wide">{{isDerived ? 'Derived' : isStatic ? 'Value' : 'Origin Map'}}</div>
      </div>
      <div class="flex items-center gap-2">
        <!-- Only offered when the driver has an interface we are not
           - currently showing, so it never appears for drivers without one. -->
        <Button v-if="driverUiSuppressed"
            variant="outline" size="plain" class="px-2 text-gray-500 text-sm"
            @click="restore_driver_ui"
        >
          Use the driver's interface
        </Button>
        <!-- Read, static and derived. Static and derived are the
           - Manager's own, so a driver's interface never offers them. -->
        <div class="flex items-center rounded-md border border-input overflow-hidden" role="group" aria-label="Value from">
          <button v-for="m in MODES" :key="m.id" type="button"
              class="px-2 h-6 text-sm border-l first:border-l-0 border-input"
              :class="mode === m.id ? 'bg-gray-900 text-white' : 'text-gray-500 hover:bg-gray-100'"
              :aria-pressed="mode === m.id"
              @click="setMode(m.id)">{{ m.label }}</button>
        </div>
      </div>
    </div>
    <div v-if="isDerived" class="rounded-lg border border-gray-300 p-5 bg-gray-100 grid gap-4">
      <Control label="Type" :help="schema.properties.Sparkplug_Type.description" class="@4xl:max-w-xs">
        <Select :model-value="localModel.Sparkplug_Type" @update:model-value="onTypeChange">
          <SelectTrigger :class="isValidType(localModel.Sparkplug_Type, availableTypes) ? '' : 'bg-red-200'">
            <SelectValue placeholder="Select type"/>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem v-for="type in availableTypes" :key="type.value" :value="type.value">
                {{type.title}}
              </SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </Control>
      <DerivedRuleForm :key="selectedMetric.path.join('/')"
          :text="typeof localModel.Derived === 'string' ? localModel.Derived : ''"
          :path="selectedMetric.path.join('/')"
          :type="localModel.Sparkplug_Type ?? ''"
          :spec="spec"
          :connections="connections"
          :pick-connections="pickConnections"
          :agent-rules="agentRules"
          :read-history="readHistory"
          @update="t => localModel.Derived = t"
          @unit="onUnit"
          @pick-input="e => $emit('pick-input', e)"/>
    </div>
    <div v-else class="rounded-lg border border-gray-300 p-5 bg-gray-100">
      <div class="grid gap-3 @4xl:grid-cols-[2fr_1fr_1fr]">
        <Control v-if="!isStatic" :label="addressLabel" :help="addressHelp">
          <div class="flex items-center gap-2">
            <Input v-model="localModel.Address" :placeholder="addressPlaceholder" :icon="addressIcon" class="flex-1 min-w-0"/>
            <!-- Only when a scan of this connection is loaded. -->
            <Button v-if="canPick" variant="outline" size="sm" class="shrink-0 gap-1.5"
                title="Choose this metric's address from the last scan"
                aria-label="Pick from scan"
                @click="$emit('pick-from-scan')">
              <i class="fa-solid fa-sitemap text-xs"></i>
              <span class="hidden @lg:inline">Pick from scan</span>
            </Button>
          </div>
        </Control>
        <Control v-if="!isStatic && !hidePathField" :label="pathLabel" :help="pathHelp">
          <Input v-model="localModel.Path" :placeholder="pathPlaceholder" :icon="pathIcon"/>
        </Control>
        <Control v-if="isStatic" label="Static Value" :help="schema.properties.Value.description">
          <Input v-model="localModel.Value" placeholder="Value" icon="i-cursor"/>
        </Control>
        <Control label="Type" :help="schema.properties.Sparkplug_Type.description">
          <Select :model-value="localModel.Sparkplug_Type" @update:model-value="onTypeChange">
            <SelectTrigger :class="isValidType(localModel.Sparkplug_Type, availableTypes) ? '' : 'bg-red-200'">
              <SelectValue placeholder="Select type"/>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem
                    v-for="type in availableTypes"
                    :key="type.value"
                    :value="type.value"
                >
                  {{type.title}}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Control>
      </div>
      <PreferredSourceForm v-if="!isStatic"
          :model="localModel" :connections="connections" :own="metricConnection"/>
    </div>
  </div>
  <div class="grid @4xl:grid-cols-2 gap-3">
    <div class="flex flex-col">
      <div class="flex items-end justify-between gap-2 w-full mb-2 h-6">
        <div class="flex items-center gap-2 text-gray-500">
          <i class="fa-solid fa-compass-drafting text-xs"></i>
          <div class="text-xs font-bold uppercase tracking-wide">Engineering Units</div>
        </div>
      </div>
      <div class="rounded-lg border border-gray-300 p-5 ">
        <div class="grid gap-3 @md:grid-cols-2">
          <Control label="Unit" :help="schema.properties.Eng_Unit.description" class="@md:col-span-2">
            <EngUnitPicker v-model="localModel.Eng_Unit" placeholder="Choose a unit, e.g. kWh"/>
          </Control>
          <Control v-if="!isStatic" label="Low Limit" :help="schema.properties.Eng_Low.description">
            <Input
                :model-value="localModel.Eng_Low"
                @update:model-value="(val) => {localModel.Eng_Low = Number(val)}"
                type="number"
                placeholder="e.g. 0"
            />
          </Control>
          <Control v-if="!isStatic" label="High Limit" :help="schema.properties.Eng_High.description">
            <Input
                :model-value="localModel.Eng_High"
                @update:model-value="(val) => {localModel.Eng_High = Number(val)}"
                type="number"
                placeholder="e.g. 100"
            />
          </Control>
        </div>
      </div>
    </div>
    <div class="flex flex-col">
      <div class="flex items-end justify-between gap-2 w-full mb-2 h-6">
        <div class="flex items-center gap-2 text-gray-500">
          <i class="fa-solid fa-sliders text-xs"></i>
          <div class="text-xs font-bold uppercase tracking-wide">Data Processing</div>
        </div>
      </div>
      <div class="rounded-lg border border-gray-300 p-5">
        <div class="grid gap-3">
          <Control v-if="!isStatic" label="Deadband" :help="schema.properties.Deadband.description">
            <Input v-model="localModel.Deadband" placeholder="e.g. 0.1"/>
          </Control>
          <Control label="Record" :help="schema.properties.Record_To_Historian.description">
            <div @click.stop="localModel.Record_To_Historian = !localModel.Record_To_Historian"
                class="cursor-pointer flex items-center space-x-3 w-full h-10 rounded-md border border-input px-3 py-2 text-sm ring-offset-background transition-colors  data-[checked=false]:bg-red-100 data-[checked=false]:border-red-200 bg-gray-50 hover:bg-gray-100"
                :data-checked="localModel.Record_To_Historian">
              <Checkbox
                  id="record-historian"
                  v-model="localModel.Record_To_Historian"
              />
              <div class="grid ">
                <p class="text-xs text-gray-500">
                  Record this metric in the historian
                </p>
              </div>
            </div>
          </Control>
        </div>
      </div>
    </div>
  </div>
  </div>
  </div>
</template>

<script>
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import Control from './Control.vue'
import EngUnitPicker from '@components/Units/EngUnitPicker.vue'
import LinkUserDialog from '@pages/AccessControl/LinkUserDialog.vue'
import GroupList from '@pages/AccessControl/Groups/GroupList.vue'
import PrincipalList from '@pages/AccessControl/Principals/PrincipalList.vue'
import PermissionList from '@pages/AccessControl/Permissions/PermissionList.vue'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import DetailCard from '@components/DetailCard.vue'
import { Button } from '@/components/ui/button'
import { useConnectionStore } from '@/store/useConnectionStore'
import { useDriverStore }     from '@/store/useDriverStore'
import DriverCustomUI from './DriverCustomUI.vue'
import { ui_document, ui_version, apply_proposal } from '@/lib/driver-ui/contract.js'
import { toast } from 'vue-sonner'
import DerivedRuleForm from './DerivedRuleForm.vue'
import PreferredSourceForm from './PreferredSourceForm.vue'
import { useEngUnitStore } from '@/store/useEngUnitStore.js'
import { metricMode, setMetricMode } from '@/lib/derived-rules.js'
import { i3xHistoryReader } from '@/lib/derived-recent.js'
import { useI3xClient } from '@/composables/useI3xClient.js'

/* The three ways to fill a metric. */
const MODES = [
  { id: 'read', label: 'Address' },
  { id: 'static', label: 'Static' },
  { id: 'derived', label: 'Derived' },
]

/* The connection list's entry that opens Add connection. */
const ADD_CONNECTION = '__add__'

/* Whether a metric reads through a connection: it has an address or a
 * path. */
const reads = m => !!(m && ((typeof m.Address === 'string' && m.Address !== '')
  || (typeof m.Path === 'string' && m.Path !== '')))

export default {
  name: 'SparkplugMetric',

  setup() {
    return {
      conn:  useConnectionStore(),
      driver: useDriverStore(),
      units: useEngUnitStore(),
      i3x: useI3xClient(),
    }
  },

  components: {
    DetailCard,
    EngUnitPicker,
    Input,
    Checkbox,
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectTrigger,
    SelectValue,
    Control,
    LinkUserDialog,
    GroupList,
    PrincipalList,
    PermissionList,
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
    Button,
    DriverCustomUI,
    DerivedRuleForm,
    PreferredSourceForm,
  },

  props: {
    selectedMetric: {
      required: true,
      type: Object,
    },
    model: {
      required: true,
      type: Object,
    },
    schema: {
      required: true,
      type: Object,
    },
    /* The device's connections, first connection first, each
     * `{ uuid, name, driverName }`. */
    connections: {
      type: Array,
      default: () => [],
    },
    /* The connection a new metric starts on: the one last used on this
     * device. */
    defaultConnection: {
      type: String,
      default: null,
    },
    /* A scan of this connection is loaded, so Pick from scan can work. */
    canPick: {
      type: Boolean,
      default: false,
    },
    /* The device as the rule library describes it, with the editor's
     * unsaved changes (deviceSpec in lib/derived-rules.js). */
    spec: {
      type: Object,
      default: () => ({ metrics: {}, connections: {}, first_connection: null }),
    },
    /* The connections a scan is loaded for, for a rule's direct reads. */
    pickConnections: {
      type: Array,
      default: () => [],
    },
    /* Whether the node's Edge Agent runs rules: yes, no or unknown. */
    agentRules: {
      type: String,
      default: 'unknown',
    },
    /* The device's UUID, for the derived metric preview's history. */
    deviceUuid: {
      type: String,
      default: null,
    },
    /* The derived metrics whose rules take this metric. */
    ruleUsers: {
      type: Array,
      default: () => [],
    },
  },

  emits: ['input', 'remove-metric', 'pick-from-scan', 'pick-input', 'add-connection', 'connection-chosen'],

  data () {
    return {
      ADD_CONNECTION,
      /* The connection chosen for a metric that has no address yet. A
       * connection alone does not keep a metric, so the form holds the
       * choice until an address is entered. */
      chosenConnection: null,
      MODES,
      isStatic: false,
      isDerived: false,
      localModel: {},
      activeTab: 'principals',
      isToggling: false,
      /* Operator has asked for the standard fields on this metric. */
      useStandardFields: false,
      /* The driver's document failed to load or never completed its
       * handshake. Distinct from the above because it is not a choice. */
      uiUnavailable: false,
    }
  },

  computed: {
    /* The inputs' stored history, from i3X, for the derived metric
     * preview's Recent data. It reads only when asked. */
    readHistory () {
      return i3xHistoryReader({ i3x: this.i3x, originMap: () => this.model, device: this.deviceUuid })
    },

    availableTypes () {
      return this.selectedMetric.schema.Sparkplug_Type.enum.map(e => ({
        title: e === '' ? 'None' : e,
        value: e,
      }))
    },

    methods () {
      return this.schema?.properties?.Method?.enum?.map(e => ({
        title: e === '' ? 'None' : e,
        value: e,
      }))
    },

    firstConnection () {
      return this.connections[0]?.uuid ?? null
    },

    /* The connection this metric reads through: its own, or the one
     * chosen for it while it has no address, or the first. */
    metricConnection () {
      const own = this.localModel?.Connection
      if (typeof own === 'string' && own !== '') return own
      if (reads(this.localModel)) return this.firstConnection
      return this.chosenConnection ?? this.firstConnection
    },

    connectionMissing () {
      return !!this.metricConnection && !this.connections.some(c => c.uuid === this.metricConnection)
    },

    mode () {
      return this.isDerived ? 'derived' : this.isStatic ? 'static' : 'read'
    },

    /* A derived metric names its connections inside its rule. */
    showConnectionField () {
      return !this.isStatic && !this.isDerived && (this.connections.length !== 1 || this.connectionMissing)
    },

    /* The driver fields below come from the metric's connection. */
    connectionInfo() {
      if (this.connectionMissing) return null
      return this.conn.data.find(c => c.uuid === this.metricConnection) || null
    },

    driverInfo() {
      return this.connectionInfo?.configuration?.driver || null
    },

    /* The driver's own configuration values for this connection. Passed to
     * a custom UI with secrets redacted; see lib/driver-ui/contract.js. */
    driverConfig() {
      return this.connectionInfo?.configuration?.config || {}
    },

    /* The driver's connection schema, which is what tells us which of those
     * config values are secrets. */
    driverConfigSchema() {
      return this.driverInfo?.schema || null
    },

    /* The driver-supplied document, or null if this driver ships none or
     * ships one written against a contract version we do not know. */
    driverUiDocument() {
      return ui_document(this.driverInfo)
    },

    /* The contract version that document was written against. */
    driverUiVersion() {
      return ui_version(this.driverInfo) ?? 1
    },

    allowedTypeNames() {
      return this.selectedMetric?.schema?.Sparkplug_Type?.enum ?? []
    },

    /* Static values are the Manager's own concept, not the driver's, so a
     * custom UI never takes over that mode. */
    showCustomUI() {
      return !this.isStatic && !this.isDerived
        && !!this.driverUiDocument
        && !this.useStandardFields
        && !this.uiUnavailable
    },

    /* True when a driver interface exists but we are showing the standard
     * fields instead, which is the only time offering a way back makes
     * sense. */
    driverUiSuppressed() {
      return !this.isStatic && !this.isDerived
        && !!this.driverUiDocument
        && (this.useStandardFields || this.uiUnavailable)
    },

    /* Remount the frame when the operator selects a different metric, so
     * the document gets a fresh init rather than stale state. */
    customUIKey() {
      return (this.selectedMetric?.path ?? []).join('/')
    },

    addressLabel() {
      return this.driverInfo?.presentation?.address?.title || 'Device Address'
    },

    pathLabel() {
      return this.driverInfo?.presentation?.path?.title || 'Metric Path'
    },

    addressHelp() {
      return this.driverInfo?.presentation?.address?.description || this.schema.properties.Address.description
    },

    pathHelp() {
      return this.driverInfo?.presentation?.path?.description || this.schema.properties.Path.description
    },

    addressIcon() {
      const icon = this.driverInfo?.presentation?.address?.icon || 'globe-europe'
      return `fa-solid fa-${icon}`
    },

    pathIcon() {
      const icon = this.driverInfo?.presentation?.path?.icon || 'folder-tree'
      return `fa-solid fa-${icon}`
    },

    addressPlaceholder() {
      return this.driverInfo?.presentation?.address?.placeholder || 'Enter address'
    },

    pathPlaceholder() {
      return this.driverInfo?.presentation?.path?.placeholder || 'Enter path'
    },

    hidePathField() {
      // Default to false if not specified (meaning show the path field by default)
      // This handles cases where any part of the path is missing
      return this.driverInfo?.presentation?.path?.hidden === true
    },
  },

  mounted() {
    // Start the stores
    this.conn.start()
    this.driver.start()
  },

  watch: {
    selectedMetric: {
      handler (val) {
        this.localModel = val.model
        // Set isStatic to true if there's a Value, false if there's an Address/Path
        const mode = metricMode(val.model)
        this.isDerived = mode === 'derived'
        this.isStatic = mode === 'static'
        /* Both of these are per-metric decisions. A driver UI that failed
         * on one metric deserves a fresh attempt on the next. */
        this.useStandardFields = false
        this.uiUnavailable = false
        this.chosenConnection = reads(val.model) ? null
          : (this.connections.some(c => c.uuid === this.defaultConnection) ? this.defaultConnection : null)
      },
      immediate: true,
    },

    localModel: {
      handler (val) {
        /* An address entered on a metric with a chosen connection takes
         * that connection with it. The first connection is no key. */
        if (reads(val) && !val.Connection && this.chosenConnection
            && this.chosenConnection !== this.firstConnection) {
          val.Connection = this.chosenConnection
          return
        }

        let newObject = Object.assign({}, val)

        // Remove null or empty string properties
        Object.keys(newObject).forEach(key => {
          if (newObject[key] === null || newObject[key] === '') {
            delete newObject[key]
          }
        })

        // Check if the metric has any of the required fields (Address, Path, or Value)
        // A rule counts too, even one whose text is being edited
        const hasRequiredFields =
          ('Address' in newObject && newObject.Address) ||
          ('Path' in newObject && newObject.Path) ||
          ('Value' in newObject && newObject.Value) ||
          ('Derived' in newObject && newObject.Derived) ||
          (this.isDerived && val.Derived !== null && val.Derived !== undefined);

        // If no required fields, emit a special event to remove the metric
        // But only if we're not in the middle of toggling modes
        if (!hasRequiredFields && !this.isToggling) {
          this.$emit('remove-metric', this.selectedMetric.path);
          return;
        }

        this.$emit('input', newObject)
      },
      deep: true,
    },
  },

  methods: {
    /* Values proposed by a driver's interface. They have already been
     * validated against the allowlist and the metric schema by the host
     * component; this only merges them into the model, which keeps the
     * existing localModel watcher as the single path to $emit('input'). */
    /* Note the absence of an assignment. localModel is a reference to the
     * model inside the editor's own tree, and the editor's @input handler
     * ignores its argument and just marks the form dirty, so the only thing
     * that actually persists is a mutation of that object. apply_proposal
     * mutates for exactly this reason; reassigning here would write into a
     * detached copy and the save would silently do nothing. */
    on_driver_propose (values) {
      apply_proposal(this.localModel, values)
    },

    /* The document failed to load or never answered its init message. Fall
     * back rather than leaving the operator with an empty panel. */
    on_ui_unavailable () {
      this.uiUnavailable = true
    },

    restore_driver_ui () {
      this.useStandardFields = false
      this.uiUnavailable = false
    },

    /* The connection field changed. Address and path were written for
     * the old connection's driver, so they are cleared, after a
     * confirmation if there are any. */
    onConnectionChange (uuid) {
      if (uuid === ADD_CONNECTION) {
        this.$emit('add-connection')
        return
      }
      if (!uuid || uuid === this.metricConnection) return
      const hasAddress = !!(this.localModel.Address || this.localModel.Path)
      if (!hasAddress && !this.ruleUsers.length) {
        this.setConnection(uuid)
        return
      }
      const said = [
        hasAddress ? 'The address and path were written for the other connection\'s driver, so they are cleared.' : null,
        this.usedByText(),
      ].filter(Boolean).join(' ')
      toast.warning('Change connection?', {
        description: said,
        duration: 8000,
        closeButton: true,
        pauseOnHover: true,
        action: {
          label: 'Change',
          onClick: () => this.setConnection(uuid),
        },
      })
    },

    setConnection (uuid) {
      this.isToggling = true
      this.chosenConnection = uuid
      if (this.localModel.Address || this.localModel.Path) {
        this.localModel.Address = ''
        this.localModel.Path = this.hidePathField ? null : ''
      }
      if (uuid === this.firstConnection) delete this.localModel.Connection
      else this.localModel.Connection = uuid
      this.$emit('connection-chosen', uuid)
      setTimeout(() => { this.isToggling = false }, 100)
    },

    /* "Used by the rules of A, B." for a metric that rules take. */
    usedByText () {
      const n = this.ruleUsers.length
      if (!n) return null
      return `Used by the rule${n === 1 ? '' : 's'} of ${this.ruleUsers.join(', ')}.`
    },

    /* Choose read, static or derived. Making a metric derived that
     * rules take asks first, since a rule can't take a derived metric. */
    setMode (mode) {
      if (mode === this.mode) return
      if (mode === 'derived' && this.ruleUsers.length) {
        toast.warning('Make derived?', {
          description: this.usedByText(),
          duration: 8000,
          closeButton: true,
          pauseOnHover: true,
          action: { label: 'Make derived', onClick: () => this.applyMode(mode) },
        })
        return
      }
      this.applyMode(mode)
    },

    /* A rule writes null for Address, Path, Value and Connection, and
     * leaving derived writes null for Derived (section 5.1 of the
     * derived metrics design). */
    applyMode (mode) {
      // Set the isToggling flag to prevent metric removal during mode switch
      this.isToggling = true
      setMetricMode(this.localModel, mode, { hidePath: this.hidePathField })
      this.isDerived = mode === 'derived'
      this.isStatic = mode === 'static'

      // Clear the isToggling flag after a short delay to allow the watch to process
      setTimeout(() => {
        this.isToggling = false
      }, 100)
    },

    /* A new type for a metric that rules take asks first, as the rules
     * may not take the new type. */
    onTypeChange (type) {
      if (type === this.localModel.Sparkplug_Type) return
      if (!this.ruleUsers.length) {
        this.localModel.Sparkplug_Type = type
        return
      }
      toast.warning('Change type?', {
        description: this.usedByText(),
        duration: 8000,
        closeButton: true,
        pauseOnHover: true,
        action: { label: 'Change type', onClick: () => { this.localModel.Sparkplug_Type = type } },
      })
    },

    /* A Scale preset names the unit of its result. It is set when the
     * unit vocabulary knows it. */
    onUnit (symbol) {
      const unit = this.units.ready ? this.units.resolve(symbol) : null
      if (unit) this.localModel.Eng_Unit = unit.symbol
    },

    isValidType (val, options) {
      return options.some(e => e.value === val)
    },

    get (path, onObject, delimiter = '.') {
      let schema  = onObject  // a moving reference to internal objects within obj
      const pList = path.split(delimiter)
      const len   = pList.length
      for (let i = 0; i < len - 1; i++) {
        const elem = pList[i]
        if (!schema[elem]) schema[elem] = {}
        schema = schema[elem]
      }
      return schema[pList[len - 1]]
    },

    changeTab (value) {
      this.activeTab = value
    },

    objectClicked (object) {
      // Implement your click handler here
    },
  }
}
</script>


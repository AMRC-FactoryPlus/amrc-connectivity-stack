<!--
  - Copyright (c) University of Sheffield AMRC 2025.
  -->

<template>
  <!-- A driver may supply its own interface for the per-metric fields. It
     - replaces this region only; the rest of the origin map editor is
     - untouched. We fall back to the standard fields whenever the driver
     - ships no UI, the operator asks for them, or the document misbehaves. -->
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
  <!-- Breakpoints here are container queries on this pane, not the
     - viewport, because the Addresses panel and the schema tree take
     - width from it without the window changing size. -->
  <div v-else class="@container">
  <div class="flex flex-col mb-3">
    <div class="flex items-end justify-between gap-2 w-full mb-2 h-6">
      <div class="flex items-center gap-2 text-gray-500 dark:text-slate-400">
        <i class="fa-solid fa-timeline text-xs"></i>
        <div class="text-xs font-bold uppercase tracking-wide">{{isStatic ? 'Value' : 'Origin Map'}}</div>
      </div>
      <div class="flex items-center gap-2">
        <!-- Only offered when the driver has an interface we are not
           - currently showing, so it never appears for drivers without one. -->
        <Button v-if="driverUiSuppressed"
            variant="outline" size="plain" class="px-2 text-gray-500 dark:text-slate-400 text-sm"
            @click="restore_driver_ui"
        >
          Use the driver's interface
        </Button>
        <Button variant="outline" size="plain" class="px-2 text-gray-500 dark:text-slate-400 text-sm"
            @click="toggleMode"
        >
          {{isStatic ? 'Use Origin Map' : 'Use static value'}}
        </Button>
      </div>
    </div>
    <div class="rounded-lg border border-gray-300 dark:border-slate-700 p-5 bg-gray-100 dark:bg-slate-800">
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
          <Select v-model="localModel.Sparkplug_Type">
            <SelectTrigger :class="isValidType(localModel.Sparkplug_Type, availableTypes) ? '' : 'bg-red-200 dark:bg-red-900'">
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
    </div>
  </div>
  <div class="grid @4xl:grid-cols-2 gap-3">
    <div class="flex flex-col">
      <div class="flex items-end justify-between gap-2 w-full mb-2 h-6">
        <div class="flex items-center gap-2 text-gray-500 dark:text-slate-400">
          <i class="fa-solid fa-compass-drafting text-xs"></i>
          <div class="text-xs font-bold uppercase tracking-wide">Engineering Units</div>
        </div>
      </div>
      <div class="rounded-lg border border-gray-300 dark:border-slate-700 p-5 ">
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
        <div class="flex items-center gap-2 text-gray-500 dark:text-slate-400">
          <i class="fa-solid fa-sliders text-xs"></i>
          <div class="text-xs font-bold uppercase tracking-wide">Data Processing</div>
        </div>
      </div>
      <div class="rounded-lg border border-gray-300 dark:border-slate-700 p-5">
        <div class="grid gap-3">
          <Control v-if="!isStatic" label="Deadband" :help="schema.properties.Deadband.description">
            <Input v-model="localModel.Deadband" placeholder="e.g. 0.1"/>
          </Control>
          <Control label="Record" :help="schema.properties.Record_To_Historian.description">
            <div @click.stop="localModel.Record_To_Historian = !localModel.Record_To_Historian"
                class="cursor-pointer flex items-center space-x-3 w-full h-10 rounded-md border border-input px-3 py-2 text-sm ring-offset-background transition-colors  data-[checked=false]:bg-red-100 dark:data-[checked=false]:bg-red-950 data-[checked=false]:border-red-200 dark:data-[checked=false]:border-red-900 bg-gray-50 dark:bg-slate-800 hover:bg-gray-100 dark:hover:bg-slate-800 dark:hover:bg-slate-700"
                :data-checked="localModel.Record_To_Historian">
              <Checkbox
                  id="record-historian"
                  v-model="localModel.Record_To_Historian"
              />
              <div class="grid ">
                <p class="text-xs text-gray-500 dark:text-slate-400">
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

export default {
  name: 'SparkplugMetric',

  setup() {
    return {
      conn:  useConnectionStore(),
      driver: useDriverStore(),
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
    connection: {
      required: false,
      type: String,
      default: null,
    },
    /* A scan of this connection is loaded, so Pick from scan can work. */
    canPick: {
      type: Boolean,
      default: false,
    },
  },

  emits: ['input', 'remove-metric', 'pick-from-scan'],

  data () {
    return {
      isStatic: false,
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

    // Connection-specific computed properties
    connectionInfo() {
      return this.conn.data.find(c => c.uuid === this.connection) || null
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
      return !this.isStatic
        && !!this.driverUiDocument
        && !this.useStandardFields
        && !this.uiUnavailable
    },

    /* True when a driver interface exists but we are showing the standard
     * fields instead, which is the only time offering a way back makes
     * sense. */
    driverUiSuppressed() {
      return !this.isStatic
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
        this.isStatic = 'Value' in val.model
        /* Both of these are per-metric decisions. A driver UI that failed
         * on one metric deserves a fresh attempt on the next. */
        this.useStandardFields = false
        this.uiUnavailable = false
      },
      immediate: true,
    },

    localModel: {
      handler (val) {
        let newObject = Object.assign({}, val)

        // Remove null or empty string properties
        Object.keys(newObject).forEach(key => {
          if (newObject[key] === null || newObject[key] === '') {
            delete newObject[key]
          }
        })

        // Check if the metric has any of the required fields (Address, Path, or Value)
        const hasRequiredFields =
          ('Address' in newObject && newObject.Address) ||
          ('Path' in newObject && newObject.Path) ||
          ('Value' in newObject && newObject.Value);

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

    toggleMode () {
      // Set the isToggling flag to prevent metric removal during mode switch
      this.isToggling = true;

      this.isStatic = !this.isStatic

      // Set default values before clearing to ensure we always have at least one required field
      if (this.isStatic) {
        // Switching to static value mode
        // Set a default Value before clearing Address and Path
        if (!this.localModel.Value) {
          this.localModel.Value = ''
        }
        // Now clear Address and Path
        this.localModel.Address = null
        this.localModel.Path = null
      } else {
        // Switching to origin map mode
        // Set default Address and Path before clearing Value
        if (!this.localModel.Address) {
          this.localModel.Address = ''
        }
        // Only set Path if it should be shown for this driver
        if (!this.hidePathField && !this.localModel.Path) {
          this.localModel.Path = ''
        } else if (this.hidePathField) {
          // If path shouldn't be shown, make sure it's null
          this.localModel.Path = null
        }
        // Now clear Value
        this.localModel.Value = null
      }

      // Clear the isToggling flag after a short delay to allow the watch to process
      setTimeout(() => {
        this.isToggling = false;
      }, 100);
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


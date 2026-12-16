<!--
  - Copyright (c) University of Sheffield AMRC 2025.
  -->

<template>
  <Dialog :open="node" @update:open="handleOpen">
    <DialogContent v-if="node">
      <DialogHeader>
        <DialogTitle>{{existingConnection ? 'Edit Connection' : 'Create a New Connection'}}</DialogTitle>
        <DialogDescription>{{existingConnection ? 'Edit connection in' : 'Create a new connection in'}} the {{node.name}} node</DialogDescription>
      </DialogHeader>
      <div class="flex flex-col justify-center gap-3 overflow-auto flex-1 fix-inset">
        <!-- Connection Name -->
        <div class="flex flex-col gap-1">
          <label class="text-sm font-medium">Connection Name <span class="text-red-500">*</span></label>
          <Input
              placeholder="e.g. Machine Connection"
              v-model="v$.name.$model"
              :v="v$.name"
              :info="nameHint"
              required
          />
        </div>
        <!-- Driver Selection -->
        <div class="flex flex-col gap-1">
          <label class="text-sm font-medium" for="host">Driver <span class="text-red-500">*</span></label>
          <!-- Chosen by UUID: a retired built-in driver has the same
             - name as the split driver that replaces it. -->
          <Select :disabled="existingConnection" name="host" v-model="v$.selectedDriverId.$model">
            <SelectTrigger :class="{'border-red-500': v$.selectedDriverId.$error}">
              <SelectValue>
                {{selectedDriver ? driverLabel(selectedDriver) : 'Select a Driver...'}}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem v-for="driver in sortedDrivers" :value="driver.uuid" :key="driver.uuid">
                  <div class="flex items-center justify-between gap-2">
                    <div class="font-medium">{{driverLabel(driver)}}</div>
                    <!-- A hidden built-in driver is retired. A hidden
                       - driver with an image has not been released. -->
                    <div v-if="driver.definition?.hidden" class="text-gray-400">
                      {{ driver.definition.image ? 'Hidden' : 'Retired' }}
                    </div>
                    <div v-else-if="driver.definition?.image" class="flex items-center justify-center gap-1.5 text-gray-400">
                      <i class="fa-solid fa-cube text-sm"></i>
                      <div>Split</div>
                    </div>
                  </div>
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          <div v-if="v$.selectedDriverId.$error" class="text-sm text-red-500 mt-1">
            Please select a driver
          </div>
        </div>

        <!-- Password fields are sealed into the cluster's secret as they
           - lose focus, so say so up front when that will be refused. -->
        <div v-if="secretsBlocked && hasPasswordFields"
            class="flex gap-2.5 rounded-md bg-amber-50 ring-1 ring-inset ring-amber-200 p-3">
          <i class="fa-solid fa-lock text-xs text-amber-700 mt-0.5"></i>
          <div class="text-xs leading-relaxed text-amber-800">
            You can't save passwords on this cluster, so the password fields are turned off.
            Ask an administrator for the Create secrets permission on this cluster.
          </div>
        </div>

        <!-- Driver-specific form fields -->
        <JSONFormElement
          v-for="key in orderedFormFields"
          :key="key"
          :element="{
            ...formSchema.properties[key],
            key: key,
            required: formSchema.required?.includes(key)
          }"
          v-model="v$.formData[key].$model"
          :formData="formData"
          :onEncrypt="encryptSensitiveInfo"
          :secretsDisabled="secretsBlocked"
          :v="v$.formData[key]"
          @change="handleFormChange"
        />

        <!-- Payload Format (only shown after driver selection) -->
        <div v-if="selectedDriverId" class="flex flex-col gap-1">
          <label class="text-sm font-medium" for="payloadFormat">Payload Format</label>
          <Select name="payloadFormat" v-model="formData.payloadFormat">
            <SelectTrigger>
              <SelectValue placeholder="Select a Payload Format...">
                {{ formData.payloadFormat }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem v-for="format in PAYLOAD_FORMATS" :value="format" :key="format">
                  {{ format }}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>

        <!-- Poll Interval (in milliseconds) - only for drivers that use one -->
        <div v-if="usesPollInterval" class="flex flex-col gap-1">
          <label class="text-sm font-medium" for="pollInt">Poll Interval (ms) <span class="text-red-500">*</span></label>
          <Input
            type="number"
            info="The interval in milliseconds between device polls"
            name="pollInt"
            :v="v$.pollInt"
            v-model="v$.pollInt.$model"
            min="1"
            required
          />
        </div>

        <!-- How long a preferred source on this connection stays in use
           - after its last reading (section 5.2 of the preferred source
           - design). Absent is 1000 ms. -->
        <div v-if="selectedDriverId" class="flex flex-col gap-1">
          <label class="text-sm font-medium" for="preferredTimeout">Preferred timeout (ms)</label>
          <Input
            type="number"
            name="preferredTimeout"
            :v="v$.preferredTimeout"
            v-model="v$.preferredTimeout.$model"
            :min="PREFERRED_TIMEOUT.min"
            :max="PREFERRED_TIMEOUT.max"
          />
        </div>

        <!-- Host paths - only for drivers deployed as their own container.
           - Few connections need them, so they sit behind a disclosure
           - that starts open only when this connection already has some. -->
        <div v-if="selectedDriver?.definition?.image" class="flex flex-col gap-2.5">
          <button
            type="button"
            class="self-start flex items-center gap-1.5 text-xs text-gray-400 hover:text-gray-600"
            :aria-expanded="showHostPaths"
            @click="showHostPaths = !showHostPaths"
          >
            <i :class="['fa-solid text-[10px] w-2.5', showHostPaths ? 'fa-chevron-down' : 'fa-chevron-right']"></i>
            Host paths<span v-if="hostPaths.length"> ({{hostPaths.length}})</span>
          </button>
          <div v-if="showHostPaths" class="flex flex-col gap-2.5">
            <p class="text-xs leading-relaxed text-gray-500">
              Hardware on the host machine passed through to the driver, such as a serial port.
              This applies to whichever host runs this node.
            </p>
            <HostPathsEditor v-model="hostPaths"/>
          </div>
        </div>
      </div>
      <DialogFooter :title="v$?.$silentErrors[0]?.$message">
        <div class="flex w-full items-center justify-between">
          <!-- Delete button - only show when editing -->
          <Button
            v-if="existingConnection && can.delete"
            variant="destructiveGhost"
            :disabled="isSubmitting || isDeleting"
            @click="deleteConnection"
          >
            <div class="flex items-center justify-center gap-2">
              <i :class="{
                'fa-solid': true,
                'fa-trash': !isDeleting,
                'fa-circle-notch': isDeleting,
                'animate-spin': isDeleting
              }"></i>
              <div>{{ isDeleting ? 'Deleting...' : 'Delete Connection' }}</div>
            </div>
          </Button>
          <!-- Spacer when not editing -->
          <div v-else></div>

          <div class="flex items-center gap-2">
            <Button variant="outline" :disabled="isSubmitting || isDeleting" @click="handleOpen(false)">Cancel</Button>
            <Button
              v-if="can.save"
              :disabled="v$.$invalid || isSubmitting"
              @click="save"
            >
              <div class="flex items-center justify-center gap-2">
                <i :class="{
                  'fa-solid': true,
                  'fa-pen': existingConnection && !isSubmitting,
                  'fa-plus': !existingConnection && !isSubmitting,
                  'fa-circle-notch': isSubmitting,
                  'animate-spin': isSubmitting
                }"></i>
                <div>{{isSubmitting ? 'Saving...' : (existingConnection ? 'Save Connection' : 'Create Connection')}}</div>
              </div>
            </Button>
          </div>
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script>
import { debug_log } from '@/lib/debug-log.js'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@components/ui/dialog'
import HostPathsEditor from '@components/EdgeManager/Connections/HostPathsEditor.vue'
import { Button } from '@components/ui/button'
import { VisuallyHidden } from 'reka-ui'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useDriverStore } from '@store/useDriverStore.js'
import { useServiceClientStore } from '@store/serviceClientStore.js'
import { UUIDs, PREFERRED_TIMEOUT, check_preferred_timeout } from '@amrc-factoryplus/service-client'
import JSONFormElement from '@/components/ui/form/JSONFormElement.vue'
import { useVuelidate } from '@vuelidate/core'

// Function to sanitize connection names for Kubernetes compatibility
function sanitizeConnectionName(name) {
  if (!name) return name;
  // Replace spaces and other non-alphanumeric characters with hyphens
  // Convert to lowercase and ensure it follows RFC 1123 subdomain naming rules
  return name.toLowerCase()
    .replace(/[^a-z0-9-\.]/g, '-')
    .replace(/^[^a-z0-9]+/, '') // Ensure it starts with alphanumeric
    .replace(/[^a-z0-9]+$/, ''); // Ensure it ends with alphanumeric
}
import { helpers, required, minLength } from '@vuelidate/validators'
import { useEdgeClusterStore } from '@store/useEdgeClusterStore.js'
import { toast } from 'vue-sonner'
import { load_secret_access, save_edge_secret } from '@/lib/edge-secrets.js'
import _ from 'lodash'
import { useConnectionStore } from '@store/useConnectionStore.js'
import { useNodeStore } from '@store/useNodeStore.js'
import { useDeviceStore } from '@store/useDeviceStore.js'
import { updateEdgeAgentConfig } from '@utils/edgeAgentConfigUpdater.js'
import { saveErrorText } from '@/lib/edge-agent-save.js'
import { storeReady } from '@store/useStoreReady.js'
import { connectionUsers, connectionUsersText, preferredTimeoutValue, savedPreferredTimeout } from '@/lib/device-connections.js'
import { hostPortClash } from '@utils/hostPorts.js'
import { useAccessStore } from '@store/useAccessStore.js'
import { can_delete_connection, can_edit_connection, can_new_connection } from '@/lib/access/perms-edge.js'
import { driverByUuid, driverChoices, driverLabel, takesPollInterval } from '@utils/driverChoices.js'
import { connection_name_hint, connection_name_problem } from '@/lib/edge-names.js'

/* The format a new connection starts with. Most drivers send JSON, and
 * the Edge Agent has no parser for "Defined by Protocol", so a
 * connection left on it shows no data. */
const NEW_PAYLOAD_FORMAT = "JSON";

const PAYLOAD_FORMATS = [
  "Defined by Protocol",
  "Delimited String",
  "JSON",
  "JSON (Batched)",
  "XML",
  "Buffer"
];

export default {

  setup () {

    return {
      v$: useVuelidate(),
      s: useServiceClientStore(),
      c: useEdgeClusterStore(),
      dr: useDriverStore(),
      cn: useConnectionStore(),
      n: useNodeStore(),
      d: useDeviceStore(),
      access: useAccessStore(),
    }
  },

  components: {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
    VisuallyHidden,
    Input,
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectTrigger,
    SelectValue,
    JSONFormElement,
    HostPathsEditor
  },

  watch: {
    selectedDriverId(newVal, oldVal) {
      // Reset form when driver changes
      if (newVal !== oldVal && !this.existingConnection) {
        if (newVal) {
          this.resetFormWithDefaults()
        } else {
          // When clearing driver selection, reset the form
          this.resetForm()
        }
      }
    }
  },

  mounted () {
    window.events.on('show-new-connection-dialog-for-node', async ({
      node,
      existingConnection,
    }) => {
      // Reset the form first to clear any previous state
      this.resetForm()

      if (existingConnection?.configuration) {
        // If editing an existing connection, populate the form
        this.existingConnection = existingConnection
        const existingConfig    = existingConnection.configuration
        this.v$.selectedDriverId.$model = existingConfig.driver_uuid
        this.v$.name.$model = existingConnection.name
        this.pollInt = existingConfig.pollInt || 1000 // Load existing poll interval or default to 1000ms
        this.preferredTimeout = existingConfig.preferredTimeout ?? PREFERRED_TIMEOUT.default
        this.formData = {
          ...existingConfig.config,
          // Make sure we handle different possible structures for the payload format
          payloadFormat: existingConfig.source?.payloadFormat || "Defined by Protocol",
        }
        this.hostPaths = (existingConfig.deployment?.hostPaths ?? []).map(p => ({ ...p }))
        this.showHostPaths = this.hostPaths.length > 0
      }

      this.node = node
      this.checkSecretAccess(node)
    })
  },

  computed: {
    usesPollInterval () {
      return takesPollInterval(this.selectedDriver?.definition)
    },

    /* An existing connection opens for viewing even without the
     * permissions to save or delete it. */
    can () {
      const c = this.access.check
      return {
        save: this.existingConnection ? can_edit_connection(c) : can_new_connection(c),
        delete: !!this.existingConnection
          && can_delete_connection(c, this.existingConnection.uuid),
      }
    },

    sortedDrivers() {
      /* A hidden driver is not offered for new connections, but a
       * connection that already uses one still shows it: since ACS 7
       * that is a built-in driver kept for a connection on an Edge
       * Agent that pins its own version 6 image. */
      return driverChoices(this.dr.data, this.existingConnection?.configuration?.driver_uuid)
    },
    selectedDriver () {
      return driverByUuid(this.dr.data, this.selectedDriverId)
    },
    nameHint () {
      return connection_name_hint(this.selectedDriver?.definition)
    },
    /* Drop any rows the user started and left blank. */
    cleanHostPaths () {
      return this.hostPaths.filter(p => p.hostPath && p.mountPath)
    },
    // Removed isPolledDriver computed property to avoid recursive updates
    formSchema() {
      const baseSchema = this.selectedDriver?.definition?.schema || {};

      // Only include payloadFormat in schema if driver is selected
      return this.selectedDriverId ? {
        ...baseSchema,
        properties: {
          ...baseSchema.properties
        },
        required: [
          ...(baseSchema.required || []),
          'payloadFormat'
        ]
      } : baseSchema;
    },
    /* Only a definite no turns the password fields off. While checking,
     * or when the check can't tell, they stay on and a refused save
     * reports itself. */
    secretsBlocked () {
      return this.secretAccess === false
    },
    hasPasswordFields () {
      const props = this.formSchema?.properties ?? {}
      return Object.values(props).some(p => p?.format === 'password')
    },
    orderedFormFields() {
      if (!this.formSchema?.properties) return []

      return Object.entries(this.formSchema.properties)
        .sort(([, a], [, b]) => {
          const orderA = a.options?.order ?? Infinity
          const orderB = b.options?.order ?? Infinity
          return orderA - orderB
        })
        .map(([key]) => key)
    },

  },

  validations() {
    // Create a validation rules object
    const rules = {
      selectedDriverId: { required },
      name: {
        required: helpers.withMessage('Give the connection a name', required),
        /* The rule depends on the driver: see lib/edge-names.js. */
        allowedName: helpers.withMessage(
          ({ $model }) => connection_name_problem($model, this.selectedDriver?.definition) ?? '',
          value => !connection_name_problem(value, this.selectedDriver?.definition)
        ),
      },
      pollInt: {
        requiredWhenPolled: helpers.withMessage(
          'Poll interval is required for polled drivers',
          (value) => !this.usesPollInterval || value !== null
        ),
        numeric: helpers.withMessage(
          'Must be a number',
          (value) => !isNaN(parseFloat(value)) && isFinite(value)
        ),
        min: helpers.withMessage(
          'Must be at least 0',
          (value) => parseInt(value) >= 0
        )
      },
      preferredTimeout: {
        valid: helpers.withMessage(
          ({ $model }) => check_preferred_timeout(preferredTimeoutValue($model)) ?? '',
          value => !check_preferred_timeout(preferredTimeoutValue(value))
        ),
      },
      formData: {}
    }

    // Initialize formData if it doesn't exist
    if (!this.formData) {
      debug_log('Initializing formData')
      this.formData = {
        payloadFormat: NEW_PAYLOAD_FORMAT
      }
    }

    // Only add form field validations if we have a schema
    if (this.formSchema?.properties) {
      // For each property in the schema
      Object.entries(this.formSchema.properties).forEach(([key, schema]) => {
        // Create an empty validation object for this field
        rules.formData[key] = {}

        // Add required validation if field is in required array
        if (this.formSchema.required?.includes(key)) {
          // For boolean fields (checkboxes), we need special handling
          if (schema.type === 'boolean') {
            // For checkboxes, we'll consider them valid if they have a default value
            // or if they've been explicitly set (even to false)
            rules.formData[key].required = helpers.withMessage(
              `${schema.title || key} is required`,
              (value) => {
                // If the field has a default value, consider it valid
                if ('default' in schema) {
                  return true;
                }
                // Otherwise, check if it's been explicitly set (not undefined)
                return value !== undefined;
              }
            )
          } else {
            // For non-boolean fields, use the standard required validator
            rules.formData[key].required = helpers.withMessage(
              `${schema.title || key} is required`,
              required
            )
          }
        }

        // Add minLength validation if specified
        if (schema.minLength) {
          rules.formData[key].minLength = helpers.withMessage(
            `Minimum length is ${schema.minLength}`,
            minLength(schema.minLength)
          )
        }

        // Add pattern validation if specified
        if (schema.pattern) {
          rules.formData[key].pattern = helpers.withMessage(
            schema.options?.patternmessage || `Must match pattern: ${schema.pattern}`,
            helpers.regex(new RegExp(schema.pattern))
          )
        }

        // Add numeric validation for number types
        if (schema.type === 'number') {
          rules.formData[key].numeric = helpers.withMessage(
            'Must be a number',
            (value) => value === null || value === '' || (!isNaN(parseFloat(value)) && isFinite(value))
          )

          // Add min/max validations if specified
          if (schema.minimum !== undefined) {
            rules.formData[key].min = helpers.withMessage(
              `Minimum value is ${schema.minimum}`,
              (value) => value === null || value === '' || parseFloat(value) >= schema.minimum
            )
          }

          if (schema.maximum !== undefined) {
            rules.formData[key].max = helpers.withMessage(
              `Maximum value is ${schema.maximum}`,
              (value) => value === null || value === '' || parseFloat(value) <= schema.maximum
            )
          }
        }
      })
    }

    return rules
  },

  methods: {
    driverLabel,

    /* A v4-shaped identifier for a secret placeholder.
     *
     * The Edge Agent finds these by pattern, so the shape matters. This used
     * to return crypto.randomUUID() when available and 32 unhyphenated hex
     * characters otherwise, and the Edge Agent only recognised the first
     * form. crypto.randomUUID is restricted to secure contexts, so on a
     * Manager served over plain HTTP every secret came out in a shape the
     * Edge Agent silently ignored.
     *
     * The fallback now produces the same 8-4-4-4-12 layout, so both paths
     * yield something recognisable. It also no longer relies on
     * Uint8Array.prototype.toHex, which is recent enough to be missing from
     * browsers that are otherwise perfectly current. */
    random() {
      if (crypto.randomUUID)
        return crypto.randomUUID();

      const buf = new Uint8Array(16);
      crypto.getRandomValues(buf);

      /* Set the version and variant bits, so this is a real v4 rather than
       * something merely shaped like one. */
      buf[6] = (buf[6] & 0x0f) | 0x40;
      buf[8] = (buf[8] & 0x3f) | 0x80;

      const hex = Array.from(buf, b => b.toString(16).padStart(2, '0')).join('');
      return [
        hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16),
        hex.slice(16, 20), hex.slice(20),
      ].join('-');
    },

    async encryptSensitiveInfo(value) {
      if (!this.node) throw new Error('No node selected')

      // Generate a unique identifier for this sensitive info
      const key = '__FPSI__' + this.random()
      const cluster = this.node.deployment.cluster;
      const config = this.c.data.find(c => c.uuid === cluster)
      const namespace = config?.configuration?.namespace;

      debug_log("Node: %o, cluster: %o, config: %o, ns: %o",
          this.node, cluster, config, namespace);

      if (!namespace) throw new Error('No namespace found for cluster')

      const name = 'edge-agent-sensitive-information-' + this.node.uuid;

      /* Throws when the Cluster Manager refuses, so the field never
       * holds a key for a secret that doesn't exist. */
      await save_edge_secret(this.s.client, { cluster, namespace, name, key, value })

      return key
    },

    resetFormWithDefaults() {
      // First reset the validation state
      this.v$.$reset()

      // Initialize with default payload format
      this.formData = {
        payloadFormat: NEW_PAYLOAD_FORMAT
      }

      if (!this.selectedDriver?.definition?.schema?.properties) return

      const { properties } = this.selectedDriver.definition.schema

      // Initialize all fields with appropriate default values
      Object.entries(properties).forEach(([key, prop]) => {
        // For boolean fields, initialize with false if no default
        if (prop.type === 'boolean') {
          this.formData[key] = 'default' in prop ? prop.default : false
        } else {
          // For other fields, initialize with empty string
          this.formData[key] = ''
        }
      })

      // Then apply defaults from schema for non-boolean fields
      Object.entries(properties).forEach(([key, prop]) => {
        if ('default' in prop && prop.type !== 'boolean') {
          this.formData[key] = prop.default
        }
      })
      /* Nothing is touched here: a field shows its errors once someone
       * changes it, or on save, which validates every field. */
    },

    handleFormChange(event) {
      // Get the field schema to determine the type
      const fieldSchema = this.selectedDriver?.definition?.schema?.properties[event.field];

      // Convert value to the appropriate type
      let typedValue = event.value;
      if (event.value !== "" && fieldSchema?.type === 'number') {
        typedValue = Number(event.value);
      } else if (fieldSchema?.type === 'boolean') {
        // For boolean fields, ensure the value is a boolean
        typedValue = Boolean(event.value);
      }

      // Update the form data directly
      this.formData[event.field] = typedValue;

      // Touch the field to trigger validation
      this.$nextTick(() => {
        if (this.v$.formData && this.v$.formData[event.field]) {
          this.v$.formData[event.field].$touch();
        }
      });
    },

    resetForm() {
      /* Set the fields directly rather than through $model, which
       * would mark them touched and show "required" errors on a form
       * nobody has typed in yet. The validation state is reset last. */
      this.selectedDriverId = null
      this.name = null
      this.pollInt = 1000 // Reset to default 1000ms
      this.preferredTimeout = PREFERRED_TIMEOUT.default
      this.formData = {
        payloadFormat: NEW_PAYLOAD_FORMAT
      }
      this.hostPaths = []
      this.showHostPaths = false
      this.isSubmitting = false
      this.existingConnection = null
      this.v$.$reset()
    },

    async save() {
      if (this.isSubmitting) return

      const isFormCorrect = await this.v$.$validate()
      if (!isFormCorrect) return

      /* A driver that listens opens its port on the host, so its Edge
       * Agent must be pinned to a host in a cluster with several, and
       * a host can open each port once. */
      const clash = hostPortClash({
        uuid: this.existingConnection?.uuid,
        name: this.name,
        config: _.omit(this.formData, 'payloadFormat'),
        driverdef: this.selectedDriver?.definition,
        node: this.node,
      }, { connections: this.cn.data, nodes: this.n.data, clusters: this.c.data })
      if (clash) {
        toast.error('Unable to save this connection', { description: clash })
        return
      }

      this.isSubmitting = true

      try {
        const {
                payloadFormat,
                ...configData
              } = _.cloneDeep(this.formData)

        // Store the original name for display purposes
        const originalName = this.name;
        // Sanitize the name for Kubernetes compatibility
        const sanitizedName = sanitizeConnectionName(originalName);

        debug_log('Connection name:', originalName);
        debug_log('Sanitized name for Kubernetes:', sanitizedName);

        if (this.existingConnection) {

          // Update existing connection - update both info and configuration
          await Promise.all([
            // Update the name in Info app
            this.s.client.ConfigDB.patch_config(UUIDs.App.Info, this.existingConnection.uuid, 'merge', {
              name: originalName,
              // Add the sanitized name as a separate field
              k8s_name: sanitizedName,
            }),
            // Update the connection configuration
            this.s.client.ConfigDB.patch_config(UUIDs.App.ConnectionConfiguration, this.existingConnection.uuid, 'merge', {
              config: configData,
              driver_uuid: this.selectedDriver.uuid,
              deployment: {
                hostPaths: this.cleanHostPaths.length ? this.cleanHostPaths : null,
              },
              ...(this.usesPollInterval ? { pollInt: parseInt(this.pollInt) } : {}), // Add poll interval only for drivers that use one
              /* A merge patch: null removes a timeout set back to 1000. */
              preferredTimeout: savedPreferredTimeout(this.preferredTimeout) ?? null,
              source: {
                payloadFormat: payloadFormat,
              },
              topology: {
                cluster: this.node.deployment?.cluster,
                hostname: this.node.deployment?.hostname ?? null,
              },
            })
          ])

          // Update the edge agent config
          debug_log('Updating edge agent config for connection:', this.existingConnection.uuid)
          await updateEdgeAgentConfig({
            connectionId: this.existingConnection.uuid
          })
          debug_log('Edge agent config update completed')

          toast.success('Success!', {
            description: 'The connection has been updated successfully.',
          })
        }
        else {
          // Log the payload format being saved for new connection
          debug_log('Creating new connection with payload format:', payloadFormat)
          // Create new connection
          const connectionUUID = await this.s.client.ConfigDB.create_object(UUIDs.Class.EdgeAgentConnection)

          // Create the info config first
          await this.s.client.ConfigDB.put_config(UUIDs.App.Info, connectionUUID, {
            name: originalName,
            // Add the sanitized name as a separate field
            k8s_name: sanitizedName,
          })

          // Then create the connection configuration
          const payload = {
            createdAt: new Date().toISOString(),
            config: configData,
            deployment: this.cleanHostPaths.length ? { hostPaths: this.cleanHostPaths } : {},
            driver: this.selectedDriver.uuid,
            edgeAgent: this.node.uuid,
            ...(this.usesPollInterval ? { pollInt: parseInt(this.pollInt) } : {}), // Add poll interval only for drivers that use one
            ...(savedPreferredTimeout(this.preferredTimeout) ? { preferredTimeout: savedPreferredTimeout(this.preferredTimeout) } : {}),
            source: {
              payloadFormat: payloadFormat,
            },
            topology: {
              cluster: this.node.deployment?.cluster,
              hostname: this.node.deployment?.hostname ?? null,
            },
          }

          await this.s.client.ConfigDB.put_config(UUIDs.App.ConnectionConfiguration, connectionUUID, payload)

          // Update the edge agent config
          debug_log('Updating edge agent config for new connection:', connectionUUID)
          await updateEdgeAgentConfig({
            connectionId: connectionUUID
          })
          debug_log('Edge agent config update completed for new connection')

          toast.success('Success!', {
            description: 'The connection has been created successfully.',
          })
        }

        this.handleOpen(false)
        this.resetForm()
      } catch (err) {
        toast.error(this.existingConnection ? 'Unable to update connection' : 'Unable to create new connection', {
          description: saveErrorText(err),
        })
        console.error(err)
      } finally {
        this.isSubmitting = false
      }
    },

    /* Each save here adds a fresh random key, so Create secrets is enough
     * and Manage secrets covers it too. */
    async checkSecretAccess (node) {
      this.secretAccess = null
      const cluster = node?.deployment?.cluster
      if (!cluster) return
      const access = await load_secret_access(this.s.client, cluster, 'create')
      if (this.node?.deployment?.cluster === cluster) this.secretAccess = access
    },

    handleOpen(e) {
      if (e === false) {
        this.node = null
        this.secretAccess = null
        // Always reset the form when closing the dialog
        this.resetForm()
      }
    },

    async deleteConnection() {
      if (this.isDeleting) return

      /* A connection a device lists is not deleted: the devices would
       * keep metrics that read through nothing (design section 9.6). */
      if (this.d.start) {
        this.d.start()
        await storeReady(this.d)
      }
      const users = connectionUsers(this.existingConnection.uuid, this.d.data)
      if (users.length) {
        toast.error('This connection is in use', {
          description: connectionUsersText(users),
          pauseOnHover: true,
        })
        return
      }

      toast.warning('Delete connection?', {
        description: 'Are you sure you want to delete this connection? This action cannot be undone.',
        duration: 5000,
        closeButton: true,
        action: {
          label: 'Delete',
          onClick: async () => {
            this.isDeleting = true

            try {

              // Delete the object itself
              await this.s.client.ConfigDB.delete_object(
                this.existingConnection.uuid
              )


              toast.success('Success!', {
                description: 'The connection has been deleted successfully.',
              })

              this.handleOpen(false)
              this.resetForm()
            } catch (err) {
              console.error('Failed to delete connection:', err)
              toast.error('Unable to delete connection', {
                description: 'There was a problem deleting the connection.',
                action: {
                  label: 'Try again',
                  onClick: () => this.deleteConnection()
                }
              })
            } finally {
              this.isDeleting = false
            }
          }
        }
      })
    }
  },

  data () {
    return {
      node: null,
      name: null,
      selectedDriverId: null,
      hostPaths: [],
      showHostPaths: false,
      pollInt: 1000, // Default to 1000ms (1 second)
      preferredTimeout: PREFERRED_TIMEOUT.default,
      PREFERRED_TIMEOUT,
      formData: {
        payloadFormat: NEW_PAYLOAD_FORMAT
      },
      PAYLOAD_FORMATS,
      isSubmitting: false,
      existingConnection: null,
      isDeleting: false,
      // Whether the user may save secrets on the node's cluster: true,
      // false, or null while checking or when it can't be told.
      secretAccess: null,
    }
  },
}
</script>

<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -->

<!-- Add a connection to a device. The list offers the node's
   - connections the device does not have yet, and New connection,
   - which opens the node's connection dialog. A connection no other
   - device on the node uses starts its driver, which restarts the Edge
   - Agent's pod, so the dialog says so before the person confirms. -->
<template>
  <Dialog :open="show" @update:open="$emit('update:show', $event)">
    <DialogContent class="sm:max-w-[425px]">
      <DialogHeader>
        <DialogTitle>Add a connection</DialogTitle>
        <DialogDescription>{{ device?.name }}</DialogDescription>
      </DialogHeader>
      <div class="flex flex-col gap-3">
        <div class="space-y-1">
          <Label>Connection</Label>
          <Select v-model="selected">
            <SelectTrigger>
              <SelectValue class="text-left" placeholder="Select a connection"/>
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="c in choices" :key="c.uuid" :value="c.uuid">
                {{ c.name }}<span v-if="c.driver" class="text-gray-500"> ({{ c.driver }})</span>
              </SelectItem>
              <SelectItem :value="NEW">New connection</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div v-if="restarts" class="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          No other device on this node uses this connection, so its driver starts and the Edge Agent's pod restarts.
          Every device on the node goes offline for a short time.
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" @click="$emit('update:show', false)">Cancel</Button>
        <Button type="submit" @click="save" :disabled="!selected || busy">
          {{ selected === NEW ? 'Continue' : 'Add' }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script>
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from 'vue-sonner'
import { useConnectionStore } from '@store/useConnectionStore.js'
import { useDeviceStore } from '@store/useDeviceStore.js'
import { useDriverStore } from '@store/useDriverStore.js'
import { useNodeStore } from '@store/useNodeStore.js'
import { saveDeviceInformation, saveErrorText } from '@/utils/edgeAgentConfigUpdater.js'
import { addConnectionPatch, connectionIsNewToNode, deviceConnections } from '@/lib/device-connections.js'

const NEW = '__new__'

export default {
  components: {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Button,
    Label,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
  },

  props: {
    show: Boolean,
    /* The device store entry. */
    device: { type: Object, default: null },
  },

  emits: ['update:show', 'added'],

  setup () {
    return {
      conn: useConnectionStore(),
      d: useDeviceStore(),
      drivers: useDriverStore(),
      nodes: useNodeStore(),
      NEW,
    }
  },

  data () {
    return {
      selected: null,
      busy: false,
    }
  },

  watch: {
    show (open) {
      if (open) this.selected = null
    },
  },

  computed: {
    node () {
      return this.device?.deviceInformation?.node ?? null
    },

    choices () {
      const have = deviceConnections(this.device?.deviceInformation)
      return this.conn.data
        .filter(c => c.configuration?.edgeAgent === this.node && !have.includes(c.uuid))
        .map(c => ({
          uuid: c.uuid,
          name: c.name ?? c.uuid,
          driver: this.drivers.data.find(d => d.uuid === c.configuration?.driver_uuid)?.name ?? null,
        }))
    },

    restarts () {
      return !!this.selected && this.selected !== NEW
        && connectionIsNewToNode(this.selected, this.d.data, this.node)
    },
  },

  methods: {
    async save () {
      if (this.selected === NEW) {
        const node = this.nodes.data.find(n => n.uuid === this.node)
        this.$emit('update:show', false)
        window.events.emit('show-new-connection-dialog-for-node', { node })
        return
      }
      const patch = addConnectionPatch(this.device.deviceInformation, this.selected)
      if (!patch) return
      this.busy = true
      try {
        await saveDeviceInformation(this.device, patch)
        toast.success('Connection added')
        this.$emit('added', this.selected)
        this.$emit('update:show', false)
      }
      catch (err) {
        console.error(err)
        toast.error('Unable to add the connection', { description: saveErrorText(err), pauseOnHover: true })
      }
      finally {
        this.busy = false
      }
    },
  },

  mounted () {
    this.conn.start()
    this.d.start()
    this.drivers.start()
    this.nodes.start()
  },
}
</script>

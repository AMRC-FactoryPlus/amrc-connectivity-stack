<!--
  - Copyright (c) University of Sheffield AMRC 2025.
  -->

<template>
  <SidebarMenuItem v-for="device in devices" :key="device.uuid" v-if="devices.length">
    <RouterLink class="block rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-slate-950" :to="`/edge-clusters/${cluster.uuid}/nodes/${node.uuid}/devices/${device.uuid}`">
      <Button
          title="View Device"
          size="sm"
          variant="ghost"
          class="w-full min-w-0 pl-7 text-left justify-start focus-visible:ring-inset focus-visible:ring-offset-0"
      >
        <div class="flex min-w-0 items-center gap-2">
          <i :class="`fa-solid fa-microchip`"></i>
          <span class="truncate" :title="device.name">{{device.name}}</span>
        </div>
      </Button>
    </RouterLink>
  </SidebarMenuItem>
</template>

<script>

import { SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub } from '@/components/ui/sidebar'
import { Button } from '@components/ui/button'
import { useDeviceStore } from '@store/useDeviceStore.js'
import NewDeviceDialog from '@/components/EdgeManager/Devices/NewDeviceDialog.vue'

export default {

  setup () {
    return {
      d: useDeviceStore(),
    }
  },

  components: {
    SidebarGroup,
    SidebarGroupContent,
    SidebarMenu,
    SidebarMenuItem,
    SidebarMenuButton,
    SidebarMenuSub,
    Button,
    NewDeviceDialog
  },

  props: {
    cluster: {
      type: Object,
    },
    node: {
      type: Object,
    },
  },

  computed: {
    devices () {
      return Array.isArray(this.d.data) ? this.d.data.filter(e => e.deviceInformation?.node === this.node.uuid).toSorted((a, b) => a.name.localeCompare(b.name)) : []
    },

    devicesLoading () {
      return this.d.loading
    },
  },

  methods: {
    newDevice () {
      window.events.emit('show-new-device-dialog-for-node', this.node);
    },
  },
}
</script>

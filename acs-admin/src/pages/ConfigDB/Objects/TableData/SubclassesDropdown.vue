<!--
  - Copyright (c) University of Sheffield AMRC 2024.
  -->

<script setup lang="ts">
import type {Row} from '@tanstack/vue-table'
import {computed} from 'vue'
import type {SubclassMapping} from './objectSubclassListColumns'
import {Button} from '@/components/ui/button'
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, DropdownMenuGroup} from '@/components/ui/dropdown-menu'
import {toast} from "vue-sonner";
import {useDialog} from '@/composables/useDialog';
import {useServiceClientStore} from '@store/serviceClientStore.js'
import {useAccessStore} from '@store/useAccessStore.js'
import {ConfigDB} from '@/lib/access/perms.js'

interface DataTableRowActionsProps {
    row: Row<SubclassMapping>
}

const s = useServiceClientStore()
const cdb = s.client.ConfigDB

const props = defineProps<DataTableRowActionsProps>()
const access = useAccessStore()

// ConfigDB checks both ends of the relation.
const canRemove = computed(() => access.check.can(ConfigDB.WriteSubclasses, props.row.original.originalObject.uuid)
    && access.check.can(ConfigDB.WriteSuperclasses, props.row.original.uuid))

function copy(id: string) {
    navigator.clipboard.writeText(id)
    toast.success('UUID copied to clipboard')
}

function handleDelete() {
  useDialog({
    title: 'Remove this Subclass?',
    message: `Are you sure you want to remove the classification of ${props.row.original.originalObject.name}?`,
    confirmText: 'Remove',
    destructive: true,
    onConfirm: async () => {
      try {
        await cdb.class_remove_subclass(props.row.original.originalObject.uuid, props.row.original.uuid)
        toast.success(`Classification of ${props.row.original.originalObject.name} has been removed`)
      } catch (err) {
        toast.error(`Unable to delete ${props.row.original.originalObject.name}`)
      }
    }
  });
}

</script>

<template>
  <DropdownMenu>
    <div @click.stop>
      <DropdownMenuTrigger as-child>
        <Button
            variant="ghost"
            class="flex h-8 w-8 p-0 data-[state=open]:bg-muted"
        >
          <i class="fa-solid fa-ellipsis"></i>
          <span class="sr-only">Open menu</span>
        </Button>
      </DropdownMenuTrigger>
    </div>
    <DropdownMenuContent align="end" class="w-[250px]">
      <DropdownMenuGroup>
        <DropdownMenuItem @click="copy(props.row.original.uuid)" class="cursor-pointer">
          <div class="flex items-center justify-center gap-2">
            <i class="fa-solid fa-fw fa-tag"></i>
            Copy Object UUID
          </div>
        </DropdownMenuItem>
      </DropdownMenuGroup>
      <DropdownMenuGroup>
        <DropdownMenuItem @click="copy(props.row.original.class.uuid)" class="cursor-pointer">
          <div class="flex items-center justify-center gap-2">
            <i class="fa-solid fa-fw fa-tag"></i>
            Copy Class UUID
          </div>
        </DropdownMenuItem>
      </DropdownMenuGroup>
      <DropdownMenuSeparator v-if="canRemove"/>
      <DropdownMenuGroup v-if="canRemove">
        <DropdownMenuItem @click="handleDelete" class="cursor-pointer">
          <div class="flex items-center justify-center gap-2">
            <i class="fa-solid fa-fw fa-trash text-red-500 dark:text-red-400"></i>
            Remove Classification
          </div>
        </DropdownMenuItem>
      </DropdownMenuGroup>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

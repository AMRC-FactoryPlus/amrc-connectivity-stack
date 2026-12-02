<!--
  - Copyright (c) University of Sheffield AMRC 2025.
  -->

<template>
  <div class="flex flex-col gap-1">
    <div class="flex items-center gap-1.5">
      <i :class="`fa-fw fa-solid fa-${icon}`" style="font-size: 0.6rem"></i>
      <label class="flex items-center rounded-md text-xs font-medium">{{label}}</label>
      <div class="ml-auto flex items-center">
        <slot name="action"></slot>
      </div>
    </div>
    <div class="flex items-center gap-2 flex-wrap">
      <Copyable v-if="value" :text="value">
        <span class="flex items-center text-sm text-gray-700 dark:text-slate-200 hover:text-gray-950 dark:hover:text-slate-50 bg-gray-50 dark:bg-slate-800 h-6 hover:bg-gray-200 dark:hover:bg-slate-700 px-2 py-1 rounded-md text-nowrap truncate">{{value}}</span>
      </Copyable>
      <span v-else class="flex items-center text-sm text-gray-950 dark:text-slate-50 bg-gray-100 dark:bg-slate-800 px-1.5 py-0.5 h-6 rounded-md opacity-60 hover:opacity-100 text-nowrap">-</span>
      <slot name="badge"></slot>
    </div>
    <div v-if="warning" class="text-xs leading-relaxed text-amber-700 dark:text-amber-300">{{warning}}</div>
  </div>
</template>

<script>
import Copyable from '@components/Copyable.vue'

export default {
  name: 'SidebarDetail',
  components: {
    Copyable,
  },
  props: {
    icon: {
      type: String,
      required: true,
    },
    label: {
      type: String,
      required: true,
    },
    value: {
      type: String,
      required: true,
    },
    warning: {
      type: String,
      required: false,
      default: null,
    },
  },
}
</script>
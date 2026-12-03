/*
 * Copyright (c) University of Sheffield AMRC 2024.
 */

import type {ColumnDef} from '@tanstack/vue-table'
import {h} from 'vue'
import MembersDropdown from "./MembersDropdown.vue";
import DataTableColumnHeader from '@/components/ui/data-table/DataTableColumnHeader.vue'

export interface MembersMapping {
    uuid: string
    name: string
    class: {
        uuid: string
        name: string
    }
    direct: string
    originalObject: {
        uuid: string
        name: string
        class: {
            uuid: string
            name: string
        }
    }
}

export const membersColumns: ColumnDef<MembersMapping>[] = [{
    accessorKey: 'name',
    header: ({column}) => h(DataTableColumnHeader, {
        column,
        title: 'Name'
    }),
    cell: ({row}) => {
        return h('div', {class: 'max-w-[500px] truncate'}, [
            h('div', {class: 'max-w-[500px] truncate font-medium'}, row.getValue('name')),
            h('div', {class: 'max-w-[500px] truncate text-muted-foreground'}, row.original.uuid ?? "UNKNOWN")
        ])
    },
    filterFn: (row, id, value) => {
        return value.includes(row.getValue(id))
    },
}, {
    accessorKey: 'class',
    accessorFn: (item) => item.class ? item.class.name : 'NO CLASS',
    header: ({column}) => h(DataTableColumnHeader, {
        column,
        title: 'Class'
    }),
    cell: ({row}) => {
        return h('div', {class: 'max-w-[500px] truncate'}, [
            h('div', {class: 'max-w-[500px] truncate font-medium'}, row.getValue('class')),
            h('div', {class: 'max-w-[500px] truncate text-muted-foreground'}, row.original.class?.uuid ?? "UNKNOWN")
        ])
    },
    filterFn: (row, id, value) => {
        return value.includes(row.getValue(id))
    },
}, {
    accessorKey: 'direct',
    accessorFn: (item) => item.direct,
    header: ({column}) => h(DataTableColumnHeader, {
        column,
        title: 'Direct'
    }),
    cell: ({row}) => {
        return h('div', {class: 'max-w-[500px] truncate font-medium'}, row.getValue('direct'))
    },
    filterFn: (row, id, value) => {
        return value.includes(row.getValue(id))
    },
},
    {
        id: 'actions',
        cell: ({row}) => h(MembersDropdown, {row}),
    }]
